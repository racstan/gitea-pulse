// Runs per repo and week: how many passed, failed or were cancelled, and how long they took.
// The dashboard draws its per-repo charts from this.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, percentile, round, secondsBetween, weekStart, type Filter } from "./common.js";

export interface HistoryWeek {
  /** Monday of the week, YYYY-MM-DD (UTC). */
  week: string;
  runs: number;
  success: number;
  failure: number;
  cancelled: number;
  /** success / (success + failure), 0..1; null when nothing passed or failed. */
  passRate: number | null;
  /** Median run duration (created to completed) of the week's completed runs, in seconds. */
  p50Seconds: number | null;
}

export interface RepoHistory {
  repo: string;
  weeks: HistoryWeek[];
}

export interface RepoSummary {
  repo: string;
  runs: number;
  jobs: number;
  failedJobs: number;
  /** Over completed runs, by final attempt. */
  passRate: number | null;
  lastRunAt: string | null;
  lastConclusion: string | null;
}

/** Weekly run counts per repo, oldest week first, counting each run once by its final attempt. */
export function runHistory(db: DatabaseSync, f: Filter = {}): RepoHistory[] {
  const c = clause(f, "r.repo", "r.created_at");
  const rows = db
    .prepare(
      `SELECT r.repo, r.conclusion, r.created_at, r.completed_at FROM runs r
       WHERE r.status = 'completed' AND r.created_at IS NOT NULL
         AND r.attempt = (SELECT max(attempt) FROM runs x WHERE x.repo = r.repo AND x.run_id = r.run_id)${c.sql}`,
    )
    .all(...c.params) as Array<{ repo: string; conclusion: string | null; created_at: string; completed_at: string | null }>;
  const repos = new Map<string, Map<string, { w: HistoryWeek; durations: number[] }>>();
  for (const r of rows) {
    const weeks = repos.get(r.repo) ?? repos.set(r.repo, new Map()).get(r.repo)!;
    const week = weekStart(r.created_at);
    const e = weeks.get(week) ?? weeks.set(week, { w: { week, runs: 0, success: 0, failure: 0, cancelled: 0, passRate: null, p50Seconds: null }, durations: [] }).get(week)!;
    e.w.runs++;
    if (r.conclusion === "success") e.w.success++;
    else if (r.conclusion === "failure") e.w.failure++;
    else if (r.conclusion === "cancelled") e.w.cancelled++;
    const d = secondsBetween(r.created_at, r.completed_at);
    if (d !== null) e.durations.push(d);
  }
  return [...repos.entries()]
    .map(([repo, weeks]) => ({
      repo,
      weeks: [...weeks.values()]
        .map(({ w, durations }) => ({
          ...w,
          passRate: w.success + w.failure > 0 ? round(w.success / (w.success + w.failure), 3) : null,
          p50Seconds: durations.length ? round(percentile(durations, 50)) : null,
        }))
        .sort((a, b) => a.week.localeCompare(b.week)),
    }))
    .sort((a, b) => a.repo.localeCompare(b.repo));
}

/** One line per stored repo: counts, pass rate and its latest run, busiest repo first. */
export function repoSummaries(db: DatabaseSync, f: Filter = {}): RepoSummary[] {
  const runs = clause(f, "r.repo", "r.created_at");
  const jobs = clause(f, "repo", "COALESCE(started_at, created_at)");
  const runRows = db
    .prepare(
      `SELECT r.repo, count(*) AS runs,
         sum(r.conclusion = 'success') AS success, sum(r.conclusion = 'failure') AS failure,
         max(r.created_at) AS last_at
       FROM runs r
       WHERE r.status = 'completed'
         AND r.attempt = (SELECT max(attempt) FROM runs x WHERE x.repo = r.repo AND x.run_id = r.run_id)${runs.sql}
       GROUP BY r.repo`,
    )
    .all(...runs.params) as Array<{ repo: string; runs: number; success: number; failure: number; last_at: string | null }>;
  const jobRows = db
    .prepare(`SELECT repo, count(*) AS jobs, sum(conclusion = 'failure') AS failed FROM jobs WHERE 1 = 1${jobs.sql} GROUP BY repo`)
    .all(...jobs.params) as Array<{ repo: string; jobs: number; failed: number }>;
  const repoNames = db.prepare(`SELECT full_name FROM repos${f.repo ? " WHERE full_name = ?" : ""}`).all(...(f.repo ? [f.repo] : [])) as Array<{ full_name: string }>;
  const last = db.prepare("SELECT conclusion FROM runs WHERE repo = ? AND created_at = ? ORDER BY attempt DESC LIMIT 1");
  const byRepo = new Map<string, RepoSummary>();
  const get = (repo: string) =>
    byRepo.get(repo) ?? byRepo.set(repo, { repo, runs: 0, jobs: 0, failedJobs: 0, passRate: null, lastRunAt: null, lastConclusion: null }).get(repo)!;
  for (const { full_name } of repoNames) get(full_name);
  for (const r of runRows) {
    const s = get(r.repo);
    s.runs = Number(r.runs);
    const ok = Number(r.success);
    const bad = Number(r.failure);
    s.passRate = ok + bad > 0 ? round(ok / (ok + bad), 3) : null;
    s.lastRunAt = r.last_at;
    s.lastConclusion = r.last_at ? ((last.get(r.repo, r.last_at) as { conclusion: string | null } | undefined)?.conclusion ?? null) : null;
  }
  for (const j of jobRows) {
    const s = get(j.repo);
    s.jobs = Number(j.jobs);
    s.failedJobs = Number(j.failed);
  }
  return [...byRepo.values()].sort((a, b) => b.runs - a.runs || a.repo.localeCompare(b.repo));
}
