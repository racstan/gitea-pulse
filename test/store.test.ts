import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../src/store/schema.js";
import { Store, parseRunPath } from "../src/store/store.js";
import { loadFixtures } from "./helpers/fake-gitea.js";

const fx = loadFixtures();
const tables = (s: Store) => (s.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
const count = (s: Store, t: string) => (s.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;

describe("store", () => {
  it("creates the schema and records its version", () => {
    const s = new Store();
    expect(tables(s)).toEqual(expect.arrayContaining(["repos", "runs", "jobs", "steps", "runners", "failures", "sync_state"]));
    expect((s.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(MIGRATIONS.length);
  });

  it("reopens an existing file without re-running migrations", () => {
    const dir = mkdtempSync(join(tmpdir(), "pulse-"));
    try {
      const path = join(dir, "t.sqlite");
      const a = new Store(path);
      a.upsertRun("demo/app", fx.runs[0]);
      a.close();
      const b = new Store(path);
      expect(count(b, "runs")).toBe(1);
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("upserts runs per attempt, jobs and steps idempotently", () => {
    const s = new Store();
    for (let i = 0; i < 2; i++) {
      for (const r of fx.runs) s.upsertRun("demo/app", r);
      for (const j of fx.jobs) s.upsertJob("demo/app", "ci.yml", j);
    }
    expect(count(s, "runs")).toBe(fx.runs.length);
    expect(count(s, "jobs")).toBe(fx.jobs.length);
    expect(count(s, "steps")).toBe(fx.jobs.reduce((n, j) => n + (j.steps?.length ?? 0), 0));
    expect(count(s, "runners")).toBeGreaterThan(0);
  });

  it("updates a run in place when its state changes", () => {
    const s = new Store();
    const run = { ...fx.runs[0], status: "in_progress", conclusion: null };
    s.upsertRun("demo/app", run);
    expect(s.unfinishedRuns("demo/app")).toEqual([{ run_id: run.id, attempt: run.run_attempt }]);
    s.upsertRun("demo/app", { ...run, status: "completed", conclusion: "success" });
    expect(s.unfinishedRuns("demo/app")).toEqual([]);
    expect(s.getRun("demo/app", run.id, run.run_attempt)?.conclusion).toBe("success");
  });

  it("tracks failures lacking a signature and the sync high-water mark", () => {
    const s = new Store();
    for (const j of fx.jobs) s.upsertJob("demo/app", "ci.yml", j);
    const failed = fx.jobs.find((j) => j.conclusion === "failure")!;
    expect(s.failedJobsWithoutSignature("demo/app", failed.run_id, failed.run_attempt)).toContain(failed.id);
    s.saveFailure(failed.id, "demo/app", "abc", ["line"]);
    expect(s.failedJobsWithoutSignature("demo/app", failed.run_id, failed.run_attempt)).not.toContain(failed.id);
    expect(s.getSyncState("demo/app")).toEqual({ last_run_id: 0, last_sync_at: null });
    s.setSyncState("demo/app", 42, "2026-01-01T00:00:00Z");
    expect(s.getSyncState("demo/app").last_run_id).toBe(42);
  });

  it("derives workflow and branch from the run path", () => {
    const base = { id: 1, run_number: 1, run_attempt: 1, event: "push", head_sha: "x", status: "completed" };
    expect(parseRunPath({ ...base, path: "ci.yml@refs/heads/feat/x" })).toEqual({ workflow: "ci.yml", branch: "feat/x" });
    expect(parseRunPath({ ...base, path: "ci.yml@refs/pull/3/head", pull_requests: [{ number: 3, head: { ref: "topic" }, base: { ref: "main" } }] })).toEqual({ workflow: "ci.yml", branch: "topic" });
    expect(parseRunPath({ ...base, path: "ci.yml@refs/tags/v1" }).branch).toBe("tags/v1");
  });
});
