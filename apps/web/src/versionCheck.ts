// One version check for every way in (docs/version-check-plan.md, shells card 1a, decided on 26 November 2026): the page looks whether Pompom serves another build than its own, one check at
// a time and never for ever, and says in words why it will reload. Kept apart from api.ts, with
// nothing of the browser in it, so each rule is tested on its own.

import { PAGE_PROTOCOL } from "@pompom/core/page-protocol";

/** What a look found: another build than this page's, the same, or no answer. */
export type BuildAnswer = "new" | "same" | "unreachable";

/** Why the page will reload: each starts the same reload, at rest, with the same line. */
export type ReloadReason = "restart" | "new build" | "protocol" | "failed piece" | "saves failing";

/** A look that has not answered by then is given up: it counts as no answer (draft 4, Codex). */
export const CHECK_TIMEOUT = 10_000;
/** While the page is in sight, it looks this often too, beside each feed's open and each focus. */
export const LOOK_EVERY = 10 * 60_000;
/** Failed saves of the same words, with a reload waiting, before the words are kept to come back. */
export const FAILED_SAVES = 3;

/** The page's entry script, as `index.html` names it. */
const ENTRY = /\/assets\/index-[\w-]+\.js/;
export const entryOf = (html: string): string | null => ENTRY.exec(html)?.[0] ?? null;

/**
 * Whether the served `index.html` names another entry than the page's own. A page with no entry of
 * its own (the dev server's) or a served page naming none is the same: nothing to reload to.
 */
export function compareBuild(servedHtml: string, own: string | null): "new" | "same" {
  const served = entryOf(servedHtml);
  return served && own && served !== own ? "new" : "same";
}

/**
 * The server's page protocol against the page's: the same; behind (the server's is higher: an
 * update the page must reload for); or ahead (the page is newer, after a manual rollback, which
 * counts as behind and reloads at rest with the ordinary words). A server that says none (one
 * from before this change) is the same.
 */
export function protocolAnswer(server: unknown, own = PAGE_PROTOCOL): "same" | "behind" | "ahead" {
  if (typeof server !== "number" || !Number.isInteger(server) || server === own) return "same";
  return server > own ? "behind" : "ahead";
}

/** The line's words, fixed and the page's own (draft 4, What changes 2 and 4). */
export function reloadWords(reason: ReloadReason): string {
  if (reason === "protocol") return "Pompom was updated. Reload to keep writing.";
  if (reason === "saves failing")
    return "Pompom was updated, and could not save your last words. They come back after the reload.";
  return "Pompom was updated. It will reload when you stop for a moment.";
}

/** Timers, given so the tests can drive them. */
export interface Timers {
  setTimeout: (f: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}
const realTimers: Timers = {
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/**
 * One look at a time: a second asked while one runs joins it. A look is given `timeoutMs` for its
 * request and the reading of its answer; past that it is aborted and counts as no answer, which
 * frees the next, so a stalled answer never holds every later look (draft 4).
 */
export function oneLookAtATime(
  run: (signal: AbortSignal) => Promise<BuildAnswer>,
  timeoutMs = CHECK_TIMEOUT,
  timers: Timers = realTimers,
): () => Promise<BuildAnswer> {
  let running: Promise<BuildAnswer> | undefined;
  return () => {
    if (running) return running;
    const stop = new AbortController();
    let timer: unknown;
    const gaveUp = new Promise<BuildAnswer>((resolve) => {
      timer = timers.setTimeout(() => {
        stop.abort();
        resolve("unreachable");
      }, timeoutMs);
    });
    const look = run(stop.signal).catch((): BuildAnswer => "unreachable");
    const done = Promise.race([look, gaveUp]).finally(() => {
      timers.clearTimeout(timer);
      running = undefined;
    });
    running = done;
    return done;
  };
}

/**
 * Saves of one editor that keep failing: how many tries of the same words have failed in a row.
 * Words that change start the count again, and a save that goes through clears it.
 */
export function failedSaves() {
  let text: string | undefined;
  let count = 0;
  return {
    failed(words: string): number {
      if (words !== text) {
        text = words;
        count = 0;
      }
      return ++count;
    },
    saved(): void {
      text = undefined;
      count = 0;
    },
    /** Whether `words` have failed to save `FAILED_SAVES` times in a row. */
    stuck(words: string): boolean {
      return words === text && count >= FAILED_SAVES;
    },
  };
}

/**
 * A change feed's reconnect (server answered an open tab for two days, 4 December 2026): the
 * first try after a second, each next one twice as late up to half a minute, a little jitter so
 * tabs do not come back together, and never sooner than half a minute while the page is out of
 * sight. `fails` counts the tries since the feed last stayed open for `FEED_STEADY`.
 */
export const FEED_FIRST = 1000;
export const FEED_MOST = 30_000;
/** A feed open this long is steady again: the next drop starts from a second. */
export const FEED_STEADY = 10_000;
export function feedRetryMs(fails: number, hidden: boolean, random = Math.random()): number {
  const base = hidden ? FEED_MOST : Math.min(FEED_MOST, FEED_FIRST * 2 ** Math.max(0, fails));
  return Math.round(base * (0.9 + 0.2 * random));
}

/**
 * The reload at rest's looks at the server's build: every half second for the first
 * `REST_LOOKS_FAST`, then once in `REST_LOOK_SLOW`, so a page that cannot reload yet (an editor that
 * waits) asks twice a minute, not twice a second. Milliseconds until the next look may go.
 */
export const REST_LOOKS_FAST = 10;
export const REST_LOOK_FAST = 500;
export const REST_LOOK_SLOW = 30_000;
export function restLookIn(looks: number, lastLookAt: number, now: number): number {
  const gap = looks < REST_LOOKS_FAST ? REST_LOOK_FAST : REST_LOOK_SLOW;
  return Math.max(0, lastLookAt + gap - now);
}

/**
 * A save Pompom refused as sent (a page older or newer than its server) is tried again 5 seconds
 * after the first refusal, then twice as late each time up to 5 minutes, so words that cannot be
 * kept in this browser are still tried, never the whole note every 5 seconds for ever. `refusals`
 * counts the refusals of the same words (failedSaves().failed).
 */
export const REFUSED_FIRST = 5000;
export const REFUSED_MOST = 5 * 60_000;
export function refusedRetryMs(refusals: number): number {
  return Math.min(REFUSED_MOST, REFUSED_FIRST * 2 ** Math.max(0, refusals - 1));
}
