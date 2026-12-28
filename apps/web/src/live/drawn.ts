// The render map in the editor (docs/rendering-consistency-plan.md, "Blocks drawn from Reading's
// own HTML"): Reading's blocks, where each is in the text and the HTML Reading has for it, kept in
// step with what you type. It comes with the note when it opens; after an edit, the editor's own text
// is rendered again, read-only, by the same renderer, a moment after typing stops. A render is used
// only for the text it was made from, so nothing is drawn from an older text; until a new one comes,
// a block you changed shows its source.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  Facet,
  type Line,
  Prec,
  type Range,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { cellDate, untilDay } from "../../../../packages/core/src/tables/index.ts";
import { fileHref, pieceKnown, pieces, type RenderBlock, type RenderLink } from "../api.ts";
import { showDiagram } from "../ImageViewer.tsx";
import {
  AHEAD_MOST,
  drawAhead,
  drawDiagrams,
  drawnAlready,
  noteInput,
  onShadeChange,
  quietWait,
  whenIdle,
} from "../mermaid.ts";
import { leaveTo, noteHref } from "../route.ts";
import { Hold } from "../settle.ts";
import { openWeb } from "../windowLinks.ts";
import { changeIndex } from "./changeIndex.ts";
import { webAddress } from "./clicks.ts";
import {
  activeLines,
  composing,
  control,
  focusChanged,
  openedLink,
  recomposed,
  renderNow,
  renderSoon,
  writing,
} from "./focus.ts";
import { linksDrawn, linksIn } from "./linkEdges.ts";
import { makeLinked } from "./linkMake.ts";
import { renderLinks } from "./linkMap.ts";
import { listPrefix, markerLabel } from "./listMarks.ts";
import { tickChanges } from "./repeatTick.ts";
import { isResting, justOpened, opened, restExt, resting, showLinkCard } from "./resting.ts";
import {
  blocksStay,
  choose,
  chosen,
  echoRuns,
  inEchoes,
  openBlock,
  openedBlock,
  type Span,
} from "./stay.ts";
import {
  heldTable,
  holdTable,
  pressCell,
  setDrawnMapField,
  tableBox,
  tableCell,
  tableEditingOn,
} from "./tableCell.ts";
import { drawKinds, readKindsAhead } from "./tableKinds.ts";
import { applyView } from "./tableView.ts";
import { inputNow } from "./trashCard.ts";

/** A block of the map, and whether its drawing still holds for the text as it is. */
export interface MapBlock extends RenderBlock {
  fresh: boolean;
  /** Where it started in the text it was rendered from: its HTML's positions count from there. */
  origin: number;
  /** For raw HTML: what it holds at its edges, worked out once when the render comes. */
  shape?: { above: string; below: string; empty: boolean };
  /**
   * Opened to its source and closed again (stay.ts): its last drawing is kept, though its text
   * changed, until the render of the new text comes, so it never flashes to its source.
   */
  held?: boolean;
}

/** A render of the note: its blocks and links, and the text it was made from. */
export const setMap = StateEffect.define<{
  blocks: RenderBlock[];
  links?: RenderLink[];
  /** The whole note's HTML, for a formatted copy (copy.ts). */
  html?: string;
  /** How many times the render was asked for anew (`renderGen`) when this one was asked for. */
  gen?: number;
  doc: Text;
}>();

/**
 * How many times something a render depends on changed elsewhere (`refreshMap`): a render asked
 * for before the latest such change gives no HTML to copy from (Codex review).
 */
export const renderGen = StateField.define<number>({
  create: () => 0,
  update(value, tr) {
    return tr.effects.some((e) => e.is(refreshMap)) ? value + 1 : value;
  },
});

/**
 * The `renderGen` the map on screen was asked at (-1 before any): an opening render that arrives
 * after a newer map has been drawn is never laid over it (a-late-picture, 6 December 2026).
 */
export const mapGen = StateField.define<number>({
  create: () => -1,
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(setMap) && e.value.doc === tr.state.doc && e.value.gen !== undefined)
        return Math.max(value, e.value.gen);
    return value;
  },
});

/** The whole note's HTML from the latest render, and the text it was made from. */
export const renderHtml = StateField.define<{ doc: Text; html: string } | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setMap) && e.value.doc === tr.state.doc)
        return e.value.html === undefined || e.value.gen !== tr.state.field(renderGen)
          ? null
          : { doc: e.value.doc, html: e.value.html };
      // Something the render depends on changed (an embedded note, its privacy): not used again
      // until rendered anew (Codex review).
      if (e.is(refreshMap)) return null;
    }
    return value;
  },
});

/** Land on a heading or block of this note, as a link within the note does (LiveEditor). */
export const goToAnchor = Facet.define<
  (view: EditorView, anchor: string) => void,
  ((view: EditorView, anchor: string) => void) | undefined
>({ combine: (v) => v[0] });

/**
 * An opened file's link leading outside what was opened: macOS's panel there (openPanel.ts), given
 * where it leads from the grant's place, or nothing for the grant's place itself. Only an opened
 * file's editor has one; anywhere else such a link does nothing.
 */
export const outsideLink = Facet.define<
  (out: string | undefined) => void,
  ((out: string | undefined) => void) | undefined
>({ combine: (v) => v[0] });

/** Ask for a render now: something it depends on changed elsewhere (an embedded note, a link). */
export const refreshMap = StateEffect.define<null>();

/** Ask for a render of the text at once (focus.ts): kept there so tableCell.ts can ask too. */
export { renderSoon };

/**
 * Drawn blocks taken out with the text around them, with that text (stay.ts): put back by an undo,
 * the same text again, they are drawn again at once, never showing their source until a render.
 */
interface Gone {
  text: string;
  blocks: (MapBlock & { at: number })[];
}
/** A step of this many changes or more is mapped, never searched for its blocks (renderMap). */
const MANY_CHANGES = 32;

const goneBlocks = StateField.define<Gone[]>({
  create: () => [],
  update(value, tr) {
    if (tr.effects.some((e) => e.is(setMap)) || !tr.state.facet(blocksStay)) return [];
    if (!tr.docChanged) return value;
    const map = tr.startState.field(renderMap, false) ?? [];
    let out = value;
    // The blocks are in order: each change looks only from the first block at or after it, so a
    // thousand changes (Replace all) do not each read every block.
    const firstFrom = (pos: number) => {
      let lo = 0;
      let hi = map.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((map[mid] as MapBlock).from < pos) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const ordered = map.every((b, i) => i === 0 || (map[i - 1] as MapBlock).from <= b.from);
    tr.changes.iterChanges((fromA, toA) => {
      if (toA === fromA) return;
      const inside: MapBlock[] = [];
      if (ordered) {
        for (let i = firstFrom(fromA); i < map.length; i++) {
          const b = map[i] as MapBlock;
          if (b.from > toA) break;
          if (b.fresh && b.to <= toA) inside.push(b);
        }
      } else inside.push(...map.filter((b) => b.fresh && b.from >= fromA && b.to <= toA));
      if (!inside.length) return;
      out = [
        ...out.slice(-9),
        {
          text: tr.startState.sliceDoc(fromA, toA),
          blocks: inside.map((b) => ({ ...b, at: b.from - fromA, to: b.to - fromA })),
        },
      ];
    });
    return out;
  },
});

export const renderMap = StateField.define<MapBlock[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(setMap) && e.value.doc === tr.state.doc)
        return e.value.blocks.map((b) => ({
          ...b,
          fresh: true,
          origin: b.from,
          ...(b.kind === "html" && b.html !== undefined ? { shape: shapeOf(b.html) } : {}),
        }));
    const stay = tr.state.facet(blocksStay);
    // A block opened to its source and now closed keeps its last drawing (stay.ts).
    const was = stay ? tr.startState.field(openedBlock, false) : null;
    const now = stay ? tr.state.field(openedBlock, false) : null;
    const closed =
      was && (!now || now.from !== tr.changes.mapPos(was.from, -1))
        ? { from: tr.changes.mapPos(was.from, -1), to: tr.changes.mapPos(was.to, 1) }
        : null;
    if (!tr.docChanged && !closed) return value;
    // A selected block moved whole by the keys or the menu: its drawing goes with it.
    const was2 = stay ? tr.startState.field(chosen, false) : null;
    const now2 = stay ? tr.state.field(chosen, false) : null;
    const moved =
      was2 &&
      now2 &&
      tr.isUserEvent("move") &&
      tr.startState.doc.sliceString(was2.from, was2.to) ===
        tr.state.doc.sliceString(now2.from, now2.to)
        ? { from: was2.from, to: was2.to, by: now2.from - was2.from }
        : null;
    const relocate = !!moved || (stay && (tr.isUserEvent("undo") || tr.isUserEvent("redo")));
    // Moved with the text; a block the change touched is no longer drawn until rendered again.
    const out: MapBlock[] = [];
    const changes = changeIndex(tr.changes);
    // Where the step put text, read once for every block it touched (Claude's review of find step
    // 7). A step of many changes (Replace all, or its undo) is mapped instead: a block found again
    // in a region the size of the note, for each of its blocks, would cost blocks times the note.
    let region: { lo: number; text: string } | null = null;
    const regionOf = () => {
      if (!region) {
        let lo = Number.POSITIVE_INFINITY;
        let hi = -1;
        tr.changes.iterChanges((_fa, _ta, fromB, toB) => {
          lo = Math.min(lo, fromB);
          hi = Math.max(hi, toB);
        });
        region = { lo, text: tr.state.doc.sliceString(lo, hi) };
      }
      return region;
    };
    for (const b of value) {
      if (moved && b.from >= moved.from && b.to <= moved.to) {
        out.push({ ...b, from: b.from + moved.by, to: b.to + moved.by });
        continue;
      }
      let touched = false;
      changes.near(b.from, b.to, (fromA, toA, _fromB, _toB, inserted) => {
        // A blank line and what follows it, typed after a selected block or before it, leaves the
        // block as it was (stayKeys.ts checks first that the block ends there); so does its undo.
        if (stay) {
          const gone = tr.startState.sliceDoc(fromA, toA);
          const put = inserted.toString();
          const after = (t: string) => t === "" || /^(?:\r?\n){2}/.test(t);
          // Before it: a blank line and what precedes it, or line breaks alone typed at the start
          // of its line (Enter there), which leave it as it was.
          const before = (t: string) =>
            t === "" ||
            /(?:\r?\n){2}$/.test(t) ||
            (/^(?:\r?\n)+$/.test(t) && tr.startState.doc.lineAt(b.from).from === b.from);
          if (gone !== put && fromA === b.to && after(gone) && after(put)) return;
          if (gone !== put && toA === b.from && before(gone) && before(put)) return;
        }
        touched = true;
      });
      // The block a moved block stepped past moves too, and so does a block a Cmd-Z or redo puts
      // back where it was: found once, whole, where the change put text.
      if (touched && relocate && b.fresh && changes.count < MANY_CHANGES) {
        // Read with one character per line break, as positions count them, whatever the endings.
        const text = tr.startState.doc.sliceString(b.from, b.to);
        const { lo, text: put } = regionOf();
        const at = put.indexOf(text);
        if (at >= 0 && put.indexOf(text, at + 1) < 0) {
          out.push({ ...b, from: lo + at, to: lo + at + text.length });
          continue;
        }
      }
      const from = changes.mapPos(b.from, 1) as number;
      const to = changes.mapPos(b.to, -1) as number;
      if (to < from) continue;
      const held =
        b.html !== undefined &&
        ((b.held && !touched) || (!!closed && from >= closed.from && to <= closed.to));
      out.push({ ...b, from, to, fresh: b.fresh && !touched, held });
    }
    if (relocate) out.sort((a, b) => a.from - b.from);
    // Blocks taken out and put back as they were: drawn again from their own drawing.
    const gone = stay ? tr.startState.field(goneBlocks, false) : undefined;
    let putBack = false;
    if (gone?.length)
      tr.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
        const text = inserted.toString();
        const g = gone.findLast((x) => x.text === text);
        if (!g) return;
        for (const b of g.blocks) {
          const { at, ...block } = b;
          const from = fromB + at;
          if (!out.some((o) => o.from === from && o.kind === block.kind)) {
            out.push({ ...block, from, to: fromB + b.to });
            putBack = true;
          }
        }
      });
    // Sorted once, not once for each change.
    if (putBack) out.sort((a, b) => a.from - b.from);
    return out;
  },
});

/** What a render of the text gives the editor. */
export interface Render {
  blocks?: RenderBlock[] | undefined;
  links?: RenderLink[] | undefined;
  html?: string | undefined;
}

/** How the editor gets a render of its text: the render command's read-only form. */
export const renderText = Facet.define<
  (text: string) => Promise<Render>,
  ((text: string) => Promise<Render>) | undefined
>({ combine: (v) => v[0] });

/** After typing stops, this long, the text is rendered again. */
const AFTER_MS = 600;

/** Diagram sources read from their drawings' HTML, kept so a render after each pause reads none again. */
const diagramSources = new Map<string, string | null>();

/** A diagram block's source, read from its drawing's HTML (inert: a template runs and loads nothing). */
function diagramSource(html: string): string | null {
  const known = diagramSources.get(html);
  if (known !== undefined) return known;
  const t = document.createElement("template");
  t.innerHTML = html;
  const pre = t.content.querySelector("pre.mermaid");
  const source = pre ? (pre.textContent ?? "").trim() : null;
  if (diagramSources.size > 500) diagramSources.clear();
  diagramSources.set(html, source);
  return source;
}

/**
 * The note's diagrams drawn ahead (Windows blocker 2, 3 December 2026): a diagram the editor makes
 * is then put in whole at its full size, so it never grows in view and moves the page under the
 * reader; one not reached yet holds its room from its last drawn height. A drawing is one long task
 * that cannot be cut short, so none is begun until writing has been quiet for two seconds (from
 * the note's opening, too: a note opens ready to write), asked again just before each drawing
 * (rule 15). Nearest the window first; while writing (a key since the note opened or was last
 * scrolled), only those within two screens of it, the ones a scroll reaches; while reading, the
 * rest of the note too.
 */
const diagramsAhead = ViewPlugin.fromClass(
  class {
    stop: (() => void) | null = null;
    /** The last key or input method's step, or the note's opening (performance.now()). */
    lastKey = performance.now();
    lastScroll = Number.NEGATIVE_INFINITY;
    keyed = false;
    count = 0;
    done = false;
    readonly onKey = () => {
      this.lastKey = performance.now();
      this.keyed = true;
      noteInput();
    };
    readonly onScroll = () => {
      this.lastScroll = performance.now();
    };
    /** A theme switch: what is drawn ahead now is for the new theme, from the start again. */
    readonly offShade = onShadeChange(() => this.start());
    constructor(readonly view: EditorView) {
      for (const type of ["keydown", "beforeinput", "compositionstart", "compositionupdate"])
        view.contentDOM.addEventListener(type, this.onKey, true);
      window.addEventListener("scroll", this.onScroll, { passive: true });
      view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
      // A note opens ready to write: its opening starts the quiet.
      noteInput();
      this.start();
    }
    update(u: ViewUpdate) {
      // Every diagram wanted was drawn: a new render, or the window moved, may want more.
      if (
        this.done &&
        this.count < AHEAD_MOST &&
        (u.viewportChanged || u.transactions.some((t) => t.effects.some((e) => e.is(setMap))))
      )
        this.start();
    }
    /** How long until writing has been quiet long enough: 0 when it has. */
    wait = () => (this.view.composing ? 1000 : quietWait());
    /** The undrawn diagram nearest the window, or undefined when none is wanted now. */
    next = (): string | undefined => {
      const { view } = this;
      if (this.count >= AHEAD_MOST) return this.finish();
      const reading = isResting(view.state) || !this.keyed || this.lastScroll > this.lastKey;
      const h = window.innerHeight;
      const top = -view.documentTop;
      let best: string | undefined;
      let bestAt = Number.POSITIVE_INFINITY;
      for (const b of view.state.field(renderMap)) {
        if (b.kind !== "diagram" || b.html === undefined) continue;
        const source = diagramSource(b.html);
        if (!source || drawnAlready(source)) continue;
        const y = view.lineBlockAt(Math.min(b.from, view.state.doc.length)).top;
        const off = y < top ? top - y : y > top + h ? y - top - h : 0;
        if (!reading && off > 2 * h) continue;
        if (off < bestAt) {
          bestAt = off;
          best = source;
        }
      }
      if (best === undefined) return this.finish();
      return best;
    };
    finish() {
      this.done = true;
      return undefined;
    }
    start() {
      this.stop?.();
      this.done = false;
      this.stop = drawAhead(this.next, this.wait, whenIdle, {
        // Counted when drawn, never when put off by a key at the last moment.
        drawn: () => this.count++,
      });
    }
    destroy() {
      this.stop?.();
      this.offShade();
      for (const type of ["keydown", "beforeinput", "compositionstart", "compositionupdate"])
        this.view.contentDOM.removeEventListener(type, this.onKey, true);
      window.removeEventListener("scroll", this.onScroll);
      this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    }
  },
);

/** Renders the text again after a pause in typing: one request at a time, the newest text winning. */
const rerender = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    busy = false;
    again = false;
    /** Holds the page unsettled while a render is due or out (settle.ts). */
    readonly pending = new Hold("render");
    destroyed = false;
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      if (u.transactions.some((t) => t.effects.some((e) => e.is(renderSoon)))) {
        clearTimeout(this.timer);
        this.pending.hold();
        this.timer = setTimeout(() => this.run(), 0);
        return;
      }
      if (
        u.transactions.some((t) => t.effects.some((e) => e.is(renderNow))) &&
        u.state.field(renderMap).some((b) => !b.fresh)
      ) {
        clearTimeout(this.timer);
        this.pending.hold();
        this.timer = setTimeout(() => this.run(), 0);
        return;
      }
      if (
        u.docChanged ||
        u.transactions.some((t) => t.effects.some((e) => e.is(refreshMap)) || recomposed(t))
      )
        this.schedule();
    }
    schedule() {
      clearTimeout(this.timer);
      this.pending.hold();
      this.timer = setTimeout(() => this.run(), AFTER_MS);
    }
    run() {
      const render = this.view.state.facet(renderText);
      if (!render || this.destroyed) return this.pending.release();
      // Never while Chinese is being composed, here or in a table's cell (tableCell.ts).
      if (this.view.composing || this.view.state.field(heldTable, false)?.composing)
        return this.schedule();
      if (this.busy) {
        this.again = true;
        return;
      }
      this.busy = true;
      const doc = this.view.state.doc;
      const gen = this.view.state.field(renderGen);
      void render(doc.toString())
        .then(
          ({ blocks, links, html }) => {
            if (blocks && !this.destroyed && this.view.state.doc === doc)
              this.view.dispatch({
                effects: setMap.of({
                  blocks,
                  ...(links ? { links } : {}),
                  ...(html !== undefined ? { html } : {}),
                  gen,
                  doc,
                }),
              });
          },
          () => {
            // Not rendered: the changed blocks keep showing their source until the next change.
          },
        )
        .finally(() => {
          this.busy = false;
          if (this.destroyed) this.pending.release();
          else if (this.again || this.view.state.doc !== doc) {
            this.again = false;
            this.schedule();
          } else this.pending.release();
        });
    }
    destroy() {
      this.destroyed = true;
      clearTimeout(this.timer);
      this.pending.release();
    }
  },
);

/** The class names of the highlighted pieces of a code block's HTML, by where they are in its text. */
function highlights(html: string): {
  text: string;
  pieces: { at: number; len: number; cls: string }[];
} {
  // A template's content is inert: nothing in it loads or runs. Only its text and class names are read.
  const t = document.createElement("template");
  t.innerHTML = html;
  const code = t.content.querySelector("pre > code");
  const pieces: { at: number; len: number; cls: string }[] = [];
  let text = "";
  if (!code) return { text, pieces };
  const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const value = n.textContent ?? "";
    const classes: string[] = [];
    for (let p = n.parentElement; p && p !== code; p = p.parentElement)
      for (const c of p.classList) if (/^hljs-[\w-]+$/.test(c)) classes.push(c);
    if (classes.length && value)
      pieces.push({ at: text.length, len: value.length, cls: classes.join(" ") });
    text += value;
  }
  return { text, pieces };
}

/** Code's colours, as Reading's highlighting has them, on the editor's code lines. */
function drawColours(state: EditorState, blocks: MapBlock[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const b of blocks) {
    if (b.kind !== "code" || !b.fresh || !b.html) continue;
    const first = state.doc.lineAt(b.from);
    const last = state.doc.lineAt(b.to);
    if (!/^\s*(?:>\s*)*(```|~~~)/.test(first.text) || last.number <= first.number) continue;
    const closed = /^\s*(?:>\s*)*(```|~~~)\s*$/.test(last.text);
    const from = first.to + 1;
    const to = closed ? last.from - 1 : last.to;
    if (to < from) continue;
    const { text, pieces } = highlights(b.html);
    // Only where the editor holds exactly the code Reading coloured; a fence never closed may run
    // past its code over blank lines, which Reading leaves out.
    const held = state.sliceDoc(from, to);
    const same = closed
      ? held === text.replace(/\n$/, "")
      : held.replace(/\n+$/, "") === text.replace(/\n+$/, "");
    if (!same) continue;
    for (const p of pieces)
      if (from + p.at + p.len <= to + 1)
        out.push(
          Decoration.mark({ class: p.cls }).range(from + p.at, Math.min(to, from + p.at + p.len)),
        );
  }
  return Decoration.set(
    out.filter((r) => r.from < r.to),
    true,
  );
}

const colours = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr: Transaction) {
    if (composing(tr)) return value.map(tr.changes);
    if (
      tr.effects.some((e) => e.is(setMap)) &&
      tr.state.field(renderMap) !== tr.startState.field(renderMap)
    )
      return drawColours(tr.state, tr.state.field(renderMap));
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The kinds of block drawn whole, as Reading draws them. */
const WHOLE = new Set(["callout", "table", "math", "diagram", "html", "embed"]);

/**
 * Heights seen for drawings, so the editor can expect them before it draws one again. By the HTML
 * without its places in the text, which move with any change above it: a long table only moved was
 * taken for a single line, and the page was then past its end (18 December 2026).
 */
const seenHeights = new Map<string, number>();
const withoutPlaces = (html: string) =>
  html.replace(/ data-(?:range|src|task)="\d+(?:-\d+)?"/g, "");
/**
 * A table's height for each line of its source, by its first line: what one is guessed by when its
 * own words changed (a row). Tables alone: their rows are much the same, where two diagrams or
 * callouts that start alike say nothing of each other's height.
 */
const seenLineHeights = new Map<string, number>();

/** Whether a note's text and the parser's agree on every position: plain line ends, composed Unicode. */
const plainPositions = (doc: string) => !doc.includes("\r") && doc.normalize("NFC") === doc;

/**
 * A block drawn from Reading's own HTML: the server's sanitised output, put in the page as Reading
 * puts it, with Reading's classes, so its rules apply. Its links are followed as in Reading; a click
 * anywhere else puts the cursor in the block, which then shows its source. A diagram is drawn by the
 * same restricted drawing as Reading's.
 */
/** Today on this computer, as YYYY-MM-DD. */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Dates in a drawn table (docs/table-editor-plan.md, "Dates in tables", D1 and D4), with the tables
 * piece: beside a body cell holding only a date, quietly, how far away it is, amber within 60 days
 * and red once past. Drawn by the cell's own style (`data-until`), so the cell's words, what a click
 * lands on and what is copied stay the note's own.
 */
function markDates(box: HTMLElement) {
  const now = today();
  for (const cell of box.querySelectorAll<HTMLElement>("tbody td")) {
    // Only words: a link to a day, or a date in code, is the link's or the code's.
    if (cell.children.length) continue;
    const day = cellDate(cell.textContent ?? "");
    if (!day) continue;
    // In Chinese for a date written in Chinese ("2027年3月2日"), and the exact count on hover.
    const words = cell.textContent ?? "";
    const until = untilDay(day, now, /[\u4e00-\u9fff]/.test(words) ? "zh" : "en");
    cell.dataset.until = until.words;
    const count = Math.abs(until.days);
    cell.title = `${count.toLocaleString("en-GB")} ${count === 1 ? "day" : "days"} ${until.days < 0 ? "ago" : "away"}`;
    cell.classList.add("cm-table-date", `is-${until.state}`);
  }
}

/** A table's dates, then each column's kind (tableKinds.ts), with the tables piece. */
function markTable(view: EditorView, box: HTMLElement) {
  const mark = () => {
    markDates(box);
    drawKinds(view, box);
    // A view while you look (tableView.ts): the rows moved into it once the kinds are drawn.
    if (tableEditingOn()) applyView(view, box);
  };
  const on = pieceKnown("tables");
  if (on) mark();
  else if (on === undefined) void pieces().then((p) => p.tables && box.isConnected && mark());
}

/** A list item's marker, for the block that is the item's first (30 November 2026). */
interface ItemMark {
  label: string;
  depth: number;
}
const sameItem = (a: ItemMark | null, b: ItemMark | null) =>
  a === b || (!!a && !!b && a.label === b.label && a.depth === b.depth);

/**
 * A block drawn whole in place of its list item's first line (`- | a | b |`, `- > [!note]`) keeps
 * the item's marker, hanging before it at its top as beside a first line of words, and starts at
 * the item's text edge, 24 px a level, as Reading sets it: drawing the block whole replaced the
 * line, marker and all, so the item looked like no item (30 November 2026, through Desk).
 */
function itemMark(box: HTMLElement, item: ItemMark) {
  box.classList.add("cm-lp-drawn-item");
  box.style.marginLeft = `${24 * item.depth}px`;
  const dot = /^[•◦▪]$/.test(item.label);
  const mark = document.createElement("span");
  mark.className = `cm-lp-hangmark cm-lp-drawn-mark ${dot ? "is-dot" : "is-number"}${item.label.length > 9 ? " is-long" : ""}`;
  mark.dataset.label = item.label;
  mark.setAttribute("aria-hidden", "true");
  box.prepend(mark);
}

/** The marker of the list item whose first line holds the block starting at `at`; none in a quote or a task. */
function itemOf(state: EditorState, line: Line, at: number): ItemMark | null {
  const p = listPrefix(state, line);
  if (!p || p.task || p.from !== line.from || at < p.words) return null;
  let depth = 0;
  for (let n = p.node.parent; n; n = n.parent)
    if (n.name === "BulletList" || n.name === "OrderedList") depth++;
  return depth ? { label: markerLabel(state, p.node), depth } : null;
}

class Drawn extends WidgetType {
  constructor(
    readonly html: string,
    readonly kind: string,
    readonly from: number,
    /** How far the block has moved since its HTML was rendered: what its tasks' places shift by. */
    readonly shift: number,
    /** Drawn in its line, as Reading draws it in its paragraph: a missing embed, a file's link. */
    readonly inline = false,
    /** Selected as one piece (stay.ts): drawn with its outline. */
    readonly selected = false,
    /** The list item it is the first block of: its marker drawn beside it, at the item's text edge. */
    readonly item: ItemMark | null = null,
    /** A passage of the Echoes section: read-only, with no source to show (daysSection.ts). */
    readonly echo = false,
    /** A table's first line, and how many lines it has: its height's guess. */
    readonly like = "",
    readonly lines = 1,
  ) {
    super();
  }
  /** What its height is kept by, worked out when first asked for. */
  private still: string | undefined;
  get seenBy() {
    this.still ??= withoutPlaces(this.html);
    return this.still;
  }
  eq(other: Drawn) {
    return (
      other.echo === this.echo &&
      other.html === this.html &&
      other.kind === this.kind &&
      other.from === this.from &&
      other.shift === this.shift &&
      other.selected === this.selected &&
      sameItem(other.item, this.item)
    );
  }
  updateDOM(dom: HTMLElement, _view: EditorView, from: Drawn) {
    // The same drawing at another place, or selected: only where it goes and its outline change.
    if (
      from.html !== this.html ||
      from.kind !== this.kind ||
      from.echo !== this.echo ||
      !sameItem(from.item, this.item)
    )
      return false;
    dom.dataset.from = String(this.from);
    dom.dataset.shift = String(this.shift);
    this.mark(dom);
    return true;
  }
  /** The outline of a selected block, and what a screen reader hears of it. */
  mark(box: HTMLElement) {
    box.classList.toggle("is-selected", this.selected);
    if (this.selected)
      box.setAttribute(
        "aria-label",
        this.echo ? "Echo, selected" : `${kindName(this.kind)}, selected. Enter shows its source`,
      );
    else box.removeAttribute("aria-label");
  }
  get estimatedHeight() {
    const seen = seenHeights.get(this.seenBy);
    if (seen !== undefined) return seen;
    const line = seenLineHeights.get(this.like);
    return line === undefined ? -1 : Math.round(line * this.lines);
  }
  toDOM(view: EditorView) {
    const box: HTMLElement = document.createElement(this.inline ? "span" : "div");
    box.className = `cm-lp-drawn cm-lp-drawn-${this.inline ? "inline" : this.kind}`;
    box.dataset.from = String(this.from);
    box.dataset.shift = String(this.shift);
    // The core renderer's sanitised HTML, put in the page as Reading puts it.
    box.innerHTML = this.html;
    if (this.item) itemMark(box, this.item);
    this.mark(box);
    if (this.kind === "table") markTable(view, box);
    // Its source, by a quiet control at its top right, on hover (stay.ts).
    if (view.state.facet(blocksStay) && !this.inline && !this.echo) {
      const controls = document.createElement("span");
      controls.className = "cm-lp-drawn-controls";
      if (this.kind === "diagram") {
        const large = document.createElement("button");
        large.type = "button";
        large.textContent = large.title = "Open large";
        large.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        large.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          // Only Mermaid's cleaned SVG, never the note's own raw HTML (mermaid.ts).
          const svg = box.querySelector("pre.mermaid svg");
          if (!svg) return;
          showDiagram(svg as SVGSVGElement);
        });
        controls.append(large);
      }
      controls.append(sourceButton(view, box));
      box.append(controls);
      box.addEventListener("click", (e) => {
        if (
          isResting(view.state) &&
          window.matchMedia("(hover: none)").matches &&
          !(e.target as Element).closest("a, button, input, img")
        ) {
          const summary = (e.target as Element).closest("summary");
          if (summary && summary.getBoundingClientRect().right - e.clientX < 36) return;
          e.preventDefault();
          box.classList.toggle("show-controls");
        }
      });
    }
    // A note embedded among words: on lines of its own under them (styles.css).
    if (this.inline && box.querySelector(":scope > .embed")) box.classList.add("cm-lp-drawn-among");
    // A diagram, a picture or a folded callout opening changes the drawing's height: measured again.
    const resize = new ResizeObserver(() => {
      // A diagram's height is kept once drawn, never its source text's while it waits: that is the
      // room it is given when it is made again (Windows blocker 2).
      // Nor is the nothing of a box not shown.
      if (box.getClientRects().length && !box.querySelector("pre.mermaid:not([data-processed])")) {
        const { height } = box.getBoundingClientRect();
        seenHeights.set(this.seenBy, height);
        if (this.like) seenLineHeights.set(this.like, height / this.lines);
      }
      view.requestMeasure();
    });
    resize.observe(box);
    (box as HTMLElement & { stop?: () => void }).stop = () => resize.disconnect();
    if (this.kind === "diagram" || box.querySelector("pre.mermaid")) {
      const drawing = drawDiagrams(box);
      // Not drawn before in this theme: its room held at its last drawn height meanwhile, so it
      // does not grow in view as it is drawn.
      const room = seenHeights.get(this.seenBy);
      if (room && box.querySelector("pre.mermaid:not([data-processed])")) {
        box.style.minHeight = `${room}px`;
        void drawing.finally(() => box.style.removeProperty("min-height"));
      }
    }
    /**
     * A note-not-made-yet link, in this block's own text: made and opened at once, as a link to a
     * note that is there opens (22 October 2026). If it cannot be made, its card says why.
     */
    const makeNote = (make: HTMLElement, at: number) => {
      if (view.composing) return;
      const wanted = make.dataset.new;
      const block = view.state.field(renderMap).find((b) => b.from <= at && b.to >= at);
      const link = view.state
        .field(renderLinks)
        .find(
          (l) => l.from >= at && l.to <= (block?.to ?? at) && l.kind === "new" && l.name === wanted,
        );
      // None known yet: nothing is made.
      if (!link?.name) return;
      opened();
      // Its name in the trash: the link's card offers it back (trash plan 4.6).
      void makeLinked(view, link.name, { from: link.from, to: link.to, input: inputNow() }, () =>
        showLinkCard(view, link.from, link.to),
      );
    };
    // A table's drawing, kept with its box for the cell editor to open in it again (tableCell.ts).
    if (this.kind === "table") {
      (box as HTMLElement & { drawnHtml?: string }).drawnHtml = this.html;
      tableBox(view, box);
    }
    /** Where the last press was: a link in the block follows only a click, never a drag. */
    let pressed = { x: 0, y: 0 };
    box.addEventListener("mousedown", (e) => {
      // A table's cell, with the cell editor's spike on: edited in place (tableCell.ts).
      if (this.kind === "table" && pressCell(view, box, e, this.html, Number(box.dataset.shift)))
        return;
      // Just after a link opened: the second press of a double click is not one here.
      if (justOpened(e)) return e.preventDefault();
      pressed = { x: e.clientX, y: e.clientY };
      const target = e.target as HTMLElement;
      const at = Number(box.dataset.from);
      if (
        view.state.facet(blocksStay) &&
        isResting(view.state) &&
        window.matchMedia("(hover: none)").matches &&
        !target.closest("a, button, input, img")
      ) {
        const summary = target.closest("summary");
        if (summary && summary.getBoundingClientRect().right - e.clientX < 36) return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // A task's box: ticked through the editor, so it joins the undo history.
      const tick = target.closest<HTMLInputElement>("input[type=checkbox]");
      if (tick) {
        e.preventDefault();
        const item = tick.closest<HTMLElement>("[data-task]");
        const doc = view.state.doc.toString();
        if (!item || tick.disabled || view.state.readOnly || !plainPositions(doc)) return;
        // Where the box's `[ ]` is now: rendered at one place, moved since with the text before it.
        const pos = Number(item.dataset.task) + Number(box.dataset.shift);
        if (doc[pos] !== "[" || doc[pos + 2] !== "]") return;
        view.dispatch({
          changes: tickChanges(view.state, pos, doc[pos + 1] === " "),
          // At rest too: the note stays at rest, and the tick is a step of its own in the history.
          annotations: [control.of(true), isolateHistory.of("full")],
        });
        return;
      }
      // A missing note is made on release, and the panel for a link out of an opened file is
      // asked for then. The press only keeps the cursor in place.
      const make = target.closest<HTMLElement>(".new-note[data-new], .outside[data-out]");
      if (make?.dataset.new || make?.dataset.out !== undefined) {
        if (e.button !== 0) return e.preventDefault();
        e.preventDefault();
        return;
      }
      // Links, a folded callout's title, a picture: as in Reading.
      // A link within the page: followed on its click, below; the press only keeps the cursor.
      const inPage = target.closest<HTMLAnchorElement>('a[href^="#"]:not([href^="#/"])');
      if (inPage) {
        e.preventDefault();
        return;
      }
      // A callout folds only by its arrow (at the end of its title): a click on the title edits it,
      // the cursor at the end of the title line.
      const title = target.closest<HTMLElement>("summary, .callout-title");
      if (title && !target.closest("a, button")) {
        const arrow =
          title.tagName === "SUMMARY" && title.getBoundingClientRect().right - e.clientX < 36;
        if (arrow) return;
        e.preventDefault();
        dropNextClick(box);
        // With blocks that stay, the title is a callout's words too: it opens there, at the end of
        // the title line, as a click in its body opens it where it lands.
        const r = view.state.facet(blocksStay) ? drawnAt(view.state, at) : null;
        view.dispatch({
          selection: { anchor: view.state.doc.lineAt(at).to },
          ...(r ? { effects: openBlock.of(r) } : {}),
          userEvent: "select.pointer",
        });
        view.focus();
        return;
      }
      // A link in a drawn block is drawn, so it acts: followed on the click, as Reading follows
      // it, at rest and while writing. The press itself neither drags it nor moves the cursor.
      const link = target.closest("a");
      if (link) {
        if (e.button === 0) e.preventDefault();
        return;
      }
      if (target.closest("a, img, button")) return;
      e.preventDefault();
      if (view.state.facet(blocksStay)) {
        // A callout is mostly words: a click in them opens it with the cursor there. Any other
        // block is selected whole.
        if (this.kind === "callout") return openDrawnAt(view, at, e.clientX, e.clientY);
        return selectDrawn(view, at);
      }
      view.dispatch({ selection: { anchor: at }, userEvent: "select.pointer" });
      view.focus();
    });
    // A middle click opens nothing in a new tab: links here are followed only as below.
    box.addEventListener("auxclick", (e) => {
      if ((e.target as HTMLElement).closest("a")) e.preventDefault();
    });
    // Enter or Space makes and opens the note, as a click does.
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const out = (e.target as HTMLElement).closest<HTMLElement>(".outside[data-out]");
      if (out?.dataset.out !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        return askOutside(out);
      }
      const make = (e.target as HTMLElement).closest<HTMLElement>(".new-note");
      if (!make?.dataset.new) return;
      e.preventDefault();
      e.stopPropagation();
      makeNote(make, Number(box.dataset.from));
    });
    /** A link out of an opened file: macOS's panel there, as the editor's own map says it leads. */
    const askOutside = (el: HTMLElement) => {
      const go = view.state.facet(outsideLink);
      if (!go || view.composing) return;
      opened();
      go(el.dataset.out || undefined);
    };
    box.addEventListener("click", (e) => {
      const out = (e.target as HTMLElement).closest<HTMLElement>(".outside[data-out]");
      if (out?.dataset.out !== undefined) {
        e.preventDefault();
        if (e.button !== 0 || justOpened(e)) return;
        if (e.detail > 0 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) >= 4) return;
        return askOutside(out);
      }
      const make = (e.target as HTMLElement).closest<HTMLElement>(".new-note");
      if (make?.dataset.new) {
        e.preventDefault();
        if (e.button !== 0 || justOpened(e)) return;
        if (e.detail > 0 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) >= 4) return;
        return makeNote(make, Number(box.dataset.from));
      }
      const link = (e.target as HTMLElement).closest("a");
      if (!link) return;
      const href = link.getAttribute("href") ?? "";
      // Nothing here is the browser's to follow (Codex review).
      e.preventDefault();
      // A link within the page: to the heading or block it names, the note staying where it is.
      if (href.startsWith("#") && !href.startsWith("#/")) {
        let anchor = href.slice(1);
        try {
          anchor = decodeURIComponent(anchor);
        } catch {
          return;
        }
        if (anchor) view.state.facet(goToAnchor)?.(view, anchor);
        return;
      }
      // An embedded file's link, as core wrote it for the file it resolved: in a new tab.
      if (link.classList.contains("file-embed") && href.startsWith("/file/")) {
        opened();
        window.open(href, "_blank", "noopener");
        return;
      }
      // Followed only as core wrote it (docs/one-page-plan.md, 2.5): a note it resolved, at the
      // place it named, through the guard that waits for the save; a file it resolved, or a web
      // or mail address, in a new tab; a tag, its notes. Any other address, written in the note
      // and left in the HTML, is not followed.
      // A press that moved is a drag: it opens nothing. A click from the keys (Enter on a link
      // reached by Tab) has no press.
      if (e.detail > 0 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) >= 4) return;
      const path = link.dataset.path;
      if (link.classList.contains("internal") && path) {
        if (!/\.md$/i.test(path)) {
          opened();
          void fileHref(path).then((h) => window.open(h, "_blank", "noopener"));
          return;
        }
        // The render's address for the note, a place in it too: the Note screen's, or a daily
        // note's day. Followed as noteHref says, so a daily note always opens as its day, as Today
        // shows it, at the place named (21 November 2026: an echo's dated footer opened the
        // day as a plain note titled with its date).
        const [route = "", query = ""] = href.split("?", 2);
        const plain = `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;
        const day = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(path)?.[1];
        const ours = [plain, noteHref(path).split("?")[0], ...(day ? [`#/day/${day}`] : [])];
        const params = new URLSearchParams(query);
        if (ours.includes(route) && [...params.keys()].every((k) => k === "at")) {
          opened();
          void leaveTo(noteHref(path, params.get("at") ?? undefined));
        }
        return;
      }
      if (link.classList.contains("tag") && href.startsWith("#/search?q=")) {
        opened();
        void leaveTo(href);
        return;
      }
      const web = link.target === "_blank" ? webAddress(href) : null;
      if (web) {
        opened();
        openWeb(web);
      }
    });
    // A summary folds on the click, after the press: only the arrow's click is let through.
    box.addEventListener("click", (e) => {
      const summary = (e.target as HTMLElement).closest<HTMLElement>("summary");
      if (summary && !(e.target as HTMLElement).closest("a, button")) {
        if (summary.getBoundingClientRect().right - e.clientX >= 36) e.preventDefault();
      }
    });
    return box;
  }
  destroy(dom: HTMLElement) {
    (dom as HTMLElement & { stop?: () => void }).stop?.();
  }
  ignoreEvent() {
    return true;
  }
}

/** The click that follows a press already handled: a link or a fold in the block must not act on it. */
function dropNextClick(box: HTMLElement) {
  const stop = (c: Event) => c.preventDefault();
  box.addEventListener("click", stop, { once: true });
  setTimeout(() => box.removeEventListener("click", stop), 600);
}

/** The blocks drawn whole, off the lines being edited, while their drawing holds for the text. */
function drawWhole(state: EditorState, blocks: MapBlock[]): DecorationSet {
  const active = activeLines(state);
  // With blocks that stay (stay.ts), only a block opened to its source shows it.
  const stay = state.facet(blocksStay);
  const open = stay ? state.field(openedBlock, false) : null;
  const pick = stay ? state.field(chosen, false) : null;
  const opens = (from: number, to: number) => !!open && open.from <= to && open.to >= from;
  const out: Range<Decoration>[] = [];
  let last = -1;
  // A table whose cell is being edited stays drawn as it was (tableCell.ts): the same widget, so
  // its DOM, and the cell editor in it, are kept.
  let held = state.field(heldTable, false) ?? null;
  if (
    held &&
    (state.doc.lineAt(held.from).from !== held.from || state.doc.lineAt(held.to).to !== held.to)
  )
    held = null;
  if (held)
    out.push(
      Decoration.replace({
        widget: new Drawn(held.html, "table", held.from, held.shift),
        block: true,
      }).range(held.from, held.to),
    );
  for (const b of blocks) {
    if (held && b.from <= held.to && b.to >= held.from) continue;
    if (!WHOLE.has(b.kind) || !(b.fresh || b.held) || b.html === undefined) continue;
    const first = state.doc.lineAt(b.from);
    const end = state.doc.lineAt(b.to);
    // An embedded note is drawn whole on a line of its own; what Reading draws in its paragraph (a
    // missing embed, a file's link), and a note embedded among words (in a paragraph, a list item
    // or a quote), is drawn in the line, in place of its source, as the page sets it there; a
    // picture is the editor's own.
    if (b.kind === "embed") {
      if (/^\s*<img\b/.test(b.html)) continue;
      const alone =
        first.number === end.number && first.text.trim() === state.sliceDoc(b.from, b.to).trim();
      if (!/^\s*<div\b/.test(b.html) || !alone) {
        if (stay ? opens(b.from, b.to) : active.has(first.number)) continue;
        const selected = pick?.from === b.from && pick.to === b.to;
        out.push(
          Decoration.replace({
            widget: new Drawn(b.html, b.kind, b.from, b.from - b.origin, true, selected),
          }).range(b.from, b.to),
        );
        continue;
      }
    }
    // Maths whose $$ never closes runs on to the end of the note in Reading (as an unclosed code
    // fence does); here it stays as written, so the words after it are not lost in a formula.
    if (b.kind === "math") {
      const source = state.sliceDoc(b.from, b.to).trim();
      if (!/\$\$$/.test(source) || source.length < 4 || /\n\s*\n/.test(source)) continue;
    }
    if (first.from <= last) continue;
    let touched = stay && opens(first.from, end.to);
    if (!stay)
      for (let n = first.number; n <= end.number && !touched; n++)
        if (active.has(n)) touched = true;
    if (touched) continue;
    const selected = pick?.from === first.from && pick.to === end.to;
    const item = b.kind === "table" || b.kind === "callout" ? itemOf(state, first, b.from) : null;
    const echo = b.kind === "embed" && inEchoes(state, first.from, end.to);
    const shift = b.from - b.origin;
    out.push(
      Decoration.replace({
        widget: new Drawn(
          b.html,
          b.kind,
          first.from,
          shift,
          false,
          selected,
          item,
          echo,
          b.kind === "table" ? first.text : "",
          end.number - first.number + 1,
        ),
        block: true,
      }).range(first.from, end.to),
    );
    last = end.to;
  }
  return Decoration.set(out, true);
}

/** A line that starts a list item, its marker first ("- ", "1. "), a quote's marks before it. */
const ITEM_START = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;

/**
 * The parser has read past a table or callout that starts a list item's line, whose marker
 * (itemOf) could not be known before: only then is everything drawn again, so parsing a long note
 * in idle time costs a look at the blocks it newly passed, not a new drawing each time.
 */
function readPast(tr: Transaction, map: MapBlock[]): boolean {
  const was = syntaxTree(tr.startState).length;
  const now = syntaxTree(tr.state).length;
  if (now <= was || tr.docChanged) return false;
  return map.some(
    (b) =>
      (b.kind === "table" || b.kind === "callout") &&
      b.from >= was &&
      b.from <= now &&
      ITEM_START.test(tr.state.doc.lineAt(b.from).text),
  );
}

/** The Echoes section known, gone, or read further since: which passages are its own may differ. */
function echoesMoved(tr: Transaction): boolean {
  const was = echoRuns(tr.startState);
  const now = echoRuns(tr.state);
  if (was === now) return false;
  return was.length !== now.length || (!tr.docChanged && was.at(-1)?.to !== now.at(-1)?.to);
}

const whole = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr: Transaction) {
    if (composing(tr)) return value.map(tr.changes);
    const map = tr.state.field(renderMap);
    if (
      map !== tr.startState.field(renderMap) ||
      focusChanged(tr) ||
      recomposed(tr) ||
      (tr.selection && tr.state.field(writing, false)) ||
      tr.startState.field(chosen, false) !== tr.state.field(chosen, false) ||
      tr.startState.field(openedBlock, false) !== tr.state.field(openedBlock, false) ||
      tr.effects.some((e) => e.is(holdTable)) ||
      readPast(tr, map) ||
      echoesMoved(tr)
    )
      return drawWhole(tr.state, map);
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  // Above the editor's own marks, which would cut a drawing short where they meet it.
  provide: (f) => Prec.high(EditorView.decorations.from(f)),
});

/** What is drawn in its line from the note's render: inline HTML, and maths as KaTeX drew it. */
const INLINE = new Set(["inlineHtml", "inlineMath"]);

/**
 * HTML written in a paragraph or a heading (`<kbd>`, `<sup>`, `<br>`, a comment), and maths written
 * in a line, drawn in its line from the whole note's render (docs/one-page-plan.md, 2.2), so both
 * look as every other render of the note does, except where the selection touches it while you
 * write: there it shows as written. A tag that never closes is not in the map and stays
 * as written, in quiet grey (livePreview.ts).
 */
function drawInline(state: EditorState, blocks: MapBlock[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  const editing = state.field(writing, false) === true;
  for (const b of blocks) {
    if (!INLINE.has(b.kind) || !b.fresh || b.html === undefined || b.to <= b.from) continue;
    if (mathsKept(state, b)) {
      // Drawn as the cursor passes (card M): shown as written only by Show the source.
    } else if (editing && state.selection.ranges.some((r) => r.from <= b.to && r.to >= b.from))
      continue;
    out.push(
      (b.html.trim()
        ? Decoration.replace({
            widget: new Drawn(b.html, b.kind, b.from, b.from - b.origin, true),
          })
        : // A comment, or what the sanitiser emptied: nothing, as in Reading.
          Decoration.replace({})
      ).range(b.from, b.to),
    );
  }
  return Decoration.set(out, true);
}

/**
 * Maths in a line with links drawn (docs/links-drawn-plan.md, card M): one piece that stays drawn
 * while the cursor passes or stands beside it, until Show the source opens it (openedLink).
 */
function mathsKept(state: EditorState, b: { kind: string; from: number; to: number }): boolean {
  if (b.kind !== "inlineMath" || !state.facet(linksDrawn)) return false;
  // Only maths the link edges know as one piece, the same span (the render's maths can reach
  // across a line or past a `$` the editor's pattern stops at); one opened is not in linksIn.
  return linksIn(state, b.from, b.from).some(
    (l) => l.kind === "maths" && l.from === b.from && l.to === b.to,
  );
}

const inline = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr: Transaction) {
    if (composing(tr)) return value.map(tr.changes);
    const map = tr.state.field(renderMap);
    // Typing: what is drawn moves with the text, and what the change touched shows as written
    // until the next render, without going over every entry on each key.
    if (
      tr.docChanged &&
      !tr.effects.some((e) => e.is(setMap)) &&
      !focusChanged(tr) &&
      !recomposed(tr)
    ) {
      const touched: [number, number][] = [];
      tr.changes.iterChangedRanges((_a, _b, fromB, toB) => {
        touched.push([fromB, toB]);
      });
      const moved = value.map(tr.changes);
      const sel = tr.state.selection.ranges;
      const kept = tr.state.facet(linksDrawn);
      return moved.update({
        filter: (from, to, d) => {
          // Maths kept drawn (card M): only a change inside it lets it go, not one at its edge.
          const maths =
            kept &&
            (d.spec.widget as { kind?: string } | undefined)?.kind === "inlineMath" &&
            mathsKept(tr.state, { kind: "inlineMath", from, to });
          if (maths) return !touched.some(([a, z]) => a < to && z > from);
          return (
            !touched.some(([a, z]) => a <= to && z >= from) &&
            !sel.some((r) => r.from <= to && r.to >= from)
          );
        },
      });
    }
    if (
      map !== tr.startState.field(renderMap) ||
      focusChanged(tr) ||
      recomposed(tr) ||
      (tr.selection && tr.state.field(writing, false)) ||
      tr.startState.field(openedLink, false) !== tr.state.field(openedLink, false)
    )
      return drawInline(tr.state, map);
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => Prec.high(EditorView.decorations.from(f)),
});

/**
 * The render map, kept fresh, and what is drawn from it: code's colours, and callouts, tables,
 * maths, diagrams, embedded notes and raw HTML drawn whole, as Reading draws them, and inline HTML
 * drawn in its line.
 */
export function drawn() {
  setDrawnMapField(renderMap);
  return [
    chosen,
    openedBlock,
    renderMap,
    goneBlocks,
    renderGen,
    mapGen,
    renderHtml,
    rerender,
    colours,
    whole,
    inline,
    intoDrawn,
    tableCell(),
    readKindsAhead,
    diagramsAhead,
    // With blocks that stay, a drawn block is one piece the cursor never stops inside.
    EditorView.atomicRanges.of((view) =>
      view.state.facet(blocksStay) ? view.state.field(whole) : Decoration.none,
    ),
  ];
}

/** A drawn block's kind, as a screen reader hears it. */
function kindName(kind: string): string {
  return (
    (
      { callout: "Callout", math: "Formula", diagram: "Diagram", embed: "Embedded note" } as Record<
        string,
        string
      >
    )[kind] ?? "Block"
  );
}

/** The drawn block whose drawing starts at a position, as the editor holds it now. */
function drawnAt(state: EditorState, at: number): Span | undefined {
  return wholeRanges(state).find((r) => r.from === at);
}

/** Select a drawn block as one piece: the selection over its source, drawn with its outline. */
export function selectDrawn(view: EditorView, at: number) {
  const r = drawnAt(view.state, at);
  if (!r) return;
  view.dispatch({
    selection: { anchor: r.from, head: r.to },
    effects: choose.of(r),
    userEvent: "select.pointer",
  });
  view.focus();
}

/**
 * Open a drawn block to its source, the cursor where it was clicked: at the clicked words in the
 * source when they are found there, else where the click falls once the source shows.
 */
function openDrawnAt(view: EditorView, at: number, x: number, y: number) {
  const r = drawnAt(view.state, at);
  if (!r) return;
  let anchor = r.from;
  const caret = document.caretRangeFromPoint?.(x, y);
  const words =
    caret?.startContainer.nodeType === Node.TEXT_NODE ? caret.startContainer.textContent : null;
  let found = false;
  if (caret && words?.trim()) {
    const source = view.state.sliceDoc(r.from, r.to);
    const k = source.indexOf(words);
    // Only words written once in the block: else the place is not known.
    if (k >= 0 && source.indexOf(words, k + 1) < 0) {
      anchor = r.from + k + caret.startOffset;
      found = true;
    }
  }
  view.dispatch({ selection: { anchor }, effects: openBlock.of(r), userEvent: "select.pointer" });
  view.focus();
  if (found) return;
  view.requestMeasure({
    read: (v) => v.posAtCoords({ x, y }),
    write: (pos, v) => {
      const open = v.state.field(openedBlock, false);
      if (pos !== null && open && pos >= open.from && pos <= open.to)
        v.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
    },
  });
}

/** Show the source: a quiet control at a drawn block's top right, its words on hover. */
function sourceButton(view: EditorView, box: HTMLElement): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cm-lp-drawn-source";
  b.textContent = "Show the source";
  b.title = "Show the source (or select it and press Enter)";
  b.tabIndex = -1;
  b.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const r = drawnAt(view.state, Number(box.dataset.from));
    if (!r) return;
    view.dispatch({
      selection: { anchor: r.from },
      effects: [openBlock.of(r), resting.reconfigure(restExt(false))],
      userEvent: "select",
    });
    view.focus();
  });
  return b;
}

/** What a raw HTML block drawn whole holds at its edges, for the room around it (rhythm.ts). */
export interface HtmlShape {
  from: number;
  to: number;
  /** The kind of block its first and its last element are, as the rhythm names them. */
  above: string;
  below: string;
  /** Nothing on the page: a script, a style, a comment. */
  empty: boolean;
}

const KIND_OF_TAG: Record<string, string> = {
  p: "p",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  ul: "list",
  ol: "list",
  blockquote: "quote",
  pre: "code",
  table: "table",
  hr: "hr",
};
/** The kinds at an HTML block's edges: its first and last element, through containers of no room. */
function shapeOf(html: string): { above: string; below: string; empty: boolean } {
  // A template's content is inert: nothing in it loads or runs.
  const t = document.createElement("template");
  t.innerHTML = html;
  const edge = (el: Element | null, last: boolean): string => {
    for (let e = el; e; e = last ? e.lastElementChild : e.firstElementChild) {
      if (
        e.classList.contains("picture-figure") ||
        e.classList.contains("picture-row") ||
        e.classList.contains("picture-lines")
      )
        return "p";
      if (e.classList.contains("callout")) return "callout";
      if (e.classList.contains("embed")) return "embed";
      const kind = KIND_OF_TAG[e.tagName.toLowerCase()];
      if (kind) return kind;
      if (!/^(DIV|DETAILS|SECTION|ARTICLE)$/.test(e.tagName)) return "html";
      // A div or details holding words is set with a paragraph's room (styles.css); one holding
      // blocks has the room of the block at its edge.
      const inner = last ? e.lastElementChild : e.firstElementChild;
      if (
        !inner ||
        !/^(P|H[1-6]|UL|OL|BLOCKQUOTE|PRE|TABLE|HR|DIV|DETAILS|SECTION|ARTICLE)$/.test(
          inner.tagName,
        )
      )
        return e.hasAttribute("class") ? "html" : "p";
    }
    return "html";
  };
  const shape = {
    above: edge(t.content.firstElementChild, false),
    below: edge(t.content.lastElementChild, true),
    empty: !html.trim(),
  };
  return shape;
}

/** The raw HTML blocks drawn whole now, with what they hold at their edges. */
export function htmlShapes(state: EditorState): HtmlShape[] {
  const blocks = state.field(renderMap, false);
  if (!blocks) return [];
  const active = activeLines(state);
  const out: HtmlShape[] = [];
  for (const b of blocks) {
    if (b.kind !== "html" || !b.fresh || !b.shape) continue;
    const first = state.doc.lineAt(b.from).number;
    const last = state.doc.lineAt(b.to).number;
    let touched = false;
    for (let n = first; n <= last && !touched; n++) if (active.has(n)) touched = true;
    if (!touched) out.push({ from: b.from, to: b.to, ...b.shape });
  }
  return out;
}

/** Blocks drawn whole here: where each is. */
export function wholeRanges(state: EditorState): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  state.field(whole, false)?.between(0, state.doc.length, (from, to) => {
    out.push({ from, to });
  });
  return out;
}

/**
 * The arrow keys go into a block drawn whole, as into a line: Down from the line above puts the
 * cursor at its start, Up from the line below at its last line, and it opens to its source, as it
 * does for a click. Without this, the keys would pass over it.
 */
const drawnRangesFacet = Facet.define<
  (state: EditorState) => { from: number; to: number }[],
  ((state: EditorState) => { from: number; to: number }[])[]
>();
export const moreDrawn = drawnRangesFacet;
const intoDrawn = Prec.high(
  keymap.of([
    {
      key: "ArrowDown",
      run: (view) => step(view, 1),
    },
    {
      key: "ArrowUp",
      run: (view) => step(view, -1),
    },
  ]),
);
function step(view: EditorView, dir: 1 | -1): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  // Only from the line's last or first visual line: within a wrapped line the keys move as usual.
  const box = view.coordsAtPos(sel.head);
  const edge = view.coordsAtPos(dir > 0 ? line.to : line.from);
  if (box && edge && Math.abs(box.top - edge.top) > 2) return false;
  // The next line with words, past blank lines, which draw as the room between blocks.
  let n = line.number + dir;
  while (n >= 1 && n <= state.doc.lines && !state.doc.line(n).text.trim()) n += dir;
  if (n < 1 || n > state.doc.lines) return false;
  const target = state.doc.line(n);
  const ranges = [...wholeRanges(state), ...state.facet(drawnRangesFacet).flatMap((f) => f(state))];
  const hit = ranges.find((r) => (dir > 0 ? r.from === target.from : r.to === target.to));
  if (!hit) return false;
  // With blocks that stay, the block is selected as one piece instead of entered.
  if (state.facet(blocksStay) && drawnAt(state, hit.from)?.to === hit.to) {
    view.dispatch({
      selection: { anchor: hit.from, head: hit.to },
      effects: choose.of(hit),
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  }
  const at = dir > 0 ? hit.from : state.doc.lineAt(hit.to).from;
  view.dispatch({ selection: { anchor: at }, scrollIntoView: true, userEvent: "select" });
  return true;
}
