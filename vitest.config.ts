import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // .claude/worktrees holds helper agents' copies of the repo, with their own tests.
  test: { exclude: [...configDefaults.exclude, ".claude/**"] },
});
