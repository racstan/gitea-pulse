# Architecture overview

- `src/cli.ts`: the `gitea-pulse` command (`sync`, `report`, `serve`; `mcp`; later digest). Parses flags, wires the pieces, returns an exit code. `main(argv, out, deps)` takes injected env, fetch and clock so tests run it without a network.
- `src/gitea/`: Gitea API client (token header, pagination, retry with backoff, minimum request gap) and the response types.
- `src/store/`: SQLite through `node:sqlite` (`sqlite.ts` loads it without the ExperimentalWarning), migrations in `schema.ts` (tracked by `PRAGMA user_version`), typed upserts in `store.ts`.
- `src/sync.ts`: incremental sync, high-water mark per repo. See [sync.md](sync.md).
- `src/analysis/`: pure functions over the store's database that return plain data (flaky, slowness, failure signatures, pass rate, queue wait, runner load). `buildReport` in `analysis/index.ts` bundles them. See [analysis.md](analysis.md).
- `src/report.ts`: turns the plain report data into aligned terminal text. The only place that formats for the terminal.
- `src/mcp/`: `gitea-pulse mcp`, a stdio MCP server that answers CI questions as short text. See [mcp.md](mcp.md).
- `src/server/` and `dashboard/`: `gitea-pulse serve`, a local web page over JSON endpoints. See [dashboard.md](dashboard.md).

The dashboard and the MCP server (and later the digest) call `buildReport` or the single analyses and format or serve the data themselves.

## Tests

`vitest`, no network. `test/fixtures/` holds a scrubbed slice of real Gitea Actions data recorded by `scripts/record-fixtures.mjs` (placeholder host, owner, repo, people and branches; logs trimmed). `test/helpers/fake-gitea.ts` replays them through an injected `fetch`, with real pagination, `x-total-count`, failure injection and call recording.

## Gitea API used

`/repos/search`, `/repos/{o}/{r}/actions/runs`, `.../runs/{run}/attempts/{n}` (earlier attempts of a re-run), `.../runs/{run}/attempts/{n}/jobs` (falls back to `.../actions/jobs` filtered by run when missing), `.../actions/jobs/{id}/logs` (failed jobs only), `.../actions/workflows`, `.../actions/runners` (both tolerate 403/404). Swagger: `{GITEA_URL}/swagger.v1.json`.

Gitea quirks seen on 1.2x: the `Link` header can name another host (so it is not followed; `x-total-count` is used); `/actions/runs` lists only the latest attempt of each run; `/actions/runners` can be empty although jobs report a `runner_id`/`runner_name` (runners are also learned from jobs); never-started jobs carry `1970-01-01` times and `runner_id` 0 (stored as null).
