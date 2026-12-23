// Cmd-Shift-O (Ctrl-Shift-O elsewhere): a short list of this note's headings, filtered as you type,
// to jump to one (docs/keyboard-plan.md, section 4). It is the command bar's own look (the same
// panel, the same rows) over the note, not a screen of its own. The list is the Contents tab's: the
// editor's headings, read the same way. Enter puts the block cursor on the heading at rest (the note
// stays at rest, the page scrolls by the least), or the caret at its start while writing. Escape
// closes it and gives the focus back to where it was.
//
// Matching folds case and full-width letters and treats Chinese as plain text, as Contents does;
// words being composed by an input method are not matched until the composition is confirmed.

import { Facet } from "@codemirror/state";
import { type EditorView, ViewPlugin } from "@codemirror/view";
import { foldText } from "../contentsFilter.ts";
import { sheetOpen } from "../handover.ts";
import { cursorTo, stopsOf } from "./cursor.ts";
import { imeEvent } from "./ime.ts";
import { plainHeading } from "./plain.ts";
import { focusOwner, isResting } from "./resting.ts";
import { noteTitle } from "./rhythm.ts";
import type { Heading } from "./sections.ts";

/** Where the headings come from, and how to go to one. Given by the editor that has them. */
export interface HeadingSource {
  /** The note's headings as they stand now (the Contents tab's list). */
  headings(): Heading[];
  /** Go to a heading the way Contents does: the caret there when `focus`, else the note stays put. */
  goTo(h: Heading, focus: boolean): void;
}

export const headingSource = Facet.define<HeadingSource, HeadingSource | null>({
  combine: (v) => v[0] ?? null,
});

/** Whether the jump list is open on the page. */
export const headingJumpOpen = () => !!document.querySelector(".heading-jump");

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

/** The headings that match what was typed, in the note's order. */
export function matchHeadings(heads: readonly Heading[], query: string): Heading[] {
  const q = foldText(query.trim());
  return q ? heads.filter((h) => foldText(h.label).includes(q)) : [...heads];
}

function openJump(view: EditorView, source: HeadingSource): () => void {
  // A first heading that repeats the note's title is drawn as the page's title, not in the text:
  // there is nothing there to go to (the same test as the block cursor's, cursor.ts).
  const title = view.state.facet(noteTitle);
  const all = source.headings();
  const heads =
    title && all[0]?.level === 1 && plainHeading(all[0].text) === title ? all.slice(1) : all;
  const before = document.activeElement as HTMLElement | null;

  const backdrop = el("div", "bar-backdrop heading-jump");
  const panel = el("div", "bar-panel heading-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Headings in this note");
  const head = el("div", "bar-head");
  const label = el("span", "bar-label");
  label.textContent = "Go to";
  const input = el("input", "bar-input");
  input.type = "text";
  input.placeholder = "Type to find a heading";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Find a heading in this note");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "heading-jump-list");
  const esc = el("button", "bar-esc");
  esc.type = "button";
  esc.textContent = "ESC";
  head.append(label, input, esc);

  const keys = el("div", "bar-keys");
  const keyList = el("span", "bar-key-list");
  for (const [k, what] of [
    ["Up Down", "choose"],
    ["Enter", "go there"],
    ["Esc", "close"],
  ] as const) {
    const s = el("span", "bar-key");
    const kbd = el("kbd");
    kbd.textContent = k;
    s.append(kbd, ` ${what}`);
    keyList.append(s);
  }
  const where = el("span");
  where.textContent = "Headings in this note";
  keys.append(keyList, where);

  const list = el("div", "bar-results heading-list");
  list.id = "heading-jump-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Headings in this note");
  const body = el("div", "bar-body");
  body.append(list);
  panel.append(head, keys, body);
  backdrop.append(panel);

  let shown: Heading[] = [];
  let active = 0;
  const draw = () => {
    shown = matchHeadings(heads, input.value);
    active = Math.min(active, Math.max(0, shown.length - 1));
    list.replaceChildren();
    if (!heads.length) {
      const p = el("p", "bar-empty");
      p.textContent = "This note has no headings yet";
      list.append(p);
      input.removeAttribute("aria-activedescendant");
      return;
    }
    if (!shown.length) {
      const p = el("p", "bar-empty");
      p.textContent = "No heading has those words";
      list.append(p);
      input.removeAttribute("aria-activedescendant");
      return;
    }
    shown.forEach((h, i) => {
      const row = el("div", `bar-result heading-row${i === active ? " active" : ""}`);
      row.id = `heading-jump-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === active));
      row.style.paddingLeft = `${28 + (Math.min(h.level, 6) - 1) * 18}px`;
      const text = el("span", "heading-row-text");
      text.textContent = h.label || h.text;
      const level = el("span", "bar-why");
      level.textContent = `H${h.level}`;
      row.append(text, level);
      // The search box keeps the focus, so typing carries on.
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", () => pick(i));
      row.addEventListener("mousemove", () => {
        if (active !== i) {
          active = i;
          mark();
        }
      });
      list.append(row);
    });
    mark();
  };
  const mark = () => {
    [...list.children].forEach((row, i) => {
      row.classList.toggle("active", i === active);
      row.setAttribute("aria-selected", String(i === active));
    });
    const row = list.children[active] as HTMLElement | undefined;
    if (row?.id) input.setAttribute("aria-activedescendant", row.id);
    row?.scrollIntoView?.({ block: "nearest" });
  };

  const close = () => {
    backdrop.remove();
    document.removeEventListener("mousedown", outside, true);
  };
  /** Closed without going anywhere: the focus is where it was. */
  const cancel = () => {
    close();
    if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
    else if (isResting(view.state)) focusOwner(view);
    else view.focus();
  };
  const pick = (i: number) => {
    const h = shown[i];
    if (!h) return;
    close();
    if (!view.dom.isConnected) return;
    if (isResting(view.state)) {
      // The note stays at rest: the block cursor goes to the heading by the least scroll. Where the
      // blocks cannot be read (a very long note), the page goes there as Contents does.
      focusOwner(view);
      if (stopsOf(view.state)?.length) cursorTo(view, h.from);
      else source.goTo(h, false);
    } else source.goTo(h, true);
  };
  const outside = (e: MouseEvent) => {
    if (!panel.contains(e.target as Node)) cancel();
  };

  input.addEventListener("input", (e) => {
    // Words still being composed are not matched; the confirmed ones are.
    if ((e as InputEvent).isComposing) return;
    active = 0;
    draw();
  });
  input.addEventListener("compositionend", () => {
    active = 0;
    draw();
  });
  input.addEventListener("keydown", (e) => {
    // An input method's keys are its own: Enter that confirms a word does not go to a heading.
    if (e.isComposing || e.keyCode === 229 || e.key === "Process") return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      pick(active);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown.length) return;
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
      mark();
    }
  });
  esc.addEventListener("click", cancel);
  document.addEventListener("mousedown", outside, true);
  document.body.append(backdrop);
  draw();
  input.focus();
  return close;
}

/** The chord, heard on the page while this note is on it. */
export const headingJump = ViewPlugin.fromClass(
  class {
    /** Closes the list that this editor opened, taking its outside-click listener with it. */
    closeJump: (() => void) | null = null;
    constructor(readonly view: EditorView) {
      view.dom.ownerDocument.addEventListener("keydown", this.key, true);
    }
    key = (e: KeyboardEvent) => {
      const v = this.view;
      if (e.defaultPrevented || !e.shiftKey || e.altKey || sheetOpen()) return;
      const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
      if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      // The letter on the key, whichever layout it is (Dvorak, Colemak), else its place.
      if (!(e.key.toLowerCase() === "o" || (!/^[a-z]$/i.test(e.key) && e.code === "KeyO"))) return;
      if (imeEvent(e, v)) return;
      if (!v.dom.isConnected || !v.dom.getClientRects().length) return;
      const source = v.state.facet(headingSource);
      if (!source) return;
      // Pressed again, or under another dialog (the command bar): the list that is open is theirs.
      if (headingJumpOpen()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeJump = openJump(v, source);
    };
    destroy() {
      this.view.dom.ownerDocument.removeEventListener("keydown", this.key, true);
      this.closeJump?.();
      document.querySelector(".heading-jump")?.remove();
    }
  },
);
