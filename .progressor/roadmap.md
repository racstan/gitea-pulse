# Roadmap

## Goals

- [/] [Sync + report CLI working against my Gitea](goals/sync-report-cli.md) ^sync-report-cli
  - outcome: `gitea-pulse sync` pulls run/job/step history incrementally from the local Gitea into SQLite, and `gitea-pulse report` prints flaky jobs, slowest jobs/steps with trend, top failure causes, pass rates and queue/runner load for root/Bindery and the other repos.
  - claimed by: s-d84642 (pid 27912) on homepc since 2026-12-04T04:03:40.751Z
  - added: 2026-12-04T04:03:40.744Z by AI
  - updated: 2026-12-04T04:03:40.751Z by AI
- [ ] [Local dashboard (gitea-pulse serve)](goals/dashboard.md) ^dashboard
  - outcome: `gitea-pulse serve` opens a local web page with per-repo charts, failure groups and runner usage, read from the SQLite file.
  - estimate: 10h
  - waits on: sync-report-cli
  - added: 2026-12-04T04:03:48.646Z by AI
  - updated: 2026-12-04T04:03:48.652Z by AI
- [ ] [MCP server for AI agents](goals/mcp-server.md) ^mcp-server
  - outcome: An MCP server answers "why did run X fail", "is job Y flaky" and "slowest steps in repo Z", so an agent checks before re-running CI.
  - estimate: 6h
  - waits on: sync-report-cli
  - added: 2026-12-04T04:03:48.767Z by AI
  - updated: 2026-12-04T04:03:48.772Z by AI
- [ ] [Weekly Markdown digest](goals/weekly-digest.md) ^weekly-digest
  - outcome: `gitea-pulse digest` writes a weekly "what broke and why" Markdown digest, optionally posted as a Gitea issue.
  - estimate: 4h
  - waits on: sync-report-cli
  - added: 2026-12-04T04:03:48.885Z by AI
  - updated: 2026-12-04T04:03:48.889Z by AI
- [ ] [Publish gitea-pulse to npm](goals/npm-publish.md) ^npm-publish
  - outcome: gitea-pulse 0.1.0 is on npm via trusted publishing, with README, license and a release workflow; published only after the Developer says yes.
  - estimate: 3h
  - waits on: sync-report-cli
  - added: 2026-12-04T04:03:48.976Z by AI
  - updated: 2026-12-04T04:03:48.981Z by AI
