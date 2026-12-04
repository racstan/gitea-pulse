#!/usr/bin/env node
// The gitea-pulse command: sync pulls CI history into SQLite, report prints what it found.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildReport, parseSince } from "./analysis/index.js";
import { GiteaClient } from "./gitea/client.js";
import { VERSION } from "./index.js";
import { formatReport } from "./report.js";
import { Store } from "./store/store.js";
import { syncAll } from "./sync.js";

export const HELP = `gitea-pulse ${VERSION}: insights into Gitea Actions CI

Usage:
  gitea-pulse sync [options]      Pull run and job history from the Gitea API into a local SQLite file
  gitea-pulse report [options]    Print flaky jobs, slow steps, failure causes, pass rates and runner load

Options for both:
  --db <file>       SQLite file to use (default ./gitea-pulse.sqlite)
  --repo <o/r>      Only this repository (default: every repository the token can see)

Options for sync:
  --url <url>       Gitea root URL (default $GITEA_URL, else http://localhost:3000)
  --full            Look at every run again instead of stopping at what is already stored

Options for report:
  --since <when>    Only recent history: 30d, 12h, 2w, 3m or a date like 2026-01-31 (default: all)
  --limit <n>       Rows per section (default 10)
  --json            Print the report as JSON for scripts

  -h, --help        Show this help
  -v, --version     Show the version

Environment:
  GITEA_URL         Gitea root URL
  GITEA_TOKEN       Access token with read access to the repositories (never printed)
`;

export interface Deps {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Request spacing for sync; tests set 0. */
  minGapMs?: number;
}

const DEFAULT_DB = "./gitea-pulse.sqlite";

export async function main(argv: string[], out: (text: string) => void = (t) => process.stdout.write(t), deps: Deps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
        repo: { type: "string" },
        url: { type: "string" },
        db: { type: "string" },
        full: { type: "boolean" },
        since: { type: "string" },
        limit: { type: "string" },
        json: { type: "boolean" },
      },
    });
  } catch (err) {
    out(`${(err as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    out(`${VERSION}\n`);
    return 0;
  }
  const command = positionals[0];
  if (values.help || command === undefined) {
    out(HELP);
    return 0;
  }
  const dbPath = values.db ?? DEFAULT_DB;
  try {
    switch (command) {
      case "sync": {
        const token = env.GITEA_TOKEN;
        const url = values.url ?? env.GITEA_URL ?? "http://localhost:3000";
        if (!token) out("Note: GITEA_TOKEN is not set; only public repositories will be visible.\n");
        const store = new Store(dbPath);
        try {
          const client = new GiteaClient({ baseUrl: url, token, fetch: deps.fetch, minGapMs: deps.minGapMs });
          const results = await syncAll(client, store, { repo: values.repo, full: values.full, log: (l) => out(`${l}\n`), ...(deps.now ? { now: deps.now } : {}) });
          if (results.length === 0) out("No repositories found.\n");
          return results.some((r) => r.error) ? 1 : 0;
        } finally {
          store.close();
        }
      }
      case "report": {
        if (!existsSync(dbPath)) {
          out(`No data at ${dbPath}. Run "gitea-pulse sync" first.\n`);
          return 1;
        }
        const limit = values.limit === undefined ? 10 : Number(values.limit);
        if (!Number.isInteger(limit) || limit < 1) {
          out(`--limit must be a whole number of at least 1, got "${values.limit}".\n`);
          return 2;
        }
        const since = values.since === undefined ? undefined : parseSince(values.since, deps.now?.());
        const store = new Store(dbPath);
        try {
          const report = buildReport(store, { repo: values.repo, since, limit });
          out(values.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);
          return 0;
        } finally {
          store.close();
        }
      }
      default:
        out(`Unknown command: ${command}\n\n${HELP}`);
        return 2;
    }
  } catch (err) {
    out(`Error: ${(err as Error).message}\n`);
    return 1;
  }
}

// Run only when started as the command (npm's bin link may be a symlink), not when a test imports it.
const isEntry = process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntry) process.exitCode = await main(process.argv.slice(2));
