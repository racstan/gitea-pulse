// The SQLite store: typed upserts for sync, plus the raw handle for analysis queries.
import type { ApiJob, ApiRepo, ApiRun, ApiRunner } from "../gitea/types.js";
import { migrate } from "./schema.js";
import { DatabaseSync } from "./sqlite.js";

export interface RunRow {
  repo: string;
  run_id: number;
  attempt: number;
  status: string;
  conclusion: string | null;
}

/** "ci.yml@refs/heads/main" -> workflow "ci.yml", branch "main". Pull requests use the PR head branch. */
export function parseRunPath(run: ApiRun): { workflow: string; branch: string | null } {
  const [workflow = run.path, ref] = run.path.split("@");
  const pr = run.pull_requests?.[0]?.head.ref;
  let branch: string | null = pr ?? null;
  if (!branch && ref?.startsWith("refs/heads/")) branch = ref.slice("refs/heads/".length);
  if (!branch && ref?.startsWith("refs/tags/")) branch = ref.slice("refs/".length);
  return { workflow, branch };
}

/** Gitea sends 0001-01-01 or 1970-01-01 for "never happened" (a job that was cancelled before it started). */
function ts(v: string | null | undefined): string | null {
  return v && v >= "2000" ? v : null;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF;");
    migrate(this.db);
  }

  close(): void {
    this.db.close();
  }

  /** Runs several writes as one transaction. */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  upsertRepo(r: ApiRepo): void {
    this.db
      .prepare(
        `INSERT INTO repos (full_name, gitea_id, default_branch, archived) VALUES (?, ?, ?, ?)
         ON CONFLICT(full_name) DO UPDATE SET gitea_id = excluded.gitea_id, default_branch = excluded.default_branch, archived = excluded.archived`,
      )
      .run(r.full_name, r.id, r.default_branch ?? null, r.archived ? 1 : 0);
  }

  upsertRun(repo: string, run: ApiRun): void {
    const { workflow, branch } = parseRunPath(run);
    this.db
      .prepare(
        `INSERT INTO runs (repo, run_id, attempt, run_number, workflow, event, branch, head_sha, status, conclusion, created_at, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo, run_id, attempt) DO UPDATE SET
           run_number = excluded.run_number, workflow = excluded.workflow, event = excluded.event, branch = excluded.branch,
           head_sha = excluded.head_sha, status = excluded.status, conclusion = excluded.conclusion,
           created_at = excluded.created_at, started_at = excluded.started_at, completed_at = excluded.completed_at`,
      )
      .run(repo, run.id, run.run_attempt, run.run_number, workflow, run.event, branch, run.head_sha, run.status, run.conclusion ?? null, ts(run.created_at), ts(run.started_at), ts(run.completed_at));
  }

  upsertJob(repo: string, workflow: string, job: ApiJob): void {
    this.db
      .prepare(
        `INSERT INTO jobs (job_id, repo, run_id, attempt, workflow, name, head_sha, status, conclusion, runner_id, runner_name, created_at, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET
           workflow = excluded.workflow, name = excluded.name, head_sha = excluded.head_sha, status = excluded.status,
           conclusion = excluded.conclusion, runner_id = excluded.runner_id, runner_name = excluded.runner_name,
           created_at = excluded.created_at, started_at = excluded.started_at, completed_at = excluded.completed_at`,
      )
      .run(job.id, repo, job.run_id, job.run_attempt, workflow, job.name, job.head_sha, job.status, job.conclusion ?? null, job.runner_id || null, job.runner_name || null, ts(job.created_at), ts(job.started_at), ts(job.completed_at));
    const step = this.db.prepare(
      `INSERT INTO steps (job_id, number, name, status, conclusion, started_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id, number) DO UPDATE SET name = excluded.name, status = excluded.status, conclusion = excluded.conclusion,
         started_at = excluded.started_at, completed_at = excluded.completed_at`,
    );
    for (const s of job.steps ?? []) step.run(job.id, s.number, s.name, s.status, s.conclusion ?? null, ts(s.started_at), ts(s.completed_at));
    if (job.runner_id) this.upsertRunner({ id: job.runner_id, name: job.runner_name ?? `runner-${job.runner_id}` }, false);
  }

  /** Runner rows from the API carry status and labels; rows seen only through jobs keep what they have. */
  upsertRunner(r: ApiRunner, full = true): void {
    const labels = r.labels ? JSON.stringify(r.labels.map((l) => (typeof l === "string" ? l : l.name))) : null;
    this.db
      .prepare(
        full
          ? `INSERT INTO runners (runner_id, name, status, labels) VALUES (?, ?, ?, ?)
             ON CONFLICT(runner_id) DO UPDATE SET name = excluded.name, status = excluded.status, labels = excluded.labels`
          : `INSERT INTO runners (runner_id, name, status, labels) VALUES (?, ?, ?, ?)
             ON CONFLICT(runner_id) DO UPDATE SET name = excluded.name`,
      )
      .run(r.id, r.name, r.status ?? null, labels);
  }

  saveFailure(jobId: number, repo: string, signature: string, sample: string[]): void {
    this.db
      .prepare(
        `INSERT INTO failures (job_id, repo, signature, sample) VALUES (?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET signature = excluded.signature, sample = excluded.sample`,
      )
      .run(jobId, repo, signature, JSON.stringify(sample));
  }

  /** Failed jobs of a run attempt that have no stored failure signature yet. */
  failedJobsWithoutSignature(repo: string, runId: number, attempt: number): number[] {
    const rows = this.db
      .prepare(
        `SELECT j.job_id FROM jobs j LEFT JOIN failures f ON f.job_id = j.job_id
         WHERE j.repo = ? AND j.run_id = ? AND j.attempt = ? AND j.conclusion = 'failure' AND f.job_id IS NULL`,
      )
      .all(repo, runId, attempt) as Array<{ job_id: number }>;
    return rows.map((r) => r.job_id);
  }

  getRun(repo: string, runId: number, attempt: number): RunRow | undefined {
    return this.db.prepare("SELECT repo, run_id, attempt, status, conclusion FROM runs WHERE repo = ? AND run_id = ? AND attempt = ?").get(repo, runId, attempt) as RunRow | undefined;
  }

  /** Runs whose latest stored state is not completed: they must be fetched again. */
  unfinishedRuns(repo: string): Array<{ run_id: number; attempt: number }> {
    return this.db.prepare("SELECT run_id, attempt FROM runs WHERE repo = ? AND status != 'completed'").all(repo) as Array<{ run_id: number; attempt: number }>;
  }

  getSyncState(repo: string): { last_run_id: number; last_sync_at: string | null } {
    const row = this.db.prepare("SELECT last_run_id, last_sync_at FROM sync_state WHERE repo = ?").get(repo) as { last_run_id: number; last_sync_at: string | null } | undefined;
    return row ?? { last_run_id: 0, last_sync_at: null };
  }

  setSyncState(repo: string, lastRunId: number, at: string): void {
    this.db
      .prepare(
        `INSERT INTO sync_state (repo, last_run_id, last_sync_at) VALUES (?, ?, ?)
         ON CONFLICT(repo) DO UPDATE SET last_run_id = excluded.last_run_id, last_sync_at = excluded.last_sync_at`,
      )
      .run(repo, lastRunId, at);
  }
}
