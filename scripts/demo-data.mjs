// Sample CI history for the README's pictures and the demo video: ten weeks of Gitea Actions runs for
// three made-up repositories (demo/web-shop, demo/api, demo/docs-site), with flaky jobs, real failures,
// a red spell on the default branch, slowly growing test times and busy afternoons on two runners.
// It is served through a fake fetch that answers like Gitea's API, so `gitea-pulse sync` reads it as it
// would a real Gitea. Nothing here touches the network.
//
//   import { sampleGitea } from "./demo-data.mjs";
//   const gitea = sampleGitea(new Date());   // { fetch, repos, newestFlakeRun }

const DAY = 86_400_000;

/** A small seeded random generator, so every build of the pictures shows the same history. */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Each job's steps: [name, typical seconds, how much slower it gets per week].
const REPOS = [
  {
    name: "web-shop",
    perDay: 7,
    jobs: [
      { name: "Build and unit tests", steps: [["Checkout", 4], ["Setup Node.js 22", 18], ["Install dependencies", 62], ["Lint", 34], ["Unit tests", 165], ["Build", 80]] },
      { name: "End-to-end tests", steps: [["Checkout", 4], ["Install dependencies", 62], ["Install browsers", 52], ["Playwright tests", 360, 0.03]] },
    ],
  },
  {
    name: "api",
    perDay: 5,
    jobs: [
      { name: "Tests on PostgreSQL", steps: [["Checkout", 4], ["Setup Go 1.25", 24], ["Start PostgreSQL", 16], ["Migrations", 21], ["Go tests", 240, 0.045]] },
      { name: "Lint", steps: [["Checkout", 4], ["golangci-lint", 75]] },
      { name: "Docker image", steps: [["Checkout", 4], ["Build image", 190], ["Scan image", 40]] },
    ],
  },
  {
    name: "docs-site",
    perDay: 2,
    jobs: [{ name: "Build and check links", steps: [["Checkout", 4], ["Install", 42], ["Build site", 50], ["Check links", 28]] }],
  },
];

// Ways a step fails. flaky: a re-run of the same commit passes. prOnly: only on pull requests.
const FAILURES = [
  {
    repo: "web-shop", step: "Playwright tests", p: 0.12, flaky: true,
    lines: (n) => [
      `  1) [chromium] › tests/checkout.spec.ts:${40 + (n % 30)}:5 › pays with a saved card`,
      "    TimeoutError: locator.click: Timeout 15000ms exceeded.",
      "    Error: expect(locator).toBeVisible() failed",
      "  1 failed",
    ],
  },
  {
    repo: "web-shop", step: "Unit tests", p: 0.05, prOnly: true,
    lines: (n) => [" FAIL  src/cart/total.test.ts > applies discount codes", `AssertionError: expected ${40 + (n % 5)}.5 to deeply equal 42`, " Test Files  1 failed | 63 passed (64)"],
  },
  {
    repo: "web-shop", step: "Install dependencies", p: 0.025, flaky: true,
    lines: () => ["npm error code ECONNRESET", "npm error network aborted", "npm error A complete log of this run can be found in: /root/.npm/_logs/debug-0.log"],
  },
  {
    repo: "api", step: "Go tests", p: 0.07, flaky: true,
    lines: (n) => [`--- FAIL: TestOrdersConcurrentUpdate (${(1 + (n % 3)).toFixed(2)}s)`, "    orders_test.go:88: dial tcp 127.0.0.1:5432: connect: connection refused", "FAIL\texample.com/api/orders\t14.2s"],
  },
  {
    repo: "api", step: "golangci-lint", p: 0.05, prOnly: true,
    lines: (n) => [`internal/auth/token.go:${40 + (n % 9)}:2: ineffectual assignment to err (ineffassign)`, "Error: issues found"],
  },
  {
    repo: "docs-site", step: "Check links", p: 0.15, flaky: true,
    lines: () => ["ERROR: 2 dead links found", "  https://example.com/old-guide: timed out after 10s", "  https://example.com/pricing: timed out after 10s"],
  },
];

// The default branch broke for a while: from the first run on main after `after` days ago, the next `runs` runs on main fail this step.
const RED_SPELLS = [
  {
    repo: "web-shop", step: "Build", after: 20, runs: 6,
    lines: () => ["Module not found: Error: Can't resolve './legacy/checkout' in '/workspace/demo/web-shop/src'", "Error: Build failed with 1 error"],
  },
  { repo: "api", step: "Migrations", after: 6, runs: 2, lines: () => ['ERROR: column "discount_code" of relation "orders" already exists (SQLSTATE 42701)', "Error: migration 0042_discounts.sql failed"] },
];

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function sampleGitea(now = new Date()) {
  const rnd = random(20261204);
  for (const s of RED_SPELLS) s.used = 0;
  const hex = (n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
  const end = now.getTime();
  const start = end - 70 * DAY;
  const runners = [
    { id: 1, name: "runner-1", status: "online", busy: false, labels: [{ name: "ubuntu-latest" }] },
    { id: 2, name: "runner-2", status: "online", busy: false, labels: [{ name: "ubuntu-latest" }] },
  ];

  // Every run of every repo, in time order, so ids grow with time as they do in Gitea.
  const planned = [];
  for (const repo of REPOS) {
    for (let day = 0; day < 70; day++) {
      const dayStart = start + day * DAY;
      const weekday = new Date(dayStart).getUTCDay();
      const weekend = weekday === 0 || weekday === 6;
      const count = weekend ? (rnd() < 0.3 ? 1 : 0) : Math.round(repo.perDay * (0.6 + rnd() * 0.8) * (0.8 + (day / 70) * 0.4));
      for (let i = 0; i < count; i++) {
        const at = Math.floor(dayStart / DAY) * DAY + (8 + rnd() * 10) * 3_600_000;
        if (at < end - 2 * 3_600_000) planned.push({ repo, at });
      }
    }
  }
  planned.sort((a, b) => a.at - b.at);

  const data = new Map(REPOS.map((r) => [`demo/${r.name}`, { runs: [], jobs: [], logs: {}, runNumber: 0, pr: 100 }]));
  let runId = 1000;
  let jobId = 5000;
  const runnerFree = [0, 0];
  let newestFlakeRun = 0;

  for (const [index, { repo, at }] of planned.entries()) {
    const full = `demo/${repo.name}`;
    const d = data.get(full);
    const daysAgo = (end - at) / DAY;
    const onMain = rnd() < 0.35;
    if (!onMain && rnd() < 0.4) d.pr++;
    const sha = hex(40);
    const id = ++runId;
    const number = ++d.runNumber;
    const isLast = index === planned.length - 1 || planned.slice(index + 1).every((p) => p.repo !== repo);
    const branch = onMain ? "main" : `feature/${["cart", "search", "login", "orders", "docs", "pricing"][d.pr % 6]}-${d.pr}`;
    const spell = onMain ? RED_SPELLS.find((s) => s.repo === repo.name && daysAgo <= s.after && (s.used ?? 0) < s.runs) : undefined;
    if (spell) spell.used = (spell.used ?? 0) + 1;

    // Which jobs fail on the first attempt, and why.
    const firstFailures = new Map();
    for (const job of repo.jobs) {
      for (const [stepName] of job.steps) {
        if (spell && spell.step === stepName) firstFailures.set(job.name, { step: stepName, lines: spell.lines, flaky: false });
        const f = FAILURES.find((x) => x.repo === repo.name && x.step === stepName);
        if (!firstFailures.has(job.name) && f && (!f.prOnly || !onMain) && rnd() < f.p) firstFailures.set(job.name, { step: stepName, lines: f.lines, flaky: !!f.flaky });
      }
    }
    // The newest web-shop run fails its flaky end-to-end tests and has not been re-run yet: the demo asks about it.
    if (isLast && repo.name === "web-shop") {
      firstFailures.clear();
      firstFailures.set("End-to-end tests", { step: "Playwright tests", lines: FAILURES[0].lines, flaky: true });
    }
    const rerun = firstFailures.size > 0 && [...firstFailures.values()].every((f) => f.flaky) && !isLast;
    const attempts = rerun ? 2 : 1;
    if (isLast && repo.name === "web-shop") newestFlakeRun = number;

    let created = at;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt === 2) created += (10 + rnd() * 40) * 60_000;
      const busyHour = new Date(created).getUTCHours() >= 14 && new Date(created).getUTCHours() < 17;
      let runEnd = created;
      let failed = false;
      const runJobs = [];
      for (const job of repo.jobs) {
        const r = runnerFree[0] <= runnerFree[1] ? 0 : 1;
        const queue = (2 + rnd() * 12) * 1000 + (busyHour ? rnd() * 240_000 : 0);
        const jobStart = Math.max(created + queue, Math.min(runnerFree[r], created + queue + 120_000));
        const failure = attempt === 1 ? firstFailures.get(job.name) : undefined;
        let t = jobStart;
        let hitFailure = false;
        const steps = job.steps.map(([name, secs, drift = 0], n) => {
          if (hitFailure) return { name, number: n, status: "completed", conclusion: "skipped", started_at: iso(t), completed_at: iso(t) };
          const weeks = (70 - daysAgo) / 7;
          const ms = secs * 1000 * (1 + drift * weeks) * (0.8 + rnd() * 0.45);
          const stepStart = t;
          const fails = failure && failure.step === name;
          t += fails ? ms * (0.3 + rnd() * 0.6) : ms;
          if (fails) hitFailure = true;
          return { name, number: n, status: "completed", conclusion: fails ? "failure" : "success", started_at: iso(stepStart), completed_at: iso(t) };
        });
        runnerFree[r] = t;
        runEnd = Math.max(runEnd, t);
        const jid = ++jobId;
        if (hitFailure) {
          failed = true;
          const stamp = (k) => `${iso(t - 4000 + k * 10).replace("Z", ".1234567Z")} `;
          d.logs[jid] = [`Run ${failure.step}`, ...failure.lines(jid), `  ❌  Failure - Main ${failure.step}`].map((l, k) => stamp(k) + l).join("\n") + "\n";
        }
        runJobs.push({
          id: jid, run_id: id, name: job.name, labels: ["ubuntu-latest"], run_attempt: attempt, head_sha: sha, status: "completed",
          conclusion: hitFailure ? "failure" : "success", runner_id: r + 1, runner_name: runners[r].name, steps,
          created_at: iso(created), started_at: iso(jobStart), completed_at: iso(t),
        });
      }
      d.jobs.push(...runJobs);
      d.runs.push({
        id, previous_attempt_url: attempt > 1 ? `/api/v1/repos/${full}/actions/runs/${id}/attempts/${attempt - 1}` : null,
        display_title: onMain ? `Merge pull request #${d.pr}` : `Update ${branch.split("/")[1]}`,
        path: onMain ? "ci.yml@refs/heads/main" : `ci.yml@refs/pull/${d.pr}/head`, event: onMain ? "push" : "pull_request",
        run_attempt: attempt, run_number: number, head_sha: sha, status: "completed", conclusion: failed ? "failure" : "success",
        actor: { id: 2, login: "dev", type: "User" }, repository: { id: 0, name: repo.name, full_name: full, owner: { login: "demo" } },
        pull_requests: onMain ? [] : [{ id: d.pr, number: d.pr, head: { ref: branch, sha }, base: { ref: "main" } }],
        created_at: iso(created), updated_at: iso(runEnd), started_at: iso(created + 2000), completed_at: iso(runEnd),
      });
    }
  }

  const repos = REPOS.map((r, i) => ({ id: i + 1, name: r.name, full_name: `demo/${r.name}`, owner: { login: "demo" }, default_branch: "main", private: true, archived: false, has_actions: true }));
  const reply = (body, total) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...(total === undefined ? {} : { "x-total-count": String(total) }) } });
  const page = (items, q) => {
    const limit = Number(q.get("limit") ?? 50);
    const p = Number(q.get("page") ?? 1);
    return { slice: items.slice((p - 1) * limit, p * limit), total: items.length };
  };
  const notFound = () => new Response("Not found.", { status: 404 });

  const fetch = async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const q = url.searchParams;
    if (path === "/repos/search") {
      const { slice, total } = page(repos, q);
      return reply({ ok: true, data: slice }, total);
    }
    const m = path.match(/^\/repos\/([^/]+\/[^/]+)\/(.*)$/);
    const d = m && data.get(m[1]);
    if (!d) return notFound();
    const rest = m[2];
    let r;
    if (rest === "actions/runs") {
      const latest = new Map();
      for (const run of d.runs) if ((latest.get(run.id)?.run_attempt ?? 0) < run.run_attempt) latest.set(run.id, run);
      const { slice, total } = page([...latest.values()].sort((a, b) => b.id - a.id), q);
      return reply({ workflow_runs: slice, total_count: total }, total);
    }
    if ((r = rest.match(/^actions\/runs\/(\d+)\/attempts\/(\d+)$/))) {
      const run = d.runs.find((x) => x.id === Number(r[1]) && x.run_attempt === Number(r[2]));
      return run ? reply(run) : notFound();
    }
    if ((r = rest.match(/^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/))) {
      const { slice, total } = page(d.jobs.filter((j) => j.run_id === Number(r[1]) && j.run_attempt === Number(r[2])), q);
      return reply({ jobs: slice, total_count: total }, total);
    }
    if ((r = rest.match(/^actions\/jobs\/(\d+)\/logs$/))) return d.logs[r[1]] === undefined ? notFound() : new Response(d.logs[r[1]], { status: 200 });
    if (rest === "actions/workflows") return reply({ workflows: [{ id: "ci.yml", name: "CI", path: ".gitea/workflows/ci.yml", state: "active" }] });
    if (rest === "actions/runners") return reply({ runners, total_count: runners.length });
    return notFound();
  };

  return { fetch, repos: repos.map((r) => r.full_name), newestFlakeRun };
}
