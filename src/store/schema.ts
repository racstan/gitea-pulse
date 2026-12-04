// Schema migrations, tracked with PRAGMA user_version. Add a new entry to the end; never edit one.
import type { DatabaseSync } from "./sqlite.js";

export const MIGRATIONS: string[] = [
  `
  CREATE TABLE repos (
    full_name TEXT PRIMARY KEY,
    gitea_id INTEGER,
    default_branch TEXT,
    archived INTEGER NOT NULL DEFAULT 0
  );
  -- One row per run attempt: a re-run of run 7 adds (7, 2) next to (7, 1).
  CREATE TABLE runs (
    repo TEXT NOT NULL,
    run_id INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    run_number INTEGER,
    workflow TEXT,
    event TEXT,
    branch TEXT,
    head_sha TEXT,
    status TEXT,
    conclusion TEXT,
    created_at TEXT,
    started_at TEXT,
    completed_at TEXT,
    PRIMARY KEY (repo, run_id, attempt)
  );
  CREATE INDEX runs_created ON runs (created_at);
  CREATE TABLE jobs (
    job_id INTEGER PRIMARY KEY,
    repo TEXT NOT NULL,
    run_id INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    workflow TEXT,
    name TEXT NOT NULL,
    head_sha TEXT,
    status TEXT,
    conclusion TEXT,
    runner_id INTEGER,
    runner_name TEXT,
    created_at TEXT,
    started_at TEXT,
    completed_at TEXT
  );
  CREATE INDEX jobs_run ON jobs (repo, run_id, attempt);
  CREATE INDEX jobs_sha ON jobs (repo, head_sha, workflow, name);
  CREATE TABLE steps (
    job_id INTEGER NOT NULL,
    number INTEGER NOT NULL,
    name TEXT NOT NULL,
    status TEXT,
    conclusion TEXT,
    started_at TEXT,
    completed_at TEXT,
    PRIMARY KEY (job_id, number)
  );
  CREATE TABLE runners (
    runner_id INTEGER PRIMARY KEY,
    name TEXT,
    status TEXT,
    labels TEXT
  );
  CREATE TABLE failures (
    job_id INTEGER PRIMARY KEY,
    repo TEXT NOT NULL,
    signature TEXT NOT NULL,
    sample TEXT NOT NULL
  );
  CREATE INDEX failures_sig ON failures (signature);
  CREATE TABLE sync_state (
    repo TEXT PRIMARY KEY,
    last_run_id INTEGER NOT NULL DEFAULT 0,
    last_sync_at TEXT
  );
  `,
];

export function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
