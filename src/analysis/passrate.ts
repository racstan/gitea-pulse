// Pass rate of runs per repo, branch and workflow. A run counts once, by its final attempt.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, round, type Filter } from "./common.js";

export interface PassRate {
  repo: string;
  branch?: string;
  workflow?: string;
  total: number;
  success: number;
  failure: number;
  cancelled: number;
  /** success / (success + failure), 0..1. Null when nothing succeeded or failed. Cancelled runs are left out. */
  passRate: number | null;
}

export interface PassRates {
  byRepo: PassRate[];
  byBranch: PassRate[];
  byWorkflow: PassRate[];
}

function rollup(db: DatabaseSync, f: Filter, dims: Array<"branch" | "workflow">): PassRate[] {
  const c = clause(f, "r.repo", "r.created_at");
  const cols = ["r.repo", ...dims.map((d) => `COALESCE(r.${d}, '')`)];
  const sql = `SELECT ${cols.map((x, i) => `${x} AS c${i}`).join(", ")},
      count(*) AS total,
      sum(r.conclusion = 'success') AS success,
      sum(r.conclusion = 'failure') AS failure,
      sum(r.conclusion = 'cancelled') AS cancelled
    FROM runs r
    WHERE r.status = 'completed'
      AND r.attempt = (SELECT max(attempt) FROM runs x WHERE x.repo = r.repo AND x.run_id = r.run_id)${c.sql}
    GROUP BY ${cols.join(", ")}`;
  const rows = db.prepare(sql).all(...c.params) as Array<Record<string, string | number>>;
  return rows
    .map((r) => {
      const success = Number(r.success);
      const failure = Number(r.failure);
      const out: PassRate = { repo: String(r.c0), total: Number(r.total), success, failure, cancelled: Number(r.cancelled), passRate: success + failure > 0 ? round(success / (success + failure), 3) : null };
      dims.forEach((d, i) => ((out as unknown as Record<string, unknown>)[d] = String(r[`c${i + 1}`])));
      return out;
    })
    .sort((a, b) => (a.passRate ?? 2) - (b.passRate ?? 2) || b.total - a.total);
}

export function passRates(db: DatabaseSync, f: Filter = {}): PassRates {
  return { byRepo: rollup(db, f, []), byBranch: rollup(db, f, ["branch"]), byWorkflow: rollup(db, f, ["workflow"]) };
}
