# Architecture overview

- `src/cli.ts`: the `gitea-pulse` command (sync, report; later serve, mcp, digest).
- `src/gitea/`: Gitea API client (pagination, retry, rate cap).
- `src/store/`: SQLite schema and access through `node:sqlite`.
- `src/sync.ts`: incremental sync, high-water mark per repo.
- `src/analysis/`: flaky detection, failure signatures, slowness, pass rate, queue and runner load.

## Gitea API used

`/repos/search`, `/repos/{o}/{r}/actions/runs`, `.../runs/{run}/attempts/{n}/jobs`, `.../actions/jobs`, `.../actions/jobs/{id}/logs`, `.../runs/{run}/artifacts`, `.../actions/workflows`, `.../actions/runners`. Swagger: `{GITEA_URL}/swagger.v1.json`.
