#!/usr/bin/env node
// The gitea-pulse command: sync pulls CI history into SQLite, report prints what it found.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { VERSION } from "./index.js";

export const HELP = `gitea-pulse ${VERSION}: insights into Gitea Actions CI

Usage:
  gitea-pulse sync      Pull run and job history from the Gitea API into a local SQLite file
  gitea-pulse report    Print flaky jobs, slow steps, failure causes, pass rates and runner load

Options:
  -h, --help       Show this help
  -v, --version    Show the version
`;

export async function main(argv: string[], out: (text: string) => void = (t) => process.stdout.write(t)): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: { help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" } },
  });
  if (values.version) {
    out(`${VERSION}\n`);
    return 0;
  }
  const command = positionals[0];
  if (values.help || command === undefined) {
    out(HELP);
    return 0;
  }
  switch (command) {
    case "sync":
    case "report":
      out(`gitea-pulse ${command} is not built yet.\n`);
      return 1;
    default:
      out(`Unknown command: ${command}\n\n${HELP}`);
      return 2;
  }
}

// Run only when started as the command (npm's bin link may be a symlink), not when a test imports it.
const isEntry = process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntry) process.exitCode = await main(process.argv.slice(2));
