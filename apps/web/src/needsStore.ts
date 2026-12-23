// Needs you, seen from every screen (docs/needs-you-plan.md): what Settings' strip holds, asked of
// `settings needs` once at load, when the tab comes back into view, after the feed reconnects, on
// the server's `needs` event, when pompom.yaml or the AGENTS note changes, and after the safe
// address's setup answers. Never on a keystroke, a save, a scroll or a timer.
//
// Two answers are kept: the latest, for Settings' strip and the bar, and the one shown, for the
// gear's dot and Today's card, which takes the latest only while the page is at rest (rule 15).

import { atRestForSigns, call } from "./api.ts";

/**
 * One thing in Needs you, as `settings needs` gives it (packages/core/src/settings/waiting.ts,
 * written out here since that file reaches core's settings reader, which the page does not load).
 */
export interface WaitingThing {
  key: string;
  kind: "program" | "settings-file" | "agents:spelled" | "agents:missing" | "safe-address";
  waits: boolean;
  words: string;
  data: Record<string, unknown>;
}
interface NeedsAnswer {
  things: WaitingThing[];
}

let latest: WaitingThing[] | undefined;
let shown: WaitingThing[] | undefined;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};

let asking = 0;
async function ask() {
  const n = ++asking;
  try {
    const answer = await call<NeedsAnswer>("settings needs", {});
    if (n !== asking) return;
    latest = answer.things;
    settle();
    tell();
  } catch {
    // Kept as it was: the next trigger asks again.
  }
}

let waiting: number | undefined;
/** The shown answer takes the latest once the page is at rest, checked every half second. */
function settle() {
  if (waiting !== undefined) return;
  const tryNow = () => {
    waiting = undefined;
    if (JSON.stringify(shown) === JSON.stringify(latest)) return;
    if (!atRestForSigns()) {
      waiting = window.setTimeout(tryNow, 500);
      return;
    }
    shown = latest;
    tell();
  };
  tryNow();
}

/** The top files the answer reads (waiting.ts needsFilesChanged, as the page hears them). */
const readsThese = (paths: string[] | undefined) =>
  paths?.some((p) => p === "pompom.yaml" || /^agents\.md$/i.test(p)) ?? false;

let started = false;
function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  void ask();
  window.addEventListener("pompom-needs", () => void ask());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void ask();
  });
}

/** The app's change feed, passed on (App.tsx): one feed per page, not one of its own. */
export function heardChange(c: { type: string; all?: boolean; paths?: string[] }) {
  if (started && c.type === "changed" && (c.all || readsThese(c.paths))) void ask();
}

/** Ask again now: after the safe address's setup answers, or a fix in the strip. */
export const askNeedsAgain = () => void ask();

export function onNeeds(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** What the strip and the bar show: the latest answer. */
export const needsNow = () => latest;
/** What the dot and Today's card show: the latest once the page was at rest. */
export const needsShown = () => shown;

/** "1 thing needs you", "2 things need you". */
export const needYou = (n: number) => `${n} ${n === 1 ? "thing needs" : "things need"} you`;
