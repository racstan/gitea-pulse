#!/usr/bin/env node
// Records a small, scrubbed slice of one repo's Gitea Actions data into test/fixtures/.
// Usage: GITEA_URL=http://localhost:3030 GITEA_TOKEN=... node scripts/record-fixtures.mjs owner/repo
// The token is only sent as a header and never written anywhere. Output is made safe to publish:
// host, owner, repo, people, branches, titles and log secrets are replaced by placeholders.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const base = (process.env.GITEA_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const token = process.env.GITEA_TOKEN;
if (!token) {
  console.error("GITEA_TOKEN is not set");
  process.exit(1);
}
const repoFull = process.argv[2];
if (!repoFull?.includes("/")) {
  console.error("Usage: node scripts/record-fixtures.mjs owner/repo");
  process.exit(1);
}
const [owner, repo] = repoFull.split("/");
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures");
const api = `${base}/api/v1`;
const FAKE_OWNER = "demo";
const FAKE_REPO = "app";
const FAKE_HOST = "https://gitea.example";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(path) {
  await sleep(200); // low request rate
  const res = await fetch(api + path, { headers: { authorization: `token ${token}` } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res;
}
const getJson = async (path) => (await get(path)).json();

// --- scrubbing ---------------------------------------------------------------------------------
const branchMap = new Map([["master", "main"], ["main", "main"]]);
const branch = (name) => {
  if (!branchMap.has(name)) branchMap.set(name, `feature/branch-${branchMap.size}`);
  return branchMap.get(name);
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hostRes = [/https?:\/\/(?:localhost|gitea\.local|gitea)(?::\d+)?/g, /ssh:\/\/git@[^/\s"]+/g];
function scrubText(s) {
  let t = s;
  for (const re of hostRes) t = t.replace(re, FAKE_HOST);
  t = t.replace(new RegExp(escapeRe(repoFull), "gi"), `${FAKE_OWNER}/${FAKE_REPO}`);
  t = t.replace(new RegExp(escapeRe(repo), "gi"), FAKE_REPO);
  t = t.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "user@example.com");
  t = t.replace(/\b(basic|bearer|token)\s+[A-Za-z0-9+/=_.-]{12,}/gi, "$1 ***");
  t = t.replace(/(AUTHORIZATION|PASSWORD|SECRET|TOKEN|API_KEY)([=:]\s*)\S+/gi, "$1$2***");
  t = t.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "10.0.0.1");
  return t;
}
function scrubLog(raw) {
  const lines = scrubText(raw).split(/\r?\n/);
  let end = lines.findLastIndex((l) => /Job failed/.test(l));
  end = end === -1 ? lines.length - 1 : end;
  return lines.slice(Math.max(0, end - 80), end + 1).join("\n") + "\n";
}
const user = (u) => (u ? { id: u.id, login: "user", type: "User" } : null);
function scrubRef(ref) {
  return ref.replace(/^(refs\/heads\/)(.+)$/, (_, p, b) => p + branch(b));
}
function scrubRun(r) {
  const [wf, ref] = String(r.path).split("@");
  return {
    id: r.id,
    previous_attempt_url: r.previous_attempt_url ? scrubText(r.previous_attempt_url) : null,
    display_title: `Change for run ${r.run_number}`,
    path: ref ? `${wf}@${scrubRef(ref)}` : wf,
    event: r.event,
    run_attempt: r.run_attempt,
    run_number: r.run_number,
    head_sha: r.head_sha,
    status: r.status,
    conclusion: r.conclusion,
    actor: user(r.actor),
    trigger_actor: user(r.trigger_actor),
    repository: { id: r.repository?.id, name: FAKE_REPO, full_name: `${FAKE_OWNER}/${FAKE_REPO}`, owner: { login: FAKE_OWNER } },
    pull_requests: (r.pull_requests ?? []).map((p) => ({
      id: p.id,
      number: p.number,
      head: { ref: branch(p.head.ref), sha: p.head.sha },
      base: { ref: branch(p.base.ref), sha: p.base.sha },
    })),
    created_at: r.created_at,
    updated_at: r.updated_at,
    started_at: r.started_at,
    completed_at: r.completed_at,
  };
}
const scrubJob = (j) => ({
  id: j.id,
  run_id: j.run_id,
  name: j.name,
  labels: j.labels,
  run_attempt: j.run_attempt,
  head_sha: j.head_sha,
  status: j.status,
  conclusion: j.conclusion,
  runner_id: j.runner_id,
  runner_name: j.runner_name ? `runner-${j.runner_id}` : j.runner_name,
  steps: j.steps,
  created_at: j.created_at,
  started_at: j.started_at,
  completed_at: j.completed_at,
});

// --- choose a slice ----------------------------------------------------------------------------
const allRuns = [];
for (let page = 1; allRuns.length < 300; page++) {
  const { workflow_runs: runs } = await getJson(`/repos/${owner}/${repo}/actions/runs?limit=50&page=${page}`);
  allRuns.push(...runs);
  if (runs.length < 50) break;
}
const pick = (arr, n) => arr.slice(0, n);
const retried = pick(allRuns.filter((r) => r.run_attempt > 1), 8);
const failed = pick(allRuns.filter((r) => r.run_attempt === 1 && r.conclusion === "failure"), 6);
const ok = pick(allRuns.filter((r) => r.run_attempt === 1 && r.conclusion === "success"), 5);
const cancelled = pick(allRuns.filter((r) => r.conclusion === "cancelled" && r.run_attempt === 1), 1);
const chosen = [...retried, ...failed, ...ok, ...cancelled];

// Every attempt of every chosen run: the list endpoint only returns the latest attempt.
const runs = [];
const jobs = [];
for (const r of chosen) {
  for (let n = 1; n <= r.run_attempt; n++) {
    const run = n === r.run_attempt ? r : await getJson(`/repos/${owner}/${repo}/actions/runs/${r.id}/attempts/${n}`);
    runs.push(scrubRun(run));
    const res = await getJson(`/repos/${owner}/${repo}/actions/runs/${r.id}/attempts/${n}/jobs?limit=50`);
    jobs.push(...res.jobs.map(scrubJob));
  }
}

// A few failed-job logs with distinct job names.
const logs = {};
const seenNames = new Set();
for (const j of jobs.filter((x) => x.conclusion === "failure")) {
  if (Object.keys(logs).length >= 8) break;
  if (seenNames.has(j.name) && Object.keys(logs).length >= 5) continue;
  seenNames.add(j.name);
  const res = await get(`/repos/${owner}/${repo}/actions/jobs/${j.id}/logs`);
  logs[j.id] = scrubLog(await res.text());
}

const { workflows } = await getJson(`/repos/${owner}/${repo}/actions/workflows`);
const { runners } = await getJson(`/repos/${owner}/${repo}/actions/runners`);
const search = await getJson(`/repos/search?limit=50`);
const repos = (search.data ?? []).slice(0, 2).map((r, i) => ({
  id: r.id,
  name: i === 0 ? FAKE_REPO : `other-${i}`,
  full_name: i === 0 ? `${FAKE_OWNER}/${FAKE_REPO}` : `${FAKE_OWNER}/other-${i}`,
  owner: { login: FAKE_OWNER },
  default_branch: branch(r.default_branch),
  private: r.private,
  archived: r.archived,
  has_actions: r.has_actions,
}));

// --- write -------------------------------------------------------------------------------------
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "logs"), { recursive: true });
const write = (name, data) => writeFileSync(join(out, name), JSON.stringify(data, null, 1) + "\n");
write("runs.json", runs.sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt));
write("jobs.json", jobs.sort((a, b) => a.id - b.id));
write("workflows.json", workflows.map((w) => ({ id: w.id, name: "CI", path: w.path, state: w.state })));
write("runners.json", runners.map((r) => ({ id: r.id, name: `runner-${r.id}`, status: r.status, labels: r.labels })));
write("repos.json", repos);
for (const [id, text] of Object.entries(logs)) writeFileSync(join(out, "logs", `${id}.txt`), text);
console.log(`recorded ${runs.length} run attempts, ${jobs.length} jobs, ${Object.keys(logs).length} logs`);
