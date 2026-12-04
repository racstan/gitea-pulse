import { describe, expect, it } from "vitest";
import { computeSignature, extractErrorLines, signatureOf, normalizeLine, stripAnsi } from "../src/analysis/signature.js";
import { loadFixtures } from "./helpers/fake-gitea.js";

const logs = loadFixtures().logs;
const logFor = (needle: string) => Object.values(logs).find((l) => l.includes(needle))!;

describe("normalizeLine", () => {
  it("strips ANSI codes, timestamps, paths, hashes, numbers, uuids and temp names", () => {
    const a = normalizeLine("\u001b[31m2026-11-25T04:22:59.5319311Z error: cannot open /tmp/build-123/file.php line 42 sha 3fa9c1d2e4b5 id 6f1c2a9e-1b2c-4d3e-8f90-123456789abc tmpAb12");
    const b = normalizeLine("2027-01-02T10:00:00.1Z error: cannot open /var/x/other.php line 7 sha aa11bb22cc33 id 11111111-2222-4333-8444-555555555555 tmpZz99");
    expect(a).toBe(b);
    expect(a).not.toMatch(/\d{4}|\/tmp|\u001b/);
  });

  it("collapses URLs and version numbers", () => {
    expect(normalizeLine("E: Failed to fetch http://archive.ubuntu.com/pool/libfoo_1.2.3-1_amd64.deb")).toBe(normalizeLine("E: Failed to fetch https://mirror.example/other/bar_9.9-2_arm64.deb"));
  });

  it("strips ANSI", () => {
    expect(stripAnsi("\u001b[1;31mred\u001b[0m")).toBe("red");
  });
});

describe("extractErrorLines", () => {
  it("takes the first error lines and skips the runner's own wrapper lines", () => {
    const lines = extractErrorLines(logFor("npm error code ECONNRESET"));
    expect(lines[0]).toBe("npm error code ECONNRESET");
    expect(lines.join("\n")).not.toMatch(/Job failed|Failure - /);
  });

  it("finds a thrown error with a stack in a browser-install log", () => {
    expect(extractErrorLines(logFor("ECONNREFUSED")).join("\n")).toContain("ECONNREFUSED");
  });

  it("falls back to the failed step name when no line looks like an error", () => {
    const log = "2026-01-01T00:00:00.0Z starting\n2026-01-01T00:00:01.0Z compiling\n2026-01-01T00:00:02.0Z   ❌  Failure - Main Build assets\n2026-01-01T00:00:03.0Z 🏁  Job failed\n";
    expect(extractErrorLines(log)).toEqual(["Step failed: Build assets"]);
  });

  it("falls back to the last non-empty lines when there is no marker either", () => {
    expect(extractErrorLines("a\n\nb\nc\nd\n", 2)).toEqual(["c", "d"]);
  });
});

describe("computeSignature", () => {
  it("is stable for the same cause with different numbers, paths and times", () => {
    const x = computeSignature("2026-01-01T00:00:00Z Error: connect ECONNREFUSED 10.0.0.1:443\n");
    const y = computeSignature("2026-05-09T12:30:11Z Error: connect ECONNREFUSED 192.168.4.7:8443\n");
    expect(x.signature).toBe(y.signature);
    expect(x.signature).toMatch(/^[0-9a-f]{16}$/);
  });

  it("differs for different causes", () => {
    expect(computeSignature("Error: out of memory").signature).not.toBe(computeSignature("Error: permission denied").signature);
  });

  it("groups the apt mirror failures regardless of package", () => {
    const a = computeSignature(logFor("E: Failed to fetch"));
    expect(a.sample[0]).toContain("Failed to fetch");
    expect(computeSignature("E: Failed to fetch http://x.example/a_1.0.deb\nE: Unable to fetch some archives\n").signature).toBe(
      computeSignature("E: Failed to fetch http://y.example/b_2.1.deb\nE: Unable to fetch some archives\n").signature,
    );
  });

  it("gives every recorded failed log a signature and a sample", () => {
    for (const log of Object.values(logs)) {
      const s = computeSignature(log);
      expect(s.signature).toMatch(/^[0-9a-f]{16}$/);
      expect(s.sample.length).toBeGreaterThan(0);
    }
  });

  it("handles an empty log", () => {
    expect(computeSignature("").signature).toMatch(/^[0-9a-f]{16}$/);
  });

describe("plural folding", () => {
  it("groups '1 style issue' with '2 style issues'", () => {
    expect(normalizeLine("Found 2 style issues")).toBe(normalizeLine("Found 1 style issue"));
    expect(normalizeLine("3 matches")).toBe(normalizeLine("1 match"));
    expect(computeSignature("Error: 2 style issues found").signature).toBe(computeSignature("Error: 1 style issue found").signature);
    expect(normalizeLine("process failed: class pass")).toBe("process failed: class pass");
  });
  it("signatureOf the stored sample equals the computed signature", () => {
    const sig = computeSignature("x\nError: 5 tests failed\n");
    expect(signatureOf(sig.sample)).toBe(sig.signature);
  });
});

});
