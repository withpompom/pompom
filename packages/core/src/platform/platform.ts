import { linux } from "./linux.ts";
import { macos } from "./macos.ts";
import type { Platform, SystemName } from "./types.ts";
import { windows } from "./windows.ts";

/**
 * One system's side. Looked up when called, never kept in a table made at load: the macOS side
 * imports modules that import this one, so a table could be made before it exists.
 */
export function platformFor(system: SystemName): Platform {
  return system === "darwin" ? macos : system === "win32" ? windows : linux;
}

/** The system Pompom is running on. Any other Unix is treated as Linux, best effort (D14). */
export function platform(): Platform {
  return platformFor(process.platform as SystemName);
}
