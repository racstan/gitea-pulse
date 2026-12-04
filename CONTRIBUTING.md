# Contributing

Thanks for helping. Report problems and ideas through the [issue forms](https://github.com/racstan/gitea-pulse/issues/new/choose); for code, open a pull request with tests for anything with logic. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Development

You need Node.js 22.13 or later. gitea-pulse uses Node's built-in `node:sqlite`, so there are no native dependencies; please keep it that way.

```bash
npm install
```

```bash
npm run typecheck && npm test && npm run build
```

`npm run build` compiles `src/` to `dist/`; `node dist/cli.js --help` lists the commands. The dashboard's page is plain files in `dashboard/`, served as they are. How each part works (sync, analysis, the dashboard and the MCP server) is in [docs/architecture](docs/architecture/overview.md).

Tests use vitest and run against recorded API answers in `test/fixtures/`; they never call a live Gitea. To record new ones from your own Gitea, run `scripts/record-fixtures.mjs`, which strips the token and auth headers. Read the recorded files before committing them, and never commit a token.

To try it against your own Gitea:

```bash
GITEA_URL=http://localhost:3000 GITEA_TOKEN=... node dist/cli.js sync --repo owner/name
```

```bash
node dist/cli.js serve
```

## The README's pictures and the demo video

They come from made-up sample history (`scripts/demo-data.mjs`: ten weeks of runs for `demo/web-shop`, `demo/api` and `demo/docs-site`), never from a real Gitea. `scripts/demo.mjs` syncs it through a fake Gitea, films the CLI, the dashboard and an agent using the MCP server in headless Chrome, and writes the GIFs and screenshots to `docs/media/`, plus `gitea-pulse-demo.mp4`, which is kept out of git. It needs playwright-core, Chrome and ffmpeg; see the top of the script:

```bash
npm run build && CHROME="C:/Program Files/Google/Chrome/Application/chrome.exe" node scripts/demo.mjs
```

## Releasing

Releases publish themselves from GitHub Actions ([release.yml](.github/workflows/release.yml)). Bump the version (here `0.2.0`) in `package.json` and `server.json` (its `version` and the npm package's `version`), add a `CHANGELOG.md` entry, commit, then tag and push:

```bash
git tag v0.2.0
```

```bash
git push origin main --tags
```

The workflow checks that the tag and both files agree, then publishes to npm through npm's trusted publishing (no token or one-time code) and to the official MCP Registry, signed in through GitHub. A version already published is skipped, so a failed run can simply be run again from the Actions tab.
