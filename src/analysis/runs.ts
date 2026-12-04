// One run, explained: its jobs, why the failed ones failed, and whether the same failure or
// flakiness shows up elsewhere. Plain data; the MCP server formats it.
import type { DatabaseSync } from "../store/sqlite.js";
import { secondsBetween } from "./common.js";
import { flakeHistory } from "./flaky.js";
import { signatureOf } from "./signature.js";

export interface RunJob {
  jobId: number;
  name: string;
  conclusion: string | null;
  seconds: number | null;
}

export interface FailureElsewhere {
  /** Other failed jobs (not this one) with the same signature. */
  count: number;
  repos: string[];
  jobs: string[];
  lastSeen: string | null;
  /** Up to 5 other runs, newest first. */
  runs: Array<{ repo: string; runNumber: number | null }>;
}

export interface FailedJob {
  job: string;
  failedSteps: string[];
  /** Null when no log sample was stored for this job. */
  signature: string | null;
  sample: string[];
  elsewhere: FailureElsewhere | null;
  /** The job later passed on the same commit. */
  passedLaterOnSameCommit: boolean;
  /** The job's overall flake record in this repo. */
  flake: { commits: number; flakes: number; rate: number };
}

export interface RunFailure {
  repo: string;
  runId: number;
  runNumber: number | null;
  attempt: number;
  /** Highest attempt stored for the run. */
  latestAttempt: number;
  workflow: string | null;
  branch: string | null;
  sha: string | null;
  conclusion: string | null;
  createdAt: string | null;
  seconds: number | null;
  jobs: RunJob[];
  failedJobs: FailedJob[];
}

interface RunRow {
  run_id: number;
  attempt: number;
  run_number: number | null;
  workflow: string | null;
  branch: string | null;
  head_sha: string | null;
  conclusion: string | null;
  created_at: string | null;
  completed_at: string | null;
}

interface JobRow {
  job_id: number;
  name: string;
  workflow: string | null;
  head_sha: string | null;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

/**
 * Why a run failed. `run` is looked up as the run number the Gitea UI shows (#N) first, then as
 * the run id. Uses the latest attempt unless `attempt` is given. Null when the run or attempt is unknown.
 */
export function runFailure(db: DatabaseSync, repo: string, run: number, attempt?: number): RunFailure | null {
  let runId = (db.prepare("SELECT run_id FROM runs WHERE repo = ? AND run_number = ? ORDER BY run_id DESC LIMIT 1").get(repo, run) as { run_id: number } | undefined)?.run_id;
  runId ??= (db.prepare("SELECT run_id FROM runs WHERE repo = ? AND run_id = ?").get(repo, run) as { run_id: number } | undefined)?.run_id;
  if (runId === undefined) return null;
  const latest = (db.prepare("SELECT max(attempt) AS a FROM runs WHERE repo = ? AND run_id = ?").get(repo, runId) as { a: number }).a;
  const row = db.prepare("SELECT * FROM runs WHERE repo = ? AND run_id = ? AND attempt = ?").get(repo, runId, attempt ?? latest) as RunRow | undefined;
  if (!row) return null;

  const jobRows = db
    .prepare("SELECT job_id, name, workflow, head_sha, conclusion, started_at, completed_at FROM jobs WHERE repo = ? AND run_id = ? AND attempt = ? ORDER BY job_id")
    .all(repo, runId, row.attempt) as unknown as JobRow[];
  const jobs = jobRows.map((j) => ({ jobId: j.job_id, name: j.name, conclusion: j.conclusion, seconds: secondsBetween(j.started_at, j.completed_at) }));

  // Every stored failure with its signature, recomputed so it follows the current normalisation.
  const all = (
    db
      .prepare(
        `SELECT x.job_id, x.sample, j.repo, j.name, j.run_id, COALESCE(j.started_at, j.created_at) AS at,
           (SELECT run_number FROM runs r WHERE r.repo = j.repo AND r.run_id = j.run_id LIMIT 1) AS run_number
         FROM failures x JOIN jobs j ON j.job_id = x.job_id ORDER BY at DESC, j.job_id DESC`,
      )
      .all() as unknown as Array<{ job_id: number; sample: string; repo: string; name: string; run_id: number; at: string | null; run_number: number | null }>
  ).map((r) => ({ ...r, sig: signatureOf(JSON.parse(r.sample) as string[]) }));

  const failedJobs: FailedJob[] = [];
  for (const j of jobRows.filter((x) => x.conclusion === "failure")) {
    const failedSteps = (db.prepare("SELECT name FROM steps WHERE job_id = ? AND conclusion = 'failure' ORDER BY number").all(j.job_id) as Array<{ name: string }>).map((s) => s.name);
    const mine = all.find((r) => r.job_id === j.job_id);
    let elsewhere: FailureElsewhere | null = null;
    if (mine) {
      const others = all.filter((r) => r.sig === mine.sig && r.job_id !== j.job_id);
      const seenRuns = new Set<string>();
      const runs: FailureElsewhere["runs"] = [];
      for (const o of others) {
        const key = `${o.repo}:${o.run_id}`;
        if ((o.repo === repo && o.run_id === runId) || seenRuns.has(key)) continue;
        seenRuns.add(key);
        if (runs.length < 5) runs.push({ repo: o.repo, runNumber: o.run_number });
      }
      elsewhere = {
        count: others.length,
        repos: [...new Set(others.map((o) => o.repo))],
        jobs: [...new Set(others.map((o) => o.name))],
        lastSeen: others[0]?.at ?? null,
        runs,
      };
    }
    const later =
      j.head_sha === null
        ? undefined
        : db
            .prepare(
              `SELECT 1 FROM jobs WHERE repo = ? AND head_sha = ? AND name = ? AND workflow IS ? AND conclusion = 'success'
                 AND (run_id > ? OR (run_id = ? AND attempt > ?)) LIMIT 1`,
            )
            .get(repo, j.head_sha, j.name, j.workflow, runId, runId, row.attempt);
    const h = flakeHistory(db, { repo, job: j.name, ...(j.workflow ? { workflow: j.workflow } : {}) });
    failedJobs.push({
      job: j.name,
      failedSteps,
      signature: mine?.sig ?? null,
      sample: mine ? (JSON.parse(mine.sample) as string[]).slice(0, 3) : [],
      elsewhere,
      passedLaterOnSameCommit: later !== undefined,
      flake: { commits: h.commits, flakes: h.flakes, rate: h.rate },
    });
  }
  return {
    repo,
    runId,
    runNumber: row.run_number,
    attempt: row.attempt,
    latestAttempt: latest,
    workflow: row.workflow,
    branch: row.branch,
    sha: row.head_sha,
    conclusion: row.conclusion,
    createdAt: row.created_at,
    seconds: secondsBetween(row.created_at, row.completed_at),
    jobs,
    failedJobs,
  };
}
