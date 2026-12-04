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

interface Row {
  repo: string;
  workflow: string | null;
  name: string;
  head_sha: string;
  conclusion: string;
  at: string | null;
}

export function flakyJobs(db: DatabaseSync, f: Filter = {}): FlakyJob[] {
  const c = clause(f, "repo", "COALESCE(started_at, created_at)");
  const rows = db
    .prepare(
      `SELECT repo, workflow, name, head_sha, conclusion, COALESCE(started_at, created_at) AS at
       FROM jobs WHERE conclusion IN ('success', 'failure') AND head_sha IS NOT NULL${c.sql}
       ORDER BY run_id, attempt, job_id`,
    )
    .all(...c.params) as unknown as Row[];

  // commit -> ordered outcomes, then roll up per job identity.
  const perCommit = new Map<string, Row[]>();
  for (const r of rows) {
    const key = JSON.stringify([r.repo, r.workflow, r.name, r.head_sha]);
    (perCommit.get(key) ?? perCommit.set(key, []).get(key)!).push(r);
  }
  const perJob = new Map<string, FlakyJob>();
  for (const outcomes of perCommit.values()) {
    const first = outcomes[0]!;
    const id = JSON.stringify([first.repo, first.workflow, first.name]);
    const job = perJob.get(id) ?? perJob.set(id, { repo: first.repo, workflow: first.workflow ?? "", job: first.name, commits: 0, flakes: 0, rate: 0, lastFlakeAt: null, exampleSha: null }).get(id)!;
    job.commits++;
    const firstFailure = outcomes.findIndex((o) => o.conclusion === "failure");
    if (firstFailure !== -1 && outcomes.slice(firstFailure + 1).some((o) => o.conclusion === "success")) {
      job.flakes++;
      const at = outcomes[firstFailure]!.at;
      if (at && (!job.lastFlakeAt || at > job.lastFlakeAt)) {
        job.lastFlakeAt = at;
        job.exampleSha = first.head_sha;
      }
    }
  }
  return [...perJob.values()]
    .filter((j) => j.flakes > 0)
    .map((j) => ({ ...j, rate: round(j.flakes / j.commits, 3) }))
    .sort((a, b) => b.rate - a.rate || b.flakes - a.flakes || a.job.localeCompare(b.job));
}
