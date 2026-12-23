// How many threads the reader uses (docs/picture-reader-plan.md, "Decided on 8 November 2026"):
// up to four where the machine has four cores or more, by physical cores where they can be told,
// since threads past the cores fight (measured on two cores, four logical processors).
import { readFileSync } from "node:fs";

/** Physical cores in a `/proc/cpuinfo`, or null where it does not say. */
export function coresInCpuinfo(text: string): number | null {
  const cores = new Set<string>();
  for (const block of text.split(/\n\s*\n/)) {
    const physical = /^physical id\s*:\s*(\d+)/m.exec(block)?.[1];
    const core = /^core id\s*:\s*(\d+)/m.exec(block)?.[1];
    if (physical === undefined || core === undefined) continue;
    cores.add(`${physical}:${core}`);
  }
  return cores.size > 0 ? cores.size : null;
}

/** This machine's physical cores, or null where they cannot be told (Windows, an arm64 Linux). */
export function physicalCores(read: () => string = () => readFileSync("/proc/cpuinfo", "utf8")) {
  try {
    return coresInCpuinfo(read());
  } catch {
    return null;
  }
}

/** Four threads on four physical cores or more; two otherwise, when the cores cannot be told too. */
export const readerThreads = (cores: number | null): number =>
  cores !== null && cores >= 4 ? 4 : 2;
