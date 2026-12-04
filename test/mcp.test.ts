import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GiteaClient } from "../src/gitea/client.js";
import { duration, passRateText } from "../src/mcp/format.js";
import { createMcpServer, parseRunRef, type McpOptions } from "../src/mcp/server.js";
import { MAX_LINES } from "../src/mcp/format.js";
import { Store } from "../src/store/store.js";
import { syncRepo } from "../src/sync.js";
import { fakeGitea } from "./helpers/fake-gitea.js";

async function connect(store: Store, opts: McpOptions = {}) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(store, opts).connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    return { text: res.content[0]!.text, isError: res.isError === true };
  };
  return { client, call };
}

describe("MCP tools on the recorded fixtures", () => {
  const store = new Store();
  let call: Awaited<ReturnType<typeof connect>>["call"];
  let client: Client;

  beforeAll(async () => {
    const fake = fakeGitea();
    await syncRepo(new GiteaClient({ baseUrl: "https://gitea.example", fetch: fake.fetch, minGapMs: 0, sleep: async () => {} }), store, "demo/app");
    ({ call, client } = await connect(store));
  });
  afterAll(() => store.close());

  const lines = (t: string) => t.split("\n");

  it("lists the eight tools with descriptions", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["failure_groups", "job_flakiness", "pass_rate", "repos", "run_failure", "slowest", "sync_repo", "time_lost"]);
    for (const t of tools) expect(t.description!.length).toBeGreaterThan(30);
  });

  it("repos lists stored repositories with run counts", async () => {
    const r = await call("repos");
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/1 repository stored/);
    expect(r.text).toMatch(/- demo\/app: 20 runs/);
  });

  it("run_failure explains a failed run, by number or by URL, and a given attempt", async () => {
    const byNumber = await call("run_failure", { repo: "demo/app", run: 262 });
    expect(byNumber.isError).toBe(false);
    expect(lines(byNumber.text)[0]).toMatch(/^Run #262 in demo\/app \(ci\.yml, feature\/branch-10\): failure, attempt 1, 17m50s, 2026-11-26, commit 3b8079f/);
    expect(byNumber.text).toContain("Verdict:");
    expect(byNumber.text).toContain('Failed job "Tests, style and build", step: Browser tests');
    expect(byNumber.text).toContain("Flake record: 4 of 17 commits (23.5%)");

    const byUrl = await call("run_failure", { repo: "demo/app", run: "https://gitea.example/demo/app/actions/runs/262/jobs/0" });
    expect(byUrl.text).toBe(byNumber.text);

    const flaky = await call("run_failure", { repo: "demo/app", run: 213, attempt: 1 });
    expect(flaky.text).toContain("attempt 1 of 3");
    expect(flaky.text).toMatch(/Verdict: flaky — "Tests, style and build" passed later on the same commit/);
    expect(flaky.text).toContain("> Step failed: Browser tests");
  });

  it("run_failure reports unknown runs, repos and bad references as short errors", async () => {
    const run = await call("run_failure", { repo: "demo/app", run: 99999 });
    expect(run).toMatchObject({ isError: true });
    expect(run.text).toMatch(/Run 99999 is not stored for demo\/app.*sync_repo/);
    const repo = await call("run_failure", { repo: "nope/nope", run: 1 });
    expect(repo.isError).toBe(true);
    expect(repo.text).toMatch(/Unknown repo "nope\/nope".*demo\/app/);
    const bad = await call("run_failure", { repo: "demo/app", run: "latest" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Cannot read a run number/);
    expect(bad.text).not.toMatch(/\bat \w+.*\.ts/);
  });

  it("job_flakiness gives the verdict first, and suggests names for a mistyped job", async () => {
    const r = await call("job_flakiness", { repo: "demo/app", job: "Embedder" });
    expect(lines(r.text)[0]).toBe('Flaky: yes — 3 of 17 commits (17.6%) for "Embedder" in demo/app');
    expect(r.text).toMatch(/- 2026-11-25 commit 94b5951: failed in run #213, passed on its re-run/);
    const typo = await call("job_flakiness", { repo: "demo/app", job: "Embeder" });
    expect(typo.isError).toBe(true);
    expect(typo.text).toMatch(/No job named "Embeder" in demo\/app\. Closest names: Embedder/);
    const wf = await call("job_flakiness", { repo: "demo/app", job: "Embedder", workflow: "other.yml" });
    expect(wf.isError).toBe(true);
  });

  it("slowest lists jobs and steps with p50, p95 and caps rows", async () => {
    const r = await call("slowest", { repo: "demo/app", limit: 2 });
    expect(lines(r.text)[0]).toBe('Slowest job in demo/app: "Tests, style and build" p95 20m08s (p50 14m27s)');
    expect(r.text).toContain("- Golden book exports: p50 8m40s, p95 11m22s, 15 runs");
    expect(r.text).toMatch(/… \d+ more/);
    expect((await call("slowest", { repo: "demo/app", since: "2031-01-01" })).text).toMatch(/No successful jobs.*sync_repo/);
  });

  it("failure_groups lists causes with a sample line", async () => {
    const r = await call("failure_groups", { limit: 2 });
    expect(r.text).toMatch(/^6 failure groups; top: 1× in 1 repo/);
    expect(r.text).toMatch(/\n1\. 1× in 1 repo \(demo\/app\)/);
    expect(r.text).toMatch(/… 4 more/);
    expect(r.text).toContain("ECONNREFUSED");
    // The steps that fail most come right after the heading.
    expect(lines(r.text)[1]).toBe("Steps that fail most (first failed step of its job):");
    expect(lines(r.text)[2]).toBe("- Memory and search on MySQL / Tests (MySQL full-text and memory) (demo/app): 5 of 23 runs (21.7%); last 2026-11-25");
    const scoped = await call("failure_groups", { repo: "demo/app", since: "2031-01-01" });
    expect(scoped.text).toMatch(/No failed jobs with a stored log in demo\/app since 2031-01-01\. Call sync_repo/);
  });

  it("pass_rate shows repos, workflows and honours since", async () => {
    const r = await call("pass_rate", { repo: "demo/app" });
    expect(lines(r.text)[0]).toBe("Pass rate in demo/app: lowest demo/app at 66.7%");
    expect(r.text).toContain("- demo/app: 66.7% (12 passed, 6 failed, 2 cancelled)");
    expect((await call("pass_rate", { since: "2031-01-01" })).text).toMatch(/No completed runs since 2031-01-01\. Call sync_repo/);
  });

  it("pass_rate says how long the default branch stayed red", () => {
    const p = { byRepo: [{ repo: "o/r", total: 4, success: 2, failure: 2, cancelled: 0, passRate: 0.5 }], byBranch: [], byWorkflow: [] };
    const red = [
      { repo: "o/r", workflow: "ci.yml", branch: "main", spells: 3, medianSeconds: 5400, longestSeconds: 3 * 86400, longest: null, redSeconds: 0, open: { from: "2026-03-01T00:00:00Z", to: null, seconds: 7200, runs: 2, lastFailedAt: "2026-03-01T01:00:00Z" } },
      { repo: "o/r", workflow: "lint.yml", branch: "main", spells: 1, medianSeconds: 60, longestSeconds: 60, longest: null, redSeconds: 60, open: null },
    ];
    expect(passRateText(p, " in o/r", 5, red).split("\n").slice(1, 4)).toEqual([
      "Default branch (red now first):",
      "- ci.yml on main: RED for 2h00m (since 2026-03-01, 2 failed runs, last 2026-03-01); 3 red spells, median 1h30m, longest 3d00h",
      "- lint.yml on main: green; 1 red spell, median 1m00s, longest 1m00s",
    ]);
  });

  it("time_lost splits failed and re-run time per job", async () => {
    const r = await call("time_lost", { repo: "demo/app" });
    expect(lines(r.text)[0]).toMatch(/^Runner time lost in demo\/app: \S+ of \S+ \(\d+(\.\d)?%\) — \S+ on failed jobs, \S+ on attempts a re-run replaced$/);
    expect(r.text).toMatch(/\nJobs \(most lost first\):\n- Tests, style and build: \S+, failed \S+, re-runs \S+, flaky on \d+ commits/);
    expect((await call("time_lost", { since: "2031-01-01" })).text).toMatch(/No finished jobs since 2031-01-01\. Call sync_repo/);
  });

  it("rejects an unreadable since with advice, not a stack trace", async () => {
    for (const tool of ["slowest", "failure_groups", "pass_rate", "time_lost"]) {
      const r = await call(tool, { repo: "demo/app", since: "soon" });
      expect(r.isError, tool).toBe(true);
      expect(r.text).toBe('Cannot read since "soon". Use 30d, 12h, 2w, 3m or a date like 2026-01-31.');
    }
  });

  it("keeps every answer under the line cap", async () => {
    const answers = [
      await call("repos"),
      await call("run_failure", { repo: "demo/app", run: 262 }),
      await call("job_flakiness", { repo: "demo/app", job: "Embedder" }),
      await call("slowest", { repo: "demo/app", limit: 25 }),
      await call("failure_groups", { limit: 25 }),
      await call("pass_rate"),
      await call("time_lost", { limit: 25 }),
    ];
    for (const a of answers) expect(lines(a.text).length).toBeLessThanOrEqual(MAX_LINES);
    expect(lines(answers[3]!.text)).toHaveLength(MAX_LINES);
    expect(answers[3]!.text.endsWith("more lines")).toBe(true);
  });
});

describe("MCP answers about repeated failures", () => {
  it("says the same failure was seen many times when it was", async () => {
    const store = new Store();
    for (let i = 1; i <= 4; i++) {
      const repo = i % 2 ? "o/a" : "o/b";
      store.upsertRun(repo, { id: i, run_number: i, run_attempt: 1, path: "ci.yml@refs/heads/main", event: "push", head_sha: `s${i}`, status: "completed", conclusion: "failure", created_at: `2026-03-0${i}T10:00:00Z`, completed_at: `2026-03-0${i}T10:05:00Z` } as never);
      const j = { id: i, run_id: i, run_attempt: 1, name: "build", head_sha: `s${i}`, status: "completed", conclusion: "failure", created_at: `2026-03-0${i}T10:00:00Z`, started_at: `2026-03-0${i}T10:00:10Z`, completed_at: `2026-03-0${i}T10:05:00Z` };
      store.upsertJob(repo, "ci.yml", j as never);
      store.saveFailure(i, repo, "x", ["Error: registry timed out"]);
    }
    const { call } = await connect(store);
    const r = await call("run_failure", { repo: "o/a", run: 3 });
    expect(r.text).toContain("Verdict: same failure seen 4 times in 2 repos — likely not your change.");
    expect(r.text).toContain("> Error: registry timed out");
    expect(r.text).toContain("Other runs: o/b #4, o/b #2, #1");
    const g = await call("failure_groups");
    expect(g.text).toMatch(/top: 4× in 2 repos/);
  });
});

describe("empty database and sync_repo", () => {
  it("says there is no data and points at sync_repo", async () => {
    const { call } = await connect(new Store());
    expect((await call("repos")).text).toMatch(/No repositories stored yet\. Call sync_repo/);
    expect((await call("pass_rate")).text).toMatch(/No completed runs\. Call sync_repo/);
    expect((await call("failure_groups")).text).toMatch(/No failed jobs.*sync_repo/);
    const r = await call("run_failure", { repo: "demo/app", run: 1 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/No data stored yet.*sync_repo/);
  });

  it("sync_repo pulls a repo through the injected fetch and the other tools then see it", async () => {
    const store = new Store();
    const fake = fakeGitea();
    const env = { GITEA_URL: "https://gitea.example", GITEA_TOKEN: "secret-token-value" };
    const { call } = await connect(store, { env, fetch: fake.fetch, minGapMs: 0 });
    const r = await call("sync_repo", { repo: "demo/app" });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^demo\/app: 20 new runs, \d+ jobs, \d+ failed logs?$/);
    expect(r.text).not.toContain("secret-token-value");
    expect(fake.calls.every((c) => !c.includes("secret-token-value"))).toBe(true);
    expect((await call("repos")).text).toContain("demo/app: 20 runs");
    expect((await call("run_failure", { repo: "demo/app", run: 262 })).isError).toBe(false);
    expect((await call("sync_repo", { repo: "demo/app" })).text).toBe("demo/app: up to date");
  });

  it("sync_repo reports a failing Gitea without the token and rejects a bad name", async () => {
    const store = new Store();
    const failing = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    const { call } = await connect(store, { env: { GITEA_URL: "https://gitea.example", GITEA_TOKEN: "secret-token-value" }, fetch: failing, minGapMs: 0 });
    const r = await call("sync_repo", { repo: "demo/app" });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("secret-token-value");
    expect(r.text).not.toMatch(/\bat .*\.ts/);
    const bad = await call("sync_repo", { repo: "demoapp" });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.text).toMatch(/owner\/name/);
  });
});

describe("helpers", () => {
  it("parseRunRef reads numbers, #N and run URLs", () => {
    expect(parseRunRef(12)).toBe(12);
    expect(parseRunRef("12")).toBe(12);
    expect(parseRunRef("#12")).toBe(12);
    expect(parseRunRef("https://g.example/o/r/actions/runs/12")).toBe(12);
    expect(parseRunRef("https://g.example/o/r/actions/runs/12/jobs/3")).toBe(12);
    expect(() => parseRunRef("abc")).toThrow(/run number/);
  });
  it("duration humanises seconds", () => {
    expect([duration(45), duration(252), duration(3900), duration(3 * 86400 + 7300), duration(null)]).toEqual(["45s", "4m12s", "1h05m", "3d02h", "?"]);
  });
});
