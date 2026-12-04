// Top failure causes (failed jobs grouped by the signature of their log's error lines) and the steps that fail most.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, type Filter } from "./common.js";
import { signatureOf } from "./signature.js";

export interface FailureGroup {
  signature: string;
  count: number;
  repos: string[];
  jobs: string[];
  firstSeen: string | null;
  lastSeen: string | null;
  sample: string[];
  exampleJobId: number;
}

export function topFailures(db: DatabaseSync, f: Filter = {}): FailureGroup[] {
  const c = clause(f, "j.repo", "COALESCE(j.started_at, j.created_at)");
  const rows = db
    .prepare(
      `SELECT x.sample, j.job_id, j.repo, j.name, COALESCE(j.started_at, j.created_at) AS at
       FROM failures x JOIN jobs j ON j.job_id = x.job_id WHERE 1 = 1${c.sql} ORDER BY at`,
    )
    .all(...c.params) as Array<{ sample: string; job_id: number; repo: string; name: string; at: string | null }>;
  const groups = new Map<string, FailureGroup>();
  for (const r of rows) {
    const sample = JSON.parse(r.sample) as string[];
    // Recomputed from the stored sample so groups follow the current normalisation.
    const sig = signatureOf(sample);
    const g = groups.get(sig) ?? groups.set(sig, { signature: sig, count: 0, repos: [], jobs: [], firstSeen: null, lastSeen: null, sample: [], exampleJobId: r.job_id }).get(sig)!;
    g.count++;
    if (!g.repos.includes(r.repo)) g.repos.push(r.repo);
    if (!g.jobs.includes(r.name)) g.jobs.push(r.name);
    g.firstSeen ??= r.at;
    g.lastSeen = r.at ?? g.lastSeen;
    g.sample = sample; // rows are oldest first, so this ends as the latest
    g.exampleJobId = r.job_id;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
}

export interface FailingStep {
  repo: string;
  workflow: string;
  job: string;
  step: string;
  /** Times the step failed. */
  failures: number;
  /** Times it ran to success or failure. */
  runs: number;
  /** failures / runs, 0..1. */
  rate: number;
  lastFailedAt: string | null;
  /** The signature most of its failed jobs share, with its count and a readable line. Null without stored logs. */
  topSignature: { signature: string; count: number; line: string | null } | null;
}

/**
 * The steps that fail most: per repo, workflow, job and step, how often the step was the first to
 * fail in its job and out of how many runs (passed or failed first), with the failure signature its failed jobs share most. Most failures first.
 */
export function failingSteps(db: DatabaseSync, f: Filter = {}): FailingStep[] {
  const c = clause(f, "j.repo", "COALESCE(j.started_at, j.created_at)");
  const rows = db
    .prepare(
      `SELECT j.repo, COALESCE(j.workflow, '') AS workflow, j.name AS job, s.name AS step, s.conclusion,
              COALESCE(s.started_at, j.started_at, j.created_at) AS at, x.sample,
              s.number = (SELECT min(y.number) FROM steps y WHERE y.job_id = s.job_id AND y.conclusion = 'failure') AS first_failure
       FROM steps s JOIN jobs j ON j.job_id = s.job_id LEFT JOIN failures x ON x.job_id = j.job_id
       WHERE s.conclusion IN ('success', 'failure')${c.sql}`,
    )
    .all(...c.params) as Array<{ repo: string; workflow: string; job: string; step: string; conclusion: string; at: string | null; sample: string | null; first_failure: number | null }>;
  const groups = new Map<string, { row: FailingStep; sigs: Map<string, { count: number; line: string | null }> }>();
  for (const r of rows) {
    // Gitea marks the steps after a failed one as failed too; only the first failure is the cause.
    if (r.conclusion === "failure" && !r.first_failure) continue;
    const key = JSON.stringify([r.repo, r.workflow, r.job, r.step]);
    const g =
      groups.get(key) ??
      groups.set(key, { row: { repo: r.repo, workflow: r.workflow, job: r.job, step: r.step, failures: 0, runs: 0, rate: 0, lastFailedAt: null, topSignature: null }, sigs: new Map() }).get(key)!;
    g.row.runs++;
    if (r.conclusion !== "failure") continue;
    g.row.failures++;
    if (r.at && (!g.row.lastFailedAt || r.at > g.row.lastFailedAt)) g.row.lastFailedAt = r.at;
    if (r.sample) {
      const sample = JSON.parse(r.sample) as string[];
      const sig = signatureOf(sample);
      const s = g.sigs.get(sig) ?? g.sigs.set(sig, { count: 0, line: null }).get(sig)!;
      s.count++;
      s.line = sample[0] ?? s.line;
    }
  }
  const out: FailingStep[] = [];
  for (const { row, sigs } of groups.values()) {
    if (row.failures === 0) continue;
    row.rate = Math.round((row.failures / row.runs) * 1000) / 1000;
    const best = [...sigs.entries()].sort((a, b) => b[1].count - a[1].count)[0];
    row.topSignature = best ? { signature: best[0], count: best[1].count, line: best[1].line } : null;
    out.push(row);
  }
  return out.sort((a, b) => b.failures - a.failures || b.rate - a.rate || (b.lastFailedAt ?? "").localeCompare(a.lastFailedAt ?? ""));
}
