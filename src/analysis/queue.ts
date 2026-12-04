// Queue wait (job created -> started), runner load (jobs and busy time per runner and day) and
// runner time lost to failed jobs and re-runs.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, round, secondsBetween, summarize, type Filter, type Summary } from "./common.js";
import { flakyJobs } from "./flaky.js";

export interface QueueWait {
  overall: Summary;
  byRepo: Array<Summary & { repo: string }>;
}

export function queueWait(db: DatabaseSync, f: Filter = {}): QueueWait {
  const c = clause(f, "repo", "started_at");
  const rows = db.prepare(`SELECT repo, created_at, started_at FROM jobs WHERE started_at IS NOT NULL AND created_at IS NOT NULL${c.sql}`).all(...c.params) as Array<{
    repo: string;
    created_at: string;
    started_at: string;
  }>;
  const all: number[] = [];
  const perRepo = new Map<string, number[]>();
  for (const r of rows) {
    const s = secondsBetween(r.created_at, r.started_at);
    if (s === null) continue;
    all.push(s);
    (perRepo.get(r.repo) ?? perRepo.set(r.repo, []).get(r.repo)!).push(s);
  }
  const byRepo = [...perRepo.entries()].map(([repo, v]) => ({ repo, ...summarize(v) })).sort((a, b) => b.p95 - a.p95);
  return { overall: summarize(all), byRepo };
}

export interface RunnerLoad {
  runner: string;
  jobs: number;
  /** Wall-clock time with at least one job running (jobs running at the same time count once). */
  busySeconds: number;
  /** Sum of all job durations; above busySeconds when the runner ran jobs at the same time. */
  jobSeconds: number;
  /** Most jobs seen running at the same moment. */
  peakConcurrent: number;
  /** Days on which the runner ran at least one job. */
  activeDays: number;
  busiestDay: string | null;
  busiestDaySeconds: number;
}

export interface RunnerDay {
  day: string;
  runner: string;
  jobs: number;
  /** Wall-clock time with at least one job running; at most a day. */
  busySeconds: number;
  /** Sum of all job durations. */
  jobSeconds: number;
  peakConcurrent: number;
}

/** Length of the union of [start, end) intervals in seconds, and the most that overlap at once. */
export function intervalUnion(intervals: Array<[number, number]>): { seconds: number; peak: number } {
  const edges: Array<[number, number]> = [];
  for (const [a, b] of intervals) if (b > a) edges.push([a, 1], [b, -1]);
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]); // ends before starts at the same instant
  let open = 0;
  let peak = 0;
  let from = 0;
  let total = 0;
  for (const [t, d] of edges) {
    if (open === 0 && d === 1) from = t;
    open += d;
    peak = Math.max(peak, open);
    if (open === 0) total += t - from;
  }
  return { seconds: total / 1000, peak };
}

export interface RunnerLoadReport {
  perRunner: RunnerLoad[];
  /** Newest day first. */
  daily: RunnerDay[];
}

export function runnerLoad(db: DatabaseSync, f: Filter = {}): RunnerLoadReport {
  const c = clause(f, "repo", "started_at");
  const rows = db
    .prepare(`SELECT runner_id, runner_name, started_at, completed_at FROM jobs WHERE runner_id IS NOT NULL AND started_at IS NOT NULL${c.sql}`)
    .all(...c.params) as Array<{ runner_id: number; runner_name: string | null; started_at: string; completed_at: string | null }>;
  const days = new Map<string, RunnerDay>();
  const spans = new Map<string, Array<[number, number]>>();
  for (const r of rows) {
    const runner = r.runner_name ?? `runner-${r.runner_id}`;
    const day = r.started_at.slice(0, 10);
    const key = `${runner}|${day}`;
    const d = days.get(key) ?? days.set(key, { day, runner, jobs: 0, busySeconds: 0, jobSeconds: 0, peakConcurrent: 0 }).get(key)!;
    d.jobs++;
    const secs = secondsBetween(r.started_at, r.completed_at);
    if (secs === null) continue;
    d.jobSeconds += secs;
    // A job is counted on the day it started; its time is clipped to the end of that day.
    const start = Date.parse(r.started_at);
    const dayEnd = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
    (spans.get(key) ?? spans.set(key, []).get(key)!).push([start, Math.min(start + secs * 1000, dayEnd)]);
  }
  for (const [key, d] of days) {
    const u = intervalUnion(spans.get(key) ?? []);
    d.busySeconds = round(u.seconds, 0);
    d.jobSeconds = round(d.jobSeconds, 0);
    d.peakConcurrent = u.peak;
  }
  const perRunner = new Map<string, RunnerLoad>();
  for (const d of days.values()) {
    const p =
      perRunner.get(d.runner) ??
      perRunner.set(d.runner, { runner: d.runner, jobs: 0, busySeconds: 0, jobSeconds: 0, peakConcurrent: 0, activeDays: 0, busiestDay: null, busiestDaySeconds: 0 }).get(d.runner)!;
    p.jobs += d.jobs;
    p.busySeconds += d.busySeconds;
    p.jobSeconds += d.jobSeconds;
    p.peakConcurrent = Math.max(p.peakConcurrent, d.peakConcurrent);
    p.activeDays++;
    if (d.busySeconds > p.busiestDaySeconds) {
      p.busiestDaySeconds = d.busySeconds;
      p.busiestDay = d.day;
    }
  }
  return {
    perRunner: [...perRunner.values()].map((p) => ({ ...p, busySeconds: round(p.busySeconds, 0) })).sort((a, b) => b.busySeconds - a.busySeconds),
    daily: [...days.values()].sort((a, b) => b.day.localeCompare(a.day) || a.runner.localeCompare(b.runner)),
  };
}

export interface LostTime {
  /** All job time in range. */
  jobSeconds: number;
  /** Failed jobs of each run's final attempt. */
  failedSeconds: number;
  /** Every job of an attempt that a later attempt of the same run replaced (a re-run). */
  supersededSeconds: number;
  /** failedSeconds + supersededSeconds. */
  lostSeconds: number;
  /** lostSeconds / jobSeconds, 0..1; null with no job time. */
  share: number | null;
}

export interface LostTimeReport {
  overall: LostTime;
  /** Most time lost first. */
  byRepo: Array<LostTime & { repo: string }>;
  /** Jobs that lost time, most first; flakes is how often the job failed, then passed on one commit. */
  byJob: Array<LostTime & { repo: string; workflow: string; job: string; flakes: number }>;
}

/**
 * Runner time lost to failures and re-runs. A job counts as lost when it failed in the final attempt
 * of its run, or when it belongs to an earlier attempt (its work was done again). The two never
 * overlap, so they add up.
 */
export function lostTime(db: DatabaseSync, f: Filter = {}): LostTimeReport {
  const flakes = new Map(flakyJobs(db, f).map((j) => [JSON.stringify([j.repo, j.workflow, j.job]), j.flakes]));
  const c = clause(f, "j.repo", "j.started_at");
  const rows = db
    .prepare(
      `SELECT j.repo, COALESCE(j.workflow, '') AS workflow, j.name, j.conclusion, j.started_at, j.completed_at,
              j.attempt < (SELECT max(attempt) FROM runs x WHERE x.repo = j.repo AND x.run_id = j.run_id) AS superseded
       FROM jobs j WHERE j.started_at IS NOT NULL${c.sql}`,
    )
    .all(...c.params) as Array<{ repo: string; workflow: string; name: string; conclusion: string | null; started_at: string; completed_at: string | null; superseded: number | null }>;
  const blank = (): LostTime => ({ jobSeconds: 0, failedSeconds: 0, supersededSeconds: 0, lostSeconds: 0, share: null });
  const overall = blank();
  const repos = new Map<string, LostTime & { repo: string }>();
  const jobs = new Map<string, LostTime & { repo: string; workflow: string; job: string; flakes: number }>();
  for (const r of rows) {
    const secs = secondsBetween(r.started_at, r.completed_at);
    if (secs === null) continue;
    const repo = repos.get(r.repo) ?? repos.set(r.repo, { repo: r.repo, ...blank() }).get(r.repo)!;
    const key = JSON.stringify([r.repo, r.workflow, r.name]);
    const job = jobs.get(key) ?? jobs.set(key, { repo: r.repo, workflow: r.workflow, job: r.name, flakes: flakes.get(key) ?? 0, ...blank() }).get(key)!;
    for (const t of [overall, repo, job]) {
      t.jobSeconds += secs;
      if (r.superseded) t.supersededSeconds += secs;
      else if (r.conclusion === "failure") t.failedSeconds += secs;
    }
  }
  const done = <T extends LostTime>(t: T): T => {
    t.jobSeconds = round(t.jobSeconds, 0);
    t.failedSeconds = round(t.failedSeconds, 0);
    t.supersededSeconds = round(t.supersededSeconds, 0);
    t.lostSeconds = t.failedSeconds + t.supersededSeconds;
    t.share = t.jobSeconds > 0 ? round(t.lostSeconds / t.jobSeconds, 3) : null;
    return t;
  };
  const byLost = (a: LostTime, b: LostTime) => b.lostSeconds - a.lostSeconds;
  return {
    overall: done(overall),
    byRepo: [...repos.values()].map(done).sort(byLost),
    byJob: [...jobs.values()].map(done).filter((j) => j.lostSeconds > 0).sort(byLost),
  };
}
