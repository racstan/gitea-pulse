# Dashboard

`gitea-pulse serve` (in `src/cli.ts`) opens the SQLite file and starts `createDashboardServer` from `src/server/server.ts`: a `node:http` server with no dependencies, bound to `127.0.0.1:41873` by default (`--host`, `--port`). It only reads the database, so `sync` can run beside it; the page shows new data on reload.

## Server

- Static files come from `dashboard/` at the package root (`index.html`, `app.js`, `style.css`, `theme.js`, `favicon.svg`), found with `new URL("../../dashboard/", import.meta.url)`, which works from `src/server` (tests) and `dist/server` (the package). Only those paths are served; `package.json` `files` ships the folder.
- JSON endpoints take `repo` and `since` (same forms as `--since`: `30d`, `2w`, a date):
  - `/api/summary`: one row per repo (`repoSummaries`): runs, jobs, failed jobs, pass rate, latest run.
  - `/api/report`: `buildReport`, with `limit` (default 20) and `minRuns` (default 3).
  - `/api/history`: `runHistory`, runs per repo and week (passed, failed, cancelled, median run time).
  - `/api/runners`: `runnerLoad` in full (every runner-day, not cut by `limit`).
- Bad parameters answer 400 with `{ error }`, unknown paths 404, non-GET 405. When bound to a loopback address, a request whose `Host` is not loopback gets 403 (DNS rebinding). Every answer has `cache-control: no-store` and a CSP of `'self'` only, so the page may not use inline scripts or `style` attributes (set styles through `el.style`).
- `handle()` is exported for tests; `test/server.test.ts` runs the real server on port 0 against fixture data.

## Page

Plain HTML, CSS and an ES module, no build step. Look and feel follow `DESIGN.md` (the NertiaKit house design, copied from the design-md collection; colours are CSS variables in `style.css`, light and dark). `theme.js` runs in `<head>` to set the theme before first paint; the choice (Light, Dark, System) is kept in `localStorage`.

`app.js` fetches the four endpoints at once and draws:

- overview tiles (including runner time lost and whether the default branch is red now), a repo table (all-repos view; a name filters to that repo),
- per repo: stacked bars of runs per week (passed, failed, cancelled or other) and a line of the median run time,
- default branch red spells, the steps that fail most (top cause on one line, full text on hover), failure groups with their sample error lines,
- runner time lost: tiles, then per job a stacked meter of failed and re-run time against the job's whole time,
- per runner: busy, job time, peak, and busy hours per day for the last 30 days with data,
- flaky and slowest job tables.

Charts are inline SVG built by `barChart` and `lineChart`: one y axis, four nice steps, bars with 4px rounded tops and 2px gaps, hover and keyboard-focus tooltips on wide hit areas, a legend, and a "Show as table" view under each. Mark colours (`--mark-*`) were checked for colour-blind separation on both surfaces: passed is blue, failed red, other grey. Filters live in the URL (`?repo=&since=`). Every view has loading (skeletons), empty and error (Try again) states.
