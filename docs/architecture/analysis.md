# Analysis

Each analysis is `fn(db, { repo?, since? })` returning plain data (no formatting), in `src/analysis/`. `since` is an ISO timestamp compared with job start (run creation for pass rate). `buildReport(store, { repo, since, limit })` bundles them as `ReportData`; `--json` prints it as is.

- **Flaky** (`flaky.ts`): outcomes (success/failure) are grouped by repo + commit + workflow + job name and ordered by run and attempt. A group is a flake when a failure is followed by a success. Per job: flakes / commits it ran on.
- **Slowness** (`slowness.ts`): p50/p95 (linear interpolation) of duration per job and per step, successful ones only, plus a weekly median series (weeks start Monday, UTC) and the percent change from the first to the last week.
- **Failures** (`failures.ts`, `signature.ts`): the log of every failed job is reduced to a signature. The runner prints the failing step's output just before its `Failure - <step>` line, so the last 60 lines before it are searched for lines matching error/fail/exception/exit code and similar, skipping runner wrapper lines and stack frames. The first and last of those (at most 3) are normalised (ANSI, timestamps, URLs, paths, uuids, hashes, temp names, numbers) and hashed (16 hex chars of sha256). With no match the signature is the failed step's name. Groups carry count, repos, jobs, first/last seen and a readable sample.
- **Pass rate** (`passrate.ts`): per repo, branch and workflow. A run counts once, by its final attempt. Rate is success / (success + failure); cancelled runs are counted but excluded from the rate. Branch comes from the run path or the pull request head.
- **Queue wait** (`queue.ts`): job `started_at` minus `created_at`, p50/p95 overall and per repo.
- **Runner load** (`queue.ts`): jobs and busy seconds (job start to end) per runner, active days, busiest day, and a per-day list. Runner names come from the jobs, since the runners endpoint can be empty.

Add a new analysis as its own file with this shape, export it from `index.ts`, add it to `buildReport` and a section to `report.ts`.
