// Failure signatures: the error lines of a failed job's log, cleaned of everything that changes
// between runs (timestamps, paths, hashes, numbers), then hashed so equal causes group together.
import { createHash } from "node:crypto";

export interface Signature {
  /** 16 hex characters. */
  signature: string;
  /** The raw error lines the signature came from (timestamps removed), for showing to a person. */
  sample: string[];
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const LEADING_TIMESTAMP = /^\s*\d{4}-\d\d-\d\dT[\d:.]+Z?\s?/;
const ERROR_LINE = /error|fail|exception|exit ?code|fatal|panic|denied|refused|\btimed? ?out\b|cannot|could not|unable to/i;
// Lines the Actions runner itself adds to every failed job: they say nothing about the cause.
const WRAPPER_LINE = /^\s*at\s|Job failed|^\s*❌|Failure - |^exitcode '|^\s*shell:|^\s*(?:🐳|✅|⭐|🚀)|Cleaning up container|Removed container|\[command\]/;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

/** Replaces the parts of a line that vary between runs with fixed tokens. */
export function normalizeLine(line: string): string {
  return stripAnsi(line)
    .replace(LEADING_TIMESTAMP, "")
    .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, "<time>")
    .replace(/\b\d{1,2}:\d\d:\d\d(?:\.\d+)?\b/g, "<time>")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, "<url>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/(?:[A-Za-z]:\\|~\/|\.{1,2}\/|\/)(?:[^\s'"`:,;()<>|=]+[\\/])*[^\s'"`:,;()<>|=]*/g, "<path>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi, "<hex>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/\b(?:tmp|temp)[\w.-]*\b/gi, "<tmp>")
    .replace(/\d+(?:\.\d+)*/g, "<n>")
    // "1 style issue" and "2 style issues" are the same cause: fold plural endings.
    .replace(/\b([A-Za-z]+?(?:ch|sh|x|ss|z))es\b/g, "$1")
    .replace(/\b([A-Za-z]{2,}[a-rt-zA-RT-Z])s\b/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanLines(log: string): string[] {
  return stripAnsi(log)
    .split(/\r?\n/)
    .map((l) => l.replace(LEADING_TIMESTAMP, "").trimEnd())
    .filter((l) => l.trim() !== "");
}

/** How many non-empty lines before the failure marker are searched for the cause. */
const WINDOW = 60;

/**
 * Picks the lines that explain a failure. The runner prints the failing step's output right before
 * its "Failure - <step>" line, so only the last WINDOW lines before it are searched, skipping the
 * runner's own wrapper lines. Of the error-looking lines found, the first and the last ones are
 * kept (the root cause usually comes first, the summary last). With none, the name of the failed
 * step, else the last few non-empty lines.
 */
export function extractErrorLines(log: string, max = 3): string[] {
  const lines = cleanLines(log);
  const marker = lines.findIndex((l) => /^\s*❌|Failure - /.test(l));
  const end = marker === -1 ? lines.length : marker;
  const window = lines.slice(Math.max(0, end - WINDOW), end).filter((l) => !WRAPPER_LINE.test(l));
  const matches: string[] = [];
  const seen = new Set<string>();
  for (const l of window) {
    if (!ERROR_LINE.test(l)) continue;
    const key = normalizeLine(l);
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push(l.trim());
  }
  if (matches.length > 0) return matches.length <= max ? matches : [matches[0]!, ...matches.slice(-(max - 1))];
  // No error-looking line: name the failed step, which is stable across runs, else use the tail.
  const step = marker === -1 ? undefined : lines[marker]!.match(/Failure - (?:Main )?(.+)$/)?.[1];
  if (step) return [`Step failed: ${step.trim()}`];
  return window.slice(-max).map((l) => l.trim());
}

/**
 * The signature of stored sample lines. Analyses call this on read, so a change to normalizeLine
 * regroups failures that were synced before it, without a re-sync.
 */
export function signatureOf(sample: string[]): string {
  const normalized = [...new Set(sample.map(normalizeLine))].filter((l) => l !== "");
  const key = normalized.length > 0 ? normalized.join("\n") : "unknown failure";
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export function computeSignature(log: string, max = 3): Signature {
  const sample = extractErrorLines(log, max).map((l) => l.slice(0, 300));
  return { signature: signatureOf(sample), sample };
}
