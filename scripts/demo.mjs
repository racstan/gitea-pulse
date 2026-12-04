// Films the demo video and takes the README's pictures from sample CI history (scripts/demo-data.mjs):
//   npm run build && node scripts/demo.mjs [output folder]
//
// It syncs the sample history into a throwaway SQLite file through a fake Gitea, serves the dashboard on
// its own port, and plays three scenes in headless Chrome: the CLI (real `sync` and `report` output in a
// drawn terminal), the dashboard, and an AI agent asking the MCP server about a failed run (the tool's
// answer is the real one; the chat around it is drawn). Every frame Chrome paints is kept.
//
// It writes to the output folder (default docs/media): gitea-pulse-demo.mp4 (the whole video, kept out
// of git), cli.gif, dashboard.gif and mcp.gif (cut from the video), and the README's screenshots
// overview.png, failures.png, runners.png and light.png.
// Needs playwright-core (set PLAYWRIGHT_CORE to its index.mjs if it is not installed here), Chrome
// (CHROME, default /usr/bin/google-chrome; on Windows "C:/Program Files/Google/Chrome/Application/chrome.exe")
// and ffmpeg on the PATH.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main } from "../dist/cli.js";
import { sampleGitea } from "./demo-data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(here, "..", "docs", "media"));
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "gitea-pulse-demo-"));
const db = join(work, "gitea-pulse.sqlite");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const pw = process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href : "playwright-core";
const { chromium } = await import(pw);

// --- the sample history, synced as a user would ----------------------------------------------------

const gitea = sampleGitea(new Date());
const deps = { env: { GITEA_URL: "https://gitea.example.com", GITEA_TOKEN: "sample" }, fetch: gitea.fetch, minGapMs: 0 };
let syncText = "";
await main(["sync", "--db", db], (t) => (syncText += t), deps);
let reportText = "";
await main(["report", "--db", db, "--since", "30d", "--limit", "4"], (t) => (reportText += t), deps);
const flakeRun = gitea.newestFlakeRun;

// The MCP server's real answer to run_failure, over stdio.
const mcpAnswer = await new Promise((resolveAnswer, reject) => {
  const child = spawn(process.execPath, [join(here, "..", "dist", "cli.js"), "mcp", "--db", db], { stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    for (const line of buf.split("\n").slice(0, -1)) {
      const msg = JSON.parse(line);
      if (msg.id === 2) {
        child.kill();
        resolveAnswer(msg.result.content.map((c) => c.text).join("\n"));
      }
    }
    buf = buf.slice(buf.lastIndexOf("\n") + 1);
  });
  child.on("error", reject);
  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "demo", version: "1" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "run_failure", arguments: { repo: "demo/web-shop", run: flakeRun } } });
});

// --- the dashboard -------------------------------------------------------------------------------

const port = 41_870 + Math.floor(Math.random() * 20);
const server = spawn(process.execPath, [join(here, "..", "dist", "cli.js"), "serve", "--db", db, "--port", String(port)], { stdio: "ignore" });
const base = `http://127.0.0.1:${port}/`;
for (let i = 0; i < 50; i++) {
  if (await fetch(base).then((r) => r.ok, () => false)) break;
  await pause(100);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--headless=new", "--hide-scrollbars"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1.5, colorScheme: "dark" });
const page = await context.newPage();

// --- screenshots for the README ------------------------------------------------------------------

async function sectionShot(file, from, to) {
  const box = await page.evaluate(
    ([a, b]) => {
      const find = (t) => [...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === t);
      const top = find(a).getBoundingClientRect().top + scrollY - 24;
      const bottomEl = b ? find(b).closest("section") ?? find(b).parentElement : null;
      const bottom = bottomEl ? bottomEl.getBoundingClientRect().bottom + scrollY + 24 : top + 900;
      return { x: 0, y: Math.max(0, top), width: document.documentElement.clientWidth, height: bottom - Math.max(0, top) };
    },
    [from, to],
  );
  await page.screenshot({ path: join(out, file), clip: box, fullPage: true });
}

await page.goto(base);
await page.waitForSelector("#content[aria-busy=false]");
await pause(500);
await page.screenshot({ path: join(out, "overview.png") });
await page.selectOption("#repo", "demo/web-shop");
await page.waitForSelector("#content[aria-busy=false]");
await pause(500);
await sectionShot("failures.png", "Steps that fail most", "Failure groups");
await sectionShot("runners.png", "Runner time lost", "Runner usage");
await page.evaluate(() => localStorage.setItem("gitea-pulse-theme", "light"));
await page.goto(base + "?repo=demo%2Fapi&since=30d");
await page.waitForSelector("#content[aria-busy=false]");
await pause(500);
await page.screenshot({ path: join(out, "light.png") });
await page.evaluate(() => localStorage.removeItem("gitea-pulse-theme"));

// --- filming -------------------------------------------------------------------------------------

const frames = join(work, "frames");
mkdirSync(frames);
const shots = [];
const cdp = await context.newCDPSession(page);
cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
  const file = join(frames, `${String(shots.length).padStart(5, "0")}.jpg`);
  writeFileSync(file, Buffer.from(data, "base64"));
  shots.push({ file, t: metadata.timestamp });
  await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
});
const started = Date.now() / 1000;
const marks = {};
const mark = (name) => (marks[name] = Date.now() / 1000 - started);
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1140, everyNthFrame: 1 });

const shell = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#0d1117;color:#e6edf3;font:15px/1.5 "Segoe UI",system-ui,sans-serif}
  .card{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center}
  .card h1{font-size:46px;margin:0;letter-spacing:-.5px}.card p{margin:0;color:#9da7b3;font-size:21px}.card code{color:#7ee787;font-size:22px}
  .term{margin:36px auto;width:1160px;height:650px;background:#010409;border:1px solid #30363d;border-radius:10px;overflow:hidden;display:flex;flex-direction:column}
  .bar{height:34px;background:#161b22;display:flex;align-items:center;gap:8px;padding:0 14px;color:#9da7b3;font-size:13px}
  .dot{width:12px;height:12px;border-radius:50%;background:#30363d}
  pre{margin:0;padding:16px 20px;font:14px/1.45 Consolas,"Cascadia Mono",monospace;white-space:pre;overflow:hidden;flex:1}
  .p{color:#7ee787}.c{color:#79c0ff}
  .chat{width:980px;margin:30px auto;display:flex;flex-direction:column;gap:14px}
  .msg{padding:14px 18px;border-radius:12px;max-width:820px;font-size:16px}
  .user{align-self:flex-end;background:#1f6feb;color:#fff}.ai{background:#161b22;border:1px solid #30363d}
  .tool{align-self:flex-start;font:13px Consolas,monospace;color:#9da7b3;border:1px solid #30363d;border-radius:20px;padding:5px 12px}
  .tool b{color:#d2a8ff}.answer{background:#010409;border:1px solid #30363d;border-radius:10px;font:13px/1.45 Consolas,monospace;white-space:pre-wrap;padding:14px 16px;max-height:330px;overflow:hidden}
  .hidden{opacity:0;transform:translateY(8px)}.shown{opacity:1;transform:none;transition:all .35s}
</style></head><body>${body}</body></html>`;

// A drawn scene. Its own blank page, since the dashboard's Content-Security-Policy forbids inline styles.
async function scene(html) {
  await page.goto("about:blank");
  await page.setContent(html);
}

async function caption(text) {
  await page.evaluate((t) => {
    let el = document.getElementById("demo-caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "demo-caption";
      el.style.cssText = "position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:9999;background:rgba(1,4,9,.88);color:#fff;font:600 19px 'Segoe UI',system-ui,sans-serif;padding:10px 20px;border-radius:24px;border:1px solid rgba(255,255,255,.18);transition:opacity .3s;white-space:nowrap";
      document.body.appendChild(el);
    }
    el.style.opacity = t ? "1" : "0";
    if (t) el.textContent = t;
  }, text);
}

async function scroll(to, ms = 1200) {
  await page.evaluate((y) => {
    const el = [...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === y);
    window.scrollTo({ top: typeof y === "number" ? y : el.getBoundingClientRect().top + scrollY - 80, behavior: "smooth" });
  }, to);
  await pause(ms);
}

async function type(selector, text) {
  for (const ch of text) {
    await page.evaluate(([s, c]) => (document.querySelector(s).lastElementChild.textContent += c), [selector, ch]);
    await pause(45);
  }
}

async function print(lines, gap = 70) {
  for (const line of lines) {
    await page.evaluate((l) => {
      const pre = document.querySelector("pre");
      pre.append(l + "\n");
      pre.scrollTop = pre.scrollHeight;
    }, line);
    await pause(gap);
  }
}

async function command(cmd) {
  await page.evaluate(() => {
    const pre = document.querySelector("pre");
    const p = document.createElement("span");
    p.className = "p";
    p.textContent = "$ ";
    const c = document.createElement("span");
    c.className = "c";
    pre.append(p, c);
  });
  await type("pre", cmd);
  await pause(350);
  await page.evaluate(() => document.querySelector("pre").append("\n"));
}

// Title
await scene(shell(`<div class="card"><h1>gitea-pulse</h1><p>Flaky jobs, slow steps and failure causes for your own Gitea Actions</p><p>CLI · local dashboard · MCP server</p></div>`));
await pause(2800);

// The CLI
mark("cli");
await scene(shell(`<div class="term"><div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span>terminal</span></div><pre></pre></div>`));
await caption("Pull your CI history into a local SQLite file");
await command("npx gitea-pulse sync");
await print(syncText.trimEnd().split("\n"), 500);
await pause(1200);
await caption("…and ask what is flaky, slow or failing");
await command("npx gitea-pulse report --since 30d --limit 4");
await print(reportText.trimEnd().split("\n"), 85);
await pause(2500);
mark("cliEnd");

// The dashboard
mark("dashboard");
await page.goto(base + "?since=30d");
await page.waitForSelector("#content[aria-busy=false]");
await caption("gitea-pulse serve: a dashboard on your own computer");
await pause(3000);
await caption("Pick a repository");
await page.selectOption("#repo", "demo/web-shop");
await page.waitForSelector("#content[aria-busy=false]");
await pause(2600);
await caption("Which steps fail most, and why");
await scroll("Steps that fail most", 3200);
await caption("Failures grouped by their error lines");
await scroll("Failure groups", 3600);
await caption("Runner time lost to failures and re-runs");
await scroll("Runner time lost", 3200);
await caption("Busy runners and queue wait");
await scroll("Runner usage", 3000);
await caption("Flaky and slowest jobs, with their trend");
await scroll("Flaky jobs", 3400);
await caption("Light or dark");
await scroll(0, 900);
await page.click("#theme-button");
await pause(500);
await page.click('#theme-menu [data-theme="light"]');
await pause(2400);
await page.click("#theme-button");
await pause(300);
await page.click('#theme-menu [data-theme="system"]');
await caption("");
await pause(600);
mark("dashboardEnd");

// The MCP server
mark("mcp");
const question = `Run ${flakeRun} in demo/web-shop failed. Should I re-run it?`;
await scene(
  shell(`<div class="chat">
  <div class="msg user hidden" id="q">${question}</div>
  <div class="tool hidden" id="t">gitea-pulse · <b>run_failure</b>  { repo: "demo/web-shop", run: ${flakeRun} }</div>
  <div class="answer hidden" id="a"></div>
  <div class="msg ai hidden" id="r">The end-to-end tests failed on a timeout that gitea-pulse has seen before, and this job has a history of failing and then passing on the same commit. It's a known flake, not your change: I'll re-run it.</div>
</div>`),
);
await caption("gitea-pulse mcp: your AI agent asks before it hits re-run");
await page.$eval("#a", (el, t) => (el.textContent = t), mcpAnswer);
for (const [id, wait] of [["q", 1800], ["t", 1600], ["a", 6500], ["r", 4500]]) {
  await page.$eval(`#${id}`, (el) => el.classList.replace("hidden", "shown"));
  await pause(wait);
}
mark("mcpEnd");

// End card
await caption("");
await scene(shell(`<div class="card"><h1>gitea-pulse</h1><code>npx gitea-pulse sync</code><p>github.com/racstan/gitea-pulse</p></div>`));
await pause(3000);
mark("end");

await cdp.send("Page.stopScreencast");
await browser.close();
server.kill();

// --- the video and the GIFs ------------------------------------------------------------------------

const list = shots.map((s, i) => `file '${s.file.replace(/\\/g, "/")}'\nduration ${((shots[i + 1]?.t ?? started + marks.end) - s.t).toFixed(3)}`).join("\n");
writeFileSync(join(work, "frames.txt"), `${list}\nfile '${shots.at(-1).file.replace(/\\/g, "/")}'\n`);
const offset = shots[0].t - started;
const ff = (args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { stdio: "inherit" });
const video = join(out, "gitea-pulse-demo.mp4");
ff(["-f", "concat", "-safe", "0", "-i", join(work, "frames.txt"), "-vf", "fps=30,scale=1920:1140:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-preset", "slow", "-movflags", "+faststart", video]);
const gif = (name, from, to, { width = 960, fps = 10, colors = 128 } = {}) =>
  ff([
    "-ss", String(Math.max(0, marks[from] - offset)), "-to", String(marks[to] - offset), "-i", video,
    "-vf", `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    join(out, name),
  ]);
gif("cli.gif", "cli", "cliEnd", { width: 800, fps: 6, colors: 24 }); // a terminal needs few colours
gif("dashboard.gif", "dashboard", "dashboardEnd");
gif("mcp.gif", "mcp", "mcpEnd");
rmSync(work, { recursive: true, force: true });
console.log(`Wrote ${out}: gitea-pulse-demo.mp4, cli.gif, dashboard.gif, mcp.gif, overview.png, failures.png, runners.png, light.png`);
