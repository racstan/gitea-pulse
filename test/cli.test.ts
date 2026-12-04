import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";

function run(args: string[]) {
  let text = "";
  return main(args, (t) => (text += t)).then((code) => ({ code, text }));
}

describe("cli", () => {
  it("prints help with no command", async () => {
    const { code, text } = await run([]);
    expect(code).toBe(0);
    expect(text).toContain("gitea-pulse sync");
  });

  it("rejects an unknown command", async () => {
    const { code, text } = await run(["nope"]);
    expect(code).toBe(2);
    expect(text).toContain("Unknown command: nope");
  });
});
