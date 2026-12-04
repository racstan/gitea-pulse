// The MCP server: lets an AI agent ask about CI (why a run failed, is a job flaky, what is slow)
// before it re-runs anything. Tools read the local SQLite store through the analyses; answers are
// short plain text. stdout is the MCP channel, so nothing here may print to it.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { failingSteps, flakeHistory, jobNames, lostTime, parseSince, passRates, redSpells, repoSummaries, runFailure, slowJobs, slowSteps, topFailures } from "../analysis/index.js";
import { GiteaClient } from "../gitea/client.js";
import { VERSION } from "../index.js";
import type { Store } from "../store/store.js";
import { formatProgress, syncAll } from "../sync.js";
import { failureGroupsText, flakinessText, passRateText, reposText, runFailureText, slowestText, timeLostText } from "./format.js";

export interface McpOptions {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Request spacing for sync_repo; tests set 0. */
  minGapMs?: number;
}

/** A wrong-input problem: its message goes to the agent as is, so it says what to do. */
class UserError extends Error {}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true as const });

/** "https://gitea/o/r/actions/runs/12/jobs/0" -> 12; "#12", "12" and 12 too. */
export function parseRunRef(run: number | string): number {
  if (typeof run === "number") return run;
  const m = run.match(/\/runs\/(\d+)/) ?? run.match(/(\d+)\D*$/);
  if (!m) throw new UserError(`Cannot read a run number from "${run}". Give the number shown in Gitea (like 12) or the run's URL.`);
  return Number(m[1]);
}

/** Edit distance, for suggesting job names. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

function closest(name: string, names: string[], n = 5): string[] {
  const q = name.toLowerCase();
  const score = (c: string) => (c.toLowerCase().includes(q) || q.includes(c.toLowerCase()) ? 0 : distance(q, c.toLowerCase()) + 1);
  return [...names].sort((a, b) => score(a) - score(b) || a.localeCompare(b)).slice(0, n);
}

export function createMcpServer(store: Store, opts: McpOptions = {}): McpServer {
  const db = store.db;
  const env = opts.env ?? process.env;
  const now = () => opts.now?.() ?? new Date();
  const server = new McpServer({ name: "gitea-pulse", version: VERSION });

  const knownRepos = () => (db.prepare("SELECT full_name AS r FROM repos UNION SELECT repo FROM runs ORDER BY 1").all() as Array<{ r: string }>).map((x) => x.r);
  const needRepo = (repo: string) => {
    const known = knownRepos();
    if (known.includes(repo)) return;
    throw new UserError(
      known.length === 0
        ? `No data stored yet, so "${repo}" is unknown. Call sync_repo with repo: "${repo}" first.`
        : `Unknown repo "${repo}". Stored repos: ${known.slice(0, 10).join(", ")}${known.length > 10 ? ", …" : ""}. Use one of these, or call sync_repo to add it.`,
    );
  };
  const since = (s: string | undefined) => {
    try {
      return s === undefined ? undefined : parseSince(s, now());
    } catch {
      throw new UserError(`Cannot read since "${s}". Use 30d, 12h, 2w, 3m or a date like 2026-01-31.`);
    }
  };
  const scopeText = (repo: string | undefined, s: string | undefined) => `${repo ? ` in ${repo}` : ""}${s ? ` since ${s.slice(0, 10)}` : ""}`;

  /** Runs a tool body; a UserError becomes a short isError answer, anything else a one-line error. */
  const tool = <A>(body: (args: A) => string | Promise<string>) => async (args: A) => {
    try {
      return text(await body(args));
    } catch (err) {
      return fail(err instanceof UserError ? err.message : `Error: ${(err as Error).message}`);
    }
  };

  const repoArg = z.string().describe('Repository as "owner/name".');
  const sinceArg = z.string().optional().describe("Only recent history: 30d, 12h, 2w, 3m or a date like 2026-01-31. Default: all.");
  const limitArg = z.number().int().min(1).max(25).optional().describe("How many rows to list (default 5).");

  server.registerTool(
    "run_failure",
    {
      title: "Why a run failed",
      description: "Why a CI run failed: failed jobs and steps, error lines, and whether the same failure or flakiness is seen elsewhere. Call it before re-running a failed run.",
      inputSchema: {
        repo: repoArg,
        run: z.union([z.number().int(), z.string()]).describe("Run number shown in Gitea (like 12) or the run's URL."),
        attempt: z.number().int().min(1).optional().describe("Attempt of a re-run; default the latest."),
      },
    },
    tool(({ repo, run, attempt }: { repo: string; run: number | string; attempt?: number | undefined }) => {
      needRepo(repo);
      const n = parseRunRef(run);
      const r = runFailure(db, repo, n, attempt);
      if (!r) throw new UserError(`Run ${n}${attempt ? ` attempt ${attempt}` : ""} is not stored for ${repo}. If it is new, call sync_repo first; otherwise check the number.`);
      return runFailureText(r);
    }),
  );

  server.registerTool(
    "job_flakiness",
    {
      title: "Is a job flaky",
      description: "Whether a job is flaky (failed, then passed on the same commit) with its recent flakes. Call it to decide if a failing job is worth re-running.",
      inputSchema: { repo: repoArg, job: z.string().describe("Job name as shown in Gitea."), workflow: z.string().optional().describe("Workflow file, like ci.yml; default every workflow.") },
    },
    tool(({ repo, job, workflow }: { repo: string; job: string; workflow?: string | undefined }) => {
      needRepo(repo);
      const h = flakeHistory(db, { repo, job, workflow });
      if (h.commits === 0) {
        const names = jobNames(db, repo);
        throw new UserError(names.length ? `No job named "${job}"${workflow ? ` in ${workflow}` : ""} in ${repo}. Closest names: ${closest(job, names).join(", ")}.` : `No jobs stored for ${repo}. Call sync_repo first.`);
      }
      return flakinessText(h);
    }),
  );

  server.registerTool(
    "slowest",
    {
      title: "Slowest jobs and steps",
      description: "The slowest jobs and steps of a repo with p50, p95 and a trend (last 14 days' median vs the 14 before, shown only with 5+ runs in each). Call it when CI feels slow or before optimising a pipeline.",
      inputSchema: { repo: repoArg, since: sinceArg, limit: limitArg },
    },
    tool(({ repo, since: s, limit }: { repo: string; since?: string | undefined; limit?: number | undefined }) => {
      needRepo(repo);
      const f = { repo, since: since(s), asOf: now().toISOString() };
      return slowestText(repo, slowJobs(db, f), slowSteps(db, f), limit ?? 5, f.since);
    }),
  );

  server.registerTool(
    "failure_groups",
    {
      title: "Top failure causes",
      description: "The steps that fail most and the most common failure causes (grouped by error lines) with count, repos, jobs and a sample. Call it to see what breaks CI most.",
      inputSchema: { repo: repoArg.optional(), since: sinceArg, limit: limitArg },
    },
    tool(({ repo, since: s, limit }: { repo?: string | undefined; since?: string | undefined; limit?: number | undefined }) => {
      if (repo) needRepo(repo);
      const f = { repo, since: since(s) };
      return failureGroupsText(topFailures(db, f), limit ?? 5, scopeText(repo, f.since), failingSteps(db, f));
    }),
  );

  server.registerTool(
    "pass_rate",
    {
      title: "Pass rate",
      description: "Run pass rate per repo, whether the default branch is red now and how long it stayed red, and the weakest branches and workflows. Call it to judge how healthy CI is.",
      inputSchema: { repo: repoArg.optional(), since: sinceArg },
    },
    tool(({ repo, since: s }: { repo?: string | undefined; since?: string | undefined }) => {
      if (repo) needRepo(repo);
      const f = { repo, since: since(s) };
      return passRateText(passRates(db, f), scopeText(repo, f.since), 5, redSpells(db, { ...f, asOf: now().toISOString() }));
    }),
  );

  server.registerTool(
    "time_lost",
    {
      title: "Runner time lost",
      description: "Runner time spent on failed jobs and on attempts a re-run replaced, per repo and job. Call it to see what failures and flaky re-runs cost.",
      inputSchema: { repo: repoArg.optional(), since: sinceArg, limit: limitArg },
    },
    tool(({ repo, since: s, limit }: { repo?: string | undefined; since?: string | undefined; limit?: number | undefined }) => {
      if (repo) needRepo(repo);
      const f = { repo, since: since(s) };
      return timeLostText(lostTime(db, f), scopeText(repo, f.since), limit ?? 5);
    }),
  );

  server.registerTool(
    "repos",
    { title: "Stored repositories", description: "The repositories in the database with run counts and last sync time. Call it to find the exact repo names the other tools need.", inputSchema: {} },
    tool(() => {
      const synced = new Map((db.prepare("SELECT repo, last_sync_at FROM sync_state").all() as Array<{ repo: string; last_sync_at: string | null }>).map((r) => [r.repo, r.last_sync_at]));
      return reposText(repoSummaries(db).map((r) => ({ ...r, lastSyncAt: synced.get(r.repo) ?? null })));
    }),
  );

  server.registerTool(
    "sync_repo",
    {
      title: "Sync a repository",
      description: "Pull the latest runs of one repo from Gitea (uses GITEA_URL and GITEA_TOKEN). Call it first when answers may be stale or a run or repo is unknown.",
      inputSchema: { repo: repoArg, full: z.boolean().optional().describe("Look at every run again, not only new ones.") },
    },
    tool(async ({ repo, full }: { repo: string; full?: boolean | undefined }) => {
      if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new UserError(`"${repo}" is not a repository name. Use owner/name.`);
      const client = new GiteaClient({ baseUrl: env.GITEA_URL ?? "http://localhost:3000", token: env.GITEA_TOKEN, fetch: opts.fetch, minGapMs: opts.minGapMs });
      const [result] = await syncAll(client, store, { repo, full, log: () => {}, ...(opts.now ? { now: opts.now } : {}) });
      if (!result) throw new UserError(`Nothing synced for ${repo}. Check the name and that GITEA_TOKEN can read it.`);
      if (result.error) throw new UserError(`Sync of ${repo} failed: ${result.error}. Check GITEA_URL and GITEA_TOKEN in the server's environment.`);
      return formatProgress(result);
    }),
  );

  return server;
}
