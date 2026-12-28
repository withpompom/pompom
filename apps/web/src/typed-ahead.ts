// Where the first words go while Today's note is being made: a real text field that takes the focus
// the moment an empty Today may open, so an input method, a paste and fast typing work as anywhere,
// and the editor takes its words over as it opens (LiveEditor's `typedBefore`). Without it the keys
// went to the page, where a "c" opens Captures and takes the focus, and everything typed was lost
// (measured 14 December 2026: 62 letters of 62). Words leave it only into the note: if the note
// cannot be made they are shown with why (TodayPage), and if the page is left they are added to
// the day, or kept here and counted as unsaved.

import { CommandFailed, call, holdUnsaved } from "./api.ts";
import { markUnkept } from "./live/drafts.ts";
import { foldFor, TEXT_MEASURE } from "./Rail.tsx";
import { untilRead } from "./readAgain.ts";

const HOLDER = "typed-ahead";
/** Somewhere that takes keys itself: the focus is never taken from it. */
const ELSEWHERE =
  "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], [role='tree']";

/** What Today gives its note's editor. */
export interface TypedBefore {
  /** Today's note, not another day's: how it looks with no words yet (live/insert.ts). */
  today: boolean;
  settled: () => Promise<void> | undefined;
  /** Where the cursor is in the words, while someone is typing them: the editor goes on from there. */
  typing: () => { anchor: number; head: number } | undefined;
  /** Escape was pressed in the field, or the user is in the To do card: the note opens at rest. */
  left: () => boolean;
  take: () => string;
  /** Someone is at the field to write, though it may be empty just now: the next key is a letter. */
  writing: () => boolean;
  /** The note could not be read: a field with no words goes, and the keys are the page's. */
  unread: () => void;
  /**
   * Asked once they are taken: they go on from the cursor (typed as the note just made opened), not in
   * a paragraph of their own (a day's, and words kept from an earlier visit).
   */
  atCursor?: () => boolean;
}

interface Open {
  date: string;
  el: HTMLTextAreaElement;
  composing: boolean;
  /** What had the focus: the link pressed, most often. */
  before: HTMLElement | null;
  /** The keys pressed, while they are all plain ones the page could have had; else undefined. */
  keys: KeyboardEventInit[] | undefined;
  /** Left by Escape: the focus is not given back to it. */
  left: boolean;
  /** When it last took words. */
  typedAt: number;
}
/** More than one letter at once is words; a key alone, or brackets to move by days, a command. */
const isWords = (text: string) => text.length > 1 && !/^[[\]\s]+$/.test(text);
let open: Open | undefined;
/** Words whose field has gone and whose note has not taken them, by day. */
const kept = new Map<string, string>();
/** Words on their way into their day by `leave`: offered to no editor, or they would go in twice. */
const going = new Map<string, string>();

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n");
/** Every word of the day no note has, in the order typed: an earlier visit's, then the field's. */
const words = (date: string) =>
  join(kept.get(date), open?.date === date ? open.el.value : undefined);

function tell() {
  const all = [...kept.values(), ...going.values(), open?.el.value ?? ""].filter((t) => t !== "");
  holdUnsaved(HOLDER, all.length > 0);
  markUnkept(HOLDER, all.length ? all.join("\n\n") : undefined);
}

/**
 * The field where the note's first line will be, so nothing jumps as the note takes the words: the
 * card as `.note-layout` sets it at the page's width (styles.css), and the line as far below the
 * card's top as the day's heading and the line about the note put it (a phone's wrap).
 */
function place(el: HTMLElement) {
  const page = document.querySelector<HTMLElement>("main.page");
  if (!page) return;
  const box = page.getBoundingClientRect();
  const css = getComputedStyle(page);
  const wide = page.clientWidth - Number.parseFloat(css.paddingLeft) * 2;
  const phone = window.innerWidth <= 600;
  const fold = foldFor(wide);
  const beside = fold === "" ? 32 + 352 : fold === "strip" ? 16 + 44 : 0;
  const card = fold === "strip" ? Math.min(948, wide - beside) : wide - beside;
  const left = fold === "strip" ? (wide - card - beside) / 2 : 0;
  const [before, after] = phone ? [56, 56] : [72, fold === "row" ? 32 : 56];
  el.style.left = `${box.left + Number.parseFloat(css.paddingLeft) + left + before + 1}px`;
  el.style.width = `${Math.min(card - before - after - 2, TEXT_MEASURE)}px`;
  el.style.top = `${box.top + Number.parseFloat(css.paddingTop) + (phone ? 332 : 230)}px`;
}

/** The field gone, its words kept for its day. */
function close() {
  if (!open) return;
  const { date, el } = open;
  open = undefined;
  if (el.value) kept.set(date, join(kept.get(date), el.value));
  el.remove();
}

export const typedAhead = {
  words,

  /**
   * The field for a day whose note may be on its way, unless something else has the focus.
   * `unseen`: on a page that shows the day empty, until the first key (styles.css), which is of
   * words. `onLeft`: Escape was pressed in it.
   */
  start(date: string, o: { unseen?: boolean; onLeft?: () => void } = {}) {
    if (document.activeElement?.closest(ELSEWHERE) && document.activeElement !== open?.el) return;
    if (open?.date === date) {
      // Still there, its focus lost to a press on the page.
      if (!open.left) open.el.focus({ preventScroll: true });
      return;
    }
    close();
    const el = document.createElement("textarea");
    el.className = "typed-ahead";
    el.setAttribute("aria-label", "Today's note");
    el.value = kept.get(date) ?? "";
    if (o.unseen && !el.value) el.dataset.unseen = "";
    const now: Open = {
      date,
      el,
      composing: false,
      before: document.activeElement as HTMLElement | null,
      keys: el.value || o.unseen ? undefined : [],
      left: false,
      typedAt: 0,
    };
    kept.delete(date);
    el.addEventListener("compositionstart", () => {
      now.composing = true;
      now.keys = undefined;
    });
    el.addEventListener("compositionend", () => {
      now.composing = false;
    });
    el.addEventListener("paste", () => {
      now.keys = undefined;
    });
    el.addEventListener("keydown", (e) => {
      delete el.dataset.unseen;
      // Out of it, as out of the note: the next keys are the page's (Esc, then [ for the day before),
      // and the note opens at rest.
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        now.left = true;
        el.blur();
        o.onLeft?.();
      }
      const held = e.metaKey || e.ctrlKey || e.altKey;
      // The cursor moved about in what is typed, or all of it selected: that is writing, wherever
      // the cursor is after.
      if (held && el.value && /^(Arrow|Home$|End$|a$)/.test(e.key)) now.keys = undefined;
      if (e.isComposing || held) return;
      now.keys?.push({ key: e.key, code: e.code, shiftKey: e.shiftKey });
    });
    // So is a press in it, wherever the cursor is after.
    el.addEventListener("pointerdown", () => {
      now.keys = undefined;
    });
    el.addEventListener("input", () => {
      delete el.dataset.unseen;
      // Typed and taken out again is writing too: the next letter is of words.
      if (!el.value) now.keys = undefined;
      now.typedAt = Date.now();
      tell();
    });
    open = now;
    place(el);
    document.body.append(el);
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  },

  /** The day's answer is late: a key typed from here on, or before, is of words, never a command. */
  late(date: string) {
    if (open?.date === date) open.keys = undefined;
  },

  /**
   * The day has its note already: the focus given up at once, and a plain key pressed meanwhile is
   * the page's, as on any other day. Words can be no command, nor what was composed, pasted or
   * typed while Pompom was not answering: the field stays with them until the note's editor is there.
   */
  giveUp(date: string) {
    if (open?.date !== date || open.composing) return;
    const { el, keys, before, left } = open;
    const had = document.activeElement === el;
    const text = el.value;
    // Opened for words (past midnight, after a wait): the next key is one, till the editor is there;
    // and what is in it already stays, a new line alone too, though Escape left it.
    if (!keys && ((had && !left) || text)) return;
    // A letter no plain key gave (Option-2, dictation) is no command either.
    // Nor one the cursor was moved about, by a key, Cmd with one or a click: that is writing.
    const pressed = (keys ?? [])
      .filter((k) => k.key !== "Shift")
      .map((k) => (k.key?.length === 1 ? k.key : "\0"))
      .join("");
    const moved = el.selectionStart !== text.length;
    if (text.trim() && (!had || !keys || moved || isWords(text) || text !== pressed)) return;
    el.value = "";
    close();
    tell();
    if (!had) return;
    if (before?.isConnected) before.focus({ preventScroll: true });
    for (const k of keys ?? [])
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { ...k, bubbles: true, cancelable: true }),
      );
  },

  /** No note is coming: the field goes, its words kept to be shown. */
  stop(date: string) {
    if (open?.date === date) {
      // New lines alone are no words to show, nor to be counted as unsaved.
      if (!open.el.value.trim()) open.el.value = "";
      close();
    }
    tell();
  },

  /** Resolved once no input method is in the middle of a word here; nothing to wait for when none is. */
  settled(): Promise<void> | undefined {
    if (!typedAhead.composing()) return undefined;
    return (async () => {
      while (typedAhead.composing()) await new Promise((r) => setTimeout(r, 20));
    })();
  },

  typing(date: string): { anchor: number; head: number } | undefined {
    if (open?.date !== date || document.activeElement !== open.el) return undefined;
    const { el } = open;
    const before = words(date).length - el.value.length;
    const [from, to] = [before + el.selectionStart, before + el.selectionEnd];
    return el.selectionDirection === "backward"
      ? { anchor: to, head: from }
      : { anchor: from, head: to };
  },

  /** An input method is in the middle of a word in the field. */
  composing: () => !!open?.composing && open.el.isConnected,

  /** Someone is writing in the field (a day's, if given): mid-word, or with words typed within `ms`. */
  writing: (ms: number, date = open?.date) =>
    open?.date === date &&
    (typedAhead.composing() ||
      (!!open?.el.value && document.activeElement === open.el && Date.now() - open.typedAt < ms)),

  atField: (date: string) =>
    open?.date === date && !open.keys && !open.left && document.activeElement === open.el,

  /** The note at `from` is now at `to`: its field and its words are for that. */
  follow(from: string, to: string) {
    if (from === to) return;
    const were = kept.get(from);
    kept.delete(from);
    if (were) kept.set(to, join(kept.get(to), were));
    if (open?.date === from) open.date = to;
  },

  /** The day's words, for its note's editor, which has them from here on. */
  take(date: string): string {
    const text = words(date);
    if (open?.date === date) close();
    kept.delete(date);
    tell();
    return text;
  },

  /**
   * The page was left with words no note had taken: added to the day, or kept as unsaved. With no
   * answer, or one lost, nobody knows whether they are in: asked again under the same name until it
   * is known, so they go in once, and until then they are counted as unsaved and given to no editor.
   */
  async leave(date: string): Promise<void> {
    const text = typedAhead.take(date);
    if (!text.trim() || going.has(date)) {
      if (text.trim()) kept.set(date, text);
      tell();
      return;
    }
    going.set(date, text);
    tell();
    const once = crypto.randomUUID();
    const added = await untilRead(
      (_first, signal) => call("daily append", { date, text, once }, signal),
      {
        closed: () => false,
        // Not while only the day's note can say whether they are in, and it cannot be read.
        final: (e) =>
          e instanceof CommandFailed && e.code !== "unavailable" && e.data.ask !== "again",
        waiting: () => {},
      },
    ).then(
      () => true,
      () => false,
    );
    going.delete(date);
    // Kept, and counted as unsaved: the day's note takes them, or its page shows them, when next opened.
    if (!added) kept.set(date, join(text, kept.get(date)));
    // Left again meanwhile: those words go in now. Not while the day's field is open, which has them.
    else if (kept.has(date) && open?.date !== date) return typedAhead.leave(date);
    tell();
  },
};
