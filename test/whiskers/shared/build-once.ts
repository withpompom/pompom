// The web app built once for a whole vitest run (Stream D, 23 November 2026). Each Whiskers file
// starts its own harness and vitest runs files side by side, so a build in each file emptied
// `apps/web/dist` under the pages the others had open: "Failed to load module script ... MIME type
// of text/html" and an app that never started, on Linux once a sixth Whiskers file joined the unit
// stage. The first file to take the lock builds; the others wait for its mark, or fail at once with
// its error. Files run in vitest's worker processes, so the run is named by their parent's pid.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** How long a lock just taken may have no pid in it yet, before it counts as abandoned. */
export const PID_GRACE_MS = 5_000;
const MARK_KEPT_MS = 6 * 60 * 60_000;

export interface BuildOnce {
  /** Where the locks and marks live. */
  dir: string;
  /** Names the run: every file of one vitest run gives the same. */
  run: string;
  /** The newest change to what is built: a mark older than it is an earlier run's. */
  newest: number;
  build: () => void;
  waitMs: number;
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Builds once for the run. A mark left by an earlier run whose vitest had the same pid is older
 * than any change since, so a run after an edit still builds.
 */
export function buildOnce({ dir, run, newest, build, waitMs }: BuildOnce): void {
  const built = join(dir, `built-${run}`);
  const failed = join(dir, `failed-${run}`);
  const building = join(dir, `building-${run}`);
  const holderFile = join(building, "pid");
  const fresh = (mark: string) => existsSync(mark) && statSync(mark).mtimeMs > newest;
  mkdirSync(dir, { recursive: true });
  const until = Date.now() + waitMs;
  for (;;) {
    if (fresh(built)) return;
    if (fresh(failed))
      throw new Error(
        `Whiskers: the web app's build failed in another test file: ${readFileSync(failed, "utf8")}`,
      );
    try {
      mkdirSync(building);
      break;
    } catch {}
    // A lock whose holder has gone (a crashed run) is taken over, so it never blocks a later run:
    // the holder writes its pid as soon as it has the lock.
    if (!holderAlive(holderFile)) {
      rmSync(building, { recursive: true, force: true });
      continue;
    }
    if (Date.now() > until)
      throw new Error(
        `Whiskers: waited ${Math.round(waitMs / 1000)} s for another test file's build of the web app`,
      );
    pause(250);
  }
  try {
    writeFileSync(holderFile, String(process.pid));
    for (const name of readdirSync(dir))
      if (
        /^(built|failed)-/.test(name) &&
        Date.now() - statSync(join(dir, name)).mtimeMs > MARK_KEPT_MS
      )
        rmSync(join(dir, name), { force: true });
    try {
      build();
    } catch (e) {
      writeFileSync(failed, String((e as Error).message ?? e).slice(0, 2000));
      throw e;
    }
    writeFileSync(built, "");
  } finally {
    rmSync(building, { recursive: true, force: true });
  }
}

/** Whether the process holding the lock still runs; a lock with no pid yet counts as held at first. */
function holderAlive(holderFile: string): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(holderFile, "utf8"));
  } catch {
    try {
      return Date.now() - statSync(dirname(holderFile)).mtimeMs < PID_GRACE_MS;
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
