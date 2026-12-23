// Folding list items (decided 12 October 2026, N3): an item with items under it folds to its first
// line and a faint "…", by a chevron left of its bullet (shown on hover, and kept while folded, so
// the same arrow unfolds it; 13 October 2026) or by Cmd-Option-[ and ] (Cmd-Option-] unfolds).
// A fold is only how the note is drawn: it never changes the file, it is remembered per note in
// this browser, and the cursor entering a fold opens it. Sections fold through the same machinery
// (CodeMirror's own folds), so they can share this state.
import {
  codeFolding,
  ensureSyntaxTree,
  foldable,
  foldEffect,
  foldedRanges,
  foldService,
  syntaxTree,
  unfoldEffect,
} from "@codemirror/language";
import { type EditorState, type Extension, Prec } from "@codemirror/state";
import { type EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { keysHere } from "../keysHere.ts";

/**
 * The fold arrow's drawing: a chevron pointing down while open and right while folded, in the
 * text's colour so it shows in light and dark (13 October 2026: more visible, as in Obsidian).
 */
export function chevron(folded: boolean): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", folded ? "M6 3.5 10.5 8 6 12.5" : "M3.5 6 8 10.5 12.5 6");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

const ITEM = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s/;
/** A heading's line: its section folds as an item's sub-items do (13 October 2026). */
const HEADING = /^#{1,6}\s/;

/** Where a line's fold arrow goes, from the line's left edge: left of the bullet, or the heading. */
const arrowLeft = (text: string, pad: number) => (HEADING.test(text) ? pad - 18 : pad - 24 - 18);

/** The range an item with items under it folds: from the end of its first line to its end. */
const itemFold = foldService.of((state, lineStart, lineEnd) => {
  if (!ITEM.test(state.sliceDoc(lineStart, lineEnd))) return null;
  for (let n = syntaxTree(state).resolveInner(lineEnd, -1); n; n = n.parent as typeof n) {
    if (n.name !== "ListItem") continue;
    if (state.doc.lineAt(n.from).from !== lineStart) return null;
    const nested = n.getChild("BulletList") ?? n.getChild("OrderedList");
    return nested && n.to > lineEnd ? { from: lineEnd, to: n.to } : null;
  }
  return null;
});

/**
 * The state with the note parsed up to `upto`, for up to `ms`. CodeMirror's parse inside a key stops
 * at the end of the window (our patch), and its parse worker goes only 100,000 characters past it,
 * so a section's fold worked out on the tree as it is would end where the parse did.
 */
export function parsedTo(state: EditorState, upto = state.doc.length, ms = 50): EditorState {
  const tree = ensureSyntaxTree(state, Math.min(upto, state.doc.length), ms);
  // A transaction takes the longer tree into the state; nothing in the note changes.
  return tree && tree !== syntaxTree(state) ? state.update({}).state : state;
}

/** True when the note is parsed to `upto` within `ms` (parsing on for that long if not). */
export const parsedWithin = (state: EditorState, upto = state.doc.length, ms = 50) =>
  !!ensureSyntaxTree(state, Math.min(upto, state.doc.length), ms);

/**
 * Run `then` once the note is parsed to its end, parsing in slices of 50 ms with the page free in
 * between, so a fold asked for on a busy or slow machine still happens, a moment later, rather than
 * doing nothing (a fence typed in a long note makes the rest of it to parse again). Let go if the
 * note changes meanwhile (the place may not be the one meant), if the editor is gone, or after 30
 * seconds: five were too few for a long note on the cloud Mac slowed fortyfold (18 November 2026).
 */
export function whenParsed(view: EditorView, then: () => void, limit = 30_000) {
  const doc = view.state.doc;
  const start = performance.now();
  const step = () => {
    if (view.state.doc !== doc || !view.dom.isConnected || performance.now() - start > limit)
      return;
    if (parsedWithin(view.state)) then();
    else setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

/** The fold at a line: the one made there, if there is one. */
export function foldedAt(state: EditorState, lineEnd: number): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  foldedRanges(state).between(lineEnd, lineEnd, (from, to) => {
    if (from === lineEnd) found = { from, to };
  });
  return found;
}

/** The innermost item around a position that has items under it, as a fold range. */
function itemAround(state: EditorState, pos: number): { from: number; to: number } | null {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n) {
    if (n.name !== "ListItem") continue;
    const line = state.doc.lineAt(n.from);
    const range = foldable(state, line.from, line.to);
    if (range) return range;
  }
  return null;
}

function foldItem(view: EditorView): boolean {
  const range = itemAround(view.state, view.state.selection.main.head);
  if (!range || foldedAt(view.state, range.from)) return false;
  // The cursor leaves the part that is hidden, to the end of the item's own line.
  view.dispatch({ effects: foldEffect.of(range), selection: { anchor: range.from } });
  return true;
}

function unfoldItem(view: EditorView): boolean {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  let found: { from: number; to: number } | null = null;
  // The fold on this line, or the nearest one around it.
  foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
    if (from === line.to || (from <= head && to >= head)) found = { from, to };
  });
  if (!found) return false;
  view.dispatch({ effects: unfoldEffect.of(found) });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Remembered per note, in this browser.

interface Saved {
  line: number;
  text: string;
}
const keyFor = (path: string) => `pompom.folds:${path}`;

function load(path: string): Saved[] {
  try {
    const v = JSON.parse(localStorage.getItem(keyFor(path)) ?? "[]");
    return Array.isArray(v)
      ? v.filter((x) => x && typeof x.line === "number" && typeof x.text === "string")
      : [];
  } catch {
    return [];
  }
}

function save(path: string, state: EditorState) {
  const out: Saved[] = [];
  foldedRanges(state).between(0, state.doc.length, (from) => {
    const line = state.doc.lineAt(from);
    out.push({ line: line.number, text: line.text.trim() });
  });
  try {
    if (out.length) localStorage.setItem(keyFor(path), JSON.stringify(out));
    else localStorage.removeItem(keyFor(path));
  } catch {
    // Not remembered: the folds still work.
  }
}

/** What is remembered for a note follows it to its new path. */
export function carryFolds(from: string, to: string) {
  try {
    const v = localStorage.getItem(keyFor(from));
    if (v === null || from === to) return;
    localStorage.setItem(keyFor(to), v);
    localStorage.removeItem(keyFor(from));
  } catch {
    // Not remembered: the folds still work.
  }
}

/** Fold again what was folded, by the item's words, the nearest to where it was first. */
function restore(view: EditorView, path: string) {
  const saved = load(path);
  if (!saved.length) return;
  const state = parsedTo(view.state, view.state.doc.length, 100);
  // One pass over the lines, whatever the number of folds: the lines of each wording.
  const wanted = new Set(saved.map((s) => s.text));
  const byText = new Map<string, number[]>();
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const text = line.text.trim();
    if (!wanted.has(text) || (!ITEM.test(line.text) && !HEADING.test(line.text))) continue;
    const at = byText.get(text);
    if (at) at.push(n);
    else byText.set(text, [n]);
  }
  const effects = [];
  for (const s of saved) {
    let best: { from: number; to: number; gap: number } | null = null;
    for (const n of byText.get(s.text) ?? []) {
      const gap = Math.abs(n - s.line);
      if (best && gap >= best.gap) continue;
      const line = state.doc.line(n);
      const range = foldable(state, line.from, line.to);
      if (range) best = { ...range, gap };
    }
    if (best) effects.push(foldEffect.of({ from: best.from, to: best.to }));
  }
  if (effects.length) view.dispatch({ effects });
}

// ---------------------------------------------------------------------------------------------
// The triangle on hover.

const triangle = (path: string) =>
  ViewPlugin.fromClass(
    class {
      tri: HTMLDivElement;
      /** The end of the hovered item's first line: where its fold starts. */
      at = -1;
      constructor(readonly view: EditorView) {
        this.tri = document.createElement("div");
        this.tri.className = "fold-tri";
        this.tri.setAttribute("role", "button");
        this.tri.tabIndex = -1;
        this.tri.hidden = true;
        this.tri.addEventListener("mousedown", (e) => e.preventDefault());
        this.tri.addEventListener("click", () => this.toggle());
        view.dom.append(this.tri);
        // On the whole editor, not only its text: the margin beside the words counts too.
        view.dom.addEventListener("mousemove", this.move);
        view.dom.addEventListener("mouseleave", this.leave);
        // After the editor has its first drawing: the folds of last time.
        setTimeout(() => {
          if (view.dom.isConnected) restore(view, path);
        }, 0);
      }
      toggle() {
        if (this.at < 0 || this.view.state.readOnly) return;
        const { state } = this.view;
        const folded = foldedAt(state, this.at);
        const line = state.doc.lineAt(this.at);
        if (folded) this.view.dispatch({ effects: unfoldEffect.of(folded) });
        else {
          // Parsed to the note's end first, so a long section folds whole.
          const range = foldable(parsedTo(state), line.from, line.to);
          if (range) this.view.dispatch({ effects: foldEffect.of(range) });
        }
        this.hide();
      }
      move = (e: MouseEvent) => this.over(e);
      leave = (e: MouseEvent) => {
        if (!this.tri.contains(e.relatedTarget as Node | null)) this.hide();
      };
      hide() {
        this.tri.hidden = true;
        this.at = -1;
      }
      over(e: MouseEvent) {
        const view = this.view;
        // On the arrow, or the drawing inside it: it stays.
        if (this.tri.contains(e.target as Node)) return;
        const content = view.contentDOM.getBoundingClientRect();
        // Anywhere along the line, the margin beside the words included, so the arrow is there
        // when the pointer goes for the handle (14 October 2026).
        const left = Math.min(view.dom.getBoundingClientRect().left, content.left - 56);
        if (e.clientX < left || e.clientX > content.right) return this.hide();
        const block = view.lineBlockAtHeight(e.clientY - view.documentTop);
        const line = view.state.doc.lineAt(block.from);
        if (!ITEM.test(line.text) && !HEADING.test(line.text)) return this.hide();
        const folded = foldedAt(view.state, line.to);
        // A folded item keeps its own arrow, drawn in the text; this one is for open items.
        if (folded || !foldable(view.state, line.from, line.to)) return this.hide();
        this.at = line.to;
        const el = view.domAtPos(line.from).node;
        const row = (el instanceof Element ? el : el.parentElement)?.closest<HTMLElement>(
          ".cm-line",
        );
        if (!row) return this.hide();
        const base = view.dom.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        // Just left of the bullet, which stays drawn: the bullet hangs in the last 24px of the
        // line's indent (13 October 2026: never in place of it, never on the handle).
        const pad = Number.parseFloat(getComputedStyle(row).paddingLeft) || 0;
        this.tri.hidden = false;
        this.tri.replaceChildren(chevron(false));
        this.tri.setAttribute(
          "aria-label",
          HEADING.test(line.text) ? "Fold this section" : "Fold this item",
        );
        this.tri.dataset.tooltip = keysHere(
          folded ? "Unfold (Cmd-Option-])" : "Fold (Cmd-Option-[)",
        );
        this.tri.style.top = `${rect.top - base.top}px`;
        this.tri.style.left = `${rect.left - base.left + arrowLeft(line.text, pad)}px`;
        this.tri.style.height = `${Math.min(rect.height, 30)}px`;
      }
      update(u: ViewUpdate) {
        if (
          u.docChanged ||
          u.transactions.some((t) => t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)))
        ) {
          this.hide();
          if (
            u.transactions.some((t) =>
              t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)),
            )
          )
            save(path, u.state);
        }
      }
      destroy() {
        this.view.dom.removeEventListener("mousemove", this.move);
        this.view.dom.removeEventListener("mouseleave", this.leave);
        this.tri.remove();
      }
    },
  );

/**
 * Each folded item's arrow, left of its bullet: always shown, and a click unfolds it. Drawn in a
 * layer over the editor, as the hover arrow is: the editor's scrolling area clips anything drawn
 * left of the text, where a top-level item's arrow sits.
 */
const arrows = ViewPlugin.fromClass(
  class {
    els: HTMLElement[] = [];
    constructor(readonly view: EditorView) {
      this.place();
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.geometryChanged ||
        u.transactions.some((t) => t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)))
      )
        this.place();
    }
    place() {
      const view = this.view;
      view.requestMeasure({
        read: () => {
          const out: { top: number; left: number; height: number; from: number }[] = [];
          const base = view.dom.getBoundingClientRect();
          foldedRanges(view.state).between(view.viewport.from, view.viewport.to, (from) => {
            const line = view.state.doc.lineAt(from);
            if (!ITEM.test(line.text) && !HEADING.test(line.text)) return;
            const node = view.domAtPos(line.from).node;
            const row = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
              ".cm-line",
            );
            if (!row) return;
            const rect = row.getBoundingClientRect();
            const pad = Number.parseFloat(getComputedStyle(row).paddingLeft) || 0;
            out.push({
              top: rect.top - base.top,
              left: rect.left - base.left + arrowLeft(line.text, pad),
              height: Math.min(rect.height, 30),
              from,
            });
          });
          return out;
        },
        write: (spots) => {
          for (const el of this.els) el.remove();
          this.els = spots.map((s) => {
            const el = document.createElement("div");
            el.className = "fold-tri fold-tri-folded";
            el.setAttribute("role", "button");
            el.setAttribute("aria-label", "Unfold");
            el.dataset.tooltip = keysHere("Unfold (Cmd-Option-])");
            el.style.top = `${s.top}px`;
            el.style.left = `${s.left}px`;
            el.style.height = `${s.height}px`;
            el.append(chevron(true));
            el.addEventListener("mousedown", (e) => {
              e.preventDefault();
              const found = foldedAt(view.state, s.from);
              if (found) view.dispatch({ effects: unfoldEffect.of(found) });
            });
            view.dom.append(el);
            return el;
          });
        },
      });
    }
    destroy() {
      for (const el of this.els) el.remove();
    }
  },
);

/** Folding list items for a note: the triangle, the keys, and what is remembered. */
export function listFolds(path: string): Extension {
  return [
    itemFold,
    codeFolding({
      placeholderDOM: (_view, onclick) => {
        const s = document.createElement("span");
        s.className = "cm-lp-folded";
        s.textContent = "…";
        s.dataset.tooltip = "Unfold";
        s.setAttribute("role", "button");
        s.setAttribute("aria-label", "Unfold");
        s.onclick = onclick;
        return s;
      },
    }),
    triangle(path),
    arrows,
    Prec.high(
      keymap.of([
        { key: "Mod-Alt-[", run: foldItem },
        { key: "Mod-Alt-]", run: unfoldItem },
      ]),
    ),
  ];
}
