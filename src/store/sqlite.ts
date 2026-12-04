// Loads node:sqlite without Node's ExperimentalWarning on stderr. Node prints that warning when
// the module is first loaded, so the load happens here, once, with the warning filtered out.
type SqliteModule = typeof import("node:sqlite");

function load(): SqliteModule {
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const type = typeof rest[0] === "string" ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
    const name = typeof warning === "string" ? type : warning.name;
    const text = typeof warning === "string" ? warning : warning.message;
    if (name === "ExperimentalWarning" && /sqlite/i.test(text)) return;
    return (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule("node:sqlite") as SqliteModule;
  } finally {
    process.emitWarning = original;
  }
}

const sqlite = load();
export const DatabaseSync = sqlite.DatabaseSync;
export type DatabaseSync = InstanceType<typeof sqlite.DatabaseSync>;
