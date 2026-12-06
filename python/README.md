# gitea-pulse

Insights into Gitea Actions CI: flaky jobs, slow steps, failure causes, pass rates and runner load, from the command line, a local dashboard or an MCP server.

This is the Python package of [gitea-pulse](https://github.com/racstan/gitea-pulse): the same gitea-pulse as on npm, run with a bundled Node.js, so you do not need Node installed.

```sh
export GITEA_URL=http://localhost:3000
export GITEA_TOKEN=...            # a token with read access to repositories
uvx gitea-pulse sync              # pull CI history into ./gitea-pulse.sqlite
uvx gitea-pulse report            # flaky jobs, slow steps, failure causes, runner load
uvx gitea-pulse serve             # the same as a local web page at http://127.0.0.1:41873/
```

Or install it once with `pipx install gitea-pulse`. For an AI agent, the MCP server command is `uvx gitea-pulse mcp --db /absolute/path/gitea-pulse.sqlite`.

See the [full README](https://github.com/racstan/gitea-pulse#readme) for options and the MCP tools.

Free for personal use under PolyForm Noncommercial 1.0.0.
