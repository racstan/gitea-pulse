# Changelog

All notable changes to gitea-pulse.

## 0.1.0 · First release: CI insights for your own Gitea Actions

gitea-pulse reads your Gitea Actions history into a small local SQLite file and tells you which jobs are flaky, which steps are getting slower, what your failures have in common and how busy your runners are. It needs Node.js 22.13 or later and a Gitea token that can read your repositories.

- **`gitea-pulse sync`** pulls run, job and step history (and the error lines of failed jobs' logs) from the Gitea API for every repository the token can see, or one with `--repo owner/name`. The first sync reads all history; later syncs only fetch what is new, and requests are spaced out to stay well under the API's rate limits. The token is only sent to your Gitea and never printed.
- **`gitea-pulse report`** prints flaky jobs, the slowest jobs and steps with p50, p95 and their 14-day trend, the most common failure causes, the steps that fail most, pass rate per repository, branch and workflow, how long the default branch stayed red, runner time lost to failures and re-runs, queue wait and runner load. `--json` gives the same data for scripts.
- **`gitea-pulse serve`** opens a local dashboard at `http://127.0.0.1:41873/` with charts per repository, failure groups, red spells, time lost and runner usage, in light and dark. It listens only on your own computer unless you pass `--host`.
- **`gitea-pulse mcp`** is an MCP server on stdio, so an AI agent can ask why a run failed, whether a job is flaky, what got slower or what fails most before it hits re-run. Tools: `run_failure`, `job_flakiness`, `slowest`, `failure_groups`, `pass_rate`, `time_lost`, `repos` and `sync_repo`.
- Free for personal and other noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md); [ask for a commercial license](https://github.com/racstan/gitea-pulse/issues/new?template=commercial_license.yml) for anything else.
