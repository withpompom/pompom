// Moving to a new version (release plan, Updating). Pompom never updates itself: the package
// manager replaces what the stable path leads to. The server notices, and moves to the new version
// only when that is safe: nothing running, nothing written for a while, no tab holding unsaved
// words, and a checked copy of Pompom's records made. Started by the login service, it then stops
// with an error, so launchd starts it again through the stable path, as the new version. Started
// by hand, it only says so once.
import { realpathSync } from "node:fs";
import { resolveStable } from "@pompom/core";

export interface UpdateWatch {
  /** The stable path the program was started by, such as Homebrew's bin link. */
  program: string;
  /** Whether to restart into the new version (the login service will start it again). */
  restart: boolean;
  /** How often to look; tests shorten it. */
  everyMs?: number;
  /** How long to wait after a failed copy of the records before trying again; tests shorten it. */
  retryMs?: number;
}

/** What might make moving now unsafe, in plain words, or null when nothing does. */
export type Busy = () => string | null;

const real = (p: string): string | null => {
  try {
    // Windows: a path through `current` is known by the version folder the pointer names.
    return realpathSync(resolveStable(p));
  } catch {
    return null;
  }
};

/**
 * Watch the stable path. A change counts once it is seen twice in a row, since an update relinks
 * the path in steps. Returns a function that stops watching.
 */
export function watchForUpdate(
  w: UpdateWatch,
  o: {
    busy: Busy;
    /** Hold new work (true) from just before the copy, or let it go again (false) if moving fails. */
    hold: (on: boolean) => void;
    /** A checked copy of the records, made before moving. */
    prepare: () => Promise<void>;
    /** Stop, so the new version starts. */
    move: (reason: string) => void | Promise<void>;
    log: (m: string) => void;
  },
): () => void {
  const started = real(w.program);
  let seen: string | null | undefined;
  let said: string | undefined;
  let moving = false;
  let retryAt = 0;
  const timer = setInterval(() => {
    if (moving) return;
    const now = real(w.program);
    if (now === started) {
      seen = undefined;
      return;
    }
    if (seen !== now) {
      seen = now;
      return;
    }
    const what =
      now === null
        ? `Pompom is no longer at ${w.program}.`
        : "A new version of Pompom is installed.";
    if (!w.restart) {
      if (said !== what) o.log(`${what} Restart pompom serve to use it.`);
      said = what;
      return;
    }
    const why = o.busy();
    if (why) {
      const line = `${what} Pompom moves to it once ${why}.`;
      if (said !== line) o.log(line);
      said = line;
      return;
    }
    if (Date.now() < retryAt) return;
    moving = true;
    o.hold(true);
    o.prepare().then(
      async () => {
        // Looked at again after the copy (Codex): someone may have begun writing while it was made;
        // messages from tabs that arrived during it are taken in first.
        await new Promise((r) => setTimeout(r, Math.min(1000, w.everyMs ?? 30_000)));
        const late = o.busy();
        // The program looked at again too (outside review, 7 December 2026): an update put back,
        // or the program taken away, while the copy was made is not the move this set out for.
        // New work goes on, and a later change that holds is moved to as usual.
        const still = real(w.program) === now;
        if (late || !still) {
          if (!still) seen = undefined;
          o.hold(false);
          moving = false;
          return;
        }
        clearInterval(timer);
        await o.move(`${what} Restarting into it.`);
      },
      (error: Error) => {
        // Without a checked copy, Pompom stays as it is and tries again later.
        o.hold(false);
        o.log(
          `${what} The copy of Pompom's records made before moving failed (${error.name}); staying on this version for now.`,
        );
        retryAt = Date.now() + (w.retryMs ?? 10 * 60 * 1000);
        moving = false;
      },
    );
  }, w.everyMs ?? 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
