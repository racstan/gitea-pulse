// Top failure causes: failed jobs grouped by the signature of their log's error lines.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, type Filter } from "./common.js";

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
      `SELECT x.signature, x.sample, j.job_id, j.repo, j.name, COALESCE(j.started_at, j.created_at) AS at
       FROM failures x JOIN jobs j ON j.job_id = x.job_id WHERE 1 = 1${c.sql} ORDER BY at`,
    )
    .all(...c.params) as Array<{ signature: string; sample: string; job_id: number; repo: string; name: string; at: string | null }>;
  const groups = new Map<string, FailureGroup>();
  for (const r of rows) {
    const g =
      groups.get(r.signature) ??
      groups.set(r.signature, { signature: r.signature, count: 0, repos: [], jobs: [], firstSeen: null, lastSeen: null, sample: [], exampleJobId: r.job_id }).get(r.signature)!;
    g.count++;
    if (!g.repos.includes(r.repo)) g.repos.push(r.repo);
    if (!g.jobs.includes(r.name)) g.jobs.push(r.name);
    g.firstSeen ??= r.at;
    g.lastSeen = r.at ?? g.lastSeen;
    g.sample = JSON.parse(r.sample) as string[]; // rows are oldest first, so this ends as the latest
    g.exampleJobId = r.job_id;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
}
