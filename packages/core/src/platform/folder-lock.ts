// A lock between processes of this person: the app's build (macapp/app.ts) and the choice of
// Pompom's port (service/port.ts).
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Hold a lock (a folder made exclusively, naming its process) while `work` runs, waiting for the
 * one holding it to finish. A lock whose process has gone is taken over, judged again under a
 * second, short-held lock (`<lock>.takeover`), so a waiter that judged it stale before another
 * took it over never removes the new owner's lock (Codex). Its parent folder must exist.
 */
export async function withFolderLock<T>(
  lock: string,
  work: () => Promise<T>,
  o: { waitMs?: number; beforeTakeover?: () => void; busy: string },
): Promise<T> {
  const owner = join(lock, "pid");
  const guard = `${lock}.takeover`;
  const until = Date.now() + (o.waitMs ?? 15 * 60_000);
  const owns = (dir: string): boolean => {
    try {
      return readFileSync(join(dir, "pid"), "utf8") === String(process.pid);
    } catch {
      return false;
    }
  };
  /** Whether the lock in place now belongs to a process that has gone. */
  const stale = (): boolean => staleAt(lock);
  /** Whether the lock folder `dir` belongs to a process that has gone. */
  const staleAt = (dir: string): boolean => {
    let pid = Number.NaN;
    try {
      pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    } catch {
      // No pid written yet.
    }
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ESRCH";
      }
    }
    // No pid, or not one: a pid is written just after the folder is made, so the lock is taken
    // over only once it is a minute old.
    try {
      return Date.now() - statSync(dir).mtimeMs > 60_000;
    } catch {
      return false;
    }
  };
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 });
      writeFileSync(owner, String(process.pid), { mode: 0o600 });
      break;
    } catch {
      if (stale()) {
        o.beforeTakeover?.();
        let held = false;
        try {
          mkdirSync(guard, { mode: 0o700 });
          writeFileSync(join(guard, "pid"), String(process.pid), { mode: 0o600 });
          held = true;
        } catch {
          // Another waiter is taking over. Its guard is removed only once its process has gone
          // (never by age alone, so a waiter paused inside it keeps it), or, with no pid written,
          // after a minute: the pid follows the folder at once.
          if (staleAt(guard)) {
            try {
              renameSync(guard, `${guard}.gone-${process.pid}`);
              rmSync(`${guard}.gone-${process.pid}`, { recursive: true, force: true });
            } catch {
              // Another waiter moved it first.
            }
          }
        }
        if (held) {
          try {
            // Judged again under the guard: the lock may have been taken over since.
            if (stale()) rmSync(lock, { recursive: true, force: true });
          } finally {
            if (owns(guard)) rmSync(guard, { recursive: true, force: true });
          }
        } else if (Date.now() > until) throw new Error(o.busy);
        else await sleep(50);
      } else if (Date.now() > until) throw new Error(o.busy);
      else await sleep(200);
    }
  }
  try {
    return await work();
  } finally {
    try {
      if (readFileSync(owner, "utf8") === String(process.pid))
        rmSync(lock, { recursive: true, force: true });
    } catch {
      // Gone already.
    }
  }
}
