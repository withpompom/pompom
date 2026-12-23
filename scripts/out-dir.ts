import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Select the development output root. Writers create it only when they have output. */
export function outRoot(): string {
  if (process.env.POMPOM_RUNS) return process.env.POMPOM_RUNS;
  const privateRoot = join(homedir(), "dev", "Pompom", "runs");
  return existsSync(privateRoot) ? privateRoot : join(import.meta.dirname, "..", ".out");
}
