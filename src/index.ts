import { createRequire } from "node:module";

// Read from package.json, which sits one folder up from both src/ and dist/.
export const VERSION: string = (createRequire(import.meta.url)("../package.json") as { version: string }).version;
