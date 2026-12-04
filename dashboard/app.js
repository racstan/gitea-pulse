// gitea-pulse dashboard: reads the JSON API and draws everything with plain DOM and inline SVG.
// No framework and no build step; served as is by `gitea-pulse serve`.

const SVG = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);
const content = $("content");
const tooltip = $("tooltip");

/** Creates an element. attrs: plain attributes, plus on<Event> handlers and `text`. */
function h(tag, attrs = {}, ...children) {
  const svg = ["svg", "g", "rect", "path", "line", "text", "circle", "title", "pattern"].includes(tag);
  const el = svg ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") el.textContent = v;
    else if (k === "style") el.style.cssText = v; // CSSOM, which the page's CSP allows (style attributes it does not)
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// ---------- formatting ----------

function seconds(raw) {
  if (raw === null || raw === undefined) return "-";
  const s = Math.round(raw);
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  if (s >= 2 * 86400) {
    const hours = Math.round(s / 3600);
    return `${Math.floor(hours / 24)}d ${String(hours % 24).padStart(2, "0")}h`;
  }
  const minutes = Math.round(s / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
/** Axis labels for durations: 30s, 5m, 1.5h. */
const axisDuration = (s) => (s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round((s / 60) * 10) / 10}m` : `${Math.round((s / 3600) * 10) / 10}h`);
const pct = (x) => (x === null || x === undefined ? "-" : `${Math.round(x * 100)}%`);
const num = (n) => Number(n).toLocaleString();
const day = (iso) => (iso ? iso.slice(0, 10) : "-");
const shortDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function ago(iso) {
  if (!iso) return "never";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d < 60 ? `${d} days ago` : day(iso);
}

/** Pass rate as a word plus colour: good at 90% and up, warning from 70%, bad below. */
function rateStatus(rate) {
  if (rate === null || rate === undefined) return h("span", { class: "status none", text: "no result" });
  const cls = rate >= 0.9 ? "good" : rate >= 0.7 ? "warn" : "bad";
  return h("span", { class: `status ${cls}`, text: pct(rate) });
}

function conclusionStatus(c) {
  if (c === "success") return h("span", { class: "status good", text: "passed" });
  if (c === "failure") return h("span", { class: "status bad", text: "failed" });
  return h("span", { class: "status none", text: c ?? "unknown" });
}

// ---------- tooltip ----------

function showTip(target, title, rows, event) {
  tooltip.replaceChildren(h("strong", { text: title }), ...rows.map(([k, v]) => h("div", { class: "row" }, h("span", { class: "muted", text: k }), h("span", { text: v }))));
  tooltip.hidden = false;
  const box = tooltip.getBoundingClientRect();
  let x;
  let y;
  if (event && event.clientX !== undefined && event.type.startsWith("mouse")) {
    x = event.clientX + 14;
    y = event.clientY + 14;
  } else {
    const r = target.getBoundingClientRect();
    x = r.left + r.width / 2 + 8;
    y = r.top - box.height - 8;
  }
  x = Math.min(x, window.innerWidth - box.width - 8);
  if (y + box.height > window.innerHeight - 8) y = Math.max(8, y - box.height - 28);
  tooltip.style.left = `${Math.max(8, x)}px`;
  tooltip.style.top = `${Math.max(8, y)}px`;
}
const hideTip = () => (tooltip.hidden = true);

/** Hover and keyboard focus both show the tooltip. */
function tipTarget(el, title, rows) {
  const show = (e) => showTip(el, title, rows, e);
  el.addEventListener("mouseenter", show);
  el.addEventListener("mousemove", show);
  el.addEventListener("mouseleave", hideTip);
  el.addEventListener("focus", show);
  el.addEventListener("blur", hideTip);
  el.setAttribute("tabindex", "0");
  el.setAttribute("aria-label", `${title}: ${rows.map(([k, v]) => `${k} ${v}`).join(", ")}`);
  return el;
}

// ---------- charts ----------

/** Top of the y axis: four even steps of 1, 2, 2.5 or 5 times a power of ten (whole steps for counts). */
function niceMax(v, whole = false) {
  if (v <= 0) return 4;
  const raw = v / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * p;
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * p >= raw && (!whole || Number.isInteger(m * p))) {
      step = m * p;
      break;
    }
  }
  if (whole) step = Math.max(1, Math.ceil(step));
  return step * 4;
}

/** Like niceMax for durations in seconds: steps of round minutes and hours. */
function durationMax(v) {
  const raw = v / 4;
  for (const step of [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400]) if (step >= raw) return step * 4;
  return Math.ceil(raw / 14400) * 14400 * 4;
}

const W = 600;
const PAD = { l: 40, r: 8, t: 8, b: 22 };

/** Axis, grid lines and x labels shared by the bar and line charts. */
function frame(svg, labels, max, height, fmt) {
  const ih = height - PAD.t - PAD.b;
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    const y = PAD.t + ih - (ih * i) / 4;
    svg.append(h("line", { class: "grid-line", x1: PAD.l, x2: W - PAD.r, y1: y, y2: y }));
    svg.append(h("text", { x: PAD.l - 6, y: y + 4, "text-anchor": "end", text: fmt(v) }));
  }
  const iw = W - PAD.l - PAD.r;
  const step = iw / labels.length;
  const every = Math.max(1, Math.ceil(labels.length / 7));
  labels.forEach((l, i) => {
    if (i % every !== 0 && i !== labels.length - 1) return;
    if (i === labels.length - 1 && i % every !== 0 && i % every < every / 2) return; // avoid a crowded last label
    svg.append(h("text", { x: PAD.l + step * i + step / 2, y: height - 6, "text-anchor": "middle", text: l }));
  });
  return { ih, step };
}

/**
 * Stacked bars, baseline first. series: [{ label, color, values }]. tip(i) gives tooltip rows.
 * Bars get 4px rounded tops and a 2px surface gap between segments.
 */
function barChart({ labels, series, height = 170, fmt = (v) => num(Math.round(v)), whole = true, tipTitle, tip, ariaLabel }) {
  const svg = h("svg", { viewBox: `0 0 ${W} ${height}`, role: "img", "aria-label": ariaLabel });
  const totals = labels.map((_, i) => series.reduce((s, x) => s + (x.values[i] || 0), 0));
  const max = niceMax(Math.max(...totals, 0), whole);
  const { ih, step } = frame(svg, labels.map((l) => l.short ?? l), max, height, fmt);
  const bw = Math.max(2, Math.min(28, step * 0.7));
  labels.forEach((l, i) => {
    const x = PAD.l + step * i + (step - bw) / 2;
    const hit = tipTarget(h("rect", { class: "hit", x: PAD.l + step * i, y: PAD.t, width: step, height: ih }), tipTitle(i), tip(i));
    const g = h("g", { "aria-hidden": "true" });
    let base = PAD.t + ih;
    const parts = series.map((s) => s.values[i] || 0);
    const topIndex = parts.reduce((t, v, k) => (v > 0 ? k : t), -1);
    parts.forEach((v, k) => {
      if (v <= 0) return;
      const hgt = (v / max) * ih;
      const gap = k === topIndex ? 0 : 2;
      const y = base - hgt;
      const r = k === topIndex ? Math.min(4, bw / 2, hgt) : 0;
      g.append(h("path", { d: roundedTop(x, y + gap, bw, Math.max(0, hgt - gap), r), fill: series[k].color }));
      base = y;
    });
    svg.append(hit, g);
  });
  return h("div", { class: "chart" }, svg);
}

function roundedTop(x, y, w, hgt, r) {
  if (hgt <= 0) return "";
  r = Math.min(r, hgt);
  return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}

/** A single-series line with dots; null values leave a gap. */
function lineChart({ labels, values, height = 140, fmt, tipTitle, tip, ariaLabel }) {
  const svg = h("svg", { viewBox: `0 0 ${W} ${height}`, role: "img", "aria-label": ariaLabel });
  const max = durationMax(Math.max(...values.filter((v) => v !== null), 0));
  const { ih, step } = frame(svg, labels.map((l) => l.short ?? l), max, height, fmt);
  const pt = (i) => [PAD.l + step * i + step / 2, PAD.t + ih - (values[i] / max) * ih];
  let d = "";
  values.forEach((v, i) => {
    if (v === null) return;
    const [x, y] = pt(i);
    d += `${d && values[i - 1] !== null && i > 0 ? "L" : "M"}${x},${y}`;
  });
  svg.append(h("path", { class: "line", d }));
  values.forEach((v, i) => {
    if (v === null) return;
    const [x, y] = pt(i);
    svg.append(h("circle", { class: "dot", cx: x, cy: y, r: 4 }));
  });
  labels.forEach((_, i) => {
    if (values[i] === null) return;
    svg.append(tipTarget(h("rect", { class: "hit", x: PAD.l + step * i, y: PAD.t, width: step, height: ih }), tipTitle(i), tip(i)));
  });
  return h("div", { class: "chart" }, svg);
}

function legend(items) {
  return h("div", { class: "legend" }, items.map(([label, color]) => h("span", {}, h("i", { class: "swatch", style: `background:${color}` }), label)));
}

function dataTable(head, rows, numeric = []) {
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, head.map((t, i) => h("th", { class: numeric.includes(i) ? "num" : undefined, scope: "col", text: t })))),
      h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c, i) => h("td", { class: numeric.includes(i) ? "num" : undefined }, c))))),
    ),
  );
}

const asTable = (head, rows, numeric) => h("details", {}, h("summary", { text: "Show as table" }), dataTable(head, rows, numeric));
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- data ----------

const state = { repo: "", since: "" };

function readUrl() {
  const q = new URLSearchParams(location.search);
  state.repo = q.get("repo") ?? "";
  state.since = q.get("since") ?? "";
}

function writeUrl() {
  const q = new URLSearchParams();
  if (state.repo) q.set("repo", state.repo);
  if (state.since) q.set("since", state.since);
  history.replaceState(null, "", q.toString() ? `?${q}` : location.pathname);
}

async function api(path) {
  const q = new URLSearchParams();
  if (state.repo) q.set("repo", state.repo);
  if (state.since) q.set("since", state.since);
  const res = await fetch(`/api/${path}${path.includes("?") ? "&" : "?"}${q}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `The server answered ${res.status}.`);
  return body;
}

/** Continuous Mondays from the first to the last week, the last `max` of them. */
function fillWeeks(weeks, max = 26) {
  if (weeks.length === 0) return [];
  const byWeek = new Map(weeks.map((w) => [w.week, w]));
  const out = [];
  for (let t = Date.parse(`${weeks[0].week}T00:00:00Z`); t <= Date.parse(`${weeks[weeks.length - 1].week}T00:00:00Z`); t += 7 * 86400000) {
    const k = new Date(t).toISOString().slice(0, 10);
    out.push(byWeek.get(k) ?? { week: k, runs: 0, success: 0, failure: 0, cancelled: 0, passRate: null, p50Seconds: null });
  }
  return out.slice(-max);
}

/** The last `count` days up to `end`, with each runner-day's numbers or zero. */
function fillDays(daily, end, count = 30) {
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const out = [];
  const endT = Date.parse(`${end}T00:00:00Z`);
  for (let i = count - 1; i >= 0; i--) {
    const k = new Date(endT - i * 86400000).toISOString().slice(0, 10);
    out.push(byDay.get(k) ?? { day: k, jobs: 0, busySeconds: 0, jobSeconds: 0, peakConcurrent: 0 });
  }
  return out;
}

// ---------- sections ----------

function tile(label, value, hint) {
  return h("div", { class: "card tile" }, h("div", { class: "label", text: label }), h("div", { class: "value" }, value), hint ? h("div", { class: "hint", text: hint }) : null);
}

function sectionHead(title, note) {
  return h("div", { class: "section-head" }, h("h2", { text: title }), note ? h("p", { class: "muted", text: note }) : null);
}

function overview(report, repos) {
  const rated = report.passRate.byRepo.reduce((a, r) => [a[0] + r.success, a[1] + r.success + r.failure], [0, 0]);
  const rate = rated[1] ? rated[0] / rated[1] : null;
  const q = report.queue.overall;
  const flakyText = report.flaky.length >= report.limit ? `${report.flaky.length}+` : String(report.flaky.length);
  const lost = report.lostTime.overall;
  const redNow = report.redSpells.filter((b) => b.open);
  return h(
    "section",
    { "aria-label": "Overview" },
    h(
      "div",
      { class: "tiles" },
      tile("Runs", num(report.totals.runs), state.repo ? undefined : `${repos.filter((r) => r.runs > 0).length} repos with runs`),
      tile("Pass rate", rateStatus(rate), "final attempt of each run"),
      tile("Failed jobs", num(report.totals.failedJobs), `of ${num(report.totals.jobs)} jobs`),
      tile("Flaky jobs", flakyText, "failed, then passed on the same commit"),
      tile("Queue wait", q.n ? seconds(q.p50) : "-", q.n ? `median; 95% within ${seconds(q.p95)}` : "no jobs started"),
      tile("Runners", String(report.runners.perRunner.length), "that ran jobs in this range"),
      tile("Runner time lost", lost.jobSeconds ? seconds(lost.lostSeconds) : "-", lost.jobSeconds ? `${pct(lost.share)} of job time, to failures and re-runs` : "no finished jobs"),
      tile(
        "Default branch",
        report.redSpells.length === 0
          ? h("span", { class: "status none", text: "never red" })
          : redNow.length === 1
            ? h("span", { class: "status bad", text: `red for ${seconds(redNow[0].open.seconds)}` })
            : redNow.length
              ? h("span", { class: "status bad", text: `${redNow.length} red now` })
              : h("span", { class: "status good", text: "green" }),
        redNow.length > 1
          ? `longest: ${redNow[0].workflow}${state.repo ? "" : ` in ${redNow[0].repo}`}, since ${day(redNow[0].open.from)}`
          : redNow.length
            ? `since ${day(redNow[0].open.from)}`
            : `${report.redSpells.reduce((n, b) => n + b.spells, 0)} red spells in this range`,
      ),
    ),
  );
}

function reposTable(repos) {
  const rows = repos.map((r) => [
    h("button", { class: "link-button", type: "button", onClick: () => setFilter({ repo: r.repo }), text: r.repo }),
    num(r.runs),
    rateStatus(r.passRate),
    num(r.failedJobs),
    r.lastRunAt ? h("span", {}, conclusionStatus(r.lastConclusion), " ", h("span", { class: "muted", text: ago(r.lastRunAt) })) : h("span", { class: "muted", text: "no runs" }),
  ]);
  return h("section", {}, sectionHead("Repositories", "pick one to see only its charts"), h("div", { class: "card" }, dataTable(["Repository", "Runs", "Pass rate", "Failed jobs", "Last run"], rows, [1, 3])));
}

function repoCard(hist, summary) {
  const weeks = fillWeeks(hist.weeks);
  const labels = weeks.map((w) => ({ short: shortDate(w.week) }));
  const pass = css("--mark-pass");
  const fail = css("--mark-fail");
  const other = css("--mark-other");
  const series = [
    { label: "Failed", color: fail, values: weeks.map((w) => w.failure) },
    { label: "Passed", color: pass, values: weeks.map((w) => w.success) },
    { label: "Cancelled or other", color: other, values: weeks.map((w) => w.runs - w.success - w.failure) },
  ];
  const title = (i) => `Week of ${shortDate(weeks[i].week)}`;
  const runsChart = barChart({
    labels,
    series,
    tipTitle: title,
    tip: (i) => [
      ["Runs", num(weeks[i].runs)],
      ["Passed", num(weeks[i].success)],
      ["Failed", num(weeks[i].failure)],
      ["Cancelled or other", num(weeks[i].runs - weeks[i].success - weeks[i].failure)],
      ["Pass rate", pct(weeks[i].passRate)],
    ],
    ariaLabel: `Runs per week for ${hist.repo}`,
  });
  const durChart = lineChart({
    labels,
    values: weeks.map((w) => w.p50Seconds),
    fmt: axisDuration,
    tipTitle: title,
    tip: (i) => [
      ["Median run time", seconds(weeks[i].p50Seconds)],
      ["Runs", num(weeks[i].runs)],
    ],
    ariaLabel: `Median run time per week for ${hist.repo}`,
  });
  const table = asTable(
    ["Week", "Runs", "Passed", "Failed", "Pass rate", "Median time"],
    weeks.map((w) => [w.week, num(w.runs), num(w.success), num(w.failure), pct(w.passRate), seconds(w.p50Seconds)]),
    [1, 2, 3, 4, 5],
  );
  return h(
    "div",
    { class: "card" },
    h(
      "div",
      { class: "card-head" },
      state.repo ? h("h3", { text: hist.repo }) : h("h3", {}, h("button", { class: "link-button", type: "button", onClick: () => setFilter({ repo: hist.repo }), text: hist.repo })),
      h("span", { class: "meta" }, summary ? rateStatus(summary.passRate) : null, summary ? ` of ${num(summary.runs)} runs` : null),
    ),
    h("div", { class: "chart-title", text: "Runs per week" }),
    runsChart,
    legend([
      ["Passed", pass],
      ["Failed", fail],
      ["Cancelled or other", other],
    ]),
    h("div", { class: "chart-title", text: "Median run time per week" }),
    durChart,
    table,
  );
}

function repoCharts(history, repos) {
  const withRuns = history.filter((x) => x.weeks.length > 0);
  if (withRuns.length === 0) return null;
  const summaries = new Map(repos.map((r) => [r.repo, r]));
  withRuns.sort((a, b) => (summaries.get(b.repo)?.runs ?? 0) - (summaries.get(a.repo)?.runs ?? 0));
  return h(
    "section",
    {},
    sectionHead(state.repo ? "Runs over time" : "Runs over time per repository", "each run counted once, by its final attempt; last 26 weeks with data"),
    h("div", { class: withRuns.length === 1 ? "grid single" : "grid" }, withRuns.map((x) => repoCard(x, summaries.get(x.repo)))),
  );
}

function failureGroups(report) {
  const body = report.failures.length
    ? report.failures.map((g) =>
        h(
          "div",
          { class: "failure" },
          h("div", { class: "count" }, String(g.count), h("small", { text: g.count === 1 ? "failure" : "failures" })),
          h(
            "div",
            {},
            h("div", { class: "meta" }, `${g.jobs.slice(0, 4).join(", ")}${g.jobs.length > 4 ? ` and ${g.jobs.length - 4} more` : ""}`, " · ", g.repos.join(", "), " · ", `first ${day(g.firstSeen)}, last ${day(g.lastSeen)}`),
            h("pre", { text: g.sample.join("\n") }),
          ),
        ),
      )
    : [h("p", { class: "muted", text: "No failed jobs in this range." })];
  return h("section", {}, sectionHead("Failure groups", "failed jobs grouped by the error lines in their logs, most common first"), h("div", { class: "card" }, body));
}

function failingStepsSection(report) {
  const many = !state.repo;
  const body = report.failingSteps.length
    ? dataTable(
        ["Step", "Job", ...(many ? ["Repository"] : []), "Failures", "Runs", "Rate", "Last failed", "Top cause"],
        report.failingSteps.map((s) => [
          s.step,
          s.job,
          ...(many ? [s.repo] : []),
          num(s.failures),
          num(s.runs),
          pct(s.rate),
          h("span", { class: "nowrap", text: day(s.lastFailedAt) }),
          s.topSignature ? h("code", { class: "cause", title: s.topSignature.line ?? "", text: s.topSignature.line ?? s.topSignature.signature }) : h("span", { class: "muted", text: "no log" }),
        ]),
        many ? [3, 4, 5] : [2, 3, 4],
      )
    : h("p", { class: "muted", text: "No step failed in this range." });
  return h("section", {}, sectionHead("Steps that fail most", "the first step to fail in its job; later steps Gitea marks failed are not counted"), h("div", { class: "card" }, body));
}

function redSpellsSection(report) {
  const many = !state.repo;
  const body = report.redSpells.length
    ? dataTable(
        ["Workflow", ...(many ? ["Repository"] : []), "Branch", "Now", "Red spells", "Median", "Longest", "Time red"],
        report.redSpells.map((b) => [
          b.workflow,
          ...(many ? [b.repo] : []),
          b.branch,
          b.open
            ? h("span", {}, h("span", { class: "status bad", text: `red ${seconds(b.open.seconds)}` }), h("span", { class: "muted", text: ` last failed ${day(b.open.lastFailedAt)}` }))
            : h("span", { class: "status good", text: "green" }),
          num(b.spells),
          seconds(b.medianSeconds),
          b.longest ? h("span", { class: "nowrap" }, seconds(b.longestSeconds), h("span", { class: "muted", text: ` from ${day(b.longest.from)}` })) : "-",
          seconds(b.redSeconds),
        ]),
        many ? [4, 5, 6, 7] : [3, 4, 5, 6],
      )
    : h("p", { class: "muted", text: "The default branch never failed in this range." });
  return h("section", {}, sectionHead("Default branch", "red spell: from the first failed run to the end of the next passing one; median and longest of the spells that ended"), h("div", { class: "card" }, body));
}

function lostTimeSection(report) {
  const l = report.lostTime;
  if (!l.overall.jobSeconds) return null;
  const fail = css("--mark-fail");
  const other = css("--mark-other");
  const many = !state.repo;
  /** A stacked meter of failed and re-run time against all job time. */
  const meter = (t) =>
    h(
      "span",
      { class: "meter", role: "img", "aria-label": `${pct(t.share)} lost` },
      h("i", { style: `width:${(t.failedSeconds / t.jobSeconds) * 100}%;background:${fail}` }),
      h("i", { style: `width:${(t.supersededSeconds / t.jobSeconds) * 100}%;background:${other}` }),
    );
  const rows = l.byJob.map((j) => [j.job, ...(many ? [j.repo] : []), seconds(j.lostSeconds), h("span", { class: "meter-cell" }, meter(j), pct(j.share)), seconds(j.failedSeconds), seconds(j.supersededSeconds), j.flakes ? num(j.flakes) : "-"]);
  return h(
    "section",
    {},
    sectionHead("Runner time lost", "failed jobs of each run's final attempt, plus every job of an attempt that a re-run replaced"),
    h(
      "div",
      { class: "card" },
      h(
        "div",
        { class: "tiles" },
        tile("Lost", seconds(l.overall.lostSeconds), `${pct(l.overall.share)} of ${seconds(l.overall.jobSeconds)} job time`),
        tile("Failed jobs", seconds(l.overall.failedSeconds), "final attempt"),
        tile("Replaced by a re-run", seconds(l.overall.supersededSeconds), "every job of an earlier attempt"),
      ),
      legend([
        ["Failed", fail],
        ["Replaced by a re-run", other],
      ]),
      rows.length ? dataTable(["Job", ...(many ? ["Repository"] : []), "Lost", "Share of its time", "Failed", "Re-run", "Flaky commits"], rows, many ? [2, 4, 5, 6] : [1, 3, 4, 5]) : h("p", { class: "muted", text: "No job time lost in this range." }),
    ),
  );
}

function runnerUsage(runners) {
  if (runners.perRunner.length === 0) return h("section", {}, sectionHead("Runner usage"), h("div", { class: "card" }, h("p", { class: "muted", text: "No jobs with a runner in this range." })));
  const color = css("--mark-seq");
  const cards = runners.perRunner.map((p) => {
    const daily = runners.daily.filter((d) => d.runner === p.runner);
    const last = daily.reduce((m, d) => (d.day > m ? d.day : m), "");
    const days = fillDays(daily, last);
    const chart = barChart({
      labels: days.map((d) => ({ short: shortDate(d.day) })),
      series: [{ label: "Busy", color, values: days.map((d) => d.busySeconds / 3600) }],
      height: 150,
      whole: false,
      fmt: (v) => `${Math.round(v * 10) / 10}h`,
      tipTitle: (i) => shortDate(days[i].day),
      tip: (i) => [
        ["Busy", seconds(days[i].busySeconds)],
        ["Job time", seconds(days[i].jobSeconds)],
        ["Jobs", num(days[i].jobs)],
        ["Most at once", num(days[i].peakConcurrent)],
      ],
      ariaLabel: `Busy hours per day for runner ${p.runner}`,
    });
    return h(
      "div",
      { class: "card" },
      h("div", { class: "card-head" }, h("h3", { text: p.runner }), h("span", { class: "meta", text: `${num(p.jobs)} jobs on ${p.activeDays} days` })),
      h(
        "div",
        { class: "tiles" },
        tile("Busy", seconds(p.busySeconds), "time with a job running"),
        tile("Job time", seconds(p.jobSeconds), "all jobs added up"),
        tile("Most at once", String(p.peakConcurrent), p.busiestDay ? `busiest day ${shortDate(p.busiestDay)}` : undefined),
      ),
      h("div", { class: "chart-title", text: "Busy hours per day, last 30 days with data" }),
      chart,
      asTable(
        ["Day", "Jobs", "Busy", "Job time", "Most at once"],
        days.filter((d) => d.jobs > 0).reverse().map((d) => [d.day, num(d.jobs), seconds(d.busySeconds), seconds(d.jobSeconds), num(d.peakConcurrent)]),
        [1, 2, 3, 4],
      ),
    );
  });
  return h("section", {}, sectionHead("Runner usage", "busy counts jobs that ran at the same time once; job time adds them all up"), h("div", { class: cards.length === 1 ? "grid single" : "grid" }, cards));
}

function flakyAndSlow(report) {
  const flaky = report.flaky.length
    ? dataTable(
        ["Job", "Repository", "Flakes", "Commits", "Rate", "Last flake"],
        report.flaky.map((f) => [f.job, f.repo, num(f.flakes), num(f.commits), pct(f.rate), day(f.lastFlakeAt)]),
        [2, 3, 4],
      )
    : h("p", { class: "muted", text: "No job failed and then passed on the same commit." });
  const trend = (t) => (t === null ? "-" : `${t > 0 ? "+" : ""}${t}%`);
  const slow = report.slowJobs.length
    ? dataTable(
        ["Job", "Repository", "Runs", "Median", "95th pct", "Trend"],
        report.slowJobs.map((j) => [j.job, j.repo, num(j.n), seconds(j.p50), seconds(j.p95), trend(j.trendPct)]),
        [2, 3, 4, 5],
      )
    : h("p", { class: "muted", text: "No successful jobs in this range." });
  return [
    h("section", {}, sectionHead("Flaky jobs", "failed, then passed on the same commit"), h("div", { class: "card" }, flaky)),
    h("section", {}, sectionHead("Slowest jobs", "successful runs; trend is the last 14 days' median against the 14 days before, shown with 5 or more runs in each"), h("div", { class: "card" }, slow)),
  ];
}

// ---------- page ----------

function skeleton() {
  content.setAttribute("aria-busy", "true");
  content.replaceChildren(
    h("div", { class: "tiles" }, Array.from({ length: 8 }, () => h("div", { class: "skeleton", style: "height:92px" }))),
    h("section", {}, h("div", { class: "grid" }, Array.from({ length: 2 }, () => h("div", { class: "skeleton", style: "height:420px" })))),
    h("span", { class: "muted", text: "Loading…" }),
  );
}

function emptyState() {
  return h(
    "div",
    { class: "card empty" },
    h("h2", { text: state.repo || state.since ? "Nothing in this range" : "No CI history yet" }),
    state.repo || state.since
      ? h("p", { class: "muted", text: "No runs match the repository and time range you picked." })
      : h("p", { class: "muted" }, "Pull your Gitea Actions history first with ", h("code", { text: "gitea-pulse sync" }), ", then reload this page."),
    state.repo || state.since ? h("button", { class: "button", type: "button", onClick: () => setFilter({ repo: "", since: "" }), text: "Show everything" }) : null,
  );
}

function errorState(err) {
  return h(
    "div",
    { class: "card empty alert", role: "alert" },
    h("h2", { text: "Couldn't load the dashboard" }),
    h("p", { class: "muted", text: `${err.message} Check that gitea-pulse serve is still running.` }),
    h("button", { class: "button", type: "button", onClick: load, text: "Try again" }),
  );
}

let loadId = 0;
async function load() {
  const id = ++loadId;
  hideTip();
  skeleton();
  try {
    const [summary, report, history, runners] = await Promise.all([api("summary"), api("report?limit=20"), api("history"), api("runners")]);
    if (id !== loadId) return;
    fillRepoSelect(summary.repos);
    $("title").textContent = state.repo || "CI overview";
    const children = [];
    if (report.totals.runs === 0 && report.totals.jobs === 0) children.push(emptyState());
    else {
      children.push(overview(report, summary.repos));
      if (!state.repo && summary.repos.length > 1) children.push(reposTable(summary.repos));
      children.push(repoCharts(history, summary.repos));
      children.push(redSpellsSection(report));
      children.push(failingStepsSection(report));
      children.push(failureGroups(report));
      children.push(lostTimeSection(report));
      children.push(runnerUsage(runners));
      children.push(...flakyAndSlow(report));
    }
    content.replaceChildren(...children.filter(Boolean));
  } catch (err) {
    if (id !== loadId) return;
    content.replaceChildren(errorState(err));
  } finally {
    if (id === loadId) content.setAttribute("aria-busy", "false");
  }
}

let knownRepos = "";
function fillRepoSelect(repos) {
  const sel = $("repo");
  const names = repos.map((r) => r.repo).sort((a, b) => a.localeCompare(b));
  if (state.repo && !names.includes(state.repo)) names.unshift(state.repo);
  const key = names.join("\n");
  if (key !== knownRepos && !state.repo) {
    knownRepos = key;
    sel.replaceChildren(h("option", { value: "", text: "All repositories" }), ...names.map((n) => h("option", { value: n, text: n })));
  } else if (sel.options.length <= 1) {
    sel.replaceChildren(h("option", { value: "", text: "All repositories" }), ...names.map((n) => h("option", { value: n, text: n })));
  }
  sel.value = state.repo;
}

function setFilter(next) {
  Object.assign(state, next);
  $("repo").value = state.repo;
  $("since").value = state.since;
  writeUrl();
  window.scrollTo({ top: 0 });
  load();
}

// ---------- theme ----------

function applyTheme(choice) {
  const root = document.documentElement;
  root.classList.add("theme-switching");
  const dark = choice === "dark" || (choice === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  root.classList.toggle("dark", dark);
  root.dataset.theme = choice;
  for (const b of document.querySelectorAll("#theme-menu [data-theme]")) b.setAttribute("aria-checked", String(b.dataset.theme === choice));
  requestAnimationFrame(() => root.classList.remove("theme-switching"));
}

function setupTheme() {
  const button = $("theme-button");
  const menu = $("theme-menu");
  const items = [...menu.querySelectorAll("button")];
  const close = (focus) => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (focus) button.focus();
  };
  button.addEventListener("click", () => {
    const open = menu.hidden;
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) (items.find((b) => b.getAttribute("aria-checked") === "true") ?? items[0]).focus();
  });
  menu.addEventListener("keydown", (e) => {
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") close(true);
    else if (e.key === "ArrowDown") (e.preventDefault(), items[(i + 1) % items.length].focus());
    else if (e.key === "ArrowUp") (e.preventDefault(), items[(i - 1 + items.length) % items.length].focus());
  });
  for (const b of items)
    b.addEventListener("click", () => {
      try {
        localStorage.setItem("gitea-pulse-theme", b.dataset.theme);
      } catch {}
      applyTheme(b.dataset.theme);
      close(true);
      load(); // chart colours are read from the theme's tokens
    });
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !e.target.closest(".theme")) close(false);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (document.documentElement.dataset.theme === "system") (applyTheme("system"), load());
  });
  applyTheme(document.documentElement.dataset.theme || "system");
}

// ---------- start ----------

readUrl();
$("since").value = state.since;
$("repo").addEventListener("change", (e) => setFilter({ repo: e.target.value }));
$("since").addEventListener("change", (e) => setFilter({ since: e.target.value }));
window.addEventListener("scroll", hideTip, { passive: true });
setupTheme();
load();
