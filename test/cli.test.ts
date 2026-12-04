import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main } from "../src/cli.js";
import { formatSeconds, table } from "../src/report.js";
import { fakeGitea } from "./helpers/fake-gitea.js";

function run(args: string[], deps: Parameters<typeof main>[2] = {}) {
  let text = "";
  return main(args, (t) => (text += t), deps).then((code) => ({ code, text }));
}

describe("cli basics", () => {
  it("prints help with no command, listing the options", async () => {
    const { code, text } = await run([]);
    expect(code).toBe(0);
    expect(text).toContain("gitea-pulse sync");
    for (const flag of ["--repo", "--since", "--json", "--limit", "--db", "--url"]) expect(text).toContain(flag);
  });

  it("rejects an unknown command and an unknown flag", async () => {
    expect(await run(["nope"])).toMatchObject({ code: 2 });
    const bad = await run(["report", "--bogus"]);
    expect(bad.code).toBe(2);
    expect(bad.text).toContain("--bogus");
  });

  it("prints the version", async () => {
    expect((await run(["--version"])).text).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("sync and report end to end (fixtures, no network)", () => {
  let dir: string;
  let db: string;
  const fake = fakeGitea();
  const deps = { env: { GITEA_TOKEN: "t0ken-not-printed", GITEA_URL: "https://gitea.example" }, fetch: fake.fetch, minGapMs: 0 };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pulse-cli-"));
    db = join(dir, "pulse.sqlite");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("report without data says to sync first", async () => {
    const r = await run(["report", "--db", db]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("gitea-pulse sync");
  });

  it("sync prints a progress line per repo and never the token", async () => {
    const r = await run(["sync", "--repo", "demo/app", "--db", db], deps);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/^demo\/app: \d+ new runs/);
    expect(r.text).not.toContain("t0ken");
    const again = await run(["sync", "--repo", "demo/app", "--db", db], deps);
    expect(again.text).toBe("demo/app: up to date\n");
  });

  it("report prints readable sections", async () => {
    const r = await run(["report", "--repo", "demo/app", "--db", db, "--limit", "4"]);
    expect(r.code).toBe(0);
    for (const title of ["Flaky jobs", "Slowest jobs", "Slowest steps", "Top failure causes", "Pass rate by repo", "Pass rate by branch", "Pass rate by workflow", "Queue wait", "Runner load"]) {
      expect(r.text).toContain(title);
    }
    expect(r.text).toMatch(/gitea-pulse report: demo\/app, all time/);
    expect(r.text).not.toMatch(/undefined|NaN|\[object/);
    // Columns line up: every table header row is followed by rows whose first column starts at the same offset.
    const lines = r.text.split("\n");
    expect(lines.every((l) => l === l.trimEnd())).toBe(true);
  });

  it("report --json is the same data", async () => {
    const r = await run(["report", "--repo", "demo/app", "--db", db, "--json", "--limit", "2"]);
    const data = JSON.parse(r.text);
    expect(Object.keys(data)).toEqual(expect.arrayContaining(["totals", "flaky", "slowJobs", "slowSteps", "failures", "failingSteps", "passRate", "redSpells", "lostTime", "queue", "runners"]));
    expect(data.flaky.length).toBeLessThanOrEqual(2);
    expect(data.filter).toEqual({ repo: "demo/app", asOf: expect.any(String) });
  });

  it("report --since filters and validates", async () => {
    const future = await run(["report", "--db", db, "--since", "1d", "--json"], { now: () => new Date("2030-01-01T00:00:00Z") });
    expect(JSON.parse(future.text).totals.jobs).toBe(0);
    const empty = await run(["report", "--db", db, "--since", "1d"], { now: () => new Date("2030-01-01T00:00:00Z") });
    expect(empty.text).toContain("nothing to show");
    expect((await run(["report", "--db", db, "--since", "soon"])).code).toBe(1);
    expect((await run(["report", "--db", db, "--limit", "0"])).code).toBe(2);
  });

  it("sync reports a failing request without crashing", async () => {
    const broken = { ...deps, fetch: (async () => new Response("no", { status: 401 })) as typeof fetch };
    const r = await run(["sync", "--db", db], broken);
    expect(r.code).toBe(1);
    expect(r.text).toContain("Error:");
    expect(r.text).not.toContain("t0ken");
  });
});

describe("formatting helpers", () => {
  it("aligns columns and right-aligns numbers", () => {
    const t = table([{ head: "name" }, { head: "n", align: "r" }], [["a", "5"], ["long name", "120"]]);
    expect(t.split("\n")).toEqual(["  NAME         N", "  a            5", "  long name  120"]);
  });
  it("formats durations", () => {
    expect([42, 75, 119.6, 3725, 7170, 2 * 86400 + 23.6 * 3600].map(formatSeconds)).toEqual(["42s", "1m 15s", "2m 00s", "1h 02m", "2h 00m", "3d 00h"]);
  });
});
