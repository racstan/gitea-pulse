<!-- progressor:start -->
## Progressor

This project keeps its plan with Progressor, an MCP server. The plan is in `.progressor/`: change it only through the Progressor tools, never by editing those files. Call `get_status` at the start of a conversation and after your context is compressed, keep the Tasks up to date as you work, and declare a Detour (`start_detour`) before doing anything that is not the current Task.
<!-- progressor:end -->

## gitea-pulse

TypeScript npm package (ESM, Node >= 22.13): CLI, local dashboard and MCP server for Gitea Actions CI insights.

- SQLite only through Node's built-in `node:sqlite`; no native dependencies.
- Tests: vitest, against recorded API fixtures in `test/fixtures/`; tests never call a live Gitea.
- Never print or commit `GITEA_TOKEN`. Fixtures are recorded by `scripts/record-fixtures.mjs`, which strips auth.
- Local Gitea for development: `http://localhost:3030/api/v1` (not gitea.local). Token: Windows user env var `GITEA_TOKEN`.
- Check: `npm run typecheck && npm test && npm run build`.
- How each area works: `docs/architecture/<area>.md` (start with `overview.md`).
