# MCP server

`gitea-pulse mcp [--db <file>]` runs an MCP server over stdio so an AI agent can ask about CI before re-running it. Code is in `src/mcp/`; the command is wired in `src/cli.ts`.

## How it is built

- `server.ts`: `createMcpServer(store, { env, fetch, now, minGapMs })` returns an `McpServer` (`@modelcontextprotocol/sdk`, input schemas with `zod`). Each tool is `server.registerTool(name, { title, description, inputSchema }, handler)`, wrapped in `tool(...)`, which turns a `UserError` into a short `isError` answer and any other error into one `Error: ...` line (never a stack).
- `format.ts`: the only place that words answers (`duration`, `day`, `finish`, `capped`, one function per tool).
- Data comes from the pure analyses in `src/analysis/` (`runFailure` in `runs.ts`, `flakeHistory` and `jobNames` in `flaky.ts`, plus the existing ones). The server holds no SQL of its own except the list of known repos and `sync_state`.
- The CLI opens the `Store` (creating the file), connects `StdioServerTransport`, and stays up until stdin ends (the SDK transport does not notice that itself). stdout is the MCP channel: nothing else may write to it, so `sync_repo` runs `syncAll` with a no-op logger.

## Tools

`run_failure` {repo, run (number or Gitea run URL), attempt?}, `job_flakiness` {repo, job, workflow?}, `slowest` {repo, since?, limit?}, `failure_groups` {repo?, since?, limit?} (the steps that fail most first, then failure groups), `pass_rate` {repo?, since?} (with the default branch's red spells, red now first), `time_lost` {repo?, since?, limit?}, `repos` {}, `sync_repo` {repo, full?}. `sync_repo` reads `GITEA_URL` (default `http://localhost:3000`) and `GITEA_TOKEN` from the server's environment.

`run` is matched against the run number the Gitea UI shows first, then the run id. A URL is read by its `/runs/<n>` part.

## Answer style

- Short plain text, not JSON. Lead with the verdict or a heading (`Flaky: yes — 3 of 17 commits (17.6%)`, `Verdict: same failure seen 12 times in 3 repos — likely not your change.`).
- Durations like `4m12s`, dates like `2026-11-30`, at most `MAX_LINES` (25) lines per answer; lists are capped with `… N more`.
- No data: say so and point at `sync_repo`. Wrong input (unknown repo, unreadable `since`, unknown run, unknown job): `isError` with one sentence saying what to do; an unknown job lists the closest names.
- Tool descriptions are one line saying what it answers and when to call it; they are sent to the agent on every call, so keep them short.

## Adding a tool

1. Put the query in `src/analysis/` as a pure function and export it from `index.ts` (if one does not exist yet).
2. Add a text formatter in `format.ts`, ending in `finish(lines)`.
3. Register it in `server.ts` inside `tool(...)`, validating input with `needRepo` / `since` and throwing `UserError` for bad input.
4. Test it in `test/mcp.test.ts` (in-memory `Store` synced from the fixtures, `InMemoryTransport` + `Client`): key text, an error case and the line cap.
