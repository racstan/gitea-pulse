// How long jobs and steps take: median and 95th percentile of successful runs, a weekly median
// series, and a trend of the last 14 days against the 14 before (see windowTrend).
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, secondsBetween, summarize, weeklyTrend, windowTrend, type Filter, type Summary, type TrendPoint, type WindowTrend } from "./common.js";

export interface SlowJob extends Summary {
  repo: string;
  workflow: string;
  job: string;
  /** Weekly medians, for charts. */
  trend: TrendPoint[];
  /** Last 14 days' median against the 14 days before, in percent. Null with under 5 runs in either window. */
  trendPct: number | null;
  window: WindowTrend | null;
}

export interface SlowStep extends Summary {
  repo: string;
  job: string;
  step: string;
  trend: TrendPoint[];
  trendPct: number | null;
  window: WindowTrend | null;
}

interface Sample {
  key: string[];
  at: string;
  seconds: number;
}

function group(samples: Sample[], asOf: string | undefined): Array<{ key: string[]; summary: Summary; trend: TrendPoint[]; trendPct: number | null; window: WindowTrend | null }> {
  const groups = new Map<string, Sample[]>();
  for (const s of samples) {
    const k = JSON.stringify(s.key);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(s);
  }
  return [...groups.values()].map((g) => {
    const points = g.map((s) => ({ at: s.at, seconds: s.seconds }));
    const window = windowTrend(points, asOf ?? new Date());
    return { key: g[0]!.key, summary: summarize(g.map((s) => s.seconds)), trend: weeklyTrend(points), trendPct: window?.pct ?? null, window };
  });
}

/** Successful jobs only: a failed job often stops early and would make the job look faster. */
export function slowJobs(db: DatabaseSync, f: Filter = {}): SlowJob[] {
  const c = clause(f, "repo", "started_at");
  const rows = db
    .prepare(`SELECT repo, workflow, name, started_at, completed_at FROM jobs WHERE conclusion = 'success' AND started_at IS NOT NULL${c.sql}`)
    .all(...c.params) as Array<{ repo: string; workflow: string | null; name: string; started_at: string; completed_at: string | null }>;
  const samples: Sample[] = [];
  for (const r of rows) {
    const seconds = secondsBetween(r.started_at, r.completed_at);
    if (seconds !== null) samples.push({ key: [r.repo, r.workflow ?? "", r.name], at: r.started_at, seconds });
  }
  return group(samples, f.asOf)
    .map((g) => ({ repo: g.key[0]!, workflow: g.key[1]!, job: g.key[2]!, ...g.summary, trend: g.trend, trendPct: g.trendPct, window: g.window }))
    .sort((a, b) => b.p95 - a.p95);
}

export function slowSteps(db: DatabaseSync, f: Filter = {}): SlowStep[] {
  const c = clause(f, "j.repo", "j.started_at");
  const rows = db
    .prepare(
      `SELECT j.repo, j.name AS job, s.name AS step, s.started_at, s.completed_at
       FROM steps s JOIN jobs j ON j.job_id = s.job_id
       WHERE s.conclusion = 'success' AND s.started_at IS NOT NULL${c.sql}`,
    )
    .all(...c.params) as Array<{ repo: string; job: string; step: string; started_at: string; completed_at: string | null }>;
  const samples: Sample[] = [];
  for (const r of rows) {
    const seconds = secondsBetween(r.started_at, r.completed_at);
    if (seconds !== null) samples.push({ key: [r.repo, r.job, r.step], at: r.started_at, seconds });
  }
  return group(samples, f.asOf)
    .map((g) => ({ repo: g.key[0]!, job: g.key[1]!, step: g.key[2]!, ...g.summary, trend: g.trend, trendPct: g.trendPct, window: g.window }))
    .sort((a, b) => b.p95 - a.p95);
}
