// At hand in the browser (docs/at-hand-plan.md, sections 3, 6 and 7): the last answer of `recent`,
// kept in memory only (never in the browser's storage, so private titles are not left in its
// files), asked again when the app is idle and when what it lists may have changed, never while
// you type; and the open counter, which tells `recent record` that something was looked at for 5
// seconds in a row, in front and visible, or saved sooner.
import { call, onChange, pieceOn, tabName, writingHere } from "./api.ts";

export type AtHandWhat =
  | "note"
  | "folder"
  | "file"
  | "outside"
  | "conversation"
  | "change"
  | "captures"
  | "filing"
  | "reminder"
  | "reminders";

export interface AtHandReason {
  kind:
    | "writing"
    | "waiting"
    | "missed"
    | "opened-today"
    | "most-days"
    | "asked"
    | "opened"
    | "edited";
  at?: number;
  count?: number;
  words?: string;
  time?: string;
}

export interface AtHandRow {
  kind: "carry-on" | "waiting" | "recent";
  what: AtHandWhat;
  title: string;
  /** The note's icon, one emoji, when it has one (docs/emoji-plan.md, section 6). */
  icon?: string | null;
  target: string;
  line?: number;
  private?: true;
  /** A saved answer private only through what it was made from: its mark says why. */
  madeFrom?: true;
  reason: AtHandReason;
  /** A recent row's latest open, edit or question (core's athand/list.ts). */
  last?: number;
}

export interface AtHandAnswer {
  now: number;
  rows: AtHandRow[];
  remembered: number;
  quietLine: boolean;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const dayOf = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** "12 minutes ago", "yesterday": as the terminal says it (core's athand/list.ts `ago`). */
export function ago(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE) return "just now";
  if (d < 60 * MINUTE) {
    const m = Math.floor(d / MINUTE);
    return `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  }
  if (dayOf(at) === dayOf(now)) {
    const h = Math.floor(d / (60 * MINUTE));
    return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  }
  // The day before today by the calendar, not 24 hours back: a day with a clock change is 23 or
  // 25 hours long (core's athand/list.ts dayBefore).
  let before = now - 20 * 60 * MINUTE;
  while (dayOf(before) === dayOf(now)) before -= 15 * MINUTE;
  if (dayOf(at) === dayOf(before)) return "yesterday";
  return `${Math.max(2, Math.round(d / DAY))} days ago`;
}

/** A row's reason in words, worded now so "12 minutes ago" stays true while the answer is kept. */
export function reasonWords(r: AtHandReason, now: number): string {
  switch (r.kind) {
    case "writing":
      return `Writing here ${ago(r.at ?? now, now)}`;
    case "waiting":
      return r.words ?? "";
    case "missed":
      return `Missed at ${r.time ?? ""}`;
    case "opened-today":
      return `Opened ${r.count ?? 2} times today`;
    case "most-days":
      return "Opened most days this week";
    case "asked":
      return `Asked ${ago(r.at ?? now, now)}`;
    case "opened":
      return `Opened ${ago(r.at ?? now, now)}`;
    case "edited":
      return `Edited ${ago(r.at ?? now, now)}`;
  }
}

/**
 * A Recent row's reason in a word or two, shown at its end in place of a time: the rows are ranked
 * by how often and how lately (frecency), so a time beside each looked out of order (8 November
 * 2026). The whole reason, with its time, stays the row's tooltip and accessible name.
 */
export function shortReason(r: AtHandReason): string {
  switch (r.kind) {
    case "writing":
      return "Writing";
    case "waiting":
      return "Waiting";
    case "missed":
      return r.time ? `Missed ${r.time}` : "Missed";
    case "opened-today":
      return `${r.count ?? 2} times today`;
    case "most-days":
      return "Most days";
    case "asked":
      return "Asked";
    case "opened":
      return "Opened";
    case "edited":
      return "Edited";
  }
}

/**
 * Kinds the bar cannot open yet, left out before ranking. Conversations wait for a way to open a
 * kept conversation again (an Ask thread has no address yet) (decided 5 November 2026, docs/at-hand-plan.md section 8).
 */
const SKIP = ["conversation"];

let kept: { note: string | undefined; answer: AtHandAnswer; at: number } | undefined;
let asking: Promise<void> | undefined;
let again = false;
let wanted: string | undefined;
const listeners = new Set<() => void>();

/**
 * The last answer for the note this tab shows; never waits. Asked for another note than the kept
 * answer's, the kept rows are given without that note's own, so the bar is never blank after
 * moving to another note while the new answer waits for typing to rest (Codex's recheck,
 * 6 November 2026). The same object for the same note, so a screen can tell when it changed.
 */
let lent: { note: string | undefined; from: AtHandAnswer; answer: AtHandAnswer } | undefined;
export function atHandNow(note: string | undefined): AtHandAnswer | undefined {
  if (!kept) return undefined;
  if (kept.note === note) return kept.answer;
  if (lent && lent.note === note && lent.from === kept.answer) return lent.answer;
  const from = kept.answer;
  const answer = {
    ...from,
    rows: from.rows.filter((r) => !(r.what === "note" && r.target === note)),
  };
  lent = { note, from, answer };
  return answer;
}

/** Told when a new answer has come (the bar ignores it while it is open: it never swaps rows). */
export function onAtHand(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Ask again for the note this tab shows. Asked once at a time: asks meanwhile are joined into one
 * more; while you type or compose, the ask waits until typing rests.
 */
export function refreshAtHand(note: string | undefined): void {
  wanted = note;
  if (asking) {
    again = true;
    return;
  }
  asking = (async () => {
    try {
      if (!(await pieceOn("at-hand"))) return;
      while (writingHere()) await new Promise((r) => setTimeout(r, 1000));
      const asked = wanted;
      const answer = await call<AtHandAnswer>("recent", {
        ...(asked ? { note: asked } : {}),
        limit: 8,
        skip: SKIP,
      });
      kept = { note: asked, answer, at: Date.now() };
      for (const l of listeners) l();
    } catch {
      // The last answer stays; the next change asks again.
    } finally {
      asking = undefined;
      if (again) {
        again = false;
        refreshAtHand(wanted);
      }
    }
  })();
}

let started = false;
/**
 * Keep the answer fresh for this tab: once the app is idle after starting, then whenever what At
 * hand lists may have changed (a file, a capture, a reminder) and when the window comes back in
 * front. `note` says which note the tab shows now.
 */
export function startAtHand(note: () => string | undefined): void {
  if (started) return;
  started = true;
  const ask = () => refreshAtHand(note());
  const idle = (window as { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback;
  if (idle) idle(ask);
  else setTimeout(ask, 200);
  onChange((c) => {
    if (
      c.type === "changed" ||
      c.type === "captures" ||
      c.type === "reminder" ||
      c.type === "reminders answered"
    )
      ask();
  });
  window.addEventListener("focus", ask);
  window.addEventListener("hashchange", ask);
}

/** What an open is of: a vault path, a grant's id for a file outside the vault. */
export type OpenKind = "note" | "folder" | "file" | "outside";

/** What counts as an open: this long in a row, in front and visible. */
export const OPEN_MS = 5000;

/**
 * Count an open of this thing once it has been in front and visible for 5 seconds in a row
 * (hiding the window or moving to another app starts again), or at once when `saved()` is called.
 * Once per showing: the returned `stop` ends it; `saved` counts it now if not yet counted.
 */
export function countOpen(
  kind: OpenKind,
  path: string,
  note: () => string | undefined,
  /** True while the thing is leaving its path (a note being moved): the open counts where it went. */
  leaving: () => boolean = () => false,
): { stop: () => void; saved: () => void } {
  let done = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inFront = () => !document.hidden && document.hasFocus();
  const count = () => {
    if (done) return;
    // Leaving its path: asked again in a moment; the page that follows it ends this one.
    if (leaving()) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(count, 1000);
      return;
    }
    done = true;
    stopWatching();
    void pieceOn("at-hand").then((on) => {
      if (!on) return;
      if (leaving()) {
        // Begun to leave as it was being counted: counted later, here or where it went.
        if (stopped) return;
        done = false;
        timer = setTimeout(count, 1000);
        return;
      }
      call("recent record", { kind, path, tab: tabName() }).then(
        () => refreshAtHand(note()),
        () => {},
      );
    });
  };
  const restart = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!done && inFront()) timer = setTimeout(count, OPEN_MS);
  };
  const stopWatching = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    document.removeEventListener("visibilitychange", restart);
    window.removeEventListener("focus", restart);
    window.removeEventListener("blur", restart);
  };
  document.addEventListener("visibilitychange", restart);
  window.addEventListener("focus", restart);
  window.addEventListener("blur", restart);
  restart();
  return {
    stop: () => {
      done = true;
      stopped = true;
      stopWatching();
    },
    saved: count,
  };
}
