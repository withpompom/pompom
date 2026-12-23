// Pompom's desktop entry and icons on Linux brought up to date where an installed Pompom runs
// (docs/markdown-reader-step4-plan.md, part 3): at an installed server's start, which init and
// start bring up through the login service, and at doctor --fix. Never under the test runner.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { machineDir } from "../commands/config.ts";
import { updateDesktopCache } from "./linux.ts";
import { type EntryState, refreshDesktop } from "./linux-desktop.ts";
import { platform } from "./platform.ts";
import { desktopEnv, refreshManagerEnv } from "./screen-env.ts";
import { shipped } from "./shipped.ts";
import { type FilesState, refreshWindowsFiles, windowsRootHere } from "./windows-files.ts";

/**
 * The entry's state after the refresh; undefined off Linux, under tests, or on a failure. The user
 * manager is read first, without blocking, so the folders are the desktop's.
 */
export async function refreshLinuxDesktop(): Promise<EntryState | "no install" | undefined> {
  if (platform().system !== "linux" || process.env.VITEST) return undefined;
  try {
    if (process.env.INVOCATION_ID) await refreshManagerEnv();
    return refreshDesktop({
      home: homedir(),
      env: desktopEnv(),
      machine: machineDir(),
      shippedFile: (p) => readFileSync(shipped(p)),
      updateCache: (dir) => updateDesktopCache(dir),
    });
  } catch {
    // doctor says what is wrong; Open With waits for the next start or doctor --fix.
    return undefined;
  }
}

/**
 * Windows' file type, launcher, Settings entry and shortcut brought up to date (step 4, part 4), at
 * an installed server's start and at doctor --fix; undefined off Windows, under tests, or on a
 * failure; "no install" outside an install the script made.
 */
export async function refreshWindowsHere(): Promise<FilesState | "no install" | undefined> {
  if (platform().system !== "win32" || process.env.VITEST) return undefined;
  const root = windowsRootHere();
  if (!root) return "no install";
  try {
    return await refreshWindowsFiles({
      root,
      icon: readFileSync(shipped("design/mascot/windows/pompom.ico")),
    });
  } catch {
    return undefined;
  }
}
