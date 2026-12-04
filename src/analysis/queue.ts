// Queue wait (job created -> started) and runner load (jobs and busy time per runner and day).
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, round, secondsBetween, summarize, type Filter, type Summary } from "./common.js";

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
  busySeconds: number;
  /** Days on which the runner ran at least one job. */
  activeDays: number;
  busiestDay: string | null;
  busiestDaySeconds: number;
}

export interface RunnerDay {
  day: string;
  runner: string;
  jobs: number;
  busySeconds: number;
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
  for (const r of rows) {
    const runner = r.runner_name ?? `runner-${r.runner_id}`;
    const day = r.started_at.slice(0, 10);
    const key = `${runner}|${day}`;
    const d = days.get(key) ?? days.set(key, { day, runner, jobs: 0, busySeconds: 0 }).get(key)!;
    d.jobs++;
    d.busySeconds += secondsBetween(r.started_at, r.completed_at) ?? 0;
  }
  const perRunner = new Map<string, RunnerLoad>();
  for (const d of days.values()) {
    const p = perRunner.get(d.runner) ?? perRunner.set(d.runner, { runner: d.runner, jobs: 0, busySeconds: 0, activeDays: 0, busiestDay: null, busiestDaySeconds: 0 }).get(d.runner)!;
    p.jobs += d.jobs;
    p.busySeconds += d.busySeconds;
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
