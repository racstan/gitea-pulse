// All analyses together as one plain-data report; the terminal and (later) dashboard and MCP
// server format or serve this same object.
import type { Store } from "../store/store.js";
import type { Filter } from "./common.js";
import { failingSteps, topFailures, type FailingStep, type FailureGroup } from "./failures.js";
import { flakyJobs, type FlakyJob } from "./flaky.js";
import { DEFAULT_MIN_RUNS, passRates, redSpells, type BranchHealth, type PassRates } from "./passrate.js";
import { lostTime, queueWait, runnerLoad, type LostTimeReport, type QueueWait, type RunnerLoadReport } from "./queue.js";
import { slowJobs, slowSteps, type SlowJob, type SlowStep } from "./slowness.js";

export * from "./common.js";
export * from "./failures.js";
export * from "./flaky.js";
export * from "./history.js";
export * from "./passrate.js";
export * from "./queue.js";
export * from "./runs.js";
export * from "./signature.js";
export * from "./slowness.js";

export interface ReportData {
  filter: Filter;
  limit: number;
  minRuns: number;
  totals: { repos: number; runs: number; jobs: number; failedJobs: number };
  flaky: FlakyJob[];
  slowJobs: SlowJob[];
  slowSteps: SlowStep[];
  failures: FailureGroup[];
  failingSteps: FailingStep[];
  passRate: PassRates;
  /** Red spells on each repo's default branch, per workflow. */
  redSpells: BranchHealth[];
  lostTime: LostTimeReport;
  queue: QueueWait;
  runners: RunnerLoadReport;
}

export interface ReportOptions extends Filter {
  /** Rows per section. Default 10. */
  limit?: number | undefined;
  /** Fewest runs for a branch or workflow to get a pass rate row. Default 3. */
  minRuns?: number | undefined;
}

export function buildReport(store: Store, options: ReportOptions = {}): ReportData {
  const { limit = 10, minRuns = DEFAULT_MIN_RUNS, ...filter } = options;
  const f: Filter = { repo: filter.repo, since: filter.since, asOf: filter.asOf ?? new Date().toISOString() };
  const top = <T>(rows: T[]) => rows.slice(0, limit);
  const db = store.db;
  const count = (sql: string, params: string[]) => (db.prepare(sql).get(...params) as { n: number }).n;
  const where = (repoCol: string, timeCol: string) => {
    const parts: string[] = [];
    const params: string[] = [];
    if (f.repo) (parts.push(`${repoCol} = ?`), params.push(f.repo));
    if (f.since) (parts.push(`${timeCol} >= ?`), params.push(f.since));
    return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", params };
  };
  const runsW = where("repo", "created_at");
  const jobsW = where("repo", "COALESCE(started_at, created_at)");
  const failedW = where("repo", "COALESCE(started_at, created_at)");
  const passRate = passRates(db, f, { minRuns });
  return {
    filter: f,
    limit,
    minRuns,
    totals: {
      repos: f.repo ? 1 : count("SELECT count(*) AS n FROM repos", []),
      runs: count(`SELECT count(DISTINCT repo || ':' || run_id) AS n FROM runs${runsW.sql}`, runsW.params),
      jobs: count(`SELECT count(*) AS n FROM jobs${jobsW.sql}`, jobsW.params),
      failedJobs: count(`SELECT count(*) AS n FROM jobs${failedW.sql}${failedW.sql ? " AND" : " WHERE"} conclusion = 'failure'`, failedW.params),
    },
    flaky: top(flakyJobs(db, f)),
    slowJobs: top(slowJobs(db, f)),
    slowSteps: top(slowSteps(db, f)),
    failures: top(topFailures(db, f)),
    failingSteps: top(failingSteps(db, f)),
    passRate: { byRepo: top(passRate.byRepo), byBranch: top(passRate.byBranch), byWorkflow: top(passRate.byWorkflow) },
    redSpells: top(redSpells(db, f)),
    lostTime: (() => {
      const l = lostTime(db, f);
      return { overall: l.overall, byRepo: top(l.byRepo), byJob: top(l.byJob) };
    })(),
    queue: { overall: queueWait(db, f).overall, byRepo: top(queueWait(db, f).byRepo) },
    runners: (() => {
      const r = runnerLoad(db, f);
      return { perRunner: top(r.perRunner), daily: top(r.daily) };
    })(),
  };
}
