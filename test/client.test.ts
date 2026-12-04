import { describe, expect, it } from "vitest";
import { GiteaClient, GiteaError } from "../src/gitea/client.js";
import { fakeGitea } from "./helpers/fake-gitea.js";

function setup(opts: { pageSize?: number } = {}) {
  const fake = fakeGitea();
  const sleeps: number[] = [];
  const client = new GiteaClient({
    baseUrl: "https://gitea.example",
    token: "secret-token",
    fetch: fake.fetch,
    pageSize: opts.pageSize,
    minGapMs: 0,
    backoffMs: 10,
    sleep: async (ms) => void sleeps.push(ms),
  });
  return { fake, client, sleeps };
}

describe("GiteaClient", () => {
  it("pages through all runs, latest attempt only, newest first", async () => {
    const { fake, client } = setup({ pageSize: 7 });
    const ids: number[] = [];
    for await (const page of client.runPages("demo/app")) ids.push(...page.map((r) => r.id));
    const unique = new Set(fake.fixtures.runs.map((r) => r.id));
    expect(ids).toHaveLength(unique.size);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(fake.calls.filter((c) => c.includes("/actions/runs?")).length).toBe(Math.ceil(unique.size / 7));
  });

  it("stops paging early when the consumer stops", async () => {
    const { fake, client } = setup({ pageSize: 5 });
    for await (const _ of client.runPages("demo/app")) break;
    expect(fake.calls.filter((c) => c.includes("/actions/runs?"))).toHaveLength(1);
  });

  it("sends the token header", async () => {
    let seen: Headers | undefined;
    const client = new GiteaClient({
      baseUrl: "https://gitea.example/api/v1/",
      token: "abc",
      minGapMs: 0,
      fetch: (async (_u: unknown, init?: RequestInit) => {
        seen = new Headers(init?.headers);
        return new Response(JSON.stringify({ data: [] }));
      }) as typeof fetch,
    });
    await client.listRepos();
    expect(seen?.get("authorization")).toBe("token abc");
  });

  it("retries 5xx and 429 with backoff, honouring retry-after", async () => {
    const { fake, client, sleeps } = setup();
    fake.failNext(503, 2);
    await expect(client.listRepos()).resolves.toHaveLength(fake.fixtures.repos.length);
    expect(sleeps).toEqual([10, 20]);
    sleeps.length = 0;
    fake.failNext(429, 1, { "retry-after": "2" });
    await client.listRepos();
    expect(sleeps).toEqual([2000]);
  });

  it("gives up after maxRetries and does not retry a 404", async () => {
    const { fake, client } = setup();
    fake.failNext(500, 99);
    await expect(client.listRepos()).rejects.toMatchObject({ status: 500 });
    expect(fake.calls).toHaveLength(5);
    const other = setup();
    await expect(other.client.getRunAttempt("demo/app", 999999, 1)).rejects.toBeInstanceOf(GiteaError);
    expect(other.fake.calls).toHaveLength(1);
  });

  it("keeps a minimum gap between requests", async () => {
    const fake = fakeGitea();
    let t = 0;
    const sleeps: number[] = [];
    const client = new GiteaClient({
      baseUrl: "https://gitea.example",
      fetch: fake.fetch,
      minGapMs: 100,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    await client.listRepos();
    await client.listRepos();
    expect(sleeps).toEqual([100]);
  });

  it("falls back to the repo-wide jobs list when attempts/jobs is missing", async () => {
    const { fake, client } = setup();
    const run = fake.fixtures.runs.find((r) => r.run_attempt === 2)!;
    const viaAttempts = await client.listAttemptJobs("demo/app", run.id, 1);
    fake.noAttemptJobs = true;
    const viaFallback = await client.listAttemptJobs("demo/app", run.id, 1);
    expect(viaFallback.map((j) => j.id)).toEqual(viaAttempts.map((j) => j.id));
    expect(viaFallback.length).toBeGreaterThan(0);
  });

  it("returns empty lists for missing runner and workflow endpoints", async () => {
    const client = new GiteaClient({ baseUrl: "https://gitea.example", minGapMs: 0, fetch: (async () => new Response("Not found.", { status: 404 })) as typeof fetch });
    expect(await client.listRunners("a/b")).toEqual([]);
    expect(await client.listWorkflows("a/b")).toEqual([]);
  });

  it("reads a job log as text", async () => {
    const { fake, client } = setup();
    const id = Object.keys(fake.fixtures.logs)[0]!;
    expect((await client.getJobLog("demo/app", Number(id))).length).toBeGreaterThan(100);
  });
});
