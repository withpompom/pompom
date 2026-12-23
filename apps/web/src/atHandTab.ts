// The At hand tab's answer in the browser (docs/at-hand-tab-plan.md, sections 5 and 7): the last
// `at-hand` answer, kept in memory only (never in the browser's storage, so private titles are not
// left in its files), asked again on the same events as the bar's (a change, the window back in
// front, another page), never while you type. Each answer is tagged with the note it was for and
// the order it was asked in; one asked earlier that arrives later is dropped. What you do to pins
// yourself (a move, pin, unpin) is applied to the kept answer at once and said as your own, so the
// tab shows it even while it holds still.
import { CommandFailed, call, onChange, pieceOn, writingHere } from "./api.ts";
import type { AtHandRow } from "./atHand.ts";
import type { OpenedT } from "./filesModel.ts";
import { parseRoute } from "./route.ts";

export interface TabPin {
  path: string;
  kind: "note" | "folder" | "file";
  title: string;
  /** A note's icon, one emoji, when it has one (docs/emoji-plan.md, section 6). */
  icon?: string | null;
  gone: boolean;
  private?: boolean;
}

export interface TabNext {
  path: string;
  title: string;
  icon?: string | null;
  reason: "often" | "today";
  count?: number;
  private?: true;
  /** A saved answer private only through what it was made from: its mark says why. */
  madeFrom?: true;
}

export interface TabAnswer {
  now: number;
  pinned: TabPin[];
  next: TabNext[];
  recent: AtHandRow[];
  /** Opened from outside the vault, last opened first; absent where that piece is off. */
  outside?: OpenedT[];
  remembered: number;
  remembering: boolean;
  quietLine: boolean;
}

export interface TabKept {
  /** The note the answer was asked for; undefined with no note in front. */
  note: string | undefined;
  answer: TabAnswer;
  /** Applied by the user in this tab (a pin moved, added or taken away): shown at once. */
  own: boolean;
}

/**
 * Left out of Recent before ranking: what the tab cannot open yet, as in the bar (atHand.ts), and
 * what is opened from outside the vault, which has its own group, so nothing shows twice.
 */
const SKIP = ["conversation", "outside"];
/** Recent's rows: ten, six on a phone (section 4). */
export const RECENT_ROWS = 10;
export const PHONE_ROWS = 6;

/** Rows of Outside the vault shown before "Show all". */
export const OUTSIDE_ROWS = 5;

/**
 * A name in two parts, so it can shorten in its middle: many of these files differ only at the end
 * ("…_series_bible_v1_1.md", "…_series_style_v1_1.md"), which an ending cut would hide.
 */
export function splitName(name: string, tail = 10): [string, string] {
  const chars = [...name];
  if (chars.length <= tail + 4) return [name, ""];
  return [chars.slice(0, -tail).join(""), chars.slice(-tail).join("")];
}

/** Where a folder is, without its own name, which already leads the row. */
export function outsidePlace(g: OpenedT): string {
  return g.kind === "folder" ? g.where.replace(/[/\\][^/\\]*$/, "") || g.where : g.where;
}

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * The note in front for At hand: a note's page, a day's page (its daily note), and Today, which
 * shows today's daily note; none on a folder's overview, the Graph or Settings.
 */
export function noteInFront(hash = location.hash): string | undefined {
  const r = parseRoute(hash);
  if (r.screen === "note") return r.path;
  if (r.screen === "day") return `Daily/${r.date}.md`;
  if (r.screen === "home") return `Daily/${today()}.md`;
  return undefined;
}

let kept: TabKept | undefined;
let asked = 0;
let shown = 0;
let lastNote: string | undefined;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};

/** The kept answer, whatever note it was for; never waits. */
export const tabNow = (): TabKept | undefined => kept;

export function onTab(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const phone = () => typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches;

/** Ask again for this note; an answer asked earlier than the one shown is dropped. */
export function refreshTab(note: string | undefined = noteInFront(), own = false): void {
  lastNote = note;
  const mine = ++asked;
  void (async () => {
    try {
      if (!(await pieceOn("at-hand"))) return;
      while (writingHere()) {
        await new Promise((r) => setTimeout(r, 1000));
        // A later ask has started meanwhile: it answers instead.
        if (asked !== mine) return;
      }
      const answer = await call<TabAnswer>("at-hand", {
        ...(note ? { note } : {}),
        limit: phone() ? PHONE_ROWS : RECENT_ROWS,
        skip: SKIP,
      });
      if (mine < shown) return;
      shown = mine;
      // After your own pin write, the vault's answer is your own act too: its Pinned shows at once
      // even while the tab holds still (a private note dropped among the public pins moves to its
      // run with its lock), while Next and Recent wait.
      kept = { note, answer, own };
      tell();
    } catch {
      // The last answer stays; the next change asks again.
    }
  })();
}

/** Change the kept pins at once, as the user's own act, before the vault has answered. */
function ownPins(change: (pins: TabPin[]) => TabPin[]) {
  if (!kept) return;
  kept = { ...kept, answer: { ...kept.answer, pinned: change(kept.answer.pinned) }, own: true };
  tell();
}

/** The pin a pin sits below in its own run (public or private), or null at the top of its run. */
export function pinAbove(pins: readonly TabPin[], path: string): string | null {
  const at = pins.findIndex((p) => p.path === path);
  const me = pins[at];
  if (!me) return null;
  for (let i = at - 1; i >= 0; i--) {
    const p = pins[i] as TabPin;
    if (!!p.private === !!me.private) return p.path;
  }
  return null;
}

/** The pins with one moved below another of its run, or to the top of its run. */
export function movedPins(pins: readonly TabPin[], path: string, below: string | null): TabPin[] {
  const me = pins.find((p) => p.path === path);
  if (!me) return [...pins];
  const rest = pins.filter((p) => p.path !== path);
  let at: number;
  if (below === null) {
    at = rest.findIndex((p) => !!p.private === !!me.private);
    if (at < 0) at = me.private ? rest.length : 0;
  } else {
    at = rest.findIndex((p) => p.path === below) + 1;
    if (at <= 0) return [...pins];
  }
  return [...rest.slice(0, at), me, ...rest.slice(at)];
}

/**
 * Where Move up or Move down (or Alt-Up, Alt-Down) puts a pin: the pin it then sits below, null
 * for the top of its run, or undefined when it cannot go further that way.
 */
export function stepTarget(
  pins: readonly TabPin[],
  path: string,
  dir: -1 | 1,
): string | null | undefined {
  const me = pins.find((p) => p.path === path);
  if (!me) return undefined;
  const run = pins.filter((p) => !!p.private === !!me.private);
  const i = run.findIndex((p) => p.path === path);
  const j = i + dir;
  if (j < 0 || j >= run.length) return undefined;
  if (dir === 1) return (run[j] as TabPin).path;
  return j === 0 ? null : (run[j - 1] as TabPin).path;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Move a pin below another of its run (null: to its top). Shown at once; the vault's own answer
 * follows. Resolves to a message when the move was refused, after which the tab shows what is
 * there.
 */
export async function movePin(path: string, below: string | null): Promise<string | undefined> {
  const was = kept ? pinAbove(kept.answer.pinned, path) : null;
  ownPins((pins) => movedPins(pins, path, below));
  try {
    await call("pin move", below === null ? { path, top: true } : { path, below });
    return undefined;
  } catch (e) {
    // Refused: this move alone is undone at once, whatever came after it; the vault's answer follows.
    ownPins((pins) => movedPins(pins, path, was));
    return message(e);
  } finally {
    refreshTab(lastNote, true);
  }
}

/**
 * Pin a path: first in its run, or below a pin of its run (a drop at a place), in one change.
 * Resolves to a message when refused.
 */
export async function addPin(
  pin: Omit<TabPin, "gone">,
  below?: string | null,
  /** A drop's place: when the vault says the pin belongs to the other run, first in its own. */
  orFirstOfItsRun = false,
): Promise<string | undefined> {
  const had = kept?.answer.pinned.find((p) => p.path === pin.path);
  const hadAbove = had && kept ? pinAbove(kept.answer.pinned, pin.path) : null;
  const place = (at: string | null | undefined) =>
    ownPins((pins) => {
      const without = pins.filter((p) => p.path !== pin.path);
      return movedPins([{ ...pin, gone: false }, ...without], pin.path, at ?? null);
    });
  place(below);
  mark(pin.path);
  try {
    try {
      await call("pin add", { path: pin.path, ...(below ? { below } : {}) });
    } catch (e) {
      if (
        !(orFirstOfItsRun && below && e instanceof CommandFailed && e.data.reason === "other-run")
      )
        throw e;
      place(null);
      await call("pin add", { path: pin.path });
    }
    return undefined;
  } catch (e) {
    // Refused: this pin alone goes back to how it was, at once.
    ownPins((pins) => {
      const without = pins.filter((p) => p.path !== pin.path);
      return had ? movedPins([had, ...without], had.path, hadAbove) : without;
    });
    return message(e);
  } finally {
    refreshTab(lastNote, true);
  }
}

/** Unpin a path; shown at once. Resolves to a message when refused. */
export async function removePin(path: string): Promise<string | undefined> {
  const had = kept?.answer.pinned.find((p) => p.path === path);
  const hadAbove = had && kept ? pinAbove(kept.answer.pinned, path) : null;
  ownPins((pins) => pins.filter((p) => p.path !== path));
  try {
    await call("pin remove", { path });
    return undefined;
  } catch (e) {
    // Refused: the pin comes back where it was, at once.
    if (had)
      ownPins((pins) =>
        pins.some((p) => p.path === path) ? pins : movedPins([had, ...pins], path, hadAbove),
      );
    return message(e);
  } finally {
    refreshTab(lastNote, true);
  }
}

/** A pin marked for a moment: the one just added, or shown by the notice's Show. */
let marked: { path: string; at: number } | undefined;
export const MARK_MS = 1600;
export function mark(path: string) {
  marked = { path, at: Date.now() };
  tell();
}
export const markedNow = (): string | undefined =>
  marked && Date.now() - marked.at < MARK_MS ? marked.path : undefined;

/** Whether a path is pinned, by the kept answer (undefined before the first answer). */
export const isPinnedNow = (path: string): boolean | undefined =>
  kept ? kept.answer.pinned.some((p) => p.path === path) : undefined;

let started = false;
/**
 * Keep the tab's answer fresh, from the moment the column first draws with the piece on, so the
 * tab's rows are there in the frame it is switched to: once now, then on a change in the vault,
 * a capture or a reminder, the window coming back in front, and another page.
 */
export function startTab(): void {
  if (started) return;
  started = true;
  const ask = () => refreshTab(noteInFront());
  ask();
  onChange((c) => {
    if (
      c.type === "changed" ||
      c.type === "opened" ||
      c.type === "captures" ||
      c.type === "reminder" ||
      c.type === "reminders answered"
    )
      ask();
  });
  window.addEventListener("focus", ask);
  window.addEventListener("hashchange", ask);
}
