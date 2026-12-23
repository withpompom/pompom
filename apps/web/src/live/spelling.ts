// Spelling in the editor (docs/spelling-plan.md, sections 1 and 5). A finished word that may be
// misspelt gets a faint dotted line in ink: the word is yours, so not Pompom's blue. Never the word
// being typed, never a line an input method is composing on, and never a line moved: the line is
// drawn below the text and changes no height.
//
// The checking is core's (`spell check --text`), asked for the paragraphs in view when the page is
// idle after a keystroke, never inside one; core decides what is prose. An answer for text that has
// changed since it was asked is dropped. A right-click on a marked word, Cmd-; (Ctrl-; off a Mac),
// or Check spelling in the note's menu opens a card of spellings in blue, dashed: choosing one is
// one change that one Cmd-Z undoes, at rest one step at rest.

import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  Facet,
  type Range,
  RangeSet,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { call, onChange } from "../api.ts";
import { imeEvent } from "./ime.ts";
import { control, isResting } from "./resting.ts";

/** The note's path, for core to judge whose words they are and to rank the note's own words. */
export const spellNote = Facet.define<() => string, () => string>({
  combine: (v) => v[0] ?? (() => ""),
});

/**
 * Whether the note is held (a move or rename running): nothing is asked about it then, since its
 * path may already be the old one on disk (the open note moved while typing).
 */
export const spellHeld = Facet.define<() => boolean, () => boolean>({
  combine: (v) => v[0] ?? (() => false),
});

/** Switch the marks on or off (the setting, as the page has it). */
export const setSpelling = StateEffect.define<boolean>();

interface Found {
  from: number;
  to: number;
  word: string;
}

/** Core's answer for a range of the note: its marks replace the ones there. */
const setMarks = StateEffect.define<{ from: number; to: number; marks: Found[] }>();
/** A word added to the dictionary, or ignored in this note: its marks go everywhere at once. */
const dropWord = StateEffect.define<{ word: string; ignore: boolean }>();

interface SpellState {
  on: boolean;
  marks: DecorationSet;
  /** Words ignored in this note until the page is reloaded, in lower case. */
  ignored: ReadonlySet<string>;
}

const markOf = (word: string) =>
  Decoration.mark({
    class: "cm-spell",
    attributes: { "aria-invalid": "spelling" },
    word,
  });

const spellField = StateField.define<SpellState>({
  create: () => ({ on: false, marks: Decoration.none, ignored: new Set() }),
  update(v, tr) {
    let { on, marks, ignored } = v;
    if (tr.docChanged) {
      marks = marks.map(tr.changes);
      // A word written in loses its mark until it is checked again. While an input method composes
      // only a mark the change is inside goes, so nothing beside the composition is redrawn.
      const strict = tr.isUserEvent("input.type.compose");
      tr.changes.iterChangedRanges((_fa, _ta, from, to) => {
        marks = marks.update({
          filter: (f, t) => (strict ? !(f < to && t > from) : t < from || f > to),
          filterFrom: Math.max(0, from - 1),
          filterTo: to + 1,
        });
      });
    }
    for (const e of tr.effects) {
      if (e.is(setSpelling)) {
        on = e.value;
        if (!on) marks = Decoration.none;
      } else if (e.is(setMarks) && on) {
        const { from, to } = e.value;
        const fresh: Range<Decoration>[] = e.value.marks
          .filter((m) => !ignored.has(m.word.toLowerCase()) && m.to <= tr.state.doc.length)
          .map((m) => markOf(m.word).range(m.from, m.to));
        marks = marks.update({ filter: (f, t) => t < from || f >= to, add: fresh, sort: true });
      } else if (e.is(dropWord)) {
        const lower = e.value.word.toLowerCase();
        if (e.value.ignore) ignored = new Set([...ignored, lower]);
        marks = marks.update({
          filter: (_f, _t, d) => (d.spec.word as string).toLowerCase() !== lower,
        });
      }
    }
    return on === v.on && marks === v.marks && ignored === v.ignored ? v : { on, marks, ignored };
  },
});

/** The marks drawn: all but one the caret is in or at the end of, while writing. */
const drawn = EditorView.decorations.compute([spellField, "selection"], (state) => {
  const { marks } = state.field(spellField);
  if (isResting(state)) return marks;
  const head = state.selection.main.head;
  let touches = false;
  marks.between(head, head, () => {
    touches = true;
    return false;
  });
  if (!touches) return marks;
  return marks.update({
    filter: (f, t) => !(head >= f && head <= t),
    filterFrom: head,
    filterTo: head,
  });
});

/** Every mark, in order. */
export function marksOf(state: EditorState): Found[] {
  const out: Found[] = [];
  state.field(spellField, false)?.marks.between(0, state.doc.length, (from, to, d) => {
    out.push({ from, to, word: d.spec.word as string });
  });
  return out;
}

/** At most this much text in one question to core. */
const MAX_TEXT = 60_000;

/** The range to check: the paragraphs in view and about a screen around, at block edges. */
function rangeToCheck(view: EditorView): { from: number; to: number } {
  const { state } = view;
  const { from, to } = view.viewport;
  const top = syntaxTree(state).topNode;
  let a = from;
  let b = to;
  for (let c = top.firstChild; c; c = c.nextSibling) {
    if (c.from <= from && c.to >= from) a = c.from;
    if (c.from <= to && c.to >= to) b = c.to;
  }
  if (b - a > MAX_TEXT) {
    a = state.doc.lineAt(from).from;
    b = lineEdgeBefore(state, Math.min(state.doc.length, a + MAX_TEXT));
  }
  return { from: a, to: b };
}

/** The end of the last whole line at or before a place, so no word or fence is cut. */
function lineEdgeBefore(state: EditorState, pos: number): number {
  if (pos >= state.doc.length) return state.doc.length;
  const line = state.doc.lineAt(pos);
  return line.from > 0 ? line.from - 1 : line.to;
}

/** Ask core about a range of the note; an answer for text that has changed meanwhile is dropped. */
async function check(view: EditorView, from: number, to: number): Promise<boolean> {
  const doc = view.state.doc;
  const text = doc.sliceString(from, to);
  if (view.state.facet(spellHeld)()) return false;
  try {
    const r = await call<{ checked: boolean; marks: Found[] }>("spell check", {
      note: view.state.facet(spellNote)(),
      text,
      suggestions: false,
    });
    if (view.state.doc !== doc || !view.dom.isConnected) return false;
    const marks = r.checked
      ? r.marks.map((m) => ({ ...m, from: m.from + from, to: m.to + from }))
      : [];
    view.dispatch({ effects: setMarks.of({ from, to, marks }) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check the whole note, in parts no larger than core takes, each ending at a blank line where it
 * can (else at a line's end), so every mark is known. False if a part could not be checked.
 */
export async function checkWhole(view: EditorView): Promise<boolean> {
  const doc = view.state.doc;
  let from = 0;
  let ok = true;
  while (from < doc.length) {
    let to = Math.min(doc.length, from + MAX_TEXT);
    if (to < doc.length) {
      const blank = doc.sliceString(from, to).lastIndexOf("\n\n");
      to = blank > 0 ? from + blank + 1 : lineEdgeBefore(view.state, to);
      if (to <= from) to = Math.min(doc.length, from + MAX_TEXT);
    }
    if (!(await check(view, from, to))) ok = false;
    if (view.state.doc !== doc) return false;
    from = to;
  }
  return ok;
}

/** The checker: after a pause in typing or scrolling, the paragraphs in view are asked about. */
const checker = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    stop: () => void;
    constructor(readonly view: EditorView) {
      this.schedule(50);
      // A change elsewhere in the vault may make a word yours: the view is asked again. This note's
      // own saves are not such a change (its words were checked as they were typed), and asking
      // after each of them doubled the questions while writing a long note.
      this.stop = onChange((c) => {
        if (c.type !== "changed") return;
        const own = this.view.state.facet(spellNote)();
        if (!c.all && c.paths?.length && c.paths.every((p) => p === own)) return;
        this.schedule(800);
      });
    }
    update(u: ViewUpdate) {
      const switched = u.transactions.some((t) =>
        t.effects.some((e) => e.is(setSpelling) && e.value),
      );
      if (u.docChanged || u.viewportChanged || switched) this.schedule(u.docChanged ? 500 : 150);
    }
    schedule(ms: number) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), ms);
    }
    run() {
      const v = this.view;
      if (!v.state.field(spellField).on || !v.dom.isConnected) return;
      // Never while an input method composes: the marks wait for the composition to end.
      if (v.composing) return this.schedule(300);
      // Nor while the note is held: asked again once its move has answered.
      if (v.state.facet(spellHeld)()) return this.schedule(300);
      const idle = (window as { requestIdleCallback?: (f: () => void) => void })
        .requestIdleCallback;
      const go = () => {
        const { from, to } = rangeToCheck(v);
        void check(v, from, to);
      };
      if (idle) idle(go);
      else go();
    }
    destroy() {
      clearTimeout(this.timer);
      this.stop();
      closeCard();
    }
  },
);

// ---------------------------------------------------------------------------------------------
// The card of spellings.

let openCard: { el: HTMLElement; close: () => void } | null = null;

export function closeCard() {
  openCard?.close();
}

/** Whether the card is open: Escape goes to it first. */
export const cardOpen = () => openCard !== null;

/** Replace a word with a spelling: one change, its own step in the history, at rest one step at rest. */
function choose(view: EditorView, m: Found, spelling: string) {
  if (view.state.doc.sliceString(m.from, m.to) !== m.word) return;
  view.dispatch({
    changes: { from: m.from, to: m.to, insert: spelling },
    ...(isResting(view.state) ? {} : { selection: { anchor: m.from + spelling.length } }),
    userEvent: "input.spell",
    annotations: [isolateHistory.of("full"), control.of(true)],
  });
}

/** Open the card under a marked word, with the focus in it. */
export function openCardAt(view: EditorView, m: Found) {
  closeCard();
  const writing = !isResting(view.state) && view.hasFocus;
  const el = document.createElement("div");
  el.className = "spell-card";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", `Spelling suggestions for ${m.word}`);
  const at = view.coordsAtPos(m.from);
  const below = view.coordsAtPos(m.to);
  if (at) {
    el.style.left = `${Math.round(at.left + window.scrollX)}px`;
    el.style.top = `${Math.round((below?.bottom ?? at.bottom) + window.scrollY + 4)}px`;
  }
  const rows: HTMLButtonElement[] = [];
  let active = 0;
  const focusRow = (i: number) => {
    if (!rows.length) return;
    active = (i + rows.length) % rows.length;
    rows[active]?.focus();
  };
  const row = (label: string, kind: "spelling" | "action", run: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = kind === "spelling" ? "spell-card-word" : "spell-card-action";
    b.setAttribute("role", "menuitem");
    b.textContent = label;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      close();
      run();
    });
    rows.push(b);
    return b;
  };
  const words = document.createElement("div");
  words.className = "spell-card-words";
  const waiting = document.createElement("span");
  waiting.className = "spell-card-note";
  waiting.textContent = "Looking…";
  words.append(waiting);
  const actions = document.createElement("div");
  actions.className = "spell-card-actions";
  actions.append(
    row("Add to dictionary", "action", () => {
      view.dispatch({ effects: dropWord.of({ word: m.word, ignore: false }) });
      void call("spell add", { word: m.word }).catch(() => {});
    }),
    row("Ignore in this note", "action", () => {
      view.dispatch({ effects: dropWord.of({ word: m.word, ignore: true }) });
    }),
  );
  el.append(words, actions);
  const key = (e: KeyboardEvent) => {
    if (imeEvent(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      focusRow(active + 1);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      focusRow(active - 1);
    } else if (e.key === "Tab") {
      e.preventDefault();
      focusRow(active + (e.shiftKey ? -1 : 1));
    }
  };
  const outside = (e: MouseEvent) => {
    if (!el.contains(e.target as Node)) close();
  };
  el.addEventListener("keydown", key);
  document.addEventListener("mousedown", outside, true);
  const close = () => {
    if (openCard?.el !== el) return;
    openCard = null;
    el.remove();
    document.removeEventListener("mousedown", outside, true);
    // Back where the writing was; at rest, the focus goes back to the note.
    if (!view.dom.isConnected) return;
    if (writing) view.focus();
    else (view.dom.closest(".live-editor") as HTMLElement | null)?.focus();
  };
  openCard = { el, close };
  document.body.append(el);
  focusRow(0);
  void call<{ suggestions: string[] }>("spell suggest", {
    word: m.word,
    note: view.state.facet(spellNote)(),
  })
    .then((r) => {
      if (openCard?.el !== el) return;
      waiting.remove();
      if (!r.suggestions.length) {
        waiting.textContent = "No suggestions";
        words.append(waiting);
      }
      const spellings = r.suggestions.map((s) => row(s, "spelling", () => choose(view, m, s)));
      words.append(...spellings);
      // The spellings come first in the order of the keys.
      rows.splice(0, rows.length, ...spellings, ...rows.filter((b) => !spellings.includes(b)));
      el.setAttribute(
        "aria-label",
        `Spelling suggestions for ${m.word}${r.suggestions.length ? `: ${r.suggestions.join(", ")}` : ""}`,
      );
      focusRow(0);
    })
    .catch(() => {
      waiting.textContent = "Suggestions are not available just now";
    });
}

/** The marked word at a place in the note, if any. */
function markAt(state: EditorState, pos: number): Found | undefined {
  return marksOf(state).find((m) => pos >= m.from && pos <= m.to);
}

/**
 * The next marked word after the caret, going round to the top; the whole note is checked first
 * when none is known, so a word far from the view is found too.
 */
export async function nextMark(view: EditorView, fromTop = false): Promise<void> {
  const find = () => {
    const head = fromTop ? -1 : view.state.selection.main.head;
    const all = marksOf(view.state);
    return all.find((m) => m.from > head) ?? all[0];
  };
  let m = fromTop ? undefined : find();
  let ok = true;
  if (!m) {
    ok = await checkWhole(view);
    m = find();
  }
  if (!view.dom.isConnected) return;
  if (!m) {
    showNothing(view, ok ? "No words look misspelt." : "Spelling could not be checked just now.");
    return;
  }
  view.dispatch({ selection: { anchor: m.from }, scrollIntoView: true });
  const found = m;
  requestAnimationFrame(() => {
    if (view.dom.isConnected) openCardAt(view, found);
  });
}

/** A short note where the caret is: no words to look at, or the check failed. */
function showNothing(view: EditorView, said: string) {
  closeCard();
  const el = document.createElement("div");
  el.className = "spell-card";
  el.setAttribute("role", "status");
  el.textContent = said;
  const at = view.coordsAtPos(view.state.selection.main.head);
  if (at) {
    el.style.left = `${Math.round(at.left + window.scrollX)}px`;
    el.style.top = `${Math.round(at.bottom + window.scrollY + 4)}px`;
  }
  const close = () => {
    if (openCard?.el !== el) return;
    openCard = null;
    el.remove();
  };
  openCard = { el, close };
  document.body.append(el);
  setTimeout(close, 2000);
}

/** Cmd-; (Ctrl-; off a Mac), heard on the page while this note is on it, by the key's place. */
const chord = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      view.dom.ownerDocument.addEventListener("keydown", this.key, true);
    }
    key = (e: KeyboardEvent) => {
      const v = this.view;
      if (e.defaultPrevented || e.altKey || e.shiftKey) return;
      const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
      if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      if (!(e.key === ";" || e.code === "Semicolon")) return;
      if (imeEvent(e, v)) return;
      if (!v.dom.isConnected || !v.dom.getClientRects().length) return;
      if (!v.state.field(spellField).on) return;
      if (document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      e.stopPropagation();
      void nextMark(v);
    };
    destroy() {
      this.view.dom.ownerDocument.removeEventListener("keydown", this.key, true);
    }
  },
);

/** A right-click on a marked word opens its card; anywhere else the browser's menu stays. */
const rightClick = EditorView.domEventHandlers({
  contextmenu(e, view) {
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos === null) return false;
    const m = markAt(view.state, pos);
    if (!m) return false;
    e.preventDefault();
    openCardAt(view, m);
    return true;
  },
});

/** Spelling marks, the card and Cmd-;, starting on or off as the setting is. */
export function spelling(
  on: boolean,
  note: () => string,
  held: () => boolean = () => false,
): Extension {
  return [
    spellNote.of(note),
    spellHeld.of(held),
    spellField.init(() => ({ on, marks: RangeSet.empty, ignored: new Set() })),
    drawn,
    checker,
    chord,
    rightClick,
  ];
}
