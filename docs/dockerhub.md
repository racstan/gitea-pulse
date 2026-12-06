# gitea-pulse

**Insights into Gitea Actions CI: flaky jobs, slow steps, failure causes, pass rates and runner load.**

gitea-pulse pulls the run history of your Gitea Actions into a SQLite file and shows it as a CLI report, a local dashboard, or an MCP server an AI agent can ask ("why did run X fail?", "is job Y flaky?").

Free for personal use under the [PolyForm Noncommercial License 1.0.0](https://github.com/racstan/gitea-pulse/blob/main/LICENSE.md). Source and full docs: https://github.com/racstan/gitea-pulse

History is kept in `/data/gitea-pulse.sqlite`, so mount a volume on `/data`. Inside the container `localhost` is the container itself, so point `GITEA_URL` at your Gitea by its real address (for a Gitea on the same computer: `http://host.docker.internal:3000`).

```sh
# 1. pull history (token needs read access to repositories)
docker run --rm -v gitea-pulse-data:/data -e GITEA_URL=http://host.docker.internal:3000 -e GITEA_TOKEN=... rachitasthana/gitea-pulse sync

# 2. print the report
docker run --rm -v gitea-pulse-data:/data rachitasthana/gitea-pulse report

# 3. the dashboard (the default command), at http://localhost:41873
docker run --rm -v gitea-pulse-data:/data -p 127.0.0.1:41873:41873 rachitasthana/gitea-pulse
```

The dashboard has no login, so publish its port on `127.0.0.1` only, as above. It answers only requests that name `localhost`.

**As an MCP server** (stdio), in your AI app's MCP settings:

```json
{
  "mcpServers": {
    "gitea-pulse": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-v", "gitea-pulse-data:/data",
        "-e", "GITEA_URL=http://host.docker.internal:3000", "-e", "GITEA_TOKEN=...",
        "rachitasthana/gitea-pulse", "mcp"]
    }
  }
}
```
