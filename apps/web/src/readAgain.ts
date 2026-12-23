// Reading again after a failure in passing (Pompom restarting, an answer cut short).
import { CommandFailed } from "./api.ts";

/** The wait before the next try, after `tries` failures in a row: 2 s, 4 s, 8 s, up to 30 s. */
export function againAfter(tries: number): number {
  return Math.min(1000 * 2 ** Math.min(tries, 5), 30_000);
}

/**
 * Whether a note's failed links answer is asked again: always, except when the page moved on (an
 * abort) or the note is not there (its render says so). Without it a first opening whose links
 * failed kept an empty rail and an unseen "0 backlinks" until some change in the vault (hunt #1
 * and E's review of a-open-text-first, 4 December 2026).
 */
export function linksAskedAgain(e: unknown): boolean {
  if (e instanceof Error && e.name === "AbortError") return false;
  if (e instanceof DOMException && e.name === "AbortError") return false;
  return !(e instanceof CommandFailed && e.code === "not_found");
}

/** The wait for an answer that does not come before asking beside it: 10 s, 20 s, 40 s, then each minute. */
export function besideAfter(asks: number): number {
  return Math.min(10_000 * 2 ** Math.min(asks - 1, 3), 60_000);
}

/**
 * A note's first read for its editor, asked until it is answered. Asked once only, a read that
 * failed or never came left the note's place blank, with "Saved" over it and nothing to write in
 * (Today, 18 December 2026). One that fails is asked again, waiting longer each time; one that does
 * not answer is asked again beside it, and the first answer is taken. Both are said (`waiting`).
 * `ask` is told whether it is the first, and given a signal: at most two asks wait at once, so a
 * server that hangs never holds every connection, saves' included. The oldest is never the one
 * broken off for a newer: however slow, its answer is taken. Once answered, the other is broken
 * off. It ends when the editor closed (never answered then), or on the newest ask's failure that
 * does not pass (`final`): an older one's may be about a path the note has since left.
 */
export function untilRead<T>(
  ask: (first: boolean, signal: AbortSignal) => Promise<T>,
  on: {
    closed: () => boolean;
    final: (e: Error) => boolean;
    waiting: () => void;
    /** Aborted when its page or editor goes: every ask is broken off at once, and the timer ends. */
    left?: AbortSignal;
  },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let asks = 0;
    let fails = 0;
    let next: ReturnType<typeof setTimeout> | undefined;
    const open: AbortController[] = [];
    const end = () => {
      done = true;
      clearTimeout(next);
      for (const ctl of open.splice(0)) ctl.abort();
    };
    // Not AbortSignal.any: Safari has it only from 17.4.
    if (on.left?.aborted) return end();
    on.left?.addEventListener("abort", end, { once: true });
    const go = () => {
      if (done) return;
      if (on.closed()) return end();
      const mine = ++asks;
      if (mine > 1) on.waiting();
      next = setTimeout(go, besideAfter(asks));
      const ctl = new AbortController();
      open.push(ctl);
      // Answered, either way: it holds no connection, so it never pushes out one still waited for.
      const shut = () => {
        const i = open.indexOf(ctl);
        if (i >= 0) open.splice(i, 1);
      };
      if (open.length > 2) open.splice(1, 1)[0]?.abort();
      ask(mine === 1, ctl.signal).then(
        (r) => {
          shut();
          if (done) return;
          end();
          resolve(r);
        },
        (e: Error) => {
          shut();
          if (done || mine !== asks || on.closed()) return;
          if (on.final(e)) {
            end();
            reject(e);
            return;
          }
          on.waiting();
          clearTimeout(next);
          next = setTimeout(go, againAfter(++fails));
        },
      );
    };
    go();
  });
}
