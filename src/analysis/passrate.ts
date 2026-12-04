// Pass rate of runs per repo, branch and workflow (a run counts once, by its final attempt), and
// how long the default branch stayed red.
import type { DatabaseSync } from "../store/sqlite.js";
import { clause, percentile, round, type Filter } from "./common.js";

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

export interface PassRateOptions {
  /**
   * Branches and workflows with fewer completed runs than this are left out, so a branch with one
   * failed run does not top the list. Repos are always listed. Default 3.
   */
  minRuns?: number | undefined;
}

export const DEFAULT_MIN_RUNS = 3;

export function passRates(db: DatabaseSync, f: Filter = {}, options: PassRateOptions = {}): PassRates {
  const min = options.minRuns ?? DEFAULT_MIN_RUNS;
  const enough = (p: PassRate) => p.total >= min;
  return { byRepo: rollup(db, f, []), byBranch: rollup(db, f, ["branch"]).filter(enough), byWorkflow: rollup(db, f, ["workflow"]).filter(enough) };
}

export interface RedSpell {
  /** Created time of the first failed run. */
  from: string;
  /** Completed time of the next passing run; null while still red. */
  to: string | null;
  seconds: number;
  /** Failed runs in the spell. */
  runs: number;
  /** Created time of the spell's last failed run; long ago on a workflow nobody runs any more. */
  lastFailedAt: string;
}

export interface BranchHealth {
  repo: string;
  workflow: string;
  branch: string;
  /** Red spells, the open one included. */
  spells: number;
  /** Median and longest of the spells that ended. */
  medianSeconds: number | null;
  longestSeconds: number | null;
  longest: RedSpell | null;
  /** Time spent red in all spells, the open one up to asOf included. */
  redSeconds: number;
  /** The spell still open (the last run failed), or null when the branch is green. */
  open: RedSpell | null;
}

/**
 * How long the default branch stayed broken, per repo and workflow. A red spell starts at the first
 * failed run (by its final attempt) after a passing one, and ends when the next run passes
 * (its completion time). Cancelled and unfinished runs are skipped. Most time red first.
 */
export function redSpells(db: DatabaseSync, f: Filter = {}): BranchHealth[] {
  const c = clause(f, "r.repo", "r.created_at");
  const rows = db
    .prepare(
      `SELECT r.repo, COALESCE(r.workflow, '') AS workflow, r.branch, r.conclusion, r.created_at, r.completed_at
       FROM runs r LEFT JOIN repos p ON p.full_name = r.repo
       WHERE r.status = 'completed' AND r.conclusion IN ('success', 'failure') AND r.created_at IS NOT NULL
         AND r.branch = COALESCE(p.default_branch, 'main')
         AND r.attempt = (SELECT max(attempt) FROM runs x WHERE x.repo = r.repo AND x.run_id = r.run_id)${c.sql}
       ORDER BY r.repo, workflow, r.created_at, r.run_id`,
    )
    .all(...c.params) as Array<{ repo: string; workflow: string; branch: string; conclusion: string; created_at: string; completed_at: string | null }>;
  const asOf = f.asOf ? Date.parse(f.asOf) : Date.now();
  const out: BranchHealth[] = [];
  let cur: { health: BranchHealth; closed: RedSpell[]; spell: RedSpell | null } | null = null;
  const finish = () => {
    if (!cur) return;
    const { health, closed, spell } = cur;
    if (spell) {
      spell.seconds = Math.max(0, Math.round((asOf - Date.parse(spell.from)) / 1000));
      health.open = spell;
    }
    health.spells = closed.length + (spell ? 1 : 0);
    if (health.spells === 0) return;
    const lengths = closed.map((s) => s.seconds);
    health.medianSeconds = closed.length ? round(percentile(lengths, 50), 0) : null;
    health.longest = closed.reduce<RedSpell | null>((m, s) => (!m || s.seconds > m.seconds ? s : m), null);
    health.longestSeconds = health.longest?.seconds ?? null;
    health.redSeconds = lengths.reduce((a, b) => a + b, 0) + (spell?.seconds ?? 0);
    out.push(health);
  };
  for (const r of rows) {
    if (!cur || cur.health.repo !== r.repo || cur.health.workflow !== r.workflow) {
      finish();
      cur = { health: { repo: r.repo, workflow: r.workflow, branch: r.branch, spells: 0, medianSeconds: null, longestSeconds: null, longest: null, redSeconds: 0, open: null }, closed: [], spell: null };
    }
    if (r.conclusion === "failure") {
      if (cur.spell) (cur.spell.runs++, (cur.spell.lastFailedAt = r.created_at));
      else cur.spell = { from: r.created_at, to: null, seconds: 0, runs: 1, lastFailedAt: r.created_at };
    } else if (cur.spell) {
      const end = r.completed_at ?? r.created_at;
      cur.spell.to = end;
      cur.spell.seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(cur.spell.from)) / 1000));
      cur.closed.push(cur.spell);
      cur.spell = null;
    }
  }
  finish();
  return out.sort((a, b) => (b.open ? 1 : 0) - (a.open ? 1 : 0) || b.redSeconds - a.redSeconds);
}
