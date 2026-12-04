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
const ERROR_LINE = /error|fail|exception|exit ?code|fatal|panic|denied|refused|timed? ?out|cannot|could not|unable to/i;
// Lines the Actions runner itself adds to every failed job: they say nothing about the cause.
const WRAPPER_LINE = /Job failed|^\s*❌|Failure - |^exitcode '|^\s*shell:|^\s*(?:🐳|✅|⭐|🚀)|Cleaning up container|Removed container|\[command\]/;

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
    .replace(/\s+/g, " ")
    .trim();
}

function cleanLines(log: string): string[] {
  return stripAnsi(log)
    .split(/\r?\n/)
    .map((l) => l.replace(LEADING_TIMESTAMP, "").trimEnd())
    .filter((l) => l.trim() !== "");
}

/**
 * Picks the lines that explain a failure: the first few lines that look like errors, skipping the
 * runner's own wrapper lines. With none, the name of the failed step, else the last few non-empty lines.
 */
export function extractErrorLines(log: string, max = 3): string[] {
  const lines = cleanLines(log);
  const marker = lines.findIndex((l) => /^\s*❌|Failure - /.test(l));
  const body = lines.filter((l) => !WRAPPER_LINE.test(l));
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const l of body) {
    if (!ERROR_LINE.test(l)) continue;
    const key = normalizeLine(l);
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push(l.trim());
    if (errors.length === max) break;
  }
  if (errors.length > 0) return errors;
  // No error-looking line: name the failed step, which is stable across runs, else use the tail.
  const step = marker === -1 ? undefined : lines[marker]!.match(/Failure - (?:Main )?(.+)$/)?.[1];
  if (step) return [`Step failed: ${step.trim()}`];
  const before = marker === -1 ? lines : lines.slice(0, marker);
  return before.filter((l) => !WRAPPER_LINE.test(l)).slice(-max).map((l) => l.trim());
}

export function computeSignature(log: string, max = 3): Signature {
  const sample = extractErrorLines(log, max);
  const normalized = [...new Set(sample.map(normalizeLine))].filter((l) => l !== "");
  const key = normalized.length > 0 ? normalized.join("\n") : "unknown failure";
  return { signature: createHash("sha256").update(key).digest("hex").slice(0, 16), sample: sample.map((l) => l.slice(0, 300)) };
}
