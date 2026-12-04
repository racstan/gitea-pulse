// Turns analysis data into the short plain text the MCP tools answer with: a heading or verdict
// first, then compact lines. This is the only place that words MCP answers.
import type { BranchHealth, FailingStep, FailureGroup, FlakeHistory, LostTimeReport, PassRate, PassRates, RepoSummary, RunFailure, SlowJob, SlowStep } from "../analysis/index.js";

/** No answer is longer than this many lines. */
export const MAX_LINES = 25;

export const SYNC_HINT = "Call sync_repo to pull fresh history.";

/** 252 -> "4m12s", 45 -> "45s", 3900 -> "1h05m". */
export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "?";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
  if (s >= 2 * 86400) return `${Math.floor(s / 86400)}d${String(Math.floor((s % 86400) / 3600)).padStart(2, "0")}h`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

/** "2026-11-30T10:00:00Z" -> "2026-11-30". */
export const day = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : "?");

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;
const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
/** Last 14 days' median against the 14 before; nothing when either window had under 5 runs. */
const trend = (p: number | null) => (p === null ? "" : `, ${p > 0 ? "+" : ""}${p}% vs the 14 days before`);
const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "?");
const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Keeps an answer within MAX_LINES; the last line says how many were dropped. */
export function finish(lines: string[]): string {
  if (lines.length <= MAX_LINES) return lines.join("\n");
  return [...lines.slice(0, MAX_LINES - 1), `… ${lines.length - (MAX_LINES - 1)} more lines`].join("\n");
}

/** At most `n` items as lines, then "… N more" when some were left out. */
export function capped<T>(items: T[], n: number, line: (item: T) => string): string[] {
  const out = items.slice(0, n).map(line);
  if (items.length > n) out.push(`… ${items.length - n} more`);
  return out;
}

const mark = (conclusion: string | null) => (conclusion === "success" ? "ok" : conclusion === "failure" ? "FAILED" : (conclusion ?? "?"));

export function runFailureText(r: RunFailure): string {
  const head = `Run #${r.runNumber ?? r.runId} in ${r.repo}${r.workflow ? ` (${r.workflow}${r.branch ? `, ${r.branch}` : ""})` : ""}: ${r.conclusion ?? "unknown"}, attempt ${r.attempt}${r.latestAttempt > r.attempt ? ` of ${r.latestAttempt}` : ""}, ${duration(r.seconds)}, ${day(r.createdAt)}, commit ${short(r.sha)}`;
  const lines = [head];
  const failed = r.failedJobs;
  if (failed.length === 0) {
    lines.push(r.conclusion === "failure" ? "No failed job is stored for this attempt. Call sync_repo with full: true." : "No failed jobs in this run.");
  } else {
    const first = failed[0]!;
    const seen = first.elsewhere ? first.elsewhere.count + 1 : 0;
    if (first.passedLaterOnSameCommit) lines.push(`Verdict: flaky — "${first.job}" passed later on the same commit, so a re-run is reasonable.`);
    else if (!first.elsewhere && first.flake.flakes > 0) lines.push(`Verdict: no log stored, but "${first.job}" is flaky (${pct(first.flake.rate)} of commits) — a re-run may pass.`);
    else if (first.elsewhere && first.elsewhere.count >= 2) lines.push(`Verdict: same failure seen ${seen} times in ${plural(new Set([r.repo, ...first.elsewhere.repos]).size, "repo")} — likely not your change.`);
    else if (first.elsewhere && first.elsewhere.count === 1) lines.push("Verdict: seen on one other job before — read the error lines below; it may be yours.");
    else if (first.elsewhere) lines.push("Verdict: new failure, not seen on any other job — likely your change.");
    else lines.push("Verdict: no log was stored for the failed job, so there is no failure cause to compare. Call sync_repo.");
  }
  lines.push(`Jobs: ${r.jobs.map((j) => `${j.name} ${mark(j.conclusion)}${j.seconds === null ? "" : ` ${duration(j.seconds)}`}`).join("; ") || "none stored"}`);
  for (const f of failed.slice(0, 3)) {
    lines.push(`Failed job "${f.job}"${f.failedSteps.length ? `, step: ${f.failedSteps.join(", ")}` : ""}`);
    for (const s of f.sample) lines.push(`  > ${clip(s)}`);
    if (f.elsewhere) {
      const e = f.elsewhere;
      if (e.count === 0) lines.push("  Not seen on any other failed job.");
      else {
        lines.push(`  Seen on ${plural(e.count, "other failed job")} in ${plural(e.repos.length, "repo")} (${e.jobs.slice(0, 3).join(", ")}${e.jobs.length > 3 ? ", …" : ""}); last ${day(e.lastSeen)}`);
        if (e.runs.length) lines.push(`  Other runs: ${e.runs.map((x) => `${x.repo === r.repo ? "" : `${x.repo} `}#${x.runNumber ?? "?"}`).join(", ")}`);
      }
    }
    if (f.flake.commits > 0) lines.push(`  Flake record: ${f.flake.flakes} of ${plural(f.flake.commits, "commit")} (${pct(f.flake.rate)})`);
  }
  if (failed.length > 3) lines.push(`… ${failed.length - 3} more failed jobs`);
  return finish(lines);
}

export function flakinessText(h: FlakeHistory): string {
  const where = h.workflow ? ` (${h.workflow})` : "";
  const lines = [`Flaky: ${h.flakes > 0 ? "yes" : "no"} — ${h.flakes} of ${plural(h.commits, "commit")} (${pct(h.rate)}) for "${h.job}"${where} in ${h.repo}`];
  if (h.flakes === 0) lines.push("It never failed and then passed on the same commit.");
  else {
    lines.push("Last flakes (failed, then passed on the same commit):");
    lines.push(...h.recent.map((f) => `- ${day(f.failedAt)} commit ${short(f.sha)}: ${f.failedRun !== null && f.failedRun === f.passedRun ? `failed in run #${f.failedRun}, passed on its re-run` : `failed in run #${f.failedRun ?? "?"}, passed in run #${f.passedRun ?? "?"}`}`));
    if (h.flakes > h.recent.length) lines.push(`… ${h.flakes - h.recent.length} more`);
  }
  return finish(lines);
}

export function slowestText(repo: string, jobs: SlowJob[], steps: SlowStep[], limit: number, since: string | undefined): string {
  if (jobs.length === 0 && steps.length === 0) return `No successful jobs for ${repo}${since ? ` since ${day(since)}` : ""}. ${SYNC_HINT}`;
  const worst = jobs[0];
  const lines = [worst ? `Slowest job in ${repo}: "${worst.job}" p95 ${duration(worst.p95)} (p50 ${duration(worst.p50)})${trend(worst.trendPct)}` : `Slowest in ${repo}`];
  lines.push("Jobs (p95 first):");
  lines.push(...capped(jobs, limit, (j) => `- ${j.job}: p50 ${duration(j.p50)}, p95 ${duration(j.p95)}, ${plural(j.n, "run")}${trend(j.trendPct)}`));
  lines.push("Steps (p95 first):");
  lines.push(...capped(steps, limit, (s) => `- ${s.job} / ${s.step}: p50 ${duration(s.p50)}, p95 ${duration(s.p95)}, ${plural(s.n, "run")}${trend(s.trendPct)}`));
  return finish(lines);
}

export function failureGroupsText(groups: FailureGroup[], limit: number, scope: string, steps: FailingStep[] = []): string {
  if (groups.length === 0 && steps.length === 0) return `No failed jobs with a stored log${scope}. ${SYNC_HINT}`;
  const stepLines = steps.length ? ["Steps that fail most (first failed step of its job):", ...capped(steps, Math.min(limit, 3), (s) => `- ${s.job} / ${s.step}${scope.includes(" in ") ? "" : ` (${s.repo})`}: ${s.failures} of ${plural(s.runs, "run")} (${pct(s.rate)}); last ${day(s.lastFailedAt)}`)] : [];
  if (groups.length === 0) return finish([`No failed jobs with a stored log${scope}.`, ...stepLines]);
  const top = groups[0]!;
  const lines = [`${plural(groups.length, "failure group")}${scope}; top: ${top.count}× in ${plural(top.repos.length, "repo")}`];
  groups.slice(0, limit).forEach((g, i) => {
    lines.push(`${i + 1}. ${g.count}× in ${plural(g.repos.length, "repo")} (${g.repos.slice(0, 3).join(", ")}), jobs: ${g.jobs.slice(0, 3).join(", ")}${g.jobs.length > 3 ? ", …" : ""}; last ${day(g.lastSeen)}`);
    lines.push(`   ${clip(g.sample[0] ?? "(no error line; grouped by failed step)")}`);
  });
  if (groups.length > limit) lines.push(`… ${groups.length - limit} more`);
  // Steps go first so the line cap trims failure groups, not them.
  return finish([lines[0]!, ...stepLines, ...lines.slice(1)]);
}

const rateLine = (label: string, p: PassRate) => `- ${label}: ${p.passRate === null ? "n/a" : pct(p.passRate)} (${p.success} passed, ${p.failure} failed${p.cancelled ? `, ${p.cancelled} cancelled` : ""})`;

const redLine = (b: BranchHealth, withRepo: boolean) =>
  `- ${withRepo ? `${b.repo} ` : ""}${b.workflow} on ${b.branch}: ${b.open ? `RED for ${duration(b.open.seconds)} (since ${day(b.open.from)}, ${plural(b.open.runs, "failed run")}, last ${day(b.open.lastFailedAt)})` : "green"}; ${plural(b.spells, "red spell")}${b.medianSeconds === null ? "" : `, median ${duration(b.medianSeconds)}, longest ${duration(b.longestSeconds)}`}`;

export function passRateText(p: PassRates, scope: string, limit = 5, red: BranchHealth[] = []): string {
  if (p.byRepo.length === 0) return `No completed runs${scope}. ${SYNC_HINT}`;
  const worst = p.byRepo[0]!;
  const lines = [`Pass rate${scope}: lowest ${worst.repo} at ${worst.passRate === null ? "n/a" : pct(worst.passRate)}`];
  lines.push("Repos:");
  lines.push(...capped(p.byRepo, limit, (r) => rateLine(r.repo, r)));
  if (p.byBranch.length) {
    lines.push("Branches (lowest first):");
    lines.push(...capped(p.byBranch, limit, (r) => rateLine(`${r.repo} ${r.branch}`, r)));
  }
  if (red.length) {
    lines.splice(1, 0, "Default branch (red now first):", ...capped(red, Math.min(limit, 3), (b) => redLine(b, !scope.includes(" in "))));
  }
  if (p.byWorkflow.length) {
    lines.push("Workflows (lowest first):");
    lines.push(...capped(p.byWorkflow, limit, (r) => rateLine(`${r.repo} ${r.workflow}`, r)));
  }
  return finish(lines);
}

export function timeLostText(l: LostTimeReport, scope: string, limit = 5): string {
  const o = l.overall;
  if (o.jobSeconds === 0) return `No finished jobs${scope}. ${SYNC_HINT}`;
  const lines = [
    `Runner time lost${scope}: ${duration(o.lostSeconds)} of ${duration(o.jobSeconds)} (${pct(o.share ?? 0)}) — ${duration(o.failedSeconds)} on failed jobs, ${duration(o.supersededSeconds)} on attempts a re-run replaced`,
  ];
  if (l.byRepo.length > 1) {
    lines.push("Repos (most lost first):");
    lines.push(...capped(l.byRepo.filter((r) => r.lostSeconds > 0), limit, (r) => `- ${r.repo}: ${duration(r.lostSeconds)} (${pct(r.share ?? 0)}), failed ${duration(r.failedSeconds)}, re-runs ${duration(r.supersededSeconds)}`));
  }
  if (l.byJob.length) {
    lines.push("Jobs (most lost first):");
    lines.push(...capped(l.byJob, limit, (j) => `- ${j.job}${l.byRepo.length > 1 ? ` (${j.repo})` : ""}: ${duration(j.lostSeconds)}, failed ${duration(j.failedSeconds)}, re-runs ${duration(j.supersededSeconds)}${j.flakes ? `, flaky on ${plural(j.flakes, "commit")}` : ""}`));
  }
  return finish(lines);
}

export function reposText(rows: Array<RepoSummary & { lastSyncAt: string | null }>): string {
  if (rows.length === 0) return `No repositories stored yet. ${SYNC_HINT}`;
  return finish([
    `${plural(rows.length, "repository")} stored:`,
    ...capped(rows, MAX_LINES - 2, (r) => `- ${r.repo}: ${plural(r.runs, "run")}, pass rate ${r.passRate === null ? "n/a" : pct(r.passRate)}, last run ${day(r.lastRunAt)}, synced ${day(r.lastSyncAt)}`),
  ]);
}
