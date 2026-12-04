import { describe, expect, it } from "vitest";
import { buildReport, flakyJobs, parseSince, passRates, percentile, queueWait, runnerLoad, slowJobs, slowSteps, topFailures, weekStart } from "../src/analysis/index.js";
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
    expect(j!.trendPct).toBe(66.7);
    const [st] = slowSteps(s.db);
    expect(st).toMatchObject({ job: "build", step: "Test", n: 5, p50: 80 });
    expect(slowJobs(s.db, { since: "2026-03-20T00:00:00Z" })[0]!.n).toBe(2);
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
    expect(groups.map((g) => [g.signature, g.count])).toEqual([["sigX", 2], ["sigY", 1]]);
    expect(groups[0]).toMatchObject({ repos: ["o/a", "o/b"], lastSeen: "2026-03-05T10:00:00Z", sample: ["error sigX"] });
    expect(topFailures(s.db, { repo: "o/a" }).map((g) => g.signature)).toEqual(["sigY", "sigX"]) // tied on count, newest first;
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
    const p = passRates(s.db);
    expect(p.byRepo.find((r) => r.repo === "o/r")).toMatchObject({ total: 4, success: 2, failure: 1, cancelled: 1, passRate: 0.667 });
    expect(p.byBranch.find((r) => r.repo === "o/r" && r.branch === "dev")).toMatchObject({ total: 2, failure: 1, cancelled: 1, passRate: 0 });
    expect(p.byWorkflow.find((r) => r.workflow === "nightly.yml")).toMatchObject({ total: 1, passRate: 1 });
    expect(passRates(s.db, { repo: "o/q" }).byRepo).toHaveLength(1);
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
    expect(load.perRunner[0]).toMatchObject({ runner: "alpha", jobs: 3, busySeconds: 1020, activeDays: 2, busiestDay: "2026-03-02", busiestDaySeconds: 900 });
    expect(load.perRunner[1]).toMatchObject({ runner: "beta", jobs: 1, busySeconds: 60 });
    expect(load.daily[0]).toMatchObject({ day: "2026-03-03" });
    expect(load.daily.find((d) => d.day === "2026-03-02" && d.runner === "alpha")).toMatchObject({ jobs: 2, busySeconds: 900 });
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
  });
});
