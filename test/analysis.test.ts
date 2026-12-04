import { describe, expect, it } from "vitest";
import { buildReport, failingSteps, flakeHistory, flakyJobs, lostTime, redSpells, runFailure, intervalUnion, signatureOf, parseSince, passRates, percentile, queueWait, runnerLoad, slowJobs, slowSteps, topFailures, weekStart, windowTrend } from "../src/analysis/index.js";
import { GiteaClient } from "../src/gitea/client.js";
import type { ApiJob, ApiRun } from "../src/gitea/types.js";
import { Store } from "../src/store/store.js";
import { syncRepo } from "../src/sync.js";
import { fakeGitea } from "./helpers/fake-gitea.js";

let nextId = 1;
function run(over: Partial<ApiRun> & { id: number }): ApiRun {
  return { run_number: over.id, run_attempt: 1, path: "ci.yml@refs/heads/main", event: "push", head_sha: `sha${over.id}`, status: "completed", conclusion: "success", created_at: "2026-03-02T10:00:00Z", ...over };
}
function job(r: ApiRun, over: Partial<ApiJob> = {}): ApiJob {
  return { id: nextId++, run_id: r.id, run_attempt: r.run_attempt, name: "build", head_sha: r.head_sha, status: "completed", conclusion: "success", runner_id: 1, runner_name: "r1", created_at: "2026-03-02T10:00:00Z", started_at: "2026-03-02T10:00:10Z", completed_at: "2026-03-02T10:01:10Z", ...over };
}
function put(store: Store, repo: string, r: ApiRun, jobs: ApiJob[]) {
  store.upsertRun(repo, r);
  for (const j of jobs) store.upsertJob(repo, "ci.yml", j);
}

describe("helpers", () => {
  it("percentile interpolates", () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentile([10], 95)).toBe(10);
    expect(percentile([], 50)).toBe(0);
  });
  it("weekStart is the Monday", () => {
    expect(weekStart("2026-03-04T12:00:00Z")).toBe("2026-03-02");
    expect(weekStart("2026-03-08T23:59:00Z")).toBe("2026-03-02");
  });
  it("parseSince reads durations and dates", () => {
    const now = new Date("2026-03-31T00:00:00Z");
    expect(parseSince("30d", now)).toBe("2026-03-01T00:00:00.000Z");
    expect(parseSince("2w", now)).toBe("2026-03-17T00:00:00.000Z");
    expect(parseSince("2026-01-02")).toBe("2026-01-02T00:00:00.000Z");
    expect(() => parseSince("soon")).toThrow(/--since/);
  });
});

describe("flaky jobs", () => {
  it("finds failure-then-success on one commit, across attempts and runs, and scores the rate", () => {
    const s = new Store();
    // Commit A: failed on attempt 1, passed on attempt 2 -> flaky.
    const a1 = run({ id: 1, head_sha: "A", conclusion: "failure" });
    const a2 = run({ id: 1, run_attempt: 2, head_sha: "A" });
    put(s, "o/r", a1, [job(a1, { conclusion: "failure", started_at: "2026-03-02T10:00:10Z" })]);
    put(s, "o/r", a2, [job(a2, { started_at: "2026-03-02T11:00:10Z" })]);
    // Commit B: failed in one run, passed in a later run (e.g. push then PR) -> flaky.
    const b1 = run({ id: 2, head_sha: "B", conclusion: "failure" });
    const b2 = run({ id: 3, head_sha: "B" });
    put(s, "o/r", b1, [job(b1, { conclusion: "failure" })]);
    put(s, "o/r", b2, [job(b2)]);
    // Commit C: passes. Commit D: fails and keeps failing (a real failure). Commit E: pass then fail (not a flake).
    const c = run({ id: 4, head_sha: "C" });
    const d1 = run({ id: 5, head_sha: "D", conclusion: "failure" });
    const d2 = run({ id: 5, run_attempt: 2, head_sha: "D", conclusion: "failure" });
    const e1 = run({ id: 6, head_sha: "E" });
    const e2 = run({ id: 6, run_attempt: 2, head_sha: "E", conclusion: "failure" });
    put(s, "o/r", c, [job(c)]);
    put(s, "o/r", d1, [job(d1, { conclusion: "failure" })]);
    put(s, "o/r", d2, [job(d2, { conclusion: "failure" })]);
    put(s, "o/r", e1, [job(e1)]);
    put(s, "o/r", e2, [job(e2, { conclusion: "failure" })]);
    // A different job name never flakes.
    put(s, "o/r", c, [job(c, { name: "lint" })]);

    const flaky = flakyJobs(s.db);
    expect(flaky).toHaveLength(1);
    expect(flaky[0]).toMatchObject({ repo: "o/r", workflow: "ci.yml", job: "build", commits: 5, flakes: 2, rate: 0.4 });
    expect(flaky[0]!.exampleSha).toBeTruthy();
  });

  it("applies the repo and since filters", () => {
    const s = new Store();
    const a1 = run({ id: 1, head_sha: "A", conclusion: "failure" });
    const a2 = run({ id: 1, run_attempt: 2, head_sha: "A" });
    put(s, "o/r", a1, [job(a1, { conclusion: "failure" })]);
    put(s, "o/r", a2, [job(a2)]);
    expect(flakyJobs(s.db, { repo: "o/other" })).toEqual([]);
    expect(flakyJobs(s.db, { since: "2027-01-01T00:00:00Z" })).toEqual([]);
    expect(flakyJobs(s.db, { repo: "o/r", since: "2026-01-01T00:00:00Z" })).toHaveLength(1);
  });
});

describe("slowness", () => {
  it("computes p50/p95 per job and step over successful runs, with a weekly trend", () => {
    const s = new Store();
    const durations = [60, 70, 80, 90, 100];
    durations.forEach((d, i) => {
      const r = run({ id: 10 + i, created_at: "2026-03-02T10:00:00Z" });
      const start = new Date(Date.UTC(2026, 2, 2 + i * 7, 10, 0, 0));
      const end = new Date(start.getTime() + d * 1000);
      put(s, "o/r", r, [job(r, { started_at: start.toISOString(), completed_at: end.toISOString(), steps: [{ name: "Test", number: 0, status: "completed", conclusion: "success", started_at: start.toISOString(), completed_at: end.toISOString() }] })]);
    });
    // Failed jobs are ignored.
    const bad = run({ id: 99, conclusion: "failure" });
    put(s, "o/r", bad, [job(bad, { conclusion: "failure", completed_at: "2026-03-02T10:00:11Z" })]);

    const [j] = slowJobs(s.db);
    expect(j).toMatchObject({ repo: "o/r", job: "build", n: 5, p50: 80, p95: 98 });
    expect(j!.trend.map((t) => t.p50)).toEqual([60, 70, 80, 90, 100]);
    // One run a week is far too few for a trend.
    expect(j!.trendPct).toBeNull();
    expect(j!.window).toBeNull();
    const [st] = slowSteps(s.db);
    expect(st).toMatchObject({ job: "build", step: "Test", n: 5, p50: 80 });
    expect(slowJobs(s.db, { since: "2026-03-20T00:00:00Z" })[0]!.n).toBe(2);
  });
});

describe("trend over two 14-day windows", () => {
  const asOf = "2026-03-29T00:00:00Z";
  const at = (daysAgo: number) => new Date(Date.parse(asOf) - daysAgo * 86_400_000).toISOString();
  const samples = (days: number[], seconds: number) => days.map((d) => ({ at: at(d), seconds }));

  it("compares the last 14 days' median with the 14 days before", () => {
    const w = windowTrend([...samples([1, 2, 3, 4, 5], 120), ...samples([15, 16, 17, 18, 19], 100)], asOf);
    expect(w).toEqual({ recentP50: 120, recentN: 5, priorP50: 100, priorN: 5, pct: 20 });
  });

  it("shows no trend with under 5 samples in either window, and ignores older or later samples", () => {
    expect(windowTrend([...samples([1, 2, 3, 4], 120), ...samples([15, 16, 17, 18, 19], 100)], asOf)).toBeNull();
    expect(windowTrend([...samples([1, 2, 3, 4, 5], 120), ...samples([15, 16, 17, 18, 30, 40], 100)], asOf)).toBeNull();
    expect(windowTrend([...samples([1, 2, 3, 4, 5, -1, -2], 120), ...samples([15, 16, 17, 18, 19], 100)], asOf)!.recentN).toBe(5);
  });

  it("feeds slowJobs, as of the filter's asOf", () => {
    const s = new Store();
    [...samples([1, 2, 3, 4, 5], 90), ...samples([15, 16, 17, 18, 19], 60)].forEach((x, i) => {
      const r = run({ id: 200 + i });
      const end = new Date(Date.parse(x.at) + x.seconds * 1000).toISOString();
      put(s, "o/r", r, [job(r, { started_at: x.at, completed_at: end })]);
    });
    const [j] = slowJobs(s.db, { asOf });
    expect(j!.trendPct).toBe(50);
    expect(j!.window).toMatchObject({ recentP50: 90, priorP50: 60 });
    expect(slowJobs(s.db, { asOf: "2027-01-01T00:00:00Z" })[0]!.trendPct).toBeNull();
  });
});

describe("failure signatures", () => {
  it("groups by signature with count, repos, last seen", () => {
    const s = new Store();
    const specs: Array<[string, string, number, string]> = [
      ["o/a", "sigX", 1, "2026-03-02T10:00:00Z"],
      ["o/b", "sigX", 2, "2026-03-05T10:00:00Z"],
      ["o/a", "sigY", 3, "2026-03-03T10:00:00Z"],
    ];
    specs.forEach(([repo, sig, i, at]) => {
      const r = run({ id: i, conclusion: "failure" });
      const j = job(r, { conclusion: "failure", started_at: at });
      put(s, repo, r, [j]);
      s.saveFailure(j.id, repo, sig, [`error ${sig}`]);
    });
    const groups = topFailures(s.db);
    // Signatures are recomputed from the stored sample on read.
    const X = signatureOf(["error sigX"]);
    const Y = signatureOf(["error sigY"]);
    expect(groups.map((g) => [g.signature, g.count])).toEqual([[X, 2], [Y, 1]]);
    expect(groups[0]).toMatchObject({ repos: ["o/a", "o/b"], lastSeen: "2026-03-05T10:00:00Z", sample: ["error sigX"] });
    expect(topFailures(s.db, { repo: "o/a" }).map((g) => g.signature)).toEqual([Y, X]) // tied on count, newest first;
    expect(topFailures(s.db, { since: "2026-03-04T00:00:00Z" })).toHaveLength(1);
  });
});

describe("pass rate", () => {
  it("counts each run once by its final attempt, per repo, branch and workflow", () => {
    const s = new Store();
    put(s, "o/r", run({ id: 1, conclusion: "failure" }), []);
    put(s, "o/r", run({ id: 1, run_attempt: 2 }), []); // retried and passed: counts as success
    put(s, "o/r", run({ id: 2, conclusion: "failure", path: "ci.yml@refs/heads/dev" }), []);
    put(s, "o/r", run({ id: 3, conclusion: "cancelled", path: "ci.yml@refs/heads/dev" }), []);
    put(s, "o/r", run({ id: 4, path: "nightly.yml@refs/heads/main" }), []);
    put(s, "o/q", run({ id: 5 }), []);
    const p = passRates(s.db, {}, { minRuns: 1 });
    expect(p.byRepo.find((r) => r.repo === "o/r")).toMatchObject({ total: 4, success: 2, failure: 1, cancelled: 1, passRate: 0.667 });
    expect(p.byBranch.find((r) => r.repo === "o/r" && r.branch === "dev")).toMatchObject({ total: 2, failure: 1, cancelled: 1, passRate: 0 });
    expect(p.byWorkflow.find((r) => r.workflow === "nightly.yml")).toMatchObject({ total: 1, passRate: 1 });
    expect(passRates(s.db, { repo: "o/q" }).byRepo).toHaveLength(1);
  });

  it("leaves out branches and workflows with fewer runs than the minimum, but keeps every repo", () => {
    const s = new Store();
    put(s, "o/r", run({ id: 1, conclusion: "failure", path: "ci.yml@refs/heads/one-off" }), []);
    for (const id of [2, 3, 4]) put(s, "o/r", run({ id }), []);
    put(s, "o/q", run({ id: 5 }), []);
    const p = passRates(s.db); // default minimum of 3 runs
    expect(p.byBranch.map((b) => b.branch)).toEqual(["main"]);
    expect(p.byWorkflow.map((w) => w.total)).toEqual([4]);
    expect(p.byRepo).toHaveLength(2);
    expect(passRates(s.db, { repo: "o/r" }, { minRuns: 1 }).byBranch.map((b) => b.branch)).toEqual(["one-off", "main"]);
  });
});

describe("queue wait and runner load", () => {
  it("measures started minus created per job", () => {
    const s = new Store();
    [5, 10, 15, 100].forEach((w, i) => {
      const r = run({ id: 20 + i });
      put(s, "o/r", r, [job(r, { created_at: "2026-03-02T10:00:00Z", started_at: new Date(Date.parse("2026-03-02T10:00:00Z") + w * 1000).toISOString() })]);
    });
    const q = queueWait(s.db);
    expect(q.overall).toMatchObject({ n: 4, p50: 12.5 });
    expect(q.overall.p95).toBe(87.3);
    expect(q.byRepo[0]).toMatchObject({ repo: "o/r", n: 4 });
  });

  it("sums jobs and busy time per runner and day", () => {
    const s = new Store();
    const r1 = run({ id: 30 });
    const r2 = run({ id: 31 });
    put(s, "o/r", r1, [
      job(r1, { runner_id: 1, runner_name: "alpha", started_at: "2026-03-02T10:00:00Z", completed_at: "2026-03-02T10:10:00Z" }),
      job(r1, { runner_id: 1, runner_name: "alpha", started_at: "2026-03-02T11:00:00Z", completed_at: "2026-03-02T11:05:00Z" }),
      job(r1, { runner_id: 2, runner_name: "beta", started_at: "2026-03-03T11:00:00Z", completed_at: "2026-03-03T11:01:00Z" }),
    ]);
    put(s, "o/r", r2, [job(r2, { runner_id: 1, runner_name: "alpha", started_at: "2026-03-03T09:00:00Z", completed_at: "2026-03-03T09:02:00Z" })]);
    const load = runnerLoad(s.db);
    expect(load.perRunner[0]).toMatchObject({ runner: "alpha", jobs: 3, busySeconds: 1020, jobSeconds: 1020, peakConcurrent: 1, activeDays: 2, busiestDay: "2026-03-02", busiestDaySeconds: 900 });
    expect(load.perRunner[1]).toMatchObject({ runner: "beta", jobs: 1, busySeconds: 60 });
    expect(load.daily[0]).toMatchObject({ day: "2026-03-03" });
    expect(load.daily.find((d) => d.day === "2026-03-02" && d.runner === "alpha")).toMatchObject({ jobs: 2, busySeconds: 900 });
  });
});

describe("runner busy time with jobs at the same time", () => {
  it("counts overlapping jobs once as busy time, keeps their sum as job time and the peak", () => {
    const s = new Store();
    const r = run({ id: 40 });
    const at = (hm: string) => `2026-03-02T${hm}:00Z`;
    put(s, "o/r", r, [
      job(r, { runner_name: "cap4", started_at: at("10:00"), completed_at: at("10:30") }),
      job(r, { runner_name: "cap4", started_at: at("10:10"), completed_at: at("10:40") }),
      job(r, { runner_name: "cap4", started_at: at("10:20"), completed_at: at("10:25") }),
      job(r, { runner_name: "cap4", started_at: at("12:00"), completed_at: at("12:10") }),
      // Starts late in the day: only the part before midnight counts for that day.
      job(r, { runner_name: "cap4", started_at: "2026-03-02T23:50:00Z", completed_at: "2026-03-03T00:20:00Z" }),
    ]);
    const day = runnerLoad(s.db).daily[0]!;
    expect(day).toMatchObject({ day: "2026-03-02", jobs: 5, busySeconds: (40 + 10 + 10) * 60, jobSeconds: (30 + 30 + 5 + 10 + 30) * 60, peakConcurrent: 3 });
  });

  it("intervalUnion merges touching and nested spans", () => {
    expect(intervalUnion([[0, 1000], [1000, 2000], [200, 300]])).toEqual({ seconds: 2, peak: 2 });
    expect(intervalUnion([])).toEqual({ seconds: 0, peak: 0 });
  });
});

describe("buildReport on the recorded fixtures", () => {
  it("returns every section as plain data and respects limit", async () => {
    const fake = fakeGitea();
    const store = new Store();
    const client = new GiteaClient({ baseUrl: "https://gitea.example", fetch: fake.fetch, minGapMs: 0, sleep: async () => {} });
    await syncRepo(client, store, "demo/app");
    const report = buildReport(store, { repo: "demo/app", limit: 3 });
    expect(JSON.parse(JSON.stringify(report))).toEqual(report); // plain data
    expect(report.totals.jobs).toBe(fake.fixtures.jobs.length);
    expect(report.totals.runs).toBe(new Set(fake.fixtures.runs.map((r) => r.id)).size);
    expect(report.flaky.length).toBeGreaterThan(0);
    expect(report.slowJobs.length).toBeLessThanOrEqual(3);
    expect(report.failures.length).toBeGreaterThan(0);
    expect(report.passRate.byRepo[0]!.repo).toBe("demo/app");
    expect(report.queue.overall.n).toBeGreaterThan(0);
    expect(report.runners.perRunner.length).toBeGreaterThan(0);
    // The fixtures' re-runs and failures, as recorded.
    expect(report.failingSteps.length).toBeGreaterThan(0);
    expect(report.failingSteps.every((x) => x.failures <= x.runs)).toBe(true);
    expect(report.lostTime.overall.supersededSeconds).toBeGreaterThan(0);
    expect(report.lostTime.overall.lostSeconds).toBe(report.lostTime.overall.failedSeconds + report.lostTime.overall.supersededSeconds);
    expect(report.redSpells).toEqual([]); // the slice holds no runs on the default branch
    expect(report.slowJobs.every((j) => j.trendPct === null)).toBe(true); // three days of data is no trend
  });
});

describe("steps that fail most", () => {
  it("counts only the first failed step of a job, with runs, rate and the top signature", () => {
    const s = new Store();
    const step = (name: string, number: number, conclusion: string) => ({ name, number, status: "completed", conclusion, started_at: "2026-03-02T10:00:10Z", completed_at: "2026-03-02T10:00:20Z" });
    for (let i = 1; i <= 4; i++) {
      const failed = i <= 3;
      const r = run({ id: 300 + i, conclusion: failed ? "failure" : "success" });
      const j = job(r, { conclusion: failed ? "failure" : "success", steps: [step("Install", 0, "success"), step("Test", 1, failed ? "failure" : "success"), step("Audit", 2, failed ? "failure" : "success")] });
      put(s, "o/r", r, [j]);
      if (failed) s.saveFailure(j.id, "o/r", "sig", i === 3 ? ["Error: timeout talking to db"] : ["1 test failed"]);
    }
    const steps = failingSteps(s.db);
    expect(steps).toHaveLength(1); // Audit was marked failed only because Test failed first
    expect(steps[0]).toMatchObject({ repo: "o/r", workflow: "ci.yml", job: "build", step: "Test", failures: 3, runs: 4, rate: 0.75 });
    expect(steps[0]!.topSignature).toMatchObject({ count: 2, line: "1 test failed" });
    expect(failingSteps(s.db, { repo: "o/other" })).toEqual([]);
  });
});

describe("red spells on the default branch", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 2, 2, h)).toISOString();
  function seq(s: Store, results: string[], branch = "main", start = 400) {
    results.forEach((c, i) => {
      const r = run({ id: start + i, conclusion: c, path: `ci.yml@refs/heads/${branch}`, created_at: at(i * 2), completed_at: at(i * 2 + 1) } as Partial<ApiRun> & { id: number });
      put(s, "o/r", r, []);
    });
  }

  it("measures each spell from the first failed run to the next passing run's end", () => {
    const s = new Store();
    // pass, fail, fail, cancelled, pass | pass, fail, pass | fail (still open)
    seq(s, ["success", "failure", "failure", "cancelled", "success", "success", "failure", "success", "failure"]);
    seq(s, ["failure", "failure"], "feature/x", 500); // other branches never count
    const [h] = redSpells(s.db, { asOf: at(20) });
    expect(h).toMatchObject({ repo: "o/r", workflow: "ci.yml", branch: "main", spells: 3 });
    // Spell 1: failed run created at 2h, passing run (created 8h) completed at 9h: 7h. Spell 2: 12h to 15h: 3h.
    expect(h!.longest).toMatchObject({ from: at(2), to: at(9), runs: 2, seconds: 7 * 3600, lastFailedAt: at(4) });
    expect(h!.medianSeconds).toBe(5 * 3600);
    expect(h!.longestSeconds).toBe(7 * 3600);
    expect(h!.open).toMatchObject({ from: at(16), to: null, runs: 1, seconds: 4 * 3600 });
    expect(h!.redSeconds).toBe((7 + 3 + 4) * 3600);
  });

  it("counts a re-run by its final attempt and lists nothing for a branch that never stayed red", () => {
    const s = new Store();
    const r1 = run({ id: 600, conclusion: "failure", created_at: at(0), completed_at: at(1) } as Partial<ApiRun> & { id: number });
    const r2 = run({ id: 600, run_attempt: 2, conclusion: "success", created_at: at(0), completed_at: at(3) } as Partial<ApiRun> & { id: number });
    put(s, "o/r", r1, []);
    put(s, "o/r", r2, []);
    expect(redSpells(s.db)).toEqual([]);
  });
});

describe("runner time lost", () => {
  it("adds failed jobs of the final attempt and every job of a superseded attempt, per repo and job", () => {
    const s = new Store();
    const span = (min: number) => ({ started_at: "2026-03-02T10:00:00Z", completed_at: new Date(Date.parse("2026-03-02T10:00:00Z") + min * 60_000).toISOString() });
    // Run 700: attempt 1 failed (build 10m failed, lint 2m passed), attempt 2 passed (build 10m, lint 2m).
    const a1 = run({ id: 700, head_sha: "A", conclusion: "failure" });
    const a2 = run({ id: 700, run_attempt: 2, head_sha: "A" });
    put(s, "o/r", a1, [job(a1, { conclusion: "failure", ...span(10) }), job(a1, { name: "lint", ...span(2) })]);
    put(s, "o/r", a2, [job(a2, span(10)), job(a2, { name: "lint", ...span(2) })]);
    // Run 701: one attempt, build failed after 5m.
    const b = run({ id: 701, head_sha: "B", conclusion: "failure" });
    put(s, "o/r", b, [job(b, { conclusion: "failure", ...span(5) })]);
    const l = lostTime(s.db);
    expect(l.overall).toEqual({ jobSeconds: 29 * 60, failedSeconds: 5 * 60, supersededSeconds: 12 * 60, lostSeconds: 17 * 60, share: 0.586 });
    expect(l.byRepo[0]).toMatchObject({ repo: "o/r", lostSeconds: 17 * 60 });
    expect(l.byJob.map((j) => [j.job, j.lostSeconds, j.flakes])).toEqual([
      ["build", 15 * 60, 1],
      ["lint", 2 * 60, 0],
    ]);
  });
});

describe("flake history", () => {
  it("counts commits and flakes for one job and lists the latest flakes with run numbers", () => {
    const s = new Store();
    for (let i = 1; i <= 7; i++) {
      const bad = run({ id: i * 10, run_number: i, head_sha: `c${i}`, conclusion: "failure", created_at: `2026-03-0${i}T10:00:00Z` });
      const good = run({ id: i * 10 + 1, run_number: i + 100, head_sha: `c${i}` });
      put(s, "o/r", bad, [job(bad, { conclusion: "failure", started_at: `2026-03-0${i}T10:00:10Z` })]);
      put(s, "o/r", good, [job(good)]);
    }
    const ok = run({ id: 500, run_number: 500, head_sha: "z" });
    put(s, "o/r", ok, [job(ok)]);
    const h = flakeHistory(s.db, { repo: "o/r", job: "build" });
    expect(h).toMatchObject({ commits: 8, flakes: 7, rate: 0.875, workflow: null });
    expect(h.recent).toHaveLength(5);
    expect(h.recent[0]).toMatchObject({ sha: "c7", failedRun: 7, passedRun: 107 });
    expect(flakeHistory(s.db, { repo: "o/r", job: "build", workflow: "other.yml" }).commits).toBe(0);
    expect(flakeHistory(s.db, { repo: "o/r", job: "nope" })).toMatchObject({ commits: 0, flakes: 0, rate: 0, recent: [] });
  });
});

describe("runFailure", () => {
  it("explains a failed run: steps, signature, sample, and where else it was seen", () => {
    const s = new Store();
    const specs: Array<[string, number, string]> = [["o/a", 1, "2026-03-02T10:00:00Z"], ["o/b", 2, "2026-03-03T10:00:00Z"], ["o/a", 3, "2026-03-04T10:00:00Z"]];
    for (const [repo, i, at] of specs) {
      const r = run({ id: 1000 + i, run_number: i, conclusion: "failure", head_sha: `s${i}` });
      const j = job(r, { conclusion: "failure", started_at: at, steps: [{ name: "Test", number: 1, status: "completed", conclusion: "failure", started_at: at, completed_at: at }] });
      put(s, repo, r, [j, job(r, { name: "lint" })]);
      s.saveFailure(j.id, repo, "x", ["Error: boom", "second line"]);
    }
    const f = runFailure(s.db, "o/a", 3)!;
    expect(f).toMatchObject({ repo: "o/a", runNumber: 3, runId: 1003, attempt: 1, conclusion: "failure", sha: "s3" });
    expect(f.jobs.map((j) => [j.name, j.conclusion])).toEqual([["build", "failure"], ["lint", "success"]]);
    const [b] = f.failedJobs;
    expect(b).toMatchObject({ job: "build", failedSteps: ["Test"], sample: ["Error: boom", "second line"], passedLaterOnSameCommit: false });
    expect(b!.signature).toBe(signatureOf(["Error: boom", "second line"]));
    expect(b!.elsewhere).toMatchObject({ count: 2, repos: ["o/b", "o/a"], jobs: ["build"], lastSeen: "2026-03-03T10:00:00Z" });
    expect(b!.elsewhere!.runs).toEqual([{ repo: "o/b", runNumber: 2 }, { repo: "o/a", runNumber: 1 }]);
    // The run id works when no run has that number, and unknown runs give null.
    expect(runFailure(s.db, "o/a", 1003)?.runNumber).toBe(3);
    expect(runFailure(s.db, "o/a", 999)).toBeNull();
    expect(runFailure(s.db, "o/a", 3, 2)).toBeNull();
  });

  it("uses the latest attempt by default and flags a job that passed later on the same commit", () => {
    const s = new Store();
    const a1 = run({ id: 7, run_number: 7, head_sha: "H", conclusion: "failure" });
    const a2 = run({ id: 7, run_number: 7, run_attempt: 2, head_sha: "H" });
    put(s, "o/r", a1, [job(a1, { conclusion: "failure" })]);
    put(s, "o/r", a2, [job(a2)]);
    expect(runFailure(s.db, "o/r", 7)).toMatchObject({ attempt: 2, latestAttempt: 2, conclusion: "success", failedJobs: [] });
    const first = runFailure(s.db, "o/r", 7, 1)!;
    expect(first.attempt).toBe(1);
    expect(first.failedJobs[0]).toMatchObject({ job: "build", passedLaterOnSameCommit: true, signature: null, elsewhere: null, flake: { commits: 1, flakes: 1, rate: 1 } });
  });
});
