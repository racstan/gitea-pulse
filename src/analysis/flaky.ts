// Flaky jobs: the same commit, workflow and job name failed and later passed.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, round, type Filter } from "./common.js";

export interface FlakyJob {
  repo: string;
  workflow: string;
  job: string;
  /** Distinct commits this job ran on. */
  commits: number;
  /** Commits where it failed first and passed later. */
  flakes: number;
  /** flakes / commits, 0..1. */
  rate: number;
  lastFlakeAt: string | null;
  exampleSha: string | null;
}

export interface Flake {
  sha: string;
  /** When the first failure on this commit started. */
  failedAt: string | null;
  /** Run number (as the Gitea UI shows it) of the failing run; null when unknown. */
  failedRun: number | null;
  /** Run number of the first later run that passed on the same commit. */
  passedRun: number | null;
}

export interface FlakeHistory {
  repo: string;
  job: string;
  /** Null when the job name was looked up across every workflow. */
  workflow: string | null;
  commits: number;
  flakes: number;
  rate: number;
  /** Newest first, at most 5. */
  recent: Flake[];
}

interface Row {
  repo: string;
  workflow: string | null;
  name: string;
  head_sha: string;
  conclusion: string;
  at: string | null;
  run_id: number;
}

interface JobScan {
  job: FlakyJob;
  flakes: Array<{ sha: string; failedAt: string | null; failedRunId: number; passedRunId: number }>;
}

/** Group outcomes per commit and roll them up per job identity; jobs without flakes are kept. */
function scan(db: DatabaseSync, f: Filter): JobScan[] {
  const c = clause(f, "repo", "COALESCE(started_at, created_at)");
  const rows = db
    .prepare(
      `SELECT repo, workflow, name, head_sha, conclusion, COALESCE(started_at, created_at) AS at, run_id
       FROM jobs WHERE conclusion IN ('success', 'failure') AND head_sha IS NOT NULL${c.sql}
       ORDER BY run_id, attempt, job_id`,
    )
    .all(...c.params) as unknown as Row[];

  const perCommit = new Map<string, Row[]>();
  for (const r of rows) {
    const key = JSON.stringify([r.repo, r.workflow, r.name, r.head_sha]);
    (perCommit.get(key) ?? perCommit.set(key, []).get(key)!).push(r);
  }
  const perJob = new Map<string, JobScan>();
  for (const outcomes of perCommit.values()) {
    const first = outcomes[0]!;
    const id = JSON.stringify([first.repo, first.workflow, first.name]);
    const scanned =
      perJob.get(id) ??
      perJob.set(id, { job: { repo: first.repo, workflow: first.workflow ?? "", job: first.name, commits: 0, flakes: 0, rate: 0, lastFlakeAt: null, exampleSha: null }, flakes: [] }).get(id)!;
    const job = scanned.job;
    job.commits++;
    const firstFailure = outcomes.findIndex((o) => o.conclusion === "failure");
    const pass = firstFailure === -1 ? undefined : outcomes.slice(firstFailure + 1).find((o) => o.conclusion === "success");
    if (pass) {
      job.flakes++;
      const failed = outcomes[firstFailure]!;
      scanned.flakes.push({ sha: first.head_sha, failedAt: failed.at, failedRunId: failed.run_id, passedRunId: pass.run_id });
      if (failed.at && (!job.lastFlakeAt || failed.at > job.lastFlakeAt)) {
        job.lastFlakeAt = failed.at;
        job.exampleSha = first.head_sha;
      }
    }
  }
  return [...perJob.values()];
}

export function flakyJobs(db: DatabaseSync, f: Filter = {}): FlakyJob[] {
  return scan(db, f)
    .map((s) => s.job)
    .filter((j) => j.flakes > 0)
    .map((j) => ({ ...j, rate: round(j.flakes / j.commits, 3) }))
    .sort((a, b) => b.rate - a.rate || b.flakes - a.flakes || a.job.localeCompare(b.job));
}

/** Distinct job names a repo has run, alphabetical. */
export function jobNames(db: DatabaseSync, repo: string): string[] {
  const rows = db.prepare("SELECT DISTINCT name FROM jobs WHERE repo = ? ORDER BY name").all(repo) as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

/**
 * How flaky one job is: commits it ran on, how many were flakes, and the last 5. Without
 * `workflow`, same-named jobs in every workflow of the repo count together. `commits` is 0 when
 * the job never succeeded or failed in that repo.
 */
export function flakeHistory(db: DatabaseSync, q: { repo: string; job: string; workflow?: string | undefined }): FlakeHistory {
  const scans = scan(db, { repo: q.repo }).filter((s) => s.job.job === q.job && (q.workflow === undefined || s.job.workflow === q.workflow));
  const commits = scans.reduce((n, s) => n + s.job.commits, 0);
  const flakes = scans.reduce((n, s) => n + s.job.flakes, 0);
  const numbers = new Map(
    (db.prepare("SELECT DISTINCT run_id, run_number FROM runs WHERE repo = ?").all(q.repo) as Array<{ run_id: number; run_number: number | null }>).map((r) => [r.run_id, r.run_number]),
  );
  const recent = scans
    .flatMap((s) => s.flakes)
    .sort((a, b) => (b.failedAt ?? "").localeCompare(a.failedAt ?? ""))
    .slice(0, 5)
    .map((x) => ({ sha: x.sha, failedAt: x.failedAt, failedRun: numbers.get(x.failedRunId) ?? null, passedRun: numbers.get(x.passedRunId) ?? null }));
  return { repo: q.repo, job: q.job, workflow: q.workflow ?? null, commits, flakes, rate: commits > 0 ? round(flakes / commits, 3) : 0, recent };
}
