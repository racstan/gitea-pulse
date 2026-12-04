// Turns the plain-data report into aligned terminal text. No colour, no dependencies.
import type { ReportData } from "./analysis/index.js";

type Align = "l" | "r";
interface Column {
  head: string;
  align?: Align;
}

/** Aligned table with a header row; each row is an array of cell strings. */
export function table(columns: Column[], rows: string[][], indent = "  "): string {
  const widths = columns.map((c, i) => Math.max(c.head.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) =>
    indent +
    cells
      .map((cell, i) => (columns[i]!.align === "r" ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!)))
      .join("  ")
      .trimEnd();
  return [line(columns.map((c) => c.head.toUpperCase())), ...rows.map(line)].join("\n");
}

export function formatSeconds(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  if (s >= 2 * 86400) {
    const hours = Math.round(s / 3600);
    return `${Math.floor(hours / 24)}d ${String(hours % 24).padStart(2, "0")}h`;
  }
  const minutes = Math.round(s / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const pct = (x: number | null, digits = 0) => (x === null ? "-" : `${(x * 100).toFixed(digits)}%`);
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "-");
const trend = (p: number | null) => (p === null ? "-" : `${p > 0 ? "+" : ""}${p}%`);
const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function section(title: string, body: string | null, note?: string): string {
  return `${title}${note ? `  (${note})` : ""}\n${body ?? "  nothing to show"}\n`;
}

export function formatReport(r: ReportData): string {
  const scope = [r.filter.repo ?? "all repos", r.filter.since ? `since ${day(r.filter.since)}` : "all time"].join(", ");
  const out: string[] = [];
  out.push(`gitea-pulse report: ${scope}`);
  out.push(`${r.totals.runs} runs, ${r.totals.jobs} jobs, ${r.totals.failedJobs} failed jobs${r.filter.repo ? "" : `, ${r.totals.repos} repos`}\n`);

  out.push(
    section(
      "Flaky jobs",
      r.flaky.length
        ? table(
            [{ head: "job" }, { head: "repo" }, { head: "flakes", align: "r" }, { head: "commits", align: "r" }, { head: "rate", align: "r" }, { head: "last" }],
            r.flaky.map((f) => [clip(f.job), f.repo, String(f.flakes), String(f.commits), pct(f.rate), day(f.lastFlakeAt)]),
          )
        : null,
      "failed, then passed on the same commit",
    ),
  );

  out.push(
    section(
      "Slowest jobs",
      r.slowJobs.length
        ? table(
            [{ head: "job" }, { head: "repo" }, { head: "runs", align: "r" }, { head: "p50", align: "r" }, { head: "p95", align: "r" }, { head: "trend", align: "r" }],
            r.slowJobs.map((j) => [clip(j.job), j.repo, String(j.n), formatSeconds(j.p50), formatSeconds(j.p95), trend(j.trendPct)]),
          )
        : null,
      "successful runs; trend is the last 14 days' median vs the 14 days before, with 5+ runs in each",
    ),
  );

  out.push(
    section(
      "Slowest steps",
      r.slowSteps.length
        ? table(
            [{ head: "step" }, { head: "job" }, { head: "runs", align: "r" }, { head: "p50", align: "r" }, { head: "p95", align: "r" }, { head: "trend", align: "r" }],
            r.slowSteps.map((s) => [clip(s.step), clip(s.job, 32), String(s.n), formatSeconds(s.p50), formatSeconds(s.p95), trend(s.trendPct)]),
          )
        : null,
    ),
  );

  out.push(
    section(
      "Top failure causes",
      r.failures.length
        ? r.failures
            .map((g) => {
              const head = `  ${String(g.count).padStart(3)}x  ${g.signature}  ${g.repos.join(", ")}  last ${day(g.lastSeen)}`;
              return [head, ...g.sample.slice(0, 2).map((l) => `        ${clip(l, 100)}`)].join("\n");
            })
            .join("\n")
        : null,
      "failed jobs grouped by their error lines",
    ),
  );

  out.push(
    section(
      "Steps that fail most",
      r.failingSteps.length
        ? table(
            [{ head: "step" }, { head: "job" }, ...(r.filter.repo ? [] : [{ head: "repo" }]), { head: "fails", align: "r" }, { head: "runs", align: "r" }, { head: "rate", align: "r" }, { head: "top cause" }],
            r.failingSteps.map((s) => [clip(s.step, 36), clip(s.job, 28), ...(r.filter.repo ? [] : [s.repo]), String(s.failures), String(s.runs), pct(s.rate), s.topSignature ? clip(s.topSignature.line ?? s.topSignature.signature, 60) : "-"]),
          )
        : null,
      "the first step to fail in its job",
    ),
  );

  const rateRows = (rows: ReportData["passRate"]["byRepo"], label: (x: ReportData["passRate"]["byRepo"][number]) => string) =>
    rows.map((p) => [label(p), String(p.total), String(p.success), String(p.failure), String(p.cancelled), pct(p.passRate)]);
  const rateCols = (head: string): Column[] => [{ head }, { head: "runs", align: "r" }, { head: "pass", align: "r" }, { head: "fail", align: "r" }, { head: "cancel", align: "r" }, { head: "rate", align: "r" }];
  out.push(
    section(
      "Pass rate by repo",
      r.passRate.byRepo.length ? table(rateCols("repo"), rateRows(r.passRate.byRepo, (p) => p.repo)) : null,
      "one count per run, by its final attempt; cancelled runs are not in the rate",
    ),
  );
  const minNote = `at least ${r.minRuns} runs`;
  out.push(section("Pass rate by branch", r.passRate.byBranch.length ? table(rateCols("branch"), rateRows(r.passRate.byBranch, (p) => (r.filter.repo ? clip(p.branch ?? "", 48) : `${clip(p.branch ?? "", 36)} (${p.repo})`))) : null, minNote));
  out.push(section("Pass rate by workflow", r.passRate.byWorkflow.length ? table(rateCols("workflow"), rateRows(r.passRate.byWorkflow, (p) => (r.filter.repo ? (p.workflow ?? "") : `${p.workflow} (${p.repo})`))) : null, minNote));

  out.push(
    section(
      "Default branch red spells",
      r.redSpells.length
        ? table(
            [{ head: "workflow" }, { head: "branch" }, { head: "spells", align: "r" }, { head: "median", align: "r" }, { head: "longest", align: "r" }, { head: "red now" }],
            r.redSpells.map((b) => [
              r.filter.repo ? b.workflow : `${b.workflow} (${b.repo})`,
              b.branch,
              String(b.spells),
              b.medianSeconds === null ? "-" : formatSeconds(b.medianSeconds),
              b.longestSeconds === null ? "-" : formatSeconds(b.longestSeconds),
              b.open ? `yes, ${formatSeconds(b.open.seconds)} since ${day(b.open.from)}, last failed ${day(b.open.lastFailedAt)}` : "no",
            ]),
          )
        : null,
      "from the first failed run to the next passing run's end; median and longest of the spells that ended",
    ),
  );

  const lost = r.lostTime;
  out.push(
    section(
      "Runner time lost",
      lost.overall.lostSeconds > 0
        ? [
            `  ${formatSeconds(lost.overall.lostSeconds)} of ${formatSeconds(lost.overall.jobSeconds)} job time (${pct(lost.overall.share)}): ${formatSeconds(lost.overall.failedSeconds)} on failed jobs, ${formatSeconds(lost.overall.supersededSeconds)} on attempts a re-run replaced`,
            lost.byRepo.length > 1
              ? table(
                  [{ head: "repo" }, { head: "lost", align: "r" }, { head: "share", align: "r" }, { head: "failed", align: "r" }, { head: "re-run", align: "r" }],
                  lost.byRepo.filter((x) => x.lostSeconds > 0).map((x) => [x.repo, formatSeconds(x.lostSeconds), pct(x.share), formatSeconds(x.failedSeconds), formatSeconds(x.supersededSeconds)]),
                )
              : "",
            "",
            table(
              [{ head: "job" }, ...(r.filter.repo ? [] : [{ head: "repo" }]), { head: "lost", align: "r" }, { head: "failed", align: "r" }, { head: "re-run", align: "r" }, { head: "flakes", align: "r" }],
              lost.byJob.map((j) => [clip(j.job), ...(r.filter.repo ? [] : [j.repo]), formatSeconds(j.lostSeconds), formatSeconds(j.failedSeconds), formatSeconds(j.supersededSeconds), String(j.flakes)]),
            ),
          ]
            .filter((x, i) => x !== "" || i === 2)
            .join("\n")
        : null,
      "failed jobs of the final attempt, plus every job of an attempt that a re-run replaced",
    ),
  );

  const q = r.queue;
  out.push(
    section(
      "Queue wait",
      q.overall.n
        ? [`  all jobs: p50 ${formatSeconds(q.overall.p50)}, p95 ${formatSeconds(q.overall.p95)} over ${q.overall.n} jobs`, q.byRepo.length > 1 ? table([{ head: "repo" }, { head: "jobs", align: "r" }, { head: "p50", align: "r" }, { head: "p95", align: "r" }], q.byRepo.map((x) => [x.repo, String(x.n), formatSeconds(x.p50), formatSeconds(x.p95)])) : ""].filter(Boolean).join("\n")
        : null,
      "job created to job started",
    ),
  );

  out.push(
    section(
      "Runner load",
      r.runners.perRunner.length
        ? [
            table(
              [{ head: "runner" }, { head: "jobs", align: "r" }, { head: "busy", align: "r" }, { head: "job time", align: "r" }, { head: "peak", align: "r" }, { head: "days", align: "r" }, { head: "busiest day" }],
              r.runners.perRunner.map((p) => [p.runner, String(p.jobs), formatSeconds(p.busySeconds), formatSeconds(p.jobSeconds), String(p.peakConcurrent), String(p.activeDays), p.busiestDay ? `${p.busiestDay} (${formatSeconds(p.busiestDaySeconds)})` : "-"]),
            ),
            "",
            "  most recent days",
            table(
              [{ head: "day" }, { head: "runner" }, { head: "jobs", align: "r" }, { head: "busy", align: "r" }, { head: "job time", align: "r" }, { head: "peak", align: "r" }],
              r.runners.daily.map((d) => [d.day, d.runner, String(d.jobs), formatSeconds(d.busySeconds), formatSeconds(d.jobSeconds), String(d.peakConcurrent)]),
            ),
          ].join("\n")
        : null,
      "busy = wall-clock time with a job running; job time = all job durations added up; peak = most jobs at once",
    ),
  );

  return out.join("\n");
}
