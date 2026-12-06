// The local dashboard: a node:http server that serves the static page in dashboard/ and the
// analyses as JSON. Read-only, no dependencies, bound to 127.0.0.1 by default.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { buildReport, parseSince, repoSummaries, runHistory, runnerLoad, type Filter } from "../analysis/index.js";
import { VERSION } from "../index.js";
import type { Store } from "../store/store.js";

/** The page's files, from the package root (the same path from src/server and dist/server). */
const ASSET_DIR = new URL("../../dashboard/", import.meta.url);
const ASSETS: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/theme.js": { file: "theme.js", type: "text/javascript; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface DashboardOptions {
  /** The address the server is bound to. On a loopback address, requests must name a loopback host (stops DNS rebinding). */
  host?: string;
  /** Answer only requests that name a loopback host, whatever the bind address (the Docker image binds 0.0.0.0 but is published on 127.0.0.1). */
  localOnly?: boolean;
  /** Clock for "since" values like 30d; tests fix it. */
  now?: () => Date;
}

class BadRequest extends Error {}

function filterFrom(q: URLSearchParams, now: Date): Filter {
  const repo = q.get("repo") || undefined;
  const sinceText = q.get("since") || undefined;
  let since: string | undefined;
  if (sinceText) {
    try {
      since = parseSince(sinceText, now);
    } catch (err) {
      throw new BadRequest((err as Error).message.replace("--since", "since"));
    }
  }
  return { repo, since };
}

function intParam(q: URLSearchParams, name: string, fallback: number, max: number): number {
  const v = q.get(name);
  if (v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new BadRequest(`${name} must be a whole number from 1 to ${max}, got "${v}".`);
  return n;
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown) => send(res, status, "application/json; charset=utf-8", JSON.stringify(data));

/** Answers one request. Exported for tests; createDashboardServer wires it to node:http. */
export function handle(store: Store, req: IncomingMessage, res: ServerResponse, options: DashboardOptions = {}): void {
  const now = options.now?.() ?? new Date();
  const hostHeader = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  if ((options.localOnly || (options.host && LOOPBACK.has(options.host))) && !LOOPBACK.has(hostHeader)) return json(res, 403, { error: "This dashboard only answers on localhost." });
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Only GET is supported." });
  const url = new URL(req.url ?? "/", "http://localhost");
  const q = url.searchParams;
  try {
    const db = store.db;
    switch (url.pathname) {
      case "/api/summary": {
        const f = filterFrom(q, now);
        return json(res, 200, { version: VERSION, generatedAt: now.toISOString(), filter: f, repos: repoSummaries(db, f) });
      }
      case "/api/report": {
        const f = filterFrom(q, now);
        return json(res, 200, buildReport(store, { ...f, asOf: now.toISOString(), limit: intParam(q, "limit", 20, 500), minRuns: intParam(q, "minRuns", 3, 10_000) }));
      }
      case "/api/history":
        return json(res, 200, runHistory(db, filterFrom(q, now)));
      case "/api/runners":
        return json(res, 200, runnerLoad(db, filterFrom(q, now)));
      default: {
        const asset = ASSETS[url.pathname];
        if (!asset) return json(res, 404, { error: `Nothing at ${url.pathname}.` });
        return send(res, 200, asset.type, readFileSync(new URL(asset.file, ASSET_DIR)));
      }
    }
  } catch (err) {
    if (err instanceof BadRequest) return json(res, 400, { error: err.message });
    return json(res, 500, { error: (err as Error).message });
  }
}

export function createDashboardServer(store: Store, options: DashboardOptions = {}): Server {
  return createServer((req, res) => handle(store, req, res, options));
}
