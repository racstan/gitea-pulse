import { describe, expect, it } from "vitest";
import { GiteaClient } from "../src/gitea/client.js";
import { Store } from "../src/store/store.js";
import { syncAll, syncRepo } from "../src/sync.js";
import { fakeGitea, loadFixtures } from "./helpers/fake-gitea.js";

const n = (s: Store, sql: string) => (s.db.prepare(sql).get() as { n: number }).n;

function setup(fixtures = loadFixtures(), pageSize = 50) {
  const fake = fakeGitea(fixtures);
  const client = new GiteaClient({ baseUrl: "https://gitea.example", fetch: fake.fetch, minGapMs: 0, backoffMs: 0, pageSize, sleep: async () => {} });
  return { fake, client, store: new Store() };
}

describe("sync", () => {
  it("stores every run attempt, job, step and one signature per failed job", async () => {
    const { fake, client, store } = setup();
    const result = await syncRepo(client, store, "demo/app");
    const fx = fake.fixtures;
    expect(n(store, "SELECT count(*) n FROM runs")).toBe(fx.runs.length);
    expect(n(store, "SELECT count(*) n FROM jobs")).toBe(fx.jobs.length);
    expect(n(store, "SELECT count(*) n FROM steps")).toBe(fx.jobs.reduce((a, j) => a + (j.steps?.length ?? 0), 0));
    // Logs exist only for some failed jobs in the fixtures; the rest 404 and are skipped.
    expect(n(store, "SELECT count(*) n FROM failures")).toBe(Object.keys(fx.logs).length);
    expect(result.logs).toBe(Object.keys(fx.logs).length);
    expect(store.getSyncState("demo/app").last_run_id).toBe(Math.max(...fx.runs.map((r) => r.id)));
    // Logs are fetched for failed jobs only.
    const failedIds = new Set(fx.jobs.filter((j) => j.conclusion === "failure").map((j) => String(j.id)));
    for (const c of fake.calls.filter((c) => c.includes("/logs"))) expect(failedIds.has(c.match(/jobs\/(\d+)\/logs/)![1]!)).toBe(true);
  });

  it("fetches earlier attempts of re-run runs", async () => {
    const { fake, client, store } = setup();
    await syncRepo(client, store, "demo/app");
    const multi = fake.fixtures.runs.filter((r) => r.run_attempt > 1);
    expect(multi.length).toBeGreaterThan(0);
    expect(fake.calls.some((c) => /\/runs\/\d+\/attempts\/1\?/.test(c) || /\/runs\/\d+\/attempts\/1$/.test(c))).toBe(true);
    const row = store.db.prepare("SELECT count(*) n FROM runs WHERE run_id = ?").get(multi[0]!.id) as { n: number };
    expect(row.n).toBe(multi[0]!.run_attempt);
  });

  it("a second sync makes no run, job or log fetches past the mark", async () => {
    const { fake, client, store } = setup();
    await syncRepo(client, store, "demo/app");
    const before = fake.calls.length;
    const again = await syncRepo(client, store, "demo/app");
    const added = fake.calls.slice(before);
    expect(added.filter((c) => /attempts|\/jobs|\/logs/.test(c))).toEqual([]);
    expect(added).toHaveLength(1); // just the first page of runs
    expect(again).toMatchObject({ newRuns: 0, refreshedRuns: 0, attempts: 0, logs: 0 });
  });

  it("stops paging at the mark and fetches only runs newer than it", async () => {
    const fixtures = loadFixtures();
    const ids = [...new Set(fixtures.runs.map((r) => r.id))].sort((a, b) => b - a);
    const newest = ids.slice(0, 3);
    // First sync sees only the older runs.
    const older = { ...fixtures, runs: fixtures.runs.filter((r) => !newest.includes(r.id)), jobs: fixtures.jobs.filter((j) => !newest.includes(j.run_id)) };
    const first = setup(older, 5);
    await syncRepo(first.client, first.store, "demo/app");
    // Second sync against the full data, same store.
    const second = fakeGitea(fixtures);
    const client2 = new GiteaClient({ baseUrl: "https://gitea.example", fetch: second.fetch, minGapMs: 0, pageSize: 5, sleep: async () => {} });
    const res = await syncRepo(client2, first.store, "demo/app");
    expect(res.newRuns).toBe(newest.length);
    expect(second.calls.filter((c) => c.includes("/actions/runs?"))).toHaveLength(2); // page 1 had new runs, page 2 all known
    const attemptCalls = second.calls.filter((c) => /\/runs\/\d+\/attempts\//.test(c));
    expect(attemptCalls.length).toBeGreaterThan(0);
    for (const c of attemptCalls) expect(newest).toContain(Number(c.match(/runs\/(\d+)\//)![1]));
    expect(n(first.store, "SELECT count(*) n FROM jobs")).toBe(fixtures.jobs.length);
  });

  it("refreshes runs that were unfinished last time", async () => {
    const fixtures = loadFixtures();
    const target = fixtures.runs.find((r) => r.run_attempt === 1)!;
    const running = { ...fixtures, runs: fixtures.runs.map((r) => (r === target ? { ...r, status: "in_progress", conclusion: null } : r)) };
    const first = setup(running);
    await syncRepo(first.client, first.store, "demo/app");
    expect(first.store.unfinishedRuns("demo/app")).toHaveLength(1);
    // The run finished meanwhile.
    const done = fakeGitea(fixtures);
    const client2 = new GiteaClient({ baseUrl: "https://gitea.example", fetch: done.fetch, minGapMs: 0, sleep: async () => {} });
    const res = await syncRepo(client2, first.store, "demo/app");
    expect(res.refreshedRuns).toBe(1);
    expect(res.newRuns).toBe(0);
    expect(first.store.unfinishedRuns("demo/app")).toEqual([]);
    expect(first.store.getRun("demo/app", target.id, target.run_attempt)?.status).toBe("completed");
  });

  it("is idempotent", async () => {
    const { client, store } = setup();
    await syncRepo(client, store, "demo/app");
    const snapshot = ["runs", "jobs", "steps", "failures", "runners"].map((t) => n(store, `SELECT count(*) n FROM ${t}`));
    await syncRepo(client, store, "demo/app", { full: true });
    expect(["runs", "jobs", "steps", "failures", "runners"].map((t) => n(store, `SELECT count(*) n FROM ${t}`))).toEqual(snapshot);
  });

  it("works when the attempts/jobs endpoint is missing", async () => {
    const { fake, client, store } = setup();
    fake.noAttemptJobs = true;
    await syncRepo(client, store, "demo/app");
    expect(n(store, "SELECT count(*) n FROM jobs")).toBe(fake.fixtures.jobs.length);
  });

  it("syncs all repos, prints a line per repo and reports a failing one", async () => {
    const { client, store } = setup();
    const lines: string[] = [];
    const results = await syncAll(client, store, { log: (l) => lines.push(l) });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^demo\/app: \d+ new runs, \d+ jobs, \d+ failed logs?$/);
    expect(lines[1]).toMatch(/^demo\/other-1: failed/);
    expect(results.map((r) => !!r.error)).toEqual([false, true]);
  });

  it("syncs one repo with --repo and says when up to date", async () => {
    const { client, store } = setup();
    const lines: string[] = [];
    await syncAll(client, store, { repo: "demo/app", log: (l) => lines.push(l) });
    await syncAll(client, store, { repo: "demo/app", log: (l) => lines.push(l) });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("demo/app: up to date");
  });
});
