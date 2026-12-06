import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repoSummaries, runHistory } from "../src/analysis/index.js";
import { main } from "../src/cli.js";
import { GiteaClient } from "../src/gitea/client.js";
import { createDashboardServer } from "../src/server/server.js";
import { Store } from "../src/store/store.js";
import { syncRepo } from "../src/sync.js";
import { fakeGitea } from "./helpers/fake-gitea.js";

const NOW = new Date("2030-01-01T00:00:00Z");

describe("dashboard server on the recorded fixtures", () => {
  const store = new Store();
  const fake = fakeGitea();
  const server = createDashboardServer(store, { host: "127.0.0.1", now: () => NOW });
  let base = "";

  beforeAll(async () => {
    const client = new GiteaClient({ baseUrl: "https://gitea.example", fetch: fake.fetch, minGapMs: 0, sleep: async () => {} });
    await syncRepo(client, store, "demo/app");
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    store.close();
  });

  const get = async (path: string) => {
    const res = await fetch(base + path);
    return { status: res.status, type: res.headers.get("content-type") ?? "", csp: res.headers.get("content-security-policy") ?? "", body: await res.text() };
  };

  it("serves the page and its files with a strict content security policy", async () => {
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(page.type).toContain("text/html");
    expect(page.body).toContain('<script src="/app.js" type="module">');
    expect(page.csp).toContain("default-src 'self'");
    for (const [path, type] of [["/app.js", "javascript"], ["/theme.js", "javascript"], ["/style.css", "text/css"], ["/favicon.svg", "image/svg+xml"]]) {
      const r = await get(path!);
      expect(r.status, path).toBe(200);
      expect(r.type).toContain(type);
    }
  });

  it("answers the summary, report, history and runners endpoints as JSON", async () => {
    const summary = JSON.parse((await get("/api/summary")).body);
    expect(summary.repos.map((r: { repo: string }) => r.repo)).toEqual(["demo/app"]);
    expect(summary.repos[0].runs).toBeGreaterThan(0);

    const report = JSON.parse((await get("/api/report?limit=2&minRuns=1")).body);
    expect(report.limit).toBe(2);
    expect(report.minRuns).toBe(1);
    expect(report.slowJobs.length).toBeLessThanOrEqual(2);
    expect(report.totals.jobs).toBe(fake.fixtures.jobs.length);

    const history = JSON.parse((await get("/api/history?repo=demo/app")).body);
    expect(history[0].repo).toBe("demo/app");
    const weekRuns = history[0].weeks.reduce((n: number, w: { runs: number }) => n + w.runs, 0);
    expect(weekRuns).toBe(summary.repos[0].runs);

    const runners = JSON.parse((await get("/api/runners")).body);
    expect(runners.perRunner.length).toBeGreaterThan(0);
    expect(runners.perRunner[0]).toHaveProperty("jobSeconds");
  });

  it("applies the repo and since filters", async () => {
    expect(JSON.parse((await get("/api/summary?repo=nobody/else")).body).repos).toEqual([]);
    // NOW is far after the fixtures, so the last 7 days hold nothing.
    const recent = JSON.parse((await get("/api/report?since=7d")).body);
    expect(recent.totals.runs).toBe(0);
    expect(recent.filter.since).toBe("2029-12-25T00:00:00.000Z");
  });

  it("refuses bad parameters, unknown paths, other methods and foreign hosts", async () => {
    const bad = await get("/api/report?since=soon");
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).error).toMatch(/since/);
    expect((await get("/api/report?limit=0")).status).toBe(400);
    expect((await get("/api/nothing")).status).toBe(404);
    expect((await get("/../package.json")).status).toBe(404);
    expect((await fetch(`${base}/api/summary`, { method: "POST" })).status).toBe(405);
    // A page on another site that points its name at 127.0.0.1 (DNS rebinding) gets nothing.
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve) => {
      request(`${base}/api/summary`, { headers: { host: "evil.example" } }, (res) => resolve(res.statusCode ?? 0)).end();
    });
    expect(status).toBe(403);
  });
});

describe("dashboard server bound to every address inside a container", () => {
  it("still answers only requests that name localhost when GITEA_PULSE_LOCAL_ONLY is set", async () => {
    const { request } = await import("node:http");
    const store = new Store();
    const status = async (localOnly: boolean, host: string) => {
      const server = createDashboardServer(store, { host: "0.0.0.0", localOnly });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const port = (server.address() as AddressInfo).port;
      const code = await new Promise<number>((resolve) => {
        request(`http://127.0.0.1:${port}/api/summary`, { headers: { host } }, (res) => resolve(res.statusCode ?? 0)).end();
      });
      await new Promise((r) => server.close(r));
      return code;
    };
    expect(await status(true, "evil.example")).toBe(403);
    expect(await status(true, "localhost:41873")).toBe(200);
    expect(await status(false, "nas.lan:41873")).toBe(200);
    store.close();
  });
});

describe("history and summaries", () => {
  it("count each run once per week by its final attempt", () => {
    const s = new Store();
    const run = (id: number, attempt: number, conclusion: string, created: string) =>
      s.upsertRun("o/r", { id, run_number: id, run_attempt: attempt, path: "ci.yml@refs/heads/main", event: "push", head_sha: `s${id}`, status: "completed", conclusion, created_at: created, completed_at: created.replace("10:00", "10:10") });
    run(1, 1, "failure", "2026-03-02T10:00:00Z");
    run(1, 2, "success", "2026-03-02T10:00:00Z"); // re-run passed: one passed run
    run(2, 1, "failure", "2026-03-04T10:00:00Z");
    run(3, 1, "cancelled", "2026-03-10T10:00:00Z");
    const [h] = runHistory(s.db);
    expect(h!.weeks).toEqual([
      { week: "2026-03-02", runs: 2, success: 1, failure: 1, cancelled: 0, passRate: 0.5, p50Seconds: 600 },
      { week: "2026-03-09", runs: 1, success: 0, failure: 0, cancelled: 1, passRate: null, p50Seconds: 600 },
    ]);
    expect(repoSummaries(s.db)[0]).toMatchObject({ repo: "o/r", runs: 3, passRate: 0.5, lastRunAt: "2026-03-10T10:00:00Z", lastConclusion: "cancelled" });
  });
});

describe("serve command", () => {
  let dir: string;
  beforeAll(() => (dir = mkdtempSync(join(tmpdir(), "pulse-serve-"))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("says to sync first when there is no database, and rejects a bad port", async () => {
    let text = "";
    expect(await main(["serve", "--db", join(dir, "none.sqlite")], (t) => (text += t))).toBe(1);
    expect(text).toContain("gitea-pulse sync");
    new Store(join(dir, "db.sqlite")).close();
    expect(await main(["serve", "--db", join(dir, "db.sqlite"), "--port", "http"], () => {})).toBe(2);
  });

  it("listens, prints its URL, answers and stops", async () => {
    const db = join(dir, "db.sqlite");
    new Store(db).close();
    let text = "";
    let status = 0;
    const code = await main(["serve", "--db", db, "--port", "0"], (t) => (text += t), {
      onServe: (url, stop) => {
        void fetch(`${url}api/summary`)
          .then((r) => (status = r.status))
          .finally(stop);
      },
    });
    expect(code).toBe(0);
    expect(status).toBe(200);
    expect(text).toMatch(/gitea-pulse dashboard: http:\/\/127\.0\.0\.1:\d+\//);
  });
});
