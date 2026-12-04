# Security

## Reporting a security problem

Please report security problems privately, so they can be fixed before anyone else learns about them:

1. Open the [**Security** tab](https://github.com/racstan/gitea-pulse/security) of this repository.
2. Choose **Report a vulnerability** and describe what you found, with the steps to reproduce it if you can.

Only the maintainer sees the report. You'll get a reply there, usually within a few days, and credit in the changelog when the fix is released if you'd like it.

Please don't report security problems in public issues. Everything else (bugs, setup trouble, ideas) is welcome in [GitHub issues](https://github.com/racstan/gitea-pulse/issues).

## Supported versions

Fixes go into the latest release. Update with `npm install -g gitea-pulse@latest`, or run `npx gitea-pulse@latest`.

## What gitea-pulse does with your data

gitea-pulse runs on your own computer and talks only to the Gitea you point it at.

- **Your token** is read from `GITEA_TOKEN` and sent only to your Gitea's API. It is never printed and never written to the database. Give it read access to repositories and nothing more.
- **Your CI history** (runs, jobs, steps and the error lines of failed jobs' logs) is stored in a local SQLite file, `./gitea-pulse.sqlite` unless you pass `--db`. It can hold parts of your build logs, so treat it like them. Nothing is sent anywhere else.
- **The dashboard** (`gitea-pulse serve`) listens on `127.0.0.1` only. It has no login: if you pass `--host` to open it to a network, anything on that network can read your CI history, so do that only on a network you trust.
- **The MCP server** (`gitea-pulse mcp`) runs on stdio for the AI app that starts it and answers from the same SQLite file. Its `sync_repo` tool fetches new runs from your Gitea with the same token.
