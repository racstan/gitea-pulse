// Shared bits for the analyses: filters, percentiles, durations. Analyses are pure functions over
// the store's database that return plain data; nothing here formats text.
import type { SQLInputValue } from "node:sqlite";

export interface Filter {
  /** Only this "owner/name" repository. */
  repo?: string | undefined;
  /** Only things that started on or after this ISO timestamp. */
  since?: string | undefined;
}

export interface Summary {
  n: number;
  p50: number;
  p95: number;
}

export interface Clause {
  sql: string;
  params: SQLInputValue[];
}

/** " AND repo = ? AND started_at >= ?" for the columns given (empty when no filter applies). */
export function clause(f: Filter, repoCol: string, timeCol: string): Clause {
  let sql = "";
  const params: SQLInputValue[] = [];
  if (f.repo) {
    sql += ` AND ${repoCol} = ?`;
    params.push(f.repo);
  }
  if (f.since) {
    sql += ` AND ${timeCol} >= ?`;
    params.push(f.since);
  }
  return { sql, params };
}

/** Linear-interpolated percentile (p in 0..100) of an unsorted list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = ((s.length - 1) * p) / 100;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo]! + (s[hi]! - s[lo]!) * (idx - lo);
}

export function summarize(values: number[]): Summary {
  return { n: values.length, p50: round(percentile(values, 50)), p95: round(percentile(values, 95)) };
}

export const round = (x: number, digits = 1): number => Math.round(x * 10 ** digits) / 10 ** digits;

/** Seconds from a to b, or null when either is missing or the result is negative. */
export function secondsBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const d = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(d) && d >= 0 ? d : null;
}

/** The Monday (UTC) of the week an ISO timestamp falls in, as YYYY-MM-DD. */
export function weekStart(iso: string): string {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export interface TrendPoint {
  week: string;
  p50: number;
  n: number;
}

/** Weekly median series from (timestamp, seconds) samples, oldest first. */
export function weeklyTrend(samples: Array<{ at: string; seconds: number }>): TrendPoint[] {
  const weeks = new Map<string, number[]>();
  for (const s of samples) {
    const w = weekStart(s.at);
    (weeks.get(w) ?? weeks.set(w, []).get(w)!).push(s.seconds);
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week, v]) => ({ week, p50: round(percentile(v, 50)), n: v.length }));
}

/** Change of the last week's median against the first's, in percent; null with under two weeks. */
export function trendPercent(trend: TrendPoint[]): number | null {
  if (trend.length < 2) return null;
  const first = trend[0]!.p50;
  const last = trend[trend.length - 1]!.p50;
  return first > 0 ? round(((last - first) / first) * 100) : null;
}

export function parseSince(text: string, now: Date = new Date()): string {
  const m = text.trim().match(/^(\d+)\s*([hdwm])$/i);
  if (m) {
    const unit = { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000, m: 30 * 86_400_000 }[m[2]!.toLowerCase() as "h" | "d" | "w" | "m"];
    return new Date(now.getTime() - Number(m[1]) * unit).toISOString();
  }
  const t = Date.parse(text);
  if (Number.isNaN(t)) throw new Error(`Cannot read --since "${text}". Use 30d, 12h, 2w, 3m or a date like 2026-01-31.`);
  return new Date(t).toISOString();
}
