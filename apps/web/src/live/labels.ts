// Jump labels (docs/keyboard-plan.md, section 4): G at rest puts a one- or two-letter label beside
// every block the window shows and on every link in it, home row first. Typing a label moves the
// block cursor there, or focuses the link (Enter then opens it, as after Tab). With two-letter
// labels the first letter narrows. Escape or any other key clears them, and a key that is not a
// label does nothing else.
//
// The labels are an overlay of their own, absolutely placed and out of the text's flow, so no line
// moves when they appear or go. They are small grey type like a footnote's mark, never blue (blue
// means an agent wrote it). They are for the eye; a screen reader has the block cursor's
// announcements (announce.ts) and the links in the Tab order instead.
//
// Drawn only for the window, from the editor's own heights (cursor.ts, `stopsInWindow`), so G costs
// what is on screen, not the length of the note.
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { cursorTo, stopsInWindow, typingEnded, windowInsets } from "./cursor.ts";
import { typedLetter } from "./menuLetters.ts";
import { pointerMoved } from "./pointer.ts";
import { focusOwner, isResting, ownerOf } from "./resting.ts";

/** A label's height in pixels (styles.css). */
const LABEL = 16;

/** The home row, in the order labels are given out. */
export const HOME = ["A", "S", "D", "F", "J", "K", "L"] as const;

/**
 * `n` labels, no one a prefix of another: single letters while the home row is enough, then the
 * last letters of the row become first letters of pairs and the earlier ones stay single. At most
 * 49 (every pair), the most one window shows.
 */
export function assign(n: number): string[] {
  const count = Math.min(n, 49);
  if (count <= HOME.length) return HOME.slice(0, count);
  let p = 1;
  while (p < HOME.length && HOME.length + 6 * p < count) p++;
  const singles = HOME.slice(0, HOME.length - p);
  const out: string[] = [...singles];
  for (const first of HOME.slice(HOME.length - p))
    for (const second of HOME) {
      if (out.length >= count) return out;
      out.push(first + second);
    }
  return out;
}

type Target =
  | { label: string; kind: "block"; at: number; el: HTMLElement }
  | { label: string; kind: "link"; link: HTMLElement; el: HTMLElement };

interface Showing {
  box: HTMLElement;
  targets: Target[];
  typed: string;
  scrollY: number;
  /** The handle and +, hidden while the labels show. */
  away: HTMLElement[];
  off: () => void;
}

const showing = new WeakMap<EditorView, Showing>();

/** Labels are on screen now. */
export const labelsOn = (view: EditorView) => showing.has(view);

/** Take the labels away. */
export function clearLabels(view: EditorView) {
  const s = showing.get(view);
  if (!s) return;
  showing.delete(view);
  s.off();
  s.box.remove();
  // Only the two elements are touched: a class on the editor would restyle every line in the page.
  for (const el of s.away) el.classList.remove("kb-away");
}

/** The links the window shows (at rest they are the Tab stops of the note), in reading order. */
function linksInWindow(view: EditorView): HTMLElement[] {
  const { top, bottom } = windowInsets();
  const out: HTMLElement[] = [];
  for (const el of view.contentDOM.querySelectorAll<HTMLElement>("[role=link][tabindex='0']")) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > top && r.top < bottom) out.push(el);
  }
  return out;
}

/** G: show the labels. False when there is nothing to label (no blocks read, nothing in view). */
export function showLabels(view: EditorView): boolean {
  clearLabels(view);
  if (!isResting(view.state)) return false;
  const base = view.dom.getBoundingClientRect();
  const content = view.contentDOM.getBoundingClientRect();
  const stops = stopsInWindow(view);
  const links = linksInWindow(view).map((el) => ({ el, rect: el.getBoundingClientRect() }));
  // In reading order: by height, a block before the links on its first line.
  const all: Array<
    | { kind: "block"; y: number; at: number }
    | { kind: "link"; y: number; x: number; link: HTMLElement }
  > = [
    ...stops.map((s) => {
      // Beside the first line of its words, not the block's top (a heading's space above it is
      // not its line); a block that begins above the window is labelled at the window's top.
      const c = view.coordsAtPos(s.stop.from, 1);
      const y = c ? Math.max(c.top + (c.bottom - c.top - LABEL) / 2, s.top) : s.top;
      return { kind: "block" as const, y, at: s.stop.from };
    }),
    ...links.map((l) => ({ kind: "link" as const, y: l.rect.top, x: l.rect.left, link: l.el })),
  ];
  // (a link within a few pixels of a block's first line is on that line: the block comes first)
  all.sort((a, b) =>
    Math.abs(a.y - b.y) < 6 && a.kind !== b.kind ? (a.kind === "block" ? -1 : 1) : a.y - b.y,
  );
  if (!all.length) return false;
  const names = assign(all.length);
  const box = document.createElement("div");
  box.className = "kb-labels";
  box.setAttribute("aria-hidden", "true");
  const targets: Target[] = [];
  all.slice(0, names.length).forEach((t, i) => {
    const label = names[i] as string;
    const el = document.createElement("span");
    el.className = `kb-label is-${t.kind}`;
    el.textContent = label;
    if (t.kind === "block") {
      // In the margin beside the block's first line, its right edge just left of the text.
      el.style.top = `${t.y - base.top}px`;
      el.style.left = `${content.left - base.left}px`;
      targets.push({ label, kind: "block", at: t.at, el });
    } else {
      // Over the link's start, raised like a footnote's mark.
      el.style.top = `${t.y - base.top}px`;
      el.style.left = `${t.x - base.left}px`;
      targets.push({ label, kind: "link", link: t.link, el });
    }
    box.append(el);
  });
  view.dom.append(box);
  const away = [
    ...view.dom.querySelectorAll<HTMLElement>(":scope > .block-handle, :scope > .block-plus"),
  ];
  for (const el of away) el.classList.add("kb-away");

  // Gone when the page scrolls (the labels would no longer sit by their blocks), when the pointer
  // really moves, or when it is pressed. A scroll event that merely reports the scroll just made
  // is not new.
  const scrollY = window.scrollY;
  const scrolled = () => {
    if (Math.abs(window.scrollY - scrollY) > 0.5) clearLabels(view);
  };
  const moved = (e: MouseEvent) => {
    if (pointerMoved(e)) clearLabels(view);
  };
  const pressed = () => clearLabels(view);
  window.addEventListener("scroll", scrolled, { passive: true });
  document.addEventListener("mousemove", moved, { capture: true, passive: true });
  document.addEventListener("mousedown", pressed, true);
  showing.set(view, {
    box,
    targets,
    typed: "",
    scrollY,
    away,
    off: () => {
      window.removeEventListener("scroll", scrolled);
      document.removeEventListener("mousemove", moved, true);
      document.removeEventListener("mousedown", pressed, true);
    },
  });
  return true;
}

/** Keys that change what the next key means and are not keys of their own. */
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "AltGraph"]);

/**
 * A key while labels show. True when the key was taken (its default is prevented by the caller);
 * false for a chord, which clears the labels and goes on to be what it is.
 */
export function labelKey(view: EditorView, e: KeyboardEvent): boolean {
  const s = showing.get(view);
  if (!s) return false;
  // Shift alone changes nothing: the labels wait for a letter.
  if (MODIFIERS.has(e.key)) return true;
  if (e.metaKey || e.ctrlKey || e.altKey) {
    clearLabels(view);
    return false;
  }
  const letter = e.key === "Escape" ? null : typedLetter(e);
  const typed = letter && (HOME as readonly string[]).includes(letter) ? s.typed + letter : null;
  const matching = typed ? s.targets.filter((t) => t.label.startsWith(typed)) : [];
  if (!typed || !matching.length) {
    clearLabels(view);
    return true;
  }
  const exact = matching.find((t) => t.label === typed);
  if (!exact) {
    // A pair's first letter: the others dim, the next letter chooses.
    s.typed = typed;
    for (const t of s.targets) t.el.classList.toggle("is-dim", !t.label.startsWith(typed));
    return true;
  }
  clearLabels(view);
  typingEnded(view);
  if (exact.kind === "block") {
    // The column holds the focus again if a link did, and the cursor goes there by the least scroll.
    if (document.activeElement !== ownerOf(view)) focusOwner(view);
    cursorTo(view, exact.at);
  } else {
    // The same as Tab: the block cursor follows the focus, and Enter opens the link.
    exact.link.focus({ preventScroll: true });
  }
  return true;
}

/** The labels go when the note changes under them, or comes out of rest. */
export const labelsPlugin = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      if (!showing.has(this.view)) return;
      if (u.docChanged || u.heightChanged || !isResting(u.state)) clearLabels(this.view);
    }
    destroy() {
      clearLabels(this.view);
    }
  },
);
