// A fake Gitea that replays test/fixtures/ through an injectable fetch. No network.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const dir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "fixtures");
const json = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), "utf8")) as T;

export interface Fixtures {
  runs: any[];
  jobs: any[];
  repos: any[];
  workflows: any[];
  runners: any[];
  logs: Record<string, string>;
}

export function loadFixtures(): Fixtures {
  const logs: Record<string, string> = {};
  for (const f of readdirSync(join(dir, "logs"))) logs[f.replace(/\.txt$/, "")] = readFileSync(join(dir, "logs", f), "utf8");
  return { runs: json("runs.json"), jobs: json("jobs.json"), repos: json("repos.json"), workflows: json("workflows.json"), runners: json("runners.json"), logs };
}

export interface FakeGitea {
  fetch: typeof fetch;
  /** Every request path (with query) in order. */
  calls: string[];
  /** Make the next N requests answer with this status first. */
  failNext(status: number, times: number, headers?: Record<string, string>): void;
  /** Pretend the attempts/jobs endpoint does not exist. */
  noAttemptJobs: boolean;
  fixtures: Fixtures;
}

export function fakeGitea(fixtures: Fixtures = loadFixtures(), repoName = "demo/app"): FakeGitea {
  const calls: string[] = [];
  let pending: { status: number; times: number; headers: Record<string, string> } | undefined;
  const state = { noAttemptJobs: false };
  const reply = (body: unknown, total?: number) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...(total === undefined ? {} : { "x-total-count": String(total) }) } });
  const page = <T>(items: T[], q: URLSearchParams) => {
    const limit = Number(q.get("limit") ?? 50);
    const p = Number(q.get("page") ?? 1);
    return { slice: items.slice((p - 1) * limit, p * limit), total: items.length };
  };
  const latest = () => {
    const best = new Map<number, any>();
    for (const r of fixtures.runs) if (!best.has(r.id) || best.get(r.id).run_attempt < r.run_attempt) best.set(r.id, r);
    return [...best.values()].sort((a, b) => b.id - a.id);
  };

  const fn = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "");
    calls.push(path + url.search);
    if (pending && pending.times > 0) {
      pending.times--;
      return new Response("busy", { status: pending.status, headers: pending.headers });
    }
    const q = url.searchParams;
    if (path === "/repos/search") {
      const { slice, total } = page(fixtures.repos, q);
      return reply({ ok: true, data: slice }, total);
    }
    const m = path.match(/^\/repos\/([^/]+\/[^/]+)\/(.*)$/);
    if (!m || m[1] !== repoName) return new Response("Not found.", { status: 404 });
    const rest = m[2]!;
    let r: RegExpMatchArray | null;
    if (rest === "actions/runs") {
      const { slice, total } = page(latest(), q);
      return reply({ workflow_runs: slice, total_count: total }, total);
    }
    if ((r = rest.match(/^actions\/runs\/(\d+)\/attempts\/(\d+)$/))) {
      const run = fixtures.runs.find((x) => x.id === Number(r![1]) && x.run_attempt === Number(r![2]));
      return run ? reply(run) : new Response("Not found.", { status: 404 });
    }
    if ((r = rest.match(/^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/))) {
      if (state.noAttemptJobs) return new Response("Not found.", { status: 404 });
      const jobs = fixtures.jobs.filter((j) => j.run_id === Number(r![1]) && j.run_attempt === Number(r![2]));
      const { slice, total } = page(jobs, q);
      return reply({ jobs: slice, total_count: total }, total);
    }
    if (rest === "actions/jobs") {
      const { slice, total } = page(fixtures.jobs, q);
      return reply({ jobs: slice, total_count: total }, total);
    }
    if ((r = rest.match(/^actions\/jobs\/(\d+)\/logs$/))) {
      const log = fixtures.logs[r[1]!];
      return log === undefined ? new Response("Not found.", { status: 404 }) : new Response(log, { status: 200 });
    }
    if (rest === "actions/workflows") return reply({ workflows: fixtures.workflows });
    if (rest === "actions/runners") return reply({ runners: fixtures.runners, total_count: fixtures.runners.length });
    return new Response("Not found.", { status: 404 });
  };

  return {
    fetch: fn as typeof fetch,
    calls,
    failNext(status, times, headers = {}) {
      pending = { status, times, headers };
    },
    get noAttemptJobs() {
      return state.noAttemptJobs;
    },
    set noAttemptJobs(v: boolean) {
      state.noAttemptJobs = v;
    },
    fixtures,
  };
}
