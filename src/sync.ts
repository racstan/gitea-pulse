// Incremental sync: pulls runs (every attempt), jobs, steps and failed-job logs into the store.
import { computeSignature } from "./analysis/signature.js";
import { GiteaClient, GiteaError } from "./gitea/client.js";
import type { ApiRepo, ApiRun } from "./gitea/types.js";
import { Store, parseRunPath } from "./store/store.js";

export interface SyncOptions {
  /** Sync only this "owner/name" repository. */
  repo?: string | undefined;
  /** Ignore the stored high-water mark and look at every run again. */
  full?: boolean | undefined;
  log?: (line: string) => void;
  now?: () => Date;
}

export interface RepoSyncResult {
  repo: string;
  newRuns: number;
  refreshedRuns: number;
  attempts: number;
  jobs: number;
  logs: number;
  error?: string;
}

export async function syncAll(client: GiteaClient, store: Store, options: SyncOptions = {}): Promise<RepoSyncResult[]> {
  const log = options.log ?? (() => {});
  let repos: ApiRepo[] = await client.listRepos();
  if (options.repo) {
    const found = repos.find((r) => r.full_name === options.repo);
    repos = [found ?? { id: 0, name: options.repo.split("/")[1] ?? options.repo, full_name: options.repo }];
  } else {
    repos = repos.filter((r) => r.has_actions !== false);
  }
  const results: RepoSyncResult[] = [];
  for (const r of repos) {
    store.upsertRepo(r);
    let result: RepoSyncResult;
    try {
      result = await syncRepo(client, store, r.full_name, options);
      log(formatProgress(result));
    } catch (err) {
      result = { repo: r.full_name, newRuns: 0, refreshedRuns: 0, attempts: 0, jobs: 0, logs: 0, error: (err as Error).message };
      log(`${r.full_name}: failed (${result.error})`);
    }
    results.push(result);
  }
  return results;
}

export function formatProgress(r: RepoSyncResult): string {
  if (r.newRuns + r.refreshedRuns + r.attempts === 0) return `${r.repo}: up to date`;
  const parts = [`${r.newRuns} new run${r.newRuns === 1 ? "" : "s"}`];
  if (r.refreshedRuns) parts.push(`${r.refreshedRuns} refreshed`);
  parts.push(`${r.jobs} job${r.jobs === 1 ? "" : "s"}`, `${r.logs} failed log${r.logs === 1 ? "" : "s"}`);
  return `${r.repo}: ${parts.join(", ")}`;
}

export async function syncRepo(client: GiteaClient, store: Store, repo: string, options: SyncOptions = {}): Promise<RepoSyncResult> {
  const now = options.now ?? (() => new Date());
  const result: RepoSyncResult = { repo, newRuns: 0, refreshedRuns: 0, attempts: 0, jobs: 0, logs: 0 };
  const mark = options.full ? 0 : store.getSyncState(repo).last_run_id;
  const unfinished = store.unfinishedRuns(repo);
  const handled = new Set<string>();
  let highest = store.getSyncState(repo).last_run_id;

  // Newest first, so we can stop at the first page that holds nothing past the mark.
  for await (const page of client.runPages(repo)) {
    let allKnown = true;
    for (const run of page) {
      highest = Math.max(highest, run.id);
      if (run.id > mark) {
        allKnown = false;
        await ingestRun(client, store, repo, run, result);
        result.newRuns++;
      } else if (needsRefresh(store, repo, run)) {
        await ingestRun(client, store, repo, run, result);
        result.refreshedRuns++;
      }
      handled.add(`${run.id}:${run.run_attempt}`);
    }
    if (allKnown) break;
  }

  // Runs that were still going last time and fell off the scanned pages.
  for (const u of unfinished) {
    if (handled.has(`${u.run_id}:${u.attempt}`)) continue;
    const run = await client.getRunAttempt(repo, u.run_id, u.attempt);
    await ingestAttempt(client, store, repo, run, result);
    result.refreshedRuns++;
  }

  store.setSyncState(repo, highest, now().toISOString());
  return result;
}

function needsRefresh(store: Store, repo: string, run: ApiRun): boolean {
  const stored = store.getRun(repo, run.id, run.run_attempt);
  return !stored || stored.status !== "completed" || stored.conclusion !== (run.conclusion ?? null);
}

/** Stores every attempt of a run: the listing gives only the latest, earlier ones are fetched. */
async function ingestRun(client: GiteaClient, store: Store, repo: string, run: ApiRun, result: RepoSyncResult): Promise<void> {
  for (let n = 1; n < run.run_attempt; n++) {
    if (store.getRun(repo, run.id, n)?.status === "completed") continue;
    await ingestAttempt(client, store, repo, await client.getRunAttempt(repo, run.id, n), result);
  }
  await ingestAttempt(client, store, repo, run, result);
}

async function ingestAttempt(client: GiteaClient, store: Store, repo: string, run: ApiRun, result: RepoSyncResult): Promise<void> {
  const jobs = await client.listAttemptJobs(repo, run.id, run.run_attempt);
  const { workflow } = parseRunPath(run);
  store.transaction(() => {
    store.upsertRun(repo, run);
    for (const job of jobs) store.upsertJob(repo, workflow, job);
  });
  result.attempts++;
  result.jobs += jobs.length;
  // Logs only for failed jobs, and only once.
  for (const jobId of store.failedJobsWithoutSignature(repo, run.id, run.run_attempt)) {
    try {
      const sig = computeSignature(await client.getJobLog(repo, jobId));
      store.saveFailure(jobId, repo, sig.signature, sig.sample);
      result.logs++;
    } catch (err) {
      if (!(err instanceof GiteaError) || err.status !== 404) throw err; // logs may be expired or removed
    }
  }
}
