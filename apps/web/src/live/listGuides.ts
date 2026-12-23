// A list's guide lines, and folding by them (docs/list-writing-plan.md, sections 3.7, 7 and 8;
// step 4). Under each item that has items under it, a 1 px line in the card's border colour runs
// from below its marker to the end of its last child, through its own later lines, wrapped rows
// and the blank lines of a loose list. Each level has one fixed place: under the centre of a
// bullet's dot at that level, whatever the parent's marker, so the guides of a list form even
// columns. The pointer near a guide darkens that one branch and a click folds it; the chevron,
// Cmd-Option-[ and the block menu fold too, so the guide is never the only way (rule 12).
//
// Guides cost no DOM: each is a background on the item's lines, which the rhythm already
// decorates with their indent. The set never reads the selection; typing in an item's words
// makes equal decorations, which the editor does not redraw.
import { foldable, foldEffect, syntaxTree } from "@codemirror/language";
import {
  type ChangeSet,
  type EditorState,
  type Extension,
  Prec,
  type Range,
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
import type { SyntaxNode } from "@lezer/common";
import { parsedTo } from "./folds.ts";
import { markerLabel } from "./listMarks.ts";

/** A list level's indent, as the rhythm draws it (rhythm.ts: 24 px a level). */
const LEVEL = 24;
/** How near the pointer must be to a guide to take it (section 3.7). */
const NEAR = 4;
/** The dot drawn at each level (listMarks.ts, markerLabel): the third serves every deeper one. */
const DOTS = ["•", "◦", "▪"];
/** The least room between a guide and a number drawn to its right. */
const CLEAR = 4;
/** The least room between two guides. */
const APART = 6;

const isList = (n: SyntaxNode | null) => n?.name === "BulletList" || n?.name === "OrderedList";

/** A guide on a line: its level (1 for a top-level item's) and the item that owns it. */
export interface Guide {
  level: number;
  owner: number;
  /** The item is inside a quote: its dots sit inside the quote's rule, and so does its guide. */
  quoted: boolean;
  /**
   * How far left of its level's place the guide is drawn, in px: as far as keeps it clear of the
   * widest number drawn under the item ("1.1.1." starts left of the dot's place; try,
   * 11 November 2026: the guide ran through the numbers). 0 for most.
   */
  pull?: number;
}

/** A label's drawn width in px, or null before the editor's font is known. */
type Width = (label: string) => number | null;

/** The list depth of an item: 1 for an item of a top-level list. */
function depthOf(item: SyntaxNode): number {
  let depth = 0;
  for (let n: SyntaxNode | null = item.parent; n; n = n.parent) if (isList(n)) depth++;
  return depth;
}

/**
 * The guides on each line of the visible ranges, by the line's start. An item with items under it
 * owns a guide on every line after its first, to its end.
 */
function guidesOf(
  view: EditorView,
  width: Width = () => null,
  place: (level: number) => number = (level) => LEVEL * level - 15,
): Map<number, Guide[]> {
  const { state } = view;
  const out = new Map<number, Guide[]>();
  const tree = syntaxTree(state);
  /** Each item's guide, by the item's start: px from the line's left edge. */
  const xs = new Map<number, number>();
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "HTMLBlock")
          return false;
        if (node.name !== "ListItem") return undefined;
        const item = node.node;
        let nested = false;
        for (let c = item.firstChild; c; c = c.nextSibling) if (isList(c)) nested = true;
        if (!nested) return undefined;
        const level = depthOf(item);
        let quoted = false;
        for (let n: SyntaxNode | null = item.parent; n; n = n.parent)
          if (n.name === "Blockquote") quoted = true;
        // The numbers drawn under the item grow left from their words: the guide moves left as
        // far as keeps it clear of them, wherever they are in the item (not only in view), so the
        // guide stays one straight line as the note scrolls. It never comes nearer than APART to
        // the guide outside it; a number reaching further still ("1.2.10.") has the guide pause
        // on its row, behind it, rather than two guides running as one.
        const at = place(level);
        let outer: SyntaxNode | null = item.parent;
        while (outer && outer.name !== "ListItem") outer = outer.parent;
        const outside = outer ? xs.get(outer.from) : undefined;
        const room = outside === undefined ? at : at - (outside + APART);
        const needs: { line: number; need: number }[] = [];
        tree.iterate({
          from: item.from,
          to: item.to,
          enter: (n) => {
            if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "HTMLBlock")
              return false;
            if (n.name !== "ListMark" || n.from < item.from || n.to > item.to) return undefined;
            const owner = n.node.parent;
            if (!owner || owner.from === item.from) return undefined;
            const label = markerLabel(state, n.node);
            if (DOTS.includes(label)) return undefined;
            const w = width(label);
            if (w === null) return undefined;
            const need = at - (LEVEL * depthOf(owner) - w - CLEAR);
            if (need > 0) needs.push({ line: state.doc.lineAt(n.from).number, need });
            return undefined;
          },
        });
        let pull = 0;
        for (const { need } of needs) if (need <= room) pull = Math.max(pull, need);
        pull = Math.ceil(pull * 4) / 4;
        const behind = new Set(needs.filter((x) => x.need > pull).map((x) => x.line));
        xs.set(item.from, at - pull);
        const first = state.doc.lineAt(item.from).number;
        const last = state.doc.lineAt(item.to).number;
        const top = Math.max(first + 1, state.doc.lineAt(Math.max(from, item.from)).number);
        const bottom = Math.min(last, state.doc.lineAt(Math.min(to, item.to)).number);
        for (let n = top; n <= bottom; n++) {
          if (behind.has(n)) continue;
          const at = state.doc.line(n).from;
          const list = out.get(at) ?? [];
          if (!list.some((g) => g.level === level))
            list.push({ level, owner: item.from, quoted, ...(pull > 0 ? { pull } : {}) });
          out.set(at, list);
        }
        return undefined;
      },
    });
  }
  return out;
}

/** A line's quote marks, indent, marker and box: what an edit must stay clear of to keep the lists. */
const PREFIX = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?[ \t]+)*/;
/** Words that start like a block of their own (a fence, a heading, a quote, a table, HTML, a marker). */
const BLOCK_START = /^(?:[`~#>|<]|[-*+](?:\S|$)|\d{1,9}[.)])/;
/** A line that is only rule or underline characters: it can end a list or turn words to a heading. */
const RULE_LIKE = /^[ \t>]*[-*_=+ \t]*$/;

/**
 * Whether a change only edits words: no line break added or taken, each change past its line's
 * prefix, no line left looking like a rule or an underline. Such a change keeps every list's
 * shape, so the guides are mapped, not found again (plan, section 8: typing in an item's words
 * rebuilds nothing).
 */
export function wordEdit(before: EditorState, changes: ChangeSet, after: EditorState): boolean {
  let ok = true;
  changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (!ok) return;
    if (inserted.lines > 1 || before.doc.lineAt(fromA).number !== before.doc.lineAt(toA).number) {
      ok = false;
      return;
    }
    const line = before.doc.lineAt(fromA);
    const prefix = PREFIX.exec(line.text)?.[0].length ?? 0;
    if (fromA - line.from <= prefix) ok = false;
    else if (RULE_LIKE.test(after.doc.lineAt(fromB).text)) ok = false;
    else {
      // A line whose words start like a block, before or after: its shape may change.
      const now = after.doc.lineAt(fromB).text;
      const rest = (t: string) => t.slice(PREFIX.exec(t)?.[0].length ?? 0);
      if (BLOCK_START.test(rest(line.text)) || BLOCK_START.test(rest(now))) ok = false;
    }
  });
  return ok;
}

/** A line's guides as a key: levels in order, a quoted one marked "q", a pulled one "~px" ("1,2q~6"). */
export const guideKey = (
  guides: readonly { level: number; quoted: boolean; pull?: number | undefined }[],
) =>
  [...guides]
    .sort((a, b) => a.level - b.level)
    .map((g) => `${g.level}${g.quoted ? "q" : ""}${g.pull ? `~${g.pull}` : ""}`)
    .join(",");

/**
 * The background that draws a line's guides from their key, each in its level's colour variable.
 * A guide is placed from the line's border edge, so a quote's rule on a line inside an item leaves
 * the item's guide where it is; an item inside a quote is placed from inside the rule, as its dot is.
 */
export function guideStyle(key: string): string {
  const guides = key.split(",").map((k) => {
    const [head = "", pull] = k.split("~");
    return {
      level: Number.parseInt(head, 10),
      quoted: head.endsWith("q"),
      pull: Number(pull ?? 0),
    };
  });
  const colour = (k: number) => `var(--lp-guide-c${k}, var(--line))`;
  const image = guides
    .map((g) => `linear-gradient(${colour(g.level)}, ${colour(g.level)})`)
    .join(", ");
  const size = guides.map(() => "1px 100%").join(", ");
  const place = guides
    .map(
      (g) =>
        `calc(${LEVEL * g.level - g.pull}px - var(--lp-guide-at-${Math.min(g.level, DOTS.length)}, 15px)) 0`,
    )
    .join(", ");
  const origin = guides.map((g) => (g.quoted ? "padding-box" : "border-box")).join(", ");
  return `background-image: ${image}; background-size: ${size}; background-position: ${place}; background-repeat: no-repeat; background-origin: ${origin}`;
}

const lineDecos = new Map<string, Decoration>();
function guideLine(key: string): Decoration {
  let d = lineDecos.get(key);
  if (!d) {
    d = Decoration.line({ class: "cm-lp-guides", attributes: { style: guideStyle(key) } });
    lineDecos.set(key, d);
  }
  return d;
}

const hoverDecos = new Map<number, Decoration>();
function hoverLine(level: number): Decoration {
  let d = hoverDecos.get(level);
  if (!d) {
    d = Decoration.line({ attributes: { style: `--lp-guide-c${level}: var(--muted-2)` } });
    hoverDecos.set(level, d);
  }
  return d;
}

/** The hovered branch's colour variable, as a set of its own so a hover redraws only it. */
const setHover = StateEffect.define<DecorationSet>();
const hoverField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) if (e.is(setHover)) return e.value;
    if (!tr.docChanged) return set;
    // Typing in words keeps the branch under the pointer; any other change drops it.
    return wordEdit(tr.startState, tr.changes, tr.state) ? set.map(tr.changes) : Decoration.none;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * Where each level's guide sits left of its words: the centre of that level's dot, which is drawn
 * from 1em left of the words (styles.css, `.is-dot::before`). Measured in the editor's own font.
 */
function measureOffsets(view: EditorView): { offsets: number[]; font: string } | null {
  const style = getComputedStyle(view.contentDOM);
  const size = Number.parseFloat(style.fontSize);
  if (!size) return null;
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) return null;
  const own = style.font || `${style.fontSize} ${style.fontFamily}`;
  canvas.font = own;
  // Numbers are measured in their own drawn font (`.is-number::before`), where one is drawn.
  const number = view.contentDOM.querySelector(".cm-lp-listmark.is-number");
  const font = (number && getComputedStyle(number, "::before").font) || own;
  return {
    offsets: DOTS.map((dot) => Math.round((size - canvas.measureText(dot).width / 2) * 4) / 4),
    font,
  };
}

class Guides {
  decorations: DecorationSet;
  guides: Map<number, Guide[]>;
  /** The item whose guide the pointer is near, and its level. */
  near: Guide | null = null;
  offsets: number[] = DOTS.map(() => 15);
  /** The last pointer was a touch: a tap on a guide does nothing (section 3.7, Phone). */
  touch = false;
  /** The editor's font, once measured, and a canvas to measure numbers in it. */
  font = "";
  canvas: CanvasRenderingContext2D | null = null;
  widths = new Map<string, number>();

  /** A number as drawn (styles.css, `.is-number::before`: the label and a space; a long one smaller). */
  width: Width = (label) => {
    if (!this.font) return null;
    let w = this.widths.get(label);
    if (w === undefined) {
      this.canvas ??= document.createElement("canvas").getContext("2d");
      if (!this.canvas) return null;
      this.canvas.font = this.font;
      w = this.canvas.measureText(`${label} `).width * (label.length > 9 ? 0.8 : 1);
      this.widths.set(label, w);
    }
    return w;
  };
  place = (level: number) => LEVEL * level - (this.offsets[Math.min(level, DOTS.length) - 1] ?? 15);
  find = () => guidesOf(this.view, this.width, this.place);

  constructor(readonly view: EditorView) {
    this.guides = guidesOf(view);
    this.decorations = this.draw();
    this.measure();
    // Measured again once the web fonts have come, and whenever the text's size may have changed.
    // A web font comes when first drawn, after `ready` may have settled: each one loaded counts.
    void document.fonts?.ready.then(() => this.measure());
    document.fonts?.addEventListener("loadingdone", this.fontsCame);
  }

  fontsCame = () => {
    // The font's name is the same before and after its file comes: the widths are not.
    this.widths.clear();
    this.measure();
  };

  measure() {
    const { view } = this;
    view.requestMeasure({
      key: this,
      read: (v) => measureOffsets(v),
      write: (got) => {
        if (!got) return;
        const { offsets, font } = got;
        const moved = !offsets.every((px, i) => px === this.offsets[i]);
        if (!moved && font === this.font && this.widths.size > 0) return;
        this.offsets = offsets;
        offsets.forEach((px, i) => {
          view.contentDOM.style.setProperty(`--lp-guide-at-${i + 1}`, `${px}px`);
        });
        if (font !== this.font) {
          this.font = font;
          this.widths.clear();
        }
        // The guides kept clear of the numbers in the font now known.
        const guides = this.find();
        const keys = (m: Map<number, Guide[]>) =>
          [...m].map(([at, l]) => `${at}:${guideKey(l)}`).join(" ");
        if (keys(guides) === keys(this.guides)) return;
        this.guides = guides;
        this.decorations = this.draw();
        // Drawn by the next update: none may start inside this measure.
        queueMicrotask(() => {
          if (view.dom.isConnected) view.dispatch({});
        });
      },
    });
  }

  draw(): DecorationSet {
    const out: Range<Decoration>[] = [];
    for (const [at, list] of this.guides) out.push(guideLine(guideKey(list)).range(at));
    return Decoration.set(out, true);
  }

  drawHover(): DecorationSet {
    const near = this.near;
    if (!near) return Decoration.none;
    const out: Range<Decoration>[] = [];
    for (const [at, list] of this.guides)
      if (list.some((g) => g.owner === near.owner && g.level === near.level))
        out.push(hoverLine(near.level).range(at));
    return Decoration.set(out, true);
  }

  update(u: ViewUpdate) {
    if (u.geometryChanged) this.measure();
    if (u.view.composing) {
      if (u.docChanged) this.decorations = this.decorations.map(u.changes);
      return;
    }
    const reconfigured = u.transactions.some((t) => t.reconfigured);
    if (
      u.docChanged &&
      !u.viewportChanged &&
      !reconfigured &&
      wordEdit(u.startState, u.changes, u.state)
    ) {
      // Words typed: every list keeps its shape; the guides move with the text.
      const moved = new Map<number, Guide[]>();
      for (const [at, list] of this.guides)
        moved.set(
          u.changes.mapPos(at, -1),
          list.map((g) => ({ ...g, owner: u.changes.mapPos(g.owner, -1) })),
        );
      this.guides = moved;
      this.decorations = this.decorations.map(u.changes);
      if (this.near) this.near = { ...this.near, owner: u.changes.mapPos(this.near.owner, -1) };
      return;
    }
    if (
      u.docChanged ||
      u.viewportChanged ||
      syntaxTree(u.startState) !== syntaxTree(u.state) ||
      reconfigured
    ) {
      this.guides = this.find();
      this.decorations = this.draw();
      // The hover goes with any change to the text (the field drops it); the pointer brings it back.
      if (u.docChanged && this.near) {
        this.near = null;
        this.pointer(false);
      }
    }
  }

  /** The guide the pointer at (x, y) is within NEAR px of, if any. */
  guideAt(x: number, y: number, target: EventTarget | null): Guide | null {
    const { view } = this;
    const content = view.contentDOM.getBoundingClientRect();
    if (y < content.top || y > content.bottom) return null;
    // Over the room between a loose list's blocks: the guides of the line after it, which run
    // through it (rhythm.ts, Gap).
    const gap = target instanceof Element ? target.closest(".cm-lp-gap.cm-lp-guides") : null;
    let next = gap?.nextElementSibling ?? null;
    while (next && !next.classList.contains("cm-line")) next = next.nextElementSibling;
    let at: number;
    if (next) at = view.state.doc.lineAt(view.posAtDOM(next, 0)).from;
    else at = view.state.doc.lineAt(view.lineBlockAtHeight(y - view.documentTop).from).from;
    const list = this.guides.get(at);
    if (!list) return null;
    // A guide is placed from its row's border edge (background-origin: border-box).
    let row: Element | null = gap;
    if (!row) {
      const node = view.domAtPos(at).node;
      row = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line") ?? null;
    }
    if (!row) return null;
    const left = row.getBoundingClientRect().left;
    const rule = Number.parseFloat(getComputedStyle(row).borderLeftWidth) || 0;
    let best: Guide | null = null;
    let bestD = NEAR + 0.5;
    for (const g of list) {
      const gx =
        left +
        (g.quoted ? rule : 0) +
        LEVEL * g.level -
        (g.pull ?? 0) -
        (this.offsets[Math.min(g.level, DOTS.length) - 1] ?? 15);
      const d = Math.abs(x - (gx + 0.5));
      if (d < bestD) {
        best = g;
        bestD = d;
      }
    }
    return best;
  }

  setNear(g: Guide | null) {
    const same =
      g === this.near ||
      (g && this.near && g.owner === this.near.owner && g.level === this.near.level);
    this.pointer(!!g);
    if (same) return;
    this.near = g;
    this.view.dispatch({ effects: setHover.of(this.drawHover()) });
  }

  /** The pointer cursor near a guide; the class written only when it changes, so typing and
   * moving elsewhere touch nothing in the page. */
  pointer(on: boolean) {
    const list = this.view.contentDOM.classList;
    if (list.contains("cm-lp-guide-near") !== on) list.toggle("cm-lp-guide-near", on);
  }

  destroy() {
    this.pointer(false);
    document.fonts?.removeEventListener("loadingdone", this.fontsCame);
  }
}

/** The item a guide belongs to folds: its first line shows, with the faint "…". */
function foldBy(view: EditorView, g: Guide): boolean {
  const state = parsedTo(view.state);
  const line = state.doc.lineAt(g.owner);
  const range = foldable(state, line.from, line.to);
  if (!range) return false;
  const head = view.state.selection.main.head;
  const inside = head > range.from && head <= range.to;
  view.dispatch({
    effects: foldEffect.of(range),
    ...(inside ? { selection: { anchor: range.from } } : {}),
    userEvent: "select.fold",
  });
  return true;
}

const guidesPlugin = ViewPlugin.fromClass(Guides, {
  decorations: (v) => v.decorations,
  eventHandlers: {
    pointerdown(e) {
      this.touch = e.pointerType !== "mouse";
      return false;
    },
    pointermove(e) {
      this.touch = e.pointerType !== "mouse";
      this.setNear(this.touch || e.buttons ? null : this.guideAt(e.clientX, e.clientY, e.target));
      return false;
    },
    mouseleave() {
      this.setNear(null);
      return false;
    },
  },
});

/**
 * A click on a guide folds its item, before anything else hears the press: at rest too, where a
 * press elsewhere in the words starts writing, the note stays at rest.
 */
const guideClick = Prec.highest(
  EditorView.domEventHandlers({
    mousedown(e, view) {
      const p = view.plugin(guidesPlugin);
      if (!p || p.touch || e.button !== 0 || e.shiftKey || e.metaKey || e.altKey || e.ctrlKey)
        return false;
      const g = p.guideAt(e.clientX, e.clientY, e.target);
      if (!g || !foldBy(view, g)) return false;
      p.setNear(null);
      return true;
    },
  }),
);

/** The guides, with the list-writing piece on; nothing with it off. */
export function listGuides(on: boolean): Extension {
  if (!on) return [];
  return [guidesPlugin, hoverField, guideClick];
}

/** The guides on the lines in view, by line start (for the tests). */
export const guidesInView = (view: EditorView): Map<number, Guide[]> =>
  view.plugin(guidesPlugin)?.guides ?? new Map();
