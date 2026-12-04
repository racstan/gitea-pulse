// Typed Gitea API client: token header, page/limit pagination, retry with backoff on 429/5xx,
// and a minimum gap between requests so a sync never hammers the server.
import type { ApiJob, ApiRepo, ApiRun, ApiRunner, ApiWorkflow } from "./types.js";

export interface ClientOptions {
  /** Gitea root URL, with or without a trailing /api/v1. */
  baseUrl: string;
  token?: string | undefined;
  fetch?: typeof fetch;
  /** Minimum milliseconds between two requests. Default 100. */
  minGapMs?: number;
  /** Retries after the first attempt for 429, 5xx and network errors. Default 4. */
  maxRetries?: number;
  /** First backoff delay; doubles each retry. Default 500. */
  backoffMs?: number;
  /** Items per page. Gitea caps this at 50 by default. */
  pageSize?: number | undefined;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class GiteaError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
  ) {
    super(message);
    this.name = "GiteaError";
  }
}

type Query = Record<string, string | number | boolean | undefined>;

export function normalizeBaseUrl(url: string): string {
  const trimmed = url.replace(/\/+$/, "");
  return trimmed.endsWith("/api/v1") ? trimmed : `${trimmed}/api/v1`;
}

export class GiteaClient {
  private readonly base: string;
  private readonly token: string | undefined;
  private readonly doFetch: typeof fetch;
  private readonly minGap: number;
  private readonly maxRetries: number;
  private readonly backoff: number;
  readonly pageSize: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private readonly jobCache = new Map<string, ApiJob[]>();

  constructor(options: ClientOptions) {
    this.base = normalizeBaseUrl(options.baseUrl);
    this.token = options.token;
    this.doFetch = options.fetch ?? fetch;
    this.minGap = options.minGapMs ?? 100;
    this.maxRetries = options.maxRetries ?? 4;
    this.backoff = options.backoffMs ?? 500;
    this.pageSize = options.pageSize ?? 50;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = options.now ?? Date.now;
  }

  /** One GET with throttling and retries. Throws GiteaError for non-2xx answers. */
  async request(path: string, query: Query = {}): Promise<Response> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.token) headers.authorization = `token ${this.token}`;

    for (let attempt = 0; ; attempt++) {
      const wait = this.lastRequestAt + this.minGap - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastRequestAt = this.now();
      let res: Response | undefined;
      try {
        res = await this.doFetch(url, { headers });
      } catch (err) {
        if (attempt >= this.maxRetries) throw new GiteaError(`network error: ${(err as Error).message}`, 0, path);
      }
      if (res) {
        if (res.ok) return res;
        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= this.maxRetries) {
          throw new GiteaError(`HTTP ${res.status} for ${path}`, res.status, path);
        }
        const retryAfter = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.backoff * 2 ** attempt);
      } else {
        await this.sleep(this.backoff * 2 ** attempt);
      }
    }
  }

  private async json<T>(path: string, query?: Query): Promise<T> {
    return (await this.request(path, query)).json() as Promise<T>;
  }

  /**
   * Yields one page at a time. Stops on a short page or when x-total-count says there is no more
   * (the Link header is not followed: behind a proxy it can point at another host).
   */
  async *pages<T>(path: string, pick: (body: any) => T[], query: Query = {}): AsyncGenerator<T[]> {
    for (let page = 1; ; page++) {
      const res = await this.request(path, { ...query, page, limit: this.pageSize });
      const items = pick(await res.json());
      if (items.length > 0) yield items;
      const total = Number(res.headers.get("x-total-count"));
      const done = items.length < this.pageSize || (Number.isFinite(total) && total > 0 && page * this.pageSize >= total);
      if (done) return;
    }
  }

  private async collect<T>(path: string, pick: (body: any) => T[], query?: Query): Promise<T[]> {
    const all: T[] = [];
    for await (const page of this.pages(path, pick, query)) all.push(...page);
    return all;
  }

  listRepos(): Promise<ApiRepo[]> {
    return this.collect<ApiRepo>("/repos/search", (b) => b.data ?? []);
  }

  /** Workflow runs, newest first. Only the latest attempt of each run is listed. */
  runPages(repo: string): AsyncGenerator<ApiRun[]> {
    return this.pages<ApiRun>(`/repos/${repo}/actions/runs`, (b) => b.workflow_runs ?? []);
  }

  getRunAttempt(repo: string, runId: number, attempt: number): Promise<ApiRun> {
    return this.json<ApiRun>(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}`);
  }

  /**
   * Jobs of one run attempt. Uses /runs/{run}/attempts/{n}/jobs and, on servers without it (404),
   * falls back to the repo-wide /actions/jobs list filtered by run and attempt.
   */
  async listAttemptJobs(repo: string, runId: number, attempt: number): Promise<ApiJob[]> {
    try {
      return await this.collect<ApiJob>(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs`, (b) => b.jobs ?? []);
    } catch (err) {
      if (!(err instanceof GiteaError) || err.status !== 404) throw err;
      let all = this.jobCache.get(repo);
      if (!all) {
        all = await this.collect<ApiJob>(`/repos/${repo}/actions/jobs`, (b) => b.jobs ?? []);
        this.jobCache.set(repo, all);
      }
      return all.filter((j) => j.run_id === runId && j.run_attempt === attempt);
    }
  }

  async getJobLog(repo: string, jobId: number): Promise<string> {
    return (await this.request(`/repos/${repo}/actions/jobs/${jobId}/logs`)).text();
  }

  /** Empty when the server has no such endpoint (404) or the token cannot see it. */
  async listWorkflows(repo: string): Promise<ApiWorkflow[]> {
    return this.optional(() => this.json<{ workflows?: ApiWorkflow[] }>(`/repos/${repo}/actions/workflows`).then((b) => b.workflows ?? []));
  }

  async listRunners(repo: string): Promise<ApiRunner[]> {
    return this.optional(() => this.json<{ runners?: ApiRunner[] }>(`/repos/${repo}/actions/runners`).then((b) => b.runners ?? []));
  }

  private async optional<T>(fn: () => Promise<T[]>): Promise<T[]> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof GiteaError && [403, 404].includes(err.status)) return [];
      throw err;
    }
  }
}
