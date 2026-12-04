# Sync

`gitea-pulse sync [--repo o/r] [--full] [--db file] [--url url]` (`src/sync.ts`).

Per repo, one at a time, requests spaced at least 100 ms apart:

1. Read the stored high-water mark (`sync_state.last_run_id`, the highest run id seen) and the runs still unfinished last time.
2. Page `actions/runs` newest first. A run with an id above the mark is new and is ingested. A run at or below it is ingested again only if it is not stored as completed or its conclusion changed (a re-run adds an attempt). Stop after the first page with nothing above the mark.
3. Unfinished runs that fell off the scanned pages are fetched directly by run and attempt.
4. Ingest a run: every attempt (the listing returns only the latest; earlier ones come from `runs/{id}/attempts/{n}`), then its jobs and steps from `attempts/{n}/jobs`, in one transaction. A failed job without a stored signature gets its log fetched once and a signature saved (`failures`). Logs are never fetched for other jobs.
5. Store the new mark and sync time.

Everything is an upsert keyed by run/attempt or job id, so repeating a sync is safe. With nothing new, a sync costs one request per repo (plus the repo list). `--full` ignores the mark.

Known limit: a re-run of a run older than the mark is noticed only when its page is scanned; use `--full` now and then if you re-run old runs a lot.

One repo failing (no access, server error after retries) is reported on its line and the others still sync; the exit code is then 1.
