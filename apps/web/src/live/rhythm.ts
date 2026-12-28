// The rhythm (docs/rendering-consistency-plan.md, "One shared rhythm"): the room between blocks in
// Live Preview is the room Reading puts there, decided by the two blocks and the containers they sit
// in, never by how many blank lines the source has between them. A state field keeps, for the whole
// note, the blocks and containers from the parser; between each two blocks it puts a gap of
// Reading's collapsed margins; blank lines draw nothing. It also gives each line its block's class
// (heading, code), so the editor knows every line's real height, not only the visible part's.

import { markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  type ChangeDesc,
  ChangeSet,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  Facet,
  MapMode,
  Prec,
  type Range,
  type SelectionRange,
  StateEffect,
  StateField,
  type Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  Direction,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { type PartialParse, type SyntaxNode, type Tree, TreeFragment } from "@lezer/common";
import { propertiesAt } from "@pompom/core/properties-at";
import { hangOf } from "../../../../packages/core/src/markdown/code-lines.ts";
import { bomHeading } from "./bom.ts";
import { htmlShapes, renderMap } from "./drawn.ts";
import { activeLines, composed, composing, focusChanged, recomposed, writing } from "./focus.ts";
import { keepAt } from "./keep-place.ts";
import { guideKey, guideStyle } from "./listGuides.ts";
import { listWriting } from "./listMarks.ts";
import { plainHeading } from "./plain.ts";
import { loneDashLine } from "./setext.ts";
import { blocksStay } from "./stay.ts";

export type Kind =
  | "p"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "list"
  | "item"
  | "quote"
  | "callout"
  | "code"
  | "table"
  | "maths"
  | "hr"
  | "html"
  | "embed"
  | "footnote"
  | "definition";

/** Reading's margins, in pixels, as the CSS custom properties `--above-<kind>` and `--below-<kind>` set them. */
export interface Margins {
  above: Record<Kind, number>;
  below: Record<Kind, number>;
}

/** Reading's margins, as measured (the plan's inventory); the page's own CSS values replace them. */
export const READING: Margins = {
  above: {
    p: 0,
    h1: 43.5,
    h2: 36.25,
    h3: 28.35,
    h4: 26,
    h5: 24,
    h6: 20.8,
    list: 0,
    item: 0,
    quote: 0,
    callout: 0,
    code: 14,
    table: 0,
    maths: 20,
    hr: 40,
    html: 0,
    embed: 0,
    footnote: 0,
    definition: 0,
  },
  below: {
    p: 18,
    h1: 13.05,
    h2: 11.25,
    h3: 8.4,
    h4: 7,
    h5: 6,
    h6: 5.2,
    list: 18,
    item: 0,
    quote: 18,
    callout: 18,
    code: 14,
    table: 19.2,
    maths: 20,
    hr: 40,
    html: 0,
    embed: 20,
    footnote: 0,
    definition: 0,
  },
};

const KINDS = Object.keys(READING.above) as Kind[];

/** The margins in use: read from the page's CSS where it sets them. */
export const margins = Facet.define<Margins, Margins>({ combine: (v) => v[0] ?? READING });

/** Reading's margins from the page's CSS custom properties, falling back to the inventory's. */
export function marginsFromCss(el: Element = document.documentElement): Margins {
  const s = getComputedStyle(el);
  const read = (name: string, fallback: number) => {
    const v = Number.parseFloat(s.getPropertyValue(name));
    return Number.isFinite(v) ? v : fallback;
  };
  const above = {} as Record<Kind, number>;
  const below = {} as Record<Kind, number>;
  for (const k of KINDS) {
    above[k] = read(`--above-${k}`, READING.above[k]);
    below[k] = read(`--below-${k}`, READING.below[k]);
  }
  return { above, below };
}

/** A block or container of the note, where it is. */
interface Box {
  kind: Kind;
  from: number;
  to: number;
  parent: Box | null;
  children: Box[];
  /** A heading underlined with = or - on the line after its words (a Setext heading). */
  setext?: boolean;
  /** Raw HTML drawn whole: the kinds of block at its edges, whose room it has (drawn.ts). */
  above?: Kind;
  below?: Kind;
  /** Drawn straight under the block before, with no room between (a rule just typed). */
  tight?: boolean;
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)$/i;
/** A paragraph that is one picture: a markdown image, or an embed of a picture file. */
const PICTURE_ALONE =
  /^\s*(?:!\[[^\]\n]*\]\([^)\n]+\)|!\[\[[^\]|\n]+\.(?:png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)(?:\|[^\]\n]*)?\]\])\s*$/i;

/** What a paragraph is when Reading draws it: maths, an embed, a footnote, or text. */
function paragraphKind(text: string): Kind {
  if (/^\s*\$\$/.test(text) && /\$\$\s*$/.test(text) && text.trim().length > 4) return "maths";
  const embed = /^\s*!\[\[([^\]|#]+)[^\]]*\]\]\s*$/.exec(text);
  if (embed && !IMAGE.test((embed[1] ?? "").trim())) return "embed";
  if (/^\[\^[^\]\s]+\]:/.test(text)) return "footnote";
  return "p";
}

type Node = SyntaxNode;

/** The note's blocks and containers, from the parser, after the properties at the top. */
function boxesOf(state: EditorState, tree: Tree, skip: number): Box[] {
  const top: Box[] = [];
  const add = (node: Node, parent: Box | null, into: Box[]) => {
    if (node.to <= skip) return;
    const name = node.name;
    const box = (kind: Kind): Box => {
      const b: Box = { kind, from: node.from, to: node.to, parent, children: [] };
      into.push(b);
      return b;
    };
    const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
    // A lone "-" under a line is no underline: the words stay a paragraph (setext.ts).
    if (heading?.[1] === "Setext" && loneDashLine(state.doc.lineAt(node.to).text)) {
      box("p");
      return;
    }
    if (heading) {
      const b = box(`h${heading[2]}` as Kind);
      if (heading[1] === "Setext") b.setext = true;
      return;
    }
    switch (name) {
      case "Paragraph":
      case "Task":
        return void box(paragraphKind(state.sliceDoc(node.from, node.to)));
      case "BulletList":
      case "OrderedList":
      case "ListItem":
      case "Blockquote": {
        if (name === "Blockquote") {
          const first = state.doc.lineAt(node.from).text;
          if (/^\s*(?:>\s*)+\[!\w[\w-]*\][+-]?/.test(first)) return void box("callout");
        }
        const b = box(name === "ListItem" ? "item" : name === "Blockquote" ? "quote" : "list");
        for (let c = node.firstChild; c; c = c.nextSibling) add(c, b, b.children);
        // An empty item, only its marks ("- ", "2. "), is drawn as the item with its words to come:
        // a paragraph on its line, as the first letter will make it, so the room around it is the
        // room its words will have and the first key never moves it (30 November 2026, "the
        // line jumps up": in a loose list the blank line before an empty item was drawn as a whole
        // line, not the room between two items, until a letter made the item's paragraph).
        // Only with the space after its marks: a dash or number alone may still become words ("--",
        // "1.5") and is drawn as the paragraph to come, below. Items opened on one line ("- - ")
        // count, the innermost one taking the paragraph (Codex review, 30 November 2026).
        if (name === "ListItem") {
          const line = state.doc.lineAt(node.from);
          if (
            /^(?:[ \t]*>[ \t]?)*(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?:\[[ xX]\][ \t]+)?$/.test(
              line.text,
            ) &&
            !b.children.some((c) => c.from <= line.to)
          )
            b.children.unshift({
              kind: "p",
              from: node.from,
              to: line.to,
              parent: b,
              children: [],
            });
        }
        return;
      }
      case "FencedCode":
      case "CodeBlock":
        return void box("code");
      case "Table":
        return void box("table");
      case "HorizontalRule":
        return void box("hr");
      case "HTMLBlock":
      case "CommentBlock":
      case "ProcessingInstructionBlock":
        return void box("html");
      case "LinkReference":
        return void box("definition");
    }
  };
  for (let c = tree.topNode.firstChild; c; c = c.nextSibling) add(c, null, top);
  return top;
}

/** The leaves, in order: the blocks that are drawn, not the containers holding them. */
function leavesOf(boxes: Box[], out: Box[] = []): Box[] {
  for (const b of boxes) {
    if (b.kind === "list" || b.kind === "item" || b.kind === "quote") leavesOf(b.children, out);
    else out.push(b);
  }
  return out;
}

/** A box's margins where it sits, with the fixes the inventory found in Reading. */
function marginsOf(b: Box, m: Margins) {
  const parent = b.parent;
  let above = m.above[b.above ?? b.kind];
  let below = m.below[b.below ?? b.kind];
  // A paragraph in a list item, and a list nested in one, have no room of their own.
  if (parent?.kind === "item" && (b.kind === "p" || b.kind === "list")) {
    above = 0;
    below = 0;
  }
  // A quote's first and last child sit against its padding.
  if (parent?.kind === "quote") {
    if (parent.children[0] === b) above = 0;
    if (parent.children[parent.children.length - 1] === b) below = 0;
  }
  const pad = b.kind === "quote" ? 2 : 0;
  return { above, below, pad };
}

const ancestors = (b: Box): Box[] => {
  const out: Box[] = [];
  for (let p = b.parent; p; p = p.parent) out.push(p);
  return out;
};

/** The levels of the list guides through the room between two blocks: "1,2", or "" for none. */
function guidesBetween(a: Box, b: Box): string {
  const up = ancestors(a);
  const levels: { level: number; quoted: boolean }[] = [];
  for (const x of ancestors(b))
    if (x.kind === "item" && up.includes(x) && x.children.some((c) => c.kind === "list"))
      levels.push({
        level: ancestors(x).filter((y) => y.kind === "list").length,
        quoted: ancestors(x).some((y) => y.kind === "quote"),
      });
  return levels.length ? guideKey(levels) : "";
}

/**
 * The room between two blocks, as CSS draws it: the margins that meet at the boundary collapse to
 * the largest, through every container edge that has no padding; a container's padding keeps what
 * is inside it apart and adds itself.
 */
export function gapBetween(a: Box, b: Box, m: Margins): number {
  const up = ancestors(a);
  const down = ancestors(b);
  const shared = up.find((x) => down.includes(x));
  const closing = [a, ...up.slice(0, shared ? up.indexOf(shared) : up.length)];
  const opening = [...down.slice(0, shared ? down.indexOf(shared) : down.length)].reverse();
  opening.push(b);
  let total = 0;
  let meeting: number[] = [];
  closing.forEach((c, i) => {
    const mm = marginsOf(c, m);
    // A closing container's padding: what is inside it stays inside.
    if (i > 0 && mm.pad) {
      total += Math.max(0, ...meeting) + mm.pad;
      meeting = [];
    }
    meeting.push(mm.below);
  });
  opening.forEach((o, i) => {
    const mm = marginsOf(o, m);
    meeting.push(mm.above);
    if (i < opening.length - 1 && mm.pad) {
      total += Math.max(0, ...meeting) + mm.pad;
      meeting = [];
    }
  });
  return total + Math.max(0, ...meeting);
}

/** The room between two blocks, drawn: a block of that height before the second. */
class Gap extends WidgetType {
  constructor(
    readonly height: number,
    readonly quote: boolean,
    /** The list guide levels that run through it (listGuides.ts), with the list-writing piece. */
    readonly guides = "",
  ) {
    super();
  }
  eq(other: Gap) {
    return (
      other.height === this.height && other.quote === this.quote && other.guides === this.guides
    );
  }
  toDOM() {
    const d = document.createElement("div");
    d.className = this.quote ? "cm-lp-gap cm-lp-quote" : "cm-lp-gap";
    if (this.guides) {
      d.setAttribute("style", guideStyle(this.guides));
      d.classList.add("cm-lp-guides");
    }
    d.style.height = `${this.height}px`;
    d.setAttribute("aria-hidden", "true");
    return d;
  }
  get estimatedHeight() {
    return this.height;
  }
  ignoreEvent() {
    return false;
  }
}

const blank = Decoration.line({ class: "cm-lp-blank" });
/** The start of a `---` line just typed under words (keys.ts), or null for none. */
export const ruleTyped = StateEffect.define<number | null>();
/**
 * The `---` line typed under words while the cursor stays on it: its blank line above, put in as
 * the third dash was typed, has no height yet and the rule a paragraph's room, so the dashes stay
 * where they were typed (14 November 2026). Forgotten once the line is left or edited away.
 */
export const ruleJustTyped = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    for (const e of tr.effects) if (e.is(ruleTyped)) return e.value;
    if (at === null) return null;
    const mapped = tr.changes.mapPos(at, -1, MapMode.TrackDel);
    if (mapped === null || mapped > tr.newDoc.length) return null;
    const line = tr.newDoc.lineAt(mapped);
    if (line.from !== mapped) return null;
    // The cursor left its line: the rule takes its room from here on.
    if (tr.selection && !tr.selection.ranges.some((r) => tr.newDoc.lineAt(r.head).from === mapped))
      return null;
    return mapped;
  },
});
/**
 * The line a dash or number alone was just typed on (or Backspaced back to), while the cursor stays
 * there with nothing selected: only such a line takes a paragraph's room mid-note, so an empty item
 * the cursor merely passes through never moves (Claude review, 15 November 2026).
 */
export const loneTyped = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    const head = tr.state.selection.main;
    if (!head.empty || tr.state.selection.ranges.length > 1) return null;
    const on = tr.state.doc.lineAt(head.head).from;
    if (tr.docChanged && (tr.isUserEvent("input.type") || tr.isUserEvent("delete.backward")))
      return on;
    if (at === null) return null;
    const mapped = tr.changes.mapPos(at, -1, MapMode.TrackDel);
    return mapped === null || mapped !== on ? null : mapped;
  },
});
/**
 * The empty line the writer's own change left the cursor on (Enter, deleting a line's words, or
 * an undo giving it back), while the cursor stays there: only such a line, mid-note among blank lines, is drawn as the
 * paragraph to come. A blank line the cursor merely moves onto keeps its room, so nothing under it
 * moves as the cursor passes (19 November 2026, through Desk: a rule mid-note with blank lines
 * under it, "the following content jumps down a bit", then up at the next Down).
 */
export const blankMade = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    const head = tr.state.selection.main;
    if (!head.empty || tr.state.selection.ranges.length > 1) return null;
    const line = tr.state.doc.lineAt(head.head);
    // Empty as the rhythm reads it: nothing but a quote's marks and spaces, or a dash or number
    // alone on its way to an item (loneTyped), which keeps the room it was made with (Claude review).
    const words = line.text.replace(/^(\s*>)+/, "").trim();
    const quiet = !words || /^(?:[-*+]|\d{1,9}[.)])$/.test(words);
    // The writer's own change, or Cmd-Z or Shift-Cmd-Z giving such a line back.
    if (tr.docChanged && ["input", "delete", "undo", "redo"].some((e) => tr.isUserEvent(e)))
      return quiet ? line.from : null;
    if (at === null) return null;
    const mapped = tr.changes.mapPos(at, -1, MapMode.TrackDel);
    return mapped === null || mapped !== line.from || !quiet ? null : mapped;
  },
});
/** A block no words continue: a line typed straight under it starts a block of its own. */
const closedKind = (kind: Kind) => kind === "hr" || kind === "code" || /^h\d$/.test(kind);
/** Empty as the rhythm reads a line: nothing but a quote's marks and spaces. */
const emptyLine = (text: string) => !text.replace(/^(\s*>)+/, "").trim();
/**
 * Quiet as a made line may stay: empty, or a dash or a number alone on its way to an item, with or
 * without its space, which keeps the paragraph's place it was made with until its first word (Desk,
 * 23 November 2026: an empty item after a paragraph was drawn tight, and the first key jumped). A
 * number's digits alone count too, as "1" on its way to "1." (try, 25 November 2026).
 */
const quietLine = (text: string) =>
  /^(?:[-*+]|\d{1,9}[.)]?)?$/.test(text.replace(/^(\s*>)+/, "").trim());
/**
 * An empty item's marks with their space, which a word typed next makes a list even straight under
 * a paragraph: a dash, star or plus, or the number 1 (Markdown lets only a list starting at 1 break
 * into a paragraph).
 */
const itemToCome = (text: string) => /^[ \t]{0,3}(?:[-*+]|1[.)])[ \t]+$/.test(text);
/** Folds the lines made while writing that the view says may go: those starts (the plugin below). */
const foldMade = StateEffect.define<readonly number[]>();
/** The empty lines made while writing here, by where they start, and the one being written on. */
export interface Made {
  readonly lines: readonly number[];
  /** The made line the cursor is on, kept while the cursor waits below it; null when none. */
  readonly head: number | null;
}
const noneMade: Made = { lines: [], head: null };
/**
 * Every Enter shows (23 November 2026, through Desk: "a"). The empty lines the writer made here
 * (Enter, deleting a line's words, Cmd-Z giving them back), by where they start. The one being
 * written on, the head, is drawn where words typed there will sit, so the first key never moves
 * it; each of the others adds a blank line's room to the gap it is in, so each Enter visibly moves
 * the caret down by one blank line's room (a blank line is otherwise only room, whose height comes
 * from the blocks around it, so a second Enter drew nothing new). Once the cursor goes to a line
 * that is neither one of them nor next to one, those below it fold back into the usual gap at once;
 * those above it stay until they are out of view or the cursor goes above them (the plugin
 * `foldMadeAbove`), so the fold never moves the place being written or the words in view above it.
 * Nothing folds while an input method composes (rule 15). A note opened has none.
 */
export const linesMade = StateField.define<Made>({
  create: () => noneMade,
  update(value, tr) {
    let next = value.lines;
    let head = value.head;
    if (tr.docChanged) {
      next = next.map((p) => tr.changes.mapPos(p, -1, MapMode.TrackDel) ?? -1);
      if (head !== null) head = tr.changes.mapPos(head, -1, MapMode.TrackDel);
    }
    const doc = tr.newDoc;
    // Written here, key by key: not a paste or a drop, whose blank lines are the text's own.
    const writes =
      ["input", "delete", "undo", "redo"].some((e) => tr.isUserEvent(e)) &&
      !tr.isUserEvent("input.paste") &&
      !tr.isUserEvent("input.drop");
    if (tr.docChanged && writes) {
      const add: number[] = [];
      const old = tr.startState.doc;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        for (let pos = doc.lineAt(fromB).from; pos <= Math.min(toB, doc.length); ) {
          const ln = doc.lineAt(pos);
          // Only lines the change broke or emptied: a line the cursor typed a letter on is words,
          // and a blank line already there that an Enter only broke stays the note's own.
          const was =
            ln.from === doc.lineAt(fromB).from &&
            fromA === toA &&
            emptyLine(old.lineAt(fromA).text);
          if (!was && emptyLine(ln.text) && (toB > fromB || ln.from === fromB)) add.push(ln.from);
          if (ln.to >= doc.length) break;
          pos = ln.to + 1;
        }
      });
      if (add.length) next = [...next, ...add];
    }
    for (const e of tr.effects) if (e.is(foldMade)) next = next.filter((p) => !e.value.includes(p));
    if (next !== value.lines)
      next = [...new Set(next)]
        .filter((p) => p >= 0 && p <= doc.length && doc.lineAt(p).from === p)
        .filter((p) => quietLine(doc.lineAt(p).text))
        .sort((a, b) => a - b);
    // The cursor gone from them: those below it fold now; those above wait for the view.
    if (next.length && (tr.selection || tr.docChanged) && !composing(tr)) {
      const at = doc.lineAt(tr.state.selection.main.head).number;
      const near = nearCursor(
        next.map((p) => doc.lineAt(p).number),
        at,
      );
      next = next.filter((p) => {
        const n = doc.lineAt(p).number;
        return n < at || near.has(n);
      });
    }
    // The head: the made line the cursor is on, or the last one it was on while that still waits.
    const on = doc.lineAt(tr.state.selection.main.head).from;
    if (next.includes(on)) head = on;
    else if (head === null || !next.includes(head)) head = null;
    if (
      head === value.head &&
      next.length === value.lines.length &&
      next.every((x, i) => x === value.lines[i])
    )
      return value;
    return next.length ? { lines: next, head } : noneMade;
  },
});
/**
 * The made lines the writer is still among: the run of them straight above the cursor's line, and,
 * when the cursor is on one, it and the run straight below it. Each other made line is gone from:
 * below the cursor it folds at once, above it once out of view.
 */
function nearCursor(lines: number[], at: number): Set<number> {
  const made = new Set(lines);
  const near = new Set<number>();
  for (let n = at - 1; made.has(n); n--) near.add(n);
  if (made.has(at)) for (let n = at; made.has(n); n++) near.add(n);
  return near;
}
/** A rule's line as written, after any quote marks and indent: three or more of one of -, * or _. */
const RULE_LINE = /^(?:[ \t]*>)*[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** The starts of the lines holding either end of a selection's ranges. */
const heldLines = (state: EditorState) =>
  new Set(
    state.selection.ranges.flatMap((r) => [
      state.doc.lineAt(r.head).from,
      state.doc.lineAt(r.anchor).from,
    ]),
  );
/**
 * The rules the cursor came to by moving, not by typing them: their lines' starts. Such a rule keeps
 * its own room while the cursor is on it, its dashes shown on the rule's thin line, so nothing moves
 * as the cursor passes through (15 November 2026). A rule being typed is not here: it keeps a
 * paragraph's room, as the dashes had before the third (`ruleJustTyped`), and moving along its own
 * line keeps it so. Forgotten once neither end of a selection is on its line. A rule the cursor
 * starts on, as a note whose first line is a rule opens, counts as arrived at: nothing typed it
 * (18 November 2026: "moving cursor from the divider line to the next line caused lines jumps").
 */
export const ruleArrived = StateField.define<readonly number[]>({
  create: (state) =>
    [...heldLines(state)]
      .filter((at) => RULE_LINE.test(state.doc.lineAt(at).text))
      .sort((a, b) => a - b),
  update(held, tr) {
    const doc = tr.newDoc;
    const on = heldLines(tr.state);
    let next = held
      .map((at) => tr.changes.mapPos(at, -1, MapMode.TrackDel))
      .filter((at): at is number => at !== null && at <= doc.length && on.has(at))
      .filter((at) => doc.lineAt(at).from === at);
    // Moved onto a rule already written, from another line, with no change to the note.
    if (!tr.docChanged && tr.selection) {
      const was = heldLines(tr.startState);
      for (const at of on)
        if (!next.includes(at) && !was.has(at) && RULE_LINE.test(doc.lineAt(at).text))
          next = [...next, at];
    }
    return next.length === held.length && next.every((x, i) => x === held[i]) ? held : next;
  },
});
/** A blank line between two blocks, drawn as the room Reading puts there. */
const roomLines = new Map<number, Decoration>();
const roomLine = (h: number) => {
  let d = roomLines.get(h);
  if (!d) {
    d = Decoration.line({
      class: "cm-lp-room",
      attributes: { style: `height: ${h}px; --room: ${h}px` },
    });
    roomLines.set(h, d);
  }
  return d;
};
const foldedTitle = Decoration.replace({ block: true });
/** A Setext heading's underline, drawn as nothing: Reading shows only the heading's words. */
const underline = Decoration.replace({ block: true });

/** The note's title, as Reading shows it above the text: a first heading that repeats it is folded. */
export const noteTitle = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
const hideMarks = Decoration.replace({});
const codeText = Decoration.mark({ class: "cm-lp-code-text" });
const headingMarks = Decoration.mark({ class: "cm-lp-hmarks" });
/** An item's later line's indent, as written: out of the flow, just before the words. */
const hangingIndent = Decoration.mark({ class: "cm-lp-hangmark cm-lp-lead" });
/** A rule, drawn whole in place of its line, as Reading draws it: the line and nothing around it. */
class Rule extends WidgetType {
  eq() {
    return true;
  }
  toDOM(view: EditorView) {
    const hr = document.createElement("hr");
    hr.className = "cm-lp-hr";
    // A click on it puts the cursor on its line, which then shows its source.
    hr.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(hr) } });
      view.focus();
    });
    return hr;
  }
  get estimatedHeight() {
    return 1;
  }
}
const rule = Decoration.replace({ widget: new Rule(), block: true });
/** A written rule's line while the cursor is on it: its dashes over the rule's place (styles.css). */
const heldRule = Decoration.line({ class: "cm-lp-hr-held" });
/** The same at the top of the words, where there is no room above it to be moved up into. */
const heldTopRule = Decoration.line({ class: "cm-lp-hr-held cm-lp-hr-top" });
const lineClass = (cls: string) => Decoration.line({ class: cls });
/** A heading's line, a heading to a screen reader too, at its level (docs/one-page-plan.md, 2.5). */
const headingLines = [1, 2, 3, 4, 5, 6].map((n) =>
  Decoration.line({
    class: `cm-lp-h cm-lp-h${n}`,
    attributes: { role: "heading", "aria-level": String(n) },
  }),
);
const headingLine = (n: number) => headingLines[Math.min(6, Math.max(1, n)) - 1] as Decoration;
/** A task's first line: its `- [ ] ` is drawn as its box even while written on. */
const TASK_LINE = /^\s*(?:[-*+]|\d+[.)]) \[[ xX]\]/;
/** A list item's first line: its marker stays drawn while written on (12 October 2026). */
const ITEM_LINE = /^(?:\s*>)*\s*(?:[-*+]|\d+[.)])(?:\s|$)/;

/**
 * Whether the note's properties are open to be edited: only when asked for, by the ⋯ menu's Edit
 * properties; they close again when the cursor leaves them. Otherwise they are hidden in
 * editing as in Reading, and the cursor never wanders into them (13 October 2026).
 */
export const openProperties = StateEffect.define<boolean>();
export const propertiesOpen = StateField.define<boolean>({
  create: () => false,
  update(open, tr) {
    for (const e of tr.effects) if (e.is(openProperties)) return e.value;
    if (!open || !(tr.selection || tr.docChanged)) return open;
    const end = propertiesEnd(tr.state);
    return end > 0 && tr.state.selection.ranges.some((r) => r.from <= end);
  },
});

/** Whether the properties are open for editing now. */
export const propertiesShown = (state: EditorState) => state.field(propertiesOpen, false) === true;

/**
 * Whether the cursor is kept off a first line that repeats the note's title (card T of
 * docs/links-drawn-plan.md, part 2, behind the `links-drawn` piece): the page shows the title above
 * the text, the line is folded, and the title is renamed in the Title field.
 */
export const keepOffTitle = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

const TITLE_LINE = /^\uFEFF?#\s+(.*?)(?:\s+#+)?\s*$/;

/**
 * The first line, when it repeats the note's title and words follow it: folded out of sight and never
 * stood on (card T). Null when the piece is off, or when the note holds only its title heading: there
 * the cursor may stand on it, shown as written, since a line below cannot be made without changing
 * the file.
 */
export function titleLine(state: EditorState): { from: number; to: number } | null {
  if (!state.facet(keepOffTitle)) return null;
  const title = state.facet(noteTitle);
  if (!title) return null;
  const { doc } = state;
  let line: { from: number; to: number; text: string } | null = null;
  for (let pos = propertiesEnd(state); pos <= doc.length; ) {
    const ln = doc.lineAt(pos);
    if (ln.text.trim()) {
      line = ln;
      break;
    }
    if (ln.to >= doc.length) return null;
    pos = ln.to + 1;
  }
  if (!line) return null;
  const words = TITLE_LINE.exec(line.text)?.[1];
  if (words === undefined || plainHeading(words) !== title) return null;
  for (let pos = line.to + 1; pos <= doc.length; ) {
    const ln = doc.lineAt(pos);
    if (ln.text.trim()) return { from: line.from, to: line.to };
    if (ln.to >= doc.length) break;
    pos = ln.to + 1;
  }
  return null;
}

/** Show the source asked for on the first block: the cursor goes to the title line, shown as written. */
export const TITLE_SOURCE = "select.titlesource";

/**
 * The title line kept off, when a block starting here is the first after it: Show the source in its
 * block menu shows the heading line as written too (card T), for anyone who wants the Markdown.
 */
export function titleBefore(state: EditorState, from: number): { from: number; to: number } | null {
  const t = titleLine(state);
  if (!t) return null;
  for (let pos = t.to + 1; pos <= state.doc.length; ) {
    const ln = state.doc.lineAt(pos);
    if (ln.text.trim()) return ln.from === state.doc.lineAt(from).from ? t : null;
    if (ln.to >= state.doc.length) break;
    pos = ln.to + 1;
  }
  return null;
}

/** Whether a span touches the title line or its line break: one rule for the guards and for find. */
export const inTitleLine = (t: { from: number; to: number }, from: number, to: number) =>
  from < t.to + 1 && (to > t.from || (from === to && from >= t.from));

/** Whether a cursor, or the moving end of a selection, is on the title line (select all is not). */
function onTitle(state: EditorState, t: { from: number; to: number }): boolean {
  return state.selection.ranges.some((r) => r.head >= t.from && r.head <= t.to);
}

/** The writer's own typing, deleting, pasting or dropping. */
const writersOwn = (tr: Transaction) =>
  tr.docChanged && (tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"));

/**
 * Whether the writer stands on the title line (card T): put there by their own typing (having just
 * written it) or by Show the source, and still on it. Only then do the guards leave it alone and is
 * it shown as written; it folds once the cursor leaves it. A cursor that merely starts there (a new
 * editor's, a place kept from before) does not count, so it is kept off at the first move.
 */
export const titleHeld = StateField.define<boolean>({
  create: () => false,
  update(held, tr) {
    if (!tr.state.facet(keepOffTitle)) return false;
    if (tr.isUserEvent(TITLE_SOURCE)) return true;
    if (!tr.selection && !tr.docChanged) return held;
    const t = titleLine(tr.state);
    if (!t || !onTitle(tr.state, t)) return false;
    return held || writersOwn(tr);
  },
});

/** Where the properties at the top end, or 0. */
export function propertiesEnd(state: EditorState): number {
  // Where the parser reads them. An empty block holds nothing to fold: it shows as written.
  // Read with one place for each line break, as the editor counts them, whatever the file writes: a
  // Windows file's two would put the end a place further on for every line (Gemini's review,
  // 14 December 2026).
  const at = propertiesAt(state.doc.sliceString(0, 20000, "\n"));
  return at.kind === "block" && at.from !== at.to ? at.end : 0;
}

/**
 * The end of the last property's line, where Edit properties puts the cursor: the line above the
 * closing ---, which is the last line the properties' end reaches (it takes its line break with it).
 * By the note's lines, so a Windows file's two-character breaks count as the editor counts them.
 */
export function lastPropertyEnd(state: EditorState, end = propertiesEnd(state)): number {
  const { doc } = state;
  const reached = doc.lineAt(end);
  const close = reached.from === end && end > 0 ? reached.number - 1 : reached.number;
  return doc.line(Math.max(1, close - 1)).to;
}

/** The whole note's rhythm: gaps between blocks, blank lines drawn as nothing, block line classes. */
/** A run of blank lines open under the cursor: where it is, and the gap it closes to. */
interface OpenRun {
  from: number;
  to: number;
  gap: number;
}

function drawRhythm(state: EditorState, tree: Tree): { set: DecorationSet; open: OpenRun[] } {
  const m = state.facet(margins);
  const skip = propertiesEnd(state);
  const boxes = boxesOf(state, tree, skip);
  const leaves = leavesOf(boxes);
  // The note's start (the plan's step 8): a first heading that repeats the title is folded away,
  // as Reading hides it, until the cursor moves into it; the block after it is then the first.
  const out: Range<Decoration>[] = [];
  const active = activeLines(state);
  // A heading underlined on the line after its words (Setext), as Reading draws it: the words as a
  // heading, the underline out of sight; while the cursor is on the underline, it stays as written,
  // a paragraph and its line, so typing "-" under a paragraph to start a list never shows a heading.
  for (const leaf of leaves)
    if (leaf.setext && active.has(state.doc.lineAt(leaf.to).number)) leaf.kind = "p";
  const title = state.facet(noteTitle);
  const head = leaves[0];
  if (title && head?.kind === "h1" && !head.parent) {
    const line = state.doc.lineAt(head.from);
    const words = /^\uFEFF?#\s+(.*?)(?:\s+#+)?\s*$/.exec(line.text)?.[1];
    // With the title line kept off (card T), folded unless the writer stands on it: a selection
    // reaching it (select all) never unfolds it.
    const shown = titleLine(state) ? state.field(titleHeld, false) : active.has(line.number);
    if (words !== undefined && plainHeading(words) === title && !shown) {
      out.push(foldedTitle.range(line.from, line.to));
      leaves.shift();
    }
  }
  // Raw HTML drawn whole (drawn.ts): the room of what it holds at its edges; reaching as far as
  // its tags enclose; or, where the page shows nothing of it (a script, a comment), no block at
  // all, its lines and the blank lines after it drawn as nothing.
  const hidden = new Set<number>();
  const shapes = htmlShapes(state);
  if (shapes.length) {
    const byLine = new Map(shapes.map((x) => [state.doc.lineAt(x.from).number, x]));
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i] as Box;
      if (leaf.kind !== "html") continue;
      const shape = byLine.get(state.doc.lineAt(leaf.from).number);
      if (!shape) continue;
      const end = Math.max(leaf.to, shape.to);
      if (shape.empty) {
        let n = state.doc.lineAt(leaf.from).number;
        const last = state.doc.lineAt(end).number;
        for (; n <= last; n++) hidden.add(n);
        while (n <= state.doc.lines && !state.doc.line(n).text.trim()) hidden.add(n++);
        leaves.splice(i--, 1);
        continue;
      }
      leaf.above = shape.above as Kind;
      leaf.below = shape.below as Kind;
      leaf.to = end;
      while (i + 1 < leaves.length && (leaves[i + 1] as Box).from < end) leaves.splice(i + 1, 1);
    }
  }
  // The lines holding a cursor (or a selection's end), while writing.
  const cursorLines = new Set<number>();
  if (state.field(writing, false))
    for (const r of state.selection.ranges) {
      cursorLines.add(state.doc.lineAt(r.head).number);
      cursorLines.add(state.doc.lineAt(r.anchor).number);
    }
  // The empty line being written on is drawn where a paragraph typed there will sit, so the first
  // key never moves it (24 October 2026: after "---" and Enter, the line jumped down at the
  // first letter). It is a paragraph to come, not a blank line, when what is typed will start a
  // block of its own: straight after a rule, a heading or a code block, which no words
  // continue, or after the last block with blank lines between. Not when the next line has words,
  // which a typed line would join.
  // In a quote, the same holds for a line of only its marks: the paragraph to come is the quote's.
  const words = (text: string) => text.replace(/^(\s*>)+/, "").trim();
  // A dash or a number alone, being typed with the list-writing piece: drawn where the line was,
  // the paragraph to come, until it becomes an item with its space (14 November 2026: "the
  // line keep jumping each time a new - added").
  const lone = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])$/;
  const loneOk = state.facet(listWriting);
  // A rule being typed on is drawn with a paragraph's room, as the dashes were before the third,
  // so the line does not move as it becomes a rule; it takes a rule's room when the cursor leaves.
  const justTyped = state.field(ruleJustTyped, false) ?? null;
  // A rule already written, with the cursor on it: its dashes show on the rule's own line, a line
  // as thin as the rule, so nothing above or below moves as the cursor passes (15 November
  // 2026: "when cursor move through "---" (divider), the line jumps").
  const heldRules = new Set<number>();
  const arrived = state.field(ruleArrived, false) ?? [];
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i] as Box;
    if (leaf.kind !== "hr") continue;
    const n = state.doc.lineAt(leaf.from).number;
    if (!cursorLines.has(n)) continue;
    if (arrived.includes(state.doc.lineAt(leaf.from).from) && justTyped !== leaf.from) {
      heldRules.add(n);
      continue;
    }
    leaf.above = "p";
    leaf.below = "p";
    // Just typed under words: its blank line has no height and it sits straight under them.
    // (Its blank line above was put in by the keys as the third dash went in, keys.ts.)
    const underWords = justTyped === leaf.from && n > 2 && !state.doc.line(n - 1).text.trim();
    if (underWords) {
      hidden.add(n - 1);
      leaf.tight = true;
    }
    // Typed straight under a list's last item, whose line the dashes continued before the third:
    // where the dashes were, with no room. Under a heading, a fence or HTML the dashes were a
    // paragraph to come, with its room, and keep it.
    const prev = leaves[i - 1];
    if (
      prev?.kind === "p" &&
      ancestors(prev).some((x) => x.kind === "item") &&
      state.doc.lineAt(prev.to).number === n - 1
    )
      leaf.tight = true;
    // Typed straight above a paragraph's words, which ran on from the dashes before the third:
    // those words stay right under it, with no room between, until the cursor leaves (15
    // November 2026: "tying three "-", the line still jumps"). Not when the dashes were typed
    // straight under words too: then they underlined those (a Setext line, drawn as words) and the
    // words below kept a paragraph's room from them, which they keep.
    const next = leaves[i + 1];
    if (
      !underWords &&
      next?.kind === "p" &&
      !next.parent &&
      state.doc.lineAt(next.from).number === n + 1
    )
      next.tight = true;
  }
  // The empty line made while writing here that is being written on (linesMade's head), drawn where
  // words typed there will sit, so the first key never moves it. The other made lines are blank
  // lines, each adding a blank line's room to its gap (below).
  const made = state.field(linesMade, false) ?? noneMade;
  const madeLines = new Set(made.lines);
  const headAt = made.head;
  // An item's marks with their space ("- ", "1. ") straight under a paragraph, on the line being
  // written: Markdown reads an empty item there as the paragraph's last line, but the first word
  // makes it a list, so it is drawn as an item to come, where that list's item will sit (try,
  // 25 November 2026: the first letter moved the bullet down to the list's room). Only on a line the
  // writer made or just changed (Enter, typing, Backspace, undo), so a "- " the cursor merely
  // passes through never moves. A dash or number with no space yet stays the paragraph's line, as
  // it may still be words ("--", "1.5").
  const main = state.selection.main;
  const cur = state.doc.lineAt(main.head);
  if (
    main.empty &&
    state.selection.ranges.length === 1 &&
    (headAt === cur.from || state.field(blankMade, false) === cur.from) &&
    itemToCome(cur.text) &&
    cur.from >= skip &&
    !hidden.has(cur.number)
  ) {
    const at = leaves.findIndex(
      (l) => l.kind === "p" && !l.parent && l.from < cur.from && l.to >= cur.from && l.to <= cur.to,
    );
    const host = leaves[at];
    if (host) {
      host.to = cur.from - 1;
      const list: Box = { kind: "list", from: cur.from, to: cur.to, parent: null, children: [] };
      const item: Box = { kind: "item", from: cur.from, to: cur.to, parent: list, children: [] };
      const coming: Box = { kind: "p", from: cur.from, to: cur.to, parent: item, children: [] };
      list.children.push(item);
      item.children.push(coming);
      leaves.splice(at + 1, 0, coming);
    }
  }
  if (headAt !== null && headAt <= state.doc.length) {
    const ln = state.doc.lineAt(headAt);
    const before = leaves.filter((l) => l.to < ln.from);
    const prev = before[before.length - 1];
    const quoted = /^\s*>/.test(ln.text);
    const parent =
      quoted && prev
        ? (ancestors(prev).find((a) => a.kind === "quote" && a.to >= ln.from) ?? null)
        : null;
    if (
      ln.from !== headAt ||
      !quietLine(ln.text) ||
      ln.from < skip ||
      hidden.has(ln.number) ||
      !prev ||
      leaves.some((l) => l.from <= ln.to && l.to >= ln.from) ||
      (quoted && !parent)
    ) {
      // Nothing drawn here: a block holds it, or it is above the first.
    } else if (state.doc.lineAt(prev.to).number === ln.number - 1 && !closedKind(prev.kind)) {
      // Straight under a block that words typed here would continue: under a paragraph's last
      // line, with the cursor on it, the paragraph's next line, where a letter typed there sits;
      // anywhere else (a table's foot, a list's or a quote's line) the usual drawing, since what
      // is typed there joins that block.
      if (prev.kind === "p" && !prev.parent && cursorLines.has(ln.number)) prev.to = ln.to;
    } else if (prev.kind === "table" || ancestors(prev).some((a) => a.kind === "item")) {
      // After a list's item or a table, with blank lines between: the usual drawing, a blank line's
      // room (between two tasks, the cursor there stays a whole one, 15 November 2026).
    } else {
      const coming: Box = { kind: "p", from: ln.from, to: ln.to, parent, children: [] };
      leaves.splice(before.length, 0, coming);
      if (parent) {
        const i = parent.children.findIndex((c) => c.from > ln.from);
        parent.children.splice(i < 0 ? parent.children.length : i, 0, coming);
      }
    }
  }
  for (const n of cursorLines) {
    const ln = state.doc.line(n);
    if ((words(ln.text) && !(loneOk && lone.test(ln.text))) || ln.from < skip || hidden.has(n))
      continue;
    if (leaves.some((l) => l.from <= ln.to && l.to >= ln.from)) continue;
    if (n < state.doc.lines && words(state.doc.line(n + 1).text)) continue;
    const before = leaves.filter((l) => l.to < ln.from);
    const prev = before[before.length - 1];
    if (!prev) continue;
    const quoted = /^\s*>/.test(ln.text);
    const parent = quoted
      ? (ancestors(prev).find((a) => a.kind === "quote" && a.to >= ln.from) ?? null)
      : null;
    if (quoted && !parent) continue;
    const next = leaves[before.length];
    const last = !next || (parent !== null && !ancestors(next).includes(parent));
    const closed = ["hr", "code"].includes(prev.kind) || /^h\d$/.test(prev.kind);
    // A dash or number alone after a blank line is a paragraph to come even mid-note: the second
    // dash makes it one ("--" is a paragraph), so it takes that room at the first, as a letter's
    // line does (15 November 2026, through Desk: "the line jumps a bit when sencond "-" types
    // in").
    // Not indented inside a list (two spaces or a tab, after any quote marks), where it would be a
    // nested item (with the item's room) until the space. At a list's own edge, after a blank line, a dash alone is a line on its way too: "--"
    // leaves the list, and only the space makes it the list's next item (25 November 2026: a
    // task, a blank line, then "---" moved at the second dash).
    const loneHere =
      loneOk &&
      lone.test(ln.text) &&
      state.field(loneTyped, false) === ln.from &&
      !(
        ancestors(prev).some((a) => a.kind === "item") &&
        /^(?:[ \t]*>[ \t]?)*(?:[ \t]{2,}|\t)/.test(ln.text)
      );
    // Straight after a closed block, mid-note: only a line the writer just made (blankMade); one
    // the cursor moved onto keeps its room, so what follows never moves as it passes.
    const made = state.field(blankMade, false);
    const madeHere = made === undefined || made === ln.from;
    if (
      state.doc.lineAt(prev.to).number === n - 1
        ? !closed || (!last && !madeHere)
        : !last && !loneHere
    )
      continue;
    const coming: Box = { kind: "p", from: ln.from, to: ln.to, parent, children: [] };
    leaves.splice(before.length, 0, coming);
    // Inside its quote, after the block before it, so the quote's edges fall where they will.
    if (parent) {
      const at = parent.children.findIndex((c) => c.from > ln.from);
      parent.children.splice(at < 0 ? parent.children.length : at, 0, coming);
    }
  }
  const open: OpenRun[] = [];
  const covered = new Set<number>();
  for (const leaf of leaves) {
    const first = state.doc.lineAt(leaf.from).number;
    const last = state.doc.lineAt(leaf.to).number;
    for (let n = first; n <= last; n++) covered.add(n);
  }
  for (const n of hidden) {
    covered.add(n);
    if (!state.doc.line(n).text.trim()) out.push(blank.range(state.doc.line(n).from));
  }
  // Lines of no block: blank lines, and a quote's empty `>` lines. Between two blocks they are
  // replaced by one gap of the room Reading puts there, so the editor knows their height before it
  // draws them; before the first block and after the last, they draw nothing.
  const nothing = (n: number) => {
    if (covered.has(n)) return false;
    const ln = state.doc.line(n);
    return ln.from >= skip && !ln.text.replace(/^(\s*>)+/, "").trim();
  };
  leaves.forEach((leaf, i) => {
    const first = state.doc.lineAt(leaf.from);
    const prev = leaves[i - 1];
    if (prev) {
      // In the 64ths of a pixel layout works in, so the height the editor expects is the height it measures.
      const h = leaf.tight ? 0 : Math.round(gapBetween(prev, leaf, m) * 64) / 64;
      const quote = ancestors(leaf).some((x) => x.kind === "quote" && ancestors(prev).includes(x));
      // A list's guides run on through the room between two blocks of the item that owns them.
      const guides = state.facet(listWriting) ? guidesBetween(prev, leaf) : "";
      const widget = new Gap(h, quote, guides);
      const after = state.doc.lineAt(prev.to).number + 1;
      // The lines between: all of no block (a container's own marks are not a block's).
      let from = -1;
      let to = -1;
      for (let n = after; n < first.number; n++)
        if (nothing(n)) {
          const ln = state.doc.line(n);
          if (from < 0) from = ln.from;
          to = ln.to;
        }
      // Every blank line between two blocks is drawn, always, as a line the height of the room
      // Reading puts between them: one blank line looks as Reading does, more show as more room,
      // and the cursor can stand on each one. Nothing opens, closes or moves as it comes (11 October 2026, replacing runs that opened under the cursor).
      // Each blank line is the room between two paragraphs. The room the block above wants
      // beyond that comes first, the same whatever follows; what the block below wants beyond
      // that comes last, just before it. One blank line totals Reading's room, and a line typed
      // on never moves, since nothing above it depends on what is typed.
      if (from >= 0) {
        const px = (x: number) => Math.round(x * 64) / 64;
        // At most a paragraph's room, and never less than 12px, even where Reading puts less or
        // none (between a list's items): a blank line is always seen, and the cursor on it (12 October 2026).
        const line = Math.max(Math.min(h, px(Math.max(m.below.p, m.above.p))), 12);
        const asParagraph: Box = { ...leaf, kind: "p", children: [] };
        const head = Math.max(0, Math.min(h - line, px(gapBetween(prev, asParagraph, m)) - line));
        // Each line made while writing here adds a blank line's room to what the gap has without
        // it (linesMade): every Enter shows, while a note opened is drawn as it always was.
        let n = 0;
        let k = 0;
        for (let x = state.doc.lineAt(from).number; x <= state.doc.lineAt(to).number; x++) {
          n++;
          if (madeLines.has(state.doc.line(x).from)) k++;
        }
        const rest = Math.max(0, h - line - head);
        const without = n - k > 0 ? head + (n - k) * line + rest : h;
        const tail = rest + Math.max(0, without + k * line - (head + n * line + rest));
        if (head > 0)
          out.push(
            Decoration.widget({ widget: new Gap(head, quote, guides), block: true, side: 1 }).range(
              state.doc.lineAt(prev.to).to,
            ),
          );
        for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++)
          out.push(roomLine(line).range(state.doc.line(n).from));
        if (tail > 0)
          out.push(
            Decoration.widget({
              widget: new Gap(tail, quote, guides),
              block: true,
              side: -1,
            }).range(first.from),
          );
      } else if (h > 0)
        out.push(Decoration.widget({ widget, block: true, side: -1 }).range(first.from));
    } else if (leaf.kind === "hr" && !leaf.parent && leaf.above !== "p") {
      // A rule that opens the note sits where one after a paragraph does: the room it wants beyond
      // a paragraph's above it (a blank line's, after words). Flush against the top, the dashes'
      // line (a paragraph's room while typed) became a rule 16 px higher on Enter (2 December
      // 2026: "if '---' is the first text of a note, the line jumps after Enter"). While typed it
      // keeps a paragraph's room.
      const room =
        Math.round(Math.max(0, marginsOf(leaf, m).above - Math.max(m.below.p, m.above.p)) * 64) /
        64;
      if (room > 0)
        out.push(
          Decoration.widget({ widget: new Gap(room, false), block: true, side: -1 }).range(
            first.from,
          ),
        );
    }
    // A list item's lines hang in its list's indent, 24 px a level, as Reading's do; its bullet,
    // number or box sits in the indent (drawn by the view's marks). An item's first line keeps
    // its marker and its place while written on, so the words never jump left and right as the
    // cursor passes (12 October 2026). So do its other lines (22 October 2026: "a. Maths"
    // under a bullet jumped left): their indent, as written, hangs out of the line's flow before
    // the words, which start where the item's words do, the cursor on them or not.
    const depth = ancestors(leaf).filter((a) => a.kind === "list").length;
    if (depth) {
      const last = state.doc.lineAt(leaf.to).number;
      for (let n = first.number; n <= last; n++) {
        const ln = state.doc.line(n);
        // Dashes being typed on a line that continues an item (on the way to a rule): left where
        // they were typed, at the line's start, as a lone dash is (14 November 2026).
        if (leaf.kind === "p" && n !== first.number && active.has(n) && /^-+[ \t]*$/.test(ln.text))
          continue;
        // A code box in an item starts at the item's text edge, its marker hanging before it, as
        // Reading's does: its ground is drawn from the item's indent (styles.css, --li-indent),
        // while the line keeps the whole width, so the list's guides still run down its indent
        // (30 November 2026: a list item's first block). The item, not a quote in it, holds the
        // block: a class of its own, so a quote's picture in an item keeps its centred place, as in
        // the render; and code lines a class of theirs, so code in a callout in an item keeps its box.
        const own = ancestors(leaf).find((x) => x.kind === "item" || x.kind === "quote");
        const cls = [
          "cm-lp-li",
          leaf.kind === "code" ? "cm-lp-li-code" : "",
          own?.kind === "item" ? "cm-lp-li-own" : "",
          // A task whose words are one picture alone: its box at the picture's top.
          TASK_LINE.test(ln.text) && PICTURE_ALONE.test(ln.text.replace(TASK_LINE, ""))
            ? "cm-lp-task-picture"
            : "",
        ]
          .filter(Boolean)
          .join(" ");
        out.push(
          Decoration.line({
            class: cls,
            attributes: {
              style:
                leaf.kind === "code"
                  ? `--li-indent: ${24 * depth}px`
                  : `padding-left: ${24 * depth}px`,
            },
          }).range(ln.from),
        );
        const lead = /^[ \t]+/.exec(ln.text);
        if (lead && leaf.kind === "p" && !TASK_LINE.test(ln.text) && !ITEM_LINE.test(ln.text))
          out.push(hangingIndent.range(ln.from, ln.from + lead[0].length));
      }
    }
    // A footnote's definition, where it is written, set as Reading's footnotes: smaller, quieter,
    // with its number in the indent.
    if (leaf.kind === "footnote") {
      const last = state.doc.lineAt(leaf.to).number;
      for (let n = first.number; n <= last; n++)
        out.push(
          Decoration.line({
            class: active.has(n) ? "cm-lp-footnote" : "cm-lp-footnote cm-lp-li",
            attributes: active.has(n) ? {} : { style: "padding-left: 24px" },
          }).range(state.doc.line(n).from),
        );
    }
    // A picture alone in its paragraph may be wider than the text, as in Reading.
    if (leaf.kind === "p" && PICTURE_ALONE.test(state.sliceDoc(leaf.from, leaf.to)))
      out.push(lineClass("cm-lp-wide").range(first.from));
    // Every line of a heading or code block, for the whole note.
    const heading = /^h(\d)$/.exec(leaf.kind);
    if (heading && leaf.setext) {
      const under = state.doc.lineAt(leaf.to);
      for (let n = first.number; n < under.number; n++)
        out.push(headingLine(Number(heading[1])).range(state.doc.line(n).from));
      out.push(underline.range(under.from, under.to));
    } else if (heading) {
      out.push(headingLine(Number(heading[1])).range(first.from));
      // Its # marks and the space after them, hidden off the lines being edited: here, for the
      // whole note, so no heading line far from the window shows its marks.
      // A byte order mark before the first line's marks goes out of sight with them (bom.ts).
      const marks = /^\uFEFF?#{1,6}(?: |$)/.exec(first.text);
      if (marks && !active.has(first.number))
        out.push(hideMarks.range(first.from, first.from + marks[0].length));
      // On the line being edited they show, in the margin before the words, so the words do not
      // move as the cursor comes: a double click lands on the word it was aimed at.
      else if (marks?.[0].trim())
        out.push(headingMarks.range(first.from, first.from + marks[0].length));
    }
    // A rule is its line alone, as Reading's is: no line of text around it.
    if (leaf.kind === "hr" && !active.has(first.number)) out.push(rule.range(first.from, first.to));
    else if (leaf.kind === "hr" && heldRules.has(first.number))
      out.push((i === 0 ? heldTopRule : heldRule).range(first.from));
  });
  // An item with no words yet ("- " just typed) is no leaf, but sits where its siblings do: its
  // marker hangs in the same indent, so it never stands apart from them (14 October 2026).
  /** A line holding only a list marker, with no space after it yet. */
  const bare = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])$/;
  const hang = (list: Box[]) => {
    for (const b of list) {
      if (
        b.kind === "item" &&
        !b.children.some((c) => !["list", "item", "quote"].includes(c.kind)) &&
        // With the list-writing piece, a dash or number alone with no space yet stays where it
        // was typed, at the line's start: the line becomes an item with the space (section 3.1;
        // the try, 11 November 2026: a lone "-" was drawn indented already).
        !(bare.test(state.doc.lineAt(b.from).text) && state.facet(listWriting))
      ) {
        const depth = ancestors(b).filter((a) => a.kind === "list").length;
        out.push(
          Decoration.line({
            class: "cm-lp-li",
            attributes: { style: `padding-left: ${24 * depth}px` },
          }).range(state.doc.lineAt(b.from).from),
        );
      }
      hang(b.children);
    }
  };
  hang(boxes);
  // Every code block's lines, wherever it is (in a callout too), for the whole note.
  const stay = state.facet(blocksStay);
  tree.iterate({
    enter: (node) => {
      if (node.to <= skip) return false;
      if (node.name !== "FencedCode" && node.name !== "CodeBlock") return undefined;
      const a = state.doc.lineAt(node.from).number;
      const b = state.doc.lineAt(node.to).number;
      // What stands before the code on each line, which a wrapped part does not hang from: the
      // quotes' marks, and the fence's indent or an indented block's own (as the render reads it).
      let quotes = 0;
      for (let p = node.node.parent; p; p = p.parent) if (p.name === "Blockquote") quotes++;
      const unquote = (t: string) => {
        for (let q = 0; q < quotes; q++) t = t.replace(/^[ \t]*>[ \t]?/, "");
        return t;
      };
      const opening = unquote(state.doc.line(a).text);
      // The band for a code box's language and Copy; a diagram's source is no code box (render.ts).
      const band = stay && !/^\s*(?:`{3,}|~{3,})[ \t]*(?:mermaid|math)(?:[\s{]|$)/.test(opening);
      const shared =
        node.name === "FencedCode"
          ? Math.max(0, opening.search(/`{3}|~{3}/))
          : (/^[ \t]*/.exec(opening)?.[0].length ?? 0);
      const codeOf = (t: string) => {
        const inner = unquote(t);
        const ws = /^[ \t]*/.exec(inner)?.[0] ?? "";
        // Fenced: the white space up to the fence's column, counted in columns (heldBy).
        if (node.name === "FencedCode") return inner.slice(heldBy(inner));
        // Indented code: its mark, after the indent its first line shares with what holds it.
        const own = inner.slice(Math.min(ws.length, Math.max(0, shared - 4)));
        return own.replace(/^(?: {4}|\t)/, "");
      };
      // In a list item, what holds the code (the item's indent) is out of the line's flow, as an
      // item's other lines' indent is, and an opening fence may follow its item's marker
      // ("- ```js"), which stays drawn beside the box while the fence's words are out of sight.
      const inItem = (() => {
        for (let p = node.node.parent; p; p = p.parent) if (p.name === "ListItem") return true;
        return false;
      })();
      // The opening fence's own mark, as the parser read it: after its item's marker on the same
      // line, everything before it stays (the marker is drawn), only the fence goes at rest.
      const openMark =
        node.name === "FencedCode" && node.node.firstChild?.name === "CodeMark"
          ? node.node.firstChild.from
          : -1;
      const firstLine = state.doc.line(a);
      const marked =
        inItem && openMark > firstLine.from && /\S/.test(state.sliceDoc(firstLine.from, openMark))
          ? openMark - firstLine.from
          : 0;
      // The column the code's own text starts at: a fence's column, or, for indented code in an
      // item, the item's words' column and the four the code's mark takes. A line's white space up
      // to it is what holds the code, counted in columns (a tab to the next stop of four); the
      // rest is the code's own. A tab across that column stays whole, in the code.
      const columns = (t: string) => {
        let col = 0;
        for (const c of t) col = c === "\t" ? col + 4 - (col % 4) : col + 1;
        return col;
      };
      let fenceCol = node.name === "FencedCode" ? columns(opening.slice(0, shared)) : 0;
      if (node.name === "CodeBlock" && inItem) {
        let item = node.node.parent;
        while (item && item.name !== "ListItem") item = item.parent;
        const mark = item?.getChild("ListMark");
        if (mark) {
          const line = state.doc.lineAt(mark.from);
          const after = /^[ \t]*/.exec(state.sliceDoc(mark.to, line.to))?.[0] ?? "";
          const markCol = columns(unquote(state.sliceDoc(line.from, mark.to)));
          const gap = columns(unquote(state.sliceDoc(line.from, mark.to)) + after) - markCol;
          fenceCol = markCol + (gap >= 1 && gap <= 4 ? gap : 1) + 4;
        }
      }
      const heldBy = (text: string) => {
        let col = 0;
        let i = 0;
        for (; i < text.length && (text[i] === " " || text[i] === "\t"); i++) {
          const next = text[i] === "\t" ? col + 4 - (col % 4) : col + 1;
          if (next > fenceCol) break;
          col = next;
        }
        return i;
      };
      const lastMark = node.name === "FencedCode" ? node.node.lastChild : null;
      const closeLine =
        lastMark?.name === "CodeMark" && lastMark.from > openMark
          ? state.doc.lineAt(lastMark.from).number
          : -1;
      for (let n = a; n <= b; n++) {
        const ln = state.doc.line(n);
        // A fence as the parser read it: indented code's backticks are words, never a fence.
        const fence = node.name === "FencedCode" && (n === a || n === closeLine);
        // A fence, off the line being edited, is the code box's edge: its padding, no words.
        const edge =
          fence && !active.has(n)
            ? ` cm-lp-fence-shut cm-lp-fence-${n === a ? (band ? "open cm-lp-fence-band" : "open") : "close"}`
            : "";
        // Indented code has no fences: its first and last lines carry the box's padding, and its
        // indent, the mark that makes it code, is out of sight unless the cursor is in it, so its
        // words do not move as you click into them.
        // At the top level only: in a list or a quote the indent is shared with what holds it.
        const indented = node.name === "CodeBlock" && node.node.parent?.name === "Document";
        const pad = indented
          ? `${n === a ? (stay ? " cm-lp-code-top cm-lp-code-band" : " cm-lp-code-top") : ""}${n === b ? " cm-lp-code-end" : ""}`
          : "";
        // With the piece on, a long line's wrapped part hangs past where its words start.
        const hang = !fence && stay ? ` cm-lp-hang-${hangOf(codeOf(ln.text))}` : "";
        out.push(
          lineClass(
            fence ? `cm-lp-codeblock cm-lp-fence${edge}` : `cm-lp-codeblock${pad}${hang}`,
          ).range(ln.from),
        );
        const mark = indented ? /^(?: {4}|\t)/.exec(ln.text) : null;
        const indent =
          mark &&
          !(
            state.field(writing, false) &&
            state.selection.ranges.some((r) => r.from < ln.from + mark[0].length && r.to > ln.from)
          )
            ? mark
            : null;
        if (indent) out.push(hideMarks.range(ln.from, ln.from + indent[0].length));
        // The item's indent before a line of its code (and indented code's own mark, as at the top
        // level; a fence being written too): out of the flow, as an item's other lines' indent is,
        // so the code starts at the box's own padding.
        if (inItem && fenceCol > 0 && !quotes && !edge && !(n === a && marked > 0)) {
          const held = heldBy(ln.text);
          if (held) out.push(hangingIndent.range(ln.from, ln.from + held));
        }
        // A shut fence's words are out of sight, so nothing of them is on the page (its item's
        // marker before it stays).
        const hidden = n === a ? marked : 0;
        if (edge && ln.length > hidden) out.push(hideMarks.range(ln.from + hidden, ln.to));
        // Its words in a span of their own: the editor learns a line's usual height from the first
        // short line of plain text it draws, and a code line, smaller, would teach it wrong.
        else if (ln.length > (indent?.[0].length ?? 0))
          out.push(codeText.range(ln.from + (indent?.[0].length ?? 0), ln.to));
      }
      return false;
    },
  });
  // Before the first block: nothing, as in Reading. After the last, blank lines stay, the room
  // to write on below the text; and a note with no block yet keeps its lines, to click into.
  // The line the cursor is on is drawn, to write on, and the lines Enter opened there; never the
  // others: drawing every blank line above the words left a gap of all of them (20 October 2026).
  if (leaves.length) {
    const startLine = skip ? state.doc.lineAt(Math.min(skip, state.doc.length)).number : 1;
    const firstLeaf = state.doc.lineAt((leaves[0] as Box).from).number;
    const opened = new Set(state.field(openedAbove, false));
    for (let n = startLine; n < firstLeaf; n++) {
      const from = state.doc.line(n).from;
      if (nothing(n) && !cursorLines.has(n) && !opened.has(from)) out.push(blank.range(from));
    }
  }
  return { set: Decoration.set(out, true), open };
}

/**
 * The note's own parse, of the whole note, kept up to date from the last one: the editor's parser
 * stops at the window and skips what is far from it, which would leave the rhythm guessing there.
 * Inside a keystroke it goes only a little past the window (a fence typed near the top of a long
 * note changes how everything after it reads, and parsing all of that took most of a frame); the
 * rest is parsed when the page is idle, and the drawing after the window waits for it.
 */
interface Parsed {
  tree: Tree;
  fragments: readonly TreeFragment[];
  /** The tree reaches the note's end; otherwise it stops early, and the rest waits for idle time. */
  whole: boolean;
}
const parser = (
  markdownLanguage.parser as unknown as {
    configure(e: unknown): typeof markdownLanguage.parser;
  }
).configure([bomHeading]);
/** How far past the window, in characters, the parse goes inside a keystroke at least. */
const PAST_WINDOW = 2000;
/** Past that, how long the parse may go on, in ms, before it stops for idle time to finish. */
const PAST_BUDGET = 0.3;
const now = () => (typeof performance === "undefined" ? Date.now() : performance.now());

function parse(
  state: EditorState,
  before?: Parsed,
  tr?: Transaction,
  need = Infinity,
  budget = PAST_BUDGET,
): Parsed {
  let fragments = before?.fragments ?? [];
  if (before && tr?.docChanged) {
    const changed: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      changed.push({ fromA, toA, fromB, toB });
    });
    fragments = TreeFragment.applyChanges(fragments, changed);
  }
  const p = parser.startParse(state.doc.toString(), fragments);
  const start = now();
  let stopped = false;
  let tree = p.advance();
  while (!tree) {
    if (!stopped && p.parsedPos >= need && now() - start >= budget) {
      // Far enough for what is on screen: what is parsed so far becomes the tree.
      p.stopAt(p.parsedPos);
      stopped = true;
    }
    tree = p.advance();
  }
  const whole = !stopped || tree.length >= state.doc.length;
  return { tree, fragments: TreeFragment.addTree(tree, fragments, !whole), whole };
}

/** Where a parse that stopped early can be drawn to: the start of the line it stopped in. */
const drawnTo = (state: EditorState, p: Parsed) =>
  p.whole ? state.doc.length + 1 : state.doc.lineAt(Math.min(p.tree.length, state.doc.length)).from;

/**
 * A drawing from a parse that stopped early, joined to the last one: the new drawing before where
 * the parse stopped, the last one (moved with the text) after it, until idle time finishes the parse.
 */
function joined(fresh: DecorationSet, last: DecorationSet, to: number): DecorationSet {
  const add: Range<Decoration>[] = [];
  for (const c = fresh.iter(); c.value && c.from < to; c.next())
    add.push(c.value.range(c.from, c.to));
  return last.update({
    filter: (from) => from >= to,
    filterFrom: 0,
    filterTo: to,
    add,
    sort: true,
  });
}

/** A parse of the whole note, finished in idle time, for the text it was made from. */
const parsedWhole = StateEffect.define<{ doc: Text; tree: Tree }>();

/** The blocks holding a place, innermost first, with the lines each covers. */
function blocksAt(tree: Tree, state: EditorState, pos: number): string {
  const out: string[] = [];
  for (let n: SyntaxNode | null = tree.resolveInner(pos, -1); n; n = n.parent) {
    if (!BLOCK.test(n.name)) continue;
    out.push(`${n.name} ${state.doc.lineAt(n.from).number}-${state.doc.lineAt(n.to).number}`);
  }
  return out.join("/");
}
const BLOCK =
  /^(Document|Paragraph|Task|(ATX|Setext)Heading\d|BulletList|OrderedList|ListItem|Blockquote|FencedCode|CodeBlock|Table|HorizontalRule|HTMLBlock|CommentBlock|LinkReference)$/;

/**
 * Whether a change left every block as it was: the same blocks hold each changed place, on the
 * same lines, and the note has as many lines. Then the rhythm's drawing only moves with the text.
 */
function sameBlocks(tr: Transaction, before: Tree, after: Tree): boolean {
  if (tr.startState.doc.lines !== tr.state.doc.lines) return false;
  let same = true;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (!same) return;
    // A change on one line only: one reaching over lines (a change made elsewhere taken in as
    // one span, from the first place it differs to the last) may hold whole blocks between its
    // ends, and moving the drawing would stretch a rule over all of them (19 November 2026:
    // filed paragraphs' ids taken in, and the paragraphs between them vanished).
    if (
      tr.startState.doc.lineAt(fromA).number !== tr.startState.doc.lineAt(toA).number ||
      tr.state.doc.lineAt(fromB).number !== tr.state.doc.lineAt(toB).number
    )
      same = false;
    if (blocksAt(before, tr.startState, fromA) !== blocksAt(after, tr.state, fromB)) same = false;
    if (blocksAt(before, tr.startState, toA) !== blocksAt(after, tr.state, toB)) same = false;
    // A line's first characters may turn its block into another (`# `, `- `, `> `, a fence).
    if (fromB - tr.state.doc.lineAt(fromB).from < 8) same = false;
  });
  return same;
}

/**
 * Up and Down go to a neighbouring blank line, however short it is drawn: the editor's own move
 * looks half a text line away and would pass over a run of short ones (11 October 2026).
 * Only from a line's first or last row on screen, so a wrapped paragraph still moves row by row.
 */
const toBlankLine = (forward: boolean, extend: boolean) => (view: EditorView) => {
  const { state } = view;
  if (state.selection.ranges.length > 1) return false;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  if (state.doc.lineAt(view.moveVertically(range, forward).head).number === line.number)
    return false;
  const n = forward ? line.number + 1 : line.number - 1;
  if (n < 1 || n > state.doc.lines) return false;
  const next = state.doc.line(n);
  // Not onto the blank lines between a title line kept off (card T) and the words: Up from the
  // words stops at their start instead.
  const t = titleLine(state);
  if (
    next.text.trim() !== "" ||
    next.from < bodyStart(state, t !== null && !state.field(titleHeld, false))
  )
    return false;
  view.dispatch({
    selection: extend
      ? EditorSelection.range(range.anchor, next.from)
      : EditorSelection.cursor(next.from),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
};

const blankLineKeys = Prec.high(
  keymap.of([
    { key: "ArrowDown", run: toBlankLine(true, false), shift: toBlankLine(true, true) },
    { key: "ArrowUp", run: toBlankLine(false, false), shift: toBlankLine(false, true) },
  ]),
);

/**
 * The start or end of a rule's own line, for the keys that go there. The line is as thin as the rule
 * and its dashes are drawn past it, so the editor's own move, which looks for the place halfway down
 * them, would find the line under it or above (found by the rule's own test, 14 December 2026).
 */
export function ruleLineSide(state: EditorState, head: number, forward: boolean): number | null {
  const line = state.doc.lineAt(head);
  if (!RULE_LINE.test(line.text)) return null;
  // Read as far as the line: a long note is read a part at a time.
  const tree = ensureSyntaxTree(state, line.to, 50) ?? syntaxTree(state);
  if (!blocksAt(tree, state, line.to).includes("HorizontalRule")) return null;
  if (forward) return line.to;
  // As on any line, the start of what is written first, then the line's own.
  const written = line.from + line.text.search(/\S/);
  return head === written ? line.from : written;
}

/** Each cursor on a rule's line to its side, the others where the editor takes them; null if none is. */
export function ruleLineMove(
  state: EditorState,
  forward: boolean,
  extend: boolean,
  others: (range: SelectionRange) => SelectionRange,
): TransactionSpec | null {
  let any = false;
  const ranges = state.selection.ranges.map((r) => {
    const side = ruleLineSide(state, r.head, forward);
    if (side !== null) any = true;
    const to = side === null ? others(r) : EditorSelection.cursor(side);
    return extend ? EditorSelection.range(r.anchor, to.head) : to;
  });
  if (!any) return null;
  return {
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: "select",
  };
}

/** `side` is the key's own: Home and End are the line's, Cmd-Left and Cmd-Right the screen's. */
const ruleLineKey = (side: "start" | "end" | "left" | "right", extend: boolean) => {
  return (view: EditorView): boolean => {
    const { state } = view;
    const ltr = view.textDirectionAt(state.selection.main.head) === Direction.LTR;
    const forward = side === "end" || side === (ltr ? "right" : "left");
    const spec = ruleLineMove(state, forward, extend, (r) => view.moveToLineBoundary(r, forward));
    if (spec) view.dispatch(spec);
    return spec !== null;
  };
};

const ruleLineKeys = Prec.high(
  keymap.of([
    { key: "Home", run: ruleLineKey("start", false), shift: ruleLineKey("start", true) },
    { key: "End", run: ruleLineKey("end", false), shift: ruleLineKey("end", true) },
    { mac: "Cmd-ArrowLeft", run: ruleLineKey("left", false), shift: ruleLineKey("left", true) },
    { mac: "Cmd-ArrowRight", run: ruleLineKey("right", false), shift: ruleLineKey("right", true) },
  ]),
);

/**
 * Where the note's words start: after the properties, drawn as their own quiet line or not at all,
 * and the blank lines before the first block, which draw nothing; a line opened above the words
 * by Enter is where they start.
 */
function bodyStart(state: EditorState, skipTitle = false): number {
  const opened = state.field(openedAbove, false) ?? [];
  // The title line kept off (card T): the words start after it.
  const t = skipTitle ? titleLine(state) : null;
  let pos = t ? Math.min(t.to + 1, state.doc.length) : propertiesEnd(state);
  while (pos < state.doc.length) {
    const ln = state.doc.lineAt(pos);
    if (ln.text.trim() !== "" || opened.includes(ln.from)) return ln.from;
    if (ln.to >= state.doc.length) break;
    pos = ln.to + 1;
  }
  return Math.min(propertiesEnd(state), state.doc.length);
}

/** Enter at the start of the note's first words, opening a line above to write on (keys.ts). */
export const LINE_ABOVE = "input.lineabove";

/** A line opened before the note had any words, by where it starts in the new text (insert.ts). */
export const openedFirst = StateEffect.define<number>();

/**
 * The lines Enter opened above the note's first words, by where they start: drawn while the note
 * is open, however many, though a blank line there is otherwise drawn only under the cursor (20 October 2026: Enter again on such a line seemed to add nothing). Lines that were already blank
 * there stay out of sight, so opening one never shows a gap of them.
 */
const openedAbove = StateField.define<readonly number[]>({
  create: () => [],
  update(value, tr) {
    let next = tr.docChanged ? value.map((p) => tr.changes.mapPos(p, -1)) : value;
    const doc = tr.newDoc;
    if (tr.isUserEvent(LINE_ABOVE))
      next = [...next, ...tr.newSelection.ranges.map((r) => doc.lineAt(r.head).from)];
    for (const e of tr.effects) if (e.is(openedFirst)) next = [...next, doc.lineAt(e.value).from];
    // Undo and redo bring back lines without saying how they were made: the blank lines they put
    // back above the first words are drawn again, as when they were opened (review, 20 October 2026).
    if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
      const props = tr.changes.mapPos(propertiesEnd(tr.startState), -1);
      tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
        for (let pos = doc.lineAt(fromB).from; pos <= toB && pos <= doc.length; ) {
          const ln = doc.lineAt(pos);
          if (ln.length === 0 && ln.from >= props && !doc.sliceString(props, ln.from).trim())
            next = [...next, ln.from];
          if (ln.to >= doc.length) break;
          pos = ln.to + 1;
        }
      });
    }
    if (next === value) return value;
    // A line written on is words now, and no longer an opened line.
    return [...new Set(next)]
      .filter((p) => doc.lineAt(p).from === p && doc.lineAt(p).length === 0)
      .sort((a, b) => a - b);
  },
});

/**
 * The cursor never rests where nothing is drawn: in the properties at the top, or on the blank
 * lines before the first block. It goes to where the words start instead, so it never seems to
 * vanish (11 October 2026: Up from the first line, or Cmd-Up, lost it).
 */
const keepCursorShown = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection) return tr;
  // A line opened before the first words takes the cursor, to write on (keys.ts, lineDown).
  if (tr.isUserEvent(LINE_ABOVE)) return tr;
  // Asked for by the ⋯ menu's Edit properties: the cursor goes into them, which shows them.
  if (tr.effects.some((e) => e.is(openProperties)) || propertiesShown(tr.startState)) return tr;
  // The title line (card T): moves, clicks and undo never put the cursor on it; the writer's own
  // typing is never moved, nor a cursor already on it (just written, say: it folds once left).
  const own = writersOwn(tr) || tr.isUserEvent(TITLE_SOURCE);
  const skipTitle = !own && !tr.startState.field(titleHeld, false) && titleLine(tr.state) !== null;
  // The lines opened above the words count as words: the cursor moves among them as anywhere.
  const start = bodyStart(tr.state, skipTitle);
  if (start === 0 || tr.selection.ranges.every((r) => r.head >= start)) return tr;
  const ranges = tr.selection.ranges.map((r) =>
    r.head >= start
      ? r
      : r.empty
        ? EditorSelection.cursor(start)
        : EditorSelection.range(Math.max(r.anchor, start), start),
  );
  return [
    tr,
    { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true },
  ];
});

/**
 * A heading's words selected whole, and more, take its `#` marks too, and a quote's line its `>`
 * marks (25 November 2026: a drag from the note's first heading down copied "Project" without
 * its "# "). Off the line being edited the marks are out of sight, so a press left of the words
 * lands after them, and the mouse's selections were kept off a heading's marks (keepMarksOut). The
 * rule, decided: a selection holding a block's words whole and reaching past its
 * line holds its marker too, so a copy keeps it. One within the line (a double click on a one-word
 * heading, a drag over its words) is left as it is, and so is a code block's `#` or `>`.
 */
export function withHeadingMarks(state: EditorState, anchor: number, head: number): number[] {
  const lo = Math.min(anchor, head);
  const hi = Math.max(anchor, head);
  const line = state.doc.lineAt(lo);
  if (hi <= line.to || lo === line.from) return [anchor, head];
  // A byte order mark stays out of the copy; quotes nest; a heading may sit in a quote.
  const marks = /^\uFEFF?((?: {0,3}>[ \t]?)*(?: {0,3}#{1,6}[ \t]+)?)/.exec(line.text);
  const start = line.from + (line.text.startsWith("\uFEFF") ? 1 : 0);
  if (!marks?.[1] || lo < start || lo > start + marks[1].length) return [anchor, head];
  if (line.to <= start + marks[1].length) return [anchor, head];
  // Only a heading's or a quote's marks, never a code block's lines. The tree parsed at least to
  // the marks: a state just made may have parsed less in its time (a flaky unit test, 5 December 2026).
  const at = start + marks[1].length;
  let block = false;
  for (
    let n: SyntaxNode | null = (
      ensureSyntaxTree(state, at + 1, 50) ?? syntaxTree(state)
    ).resolveInner(at, 1);
    n;
    n = n.parent
  ) {
    if (/^(FencedCode|CodeBlock|HTMLBlock|CommentBlock)$/.test(n.name)) return [anchor, head];
    if (/^ATXHeading\d$|^Blockquote$/.test(n.name)) block = true;
  }
  if (!block) return [anchor, head];
  return anchor <= head ? [start, head] : [anchor, start];
}

/**
 * The title line is kept whole (card T): the writer's typing, deleting, pasting and dropping that
 * would reach it (Backspace at the start of the words after it, select all and type, Cut or Delete
 * over everything) takes effect only after it, so the line is never joined to the words or lost
 * with nothing on screen to show it. Not while the writer stands on it, nor where the properties are
 * reached (they have their own guard); Pompom's own changes and undo pass.
 */
const keepTitleWhole = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  if (!(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
  const t = titleLine(tr.startState);
  if (!t || tr.startState.field(titleHeld, false)) return tr;
  const props = propertiesShown(tr.startState) ? 0 : propertiesEnd(tr.startState);
  const cut = t.to + 1;
  let reaches = false;
  let intoProps = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA < cut && toA >= t.from) reaches = true;
    if (fromA < props) intoProps = true;
  });
  if (!reaches || intoProps) return tr;
  // Keys typed from a cursor that only started there (a new editor's): they go where the words
  // start, the caret after them, never into the folded line (Claude's review, round 2).
  let only = true;
  tr.changes.iterChanges((fromA, toA) => {
    if (fromA !== toA || fromA < t.from || fromA > t.to) only = false;
  });
  if (only) {
    const at = bodyStart(tr.startState, true);
    let text = "";
    tr.changes.iterChanges((_fa, _ta, _fb, _tb, inserted) => {
      text += inserted.toString();
    });
    const userEvent = tr.annotation(Transaction.userEvent);
    return {
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      scrollIntoView: true,
      ...(userEvent ? { userEvent } : {}),
    };
  }
  // A line moved (Alt-Up from the words just under it) would carry a copy of the title down: not
  // moved at all.
  if (tr.isUserEvent("move.line")) return [];
  const specs: ChangeSpec[] = [];
  // Where the text kept before the title's end shifts what follows, in the new text as planned.
  const kept: { at: number; by: number }[] = [];
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (!(fromA < cut && toA >= t.from)) {
      specs.push({ from: fromA, to: toA, insert: inserted });
      return;
    }
    const from = Math.max(fromA, cut);
    const to = Math.max(toA, cut);
    kept.push({ at: fromB, by: Math.min(toA, cut) - fromA });
    if (from < to || inserted.length) specs.push({ from, to, insert: inserted });
  });
  const changes = ChangeSet.of(specs, tr.startState.doc.length, tr.startState.lineBreak);
  if (changes.empty) return [];
  // The selection the change asked for (closeBrackets' caret between its pair, say), moved by the
  // text kept.
  const moved = (pos: number) => pos + kept.reduce((n, k) => (k.at <= pos ? n + k.by : n), 0);
  const sel = tr.newSelection;
  const userEvent = tr.annotation(Transaction.userEvent);
  const addToHistory = tr.annotation(Transaction.addToHistory);
  return {
    changes,
    selection: EditorSelection.create(
      sel.ranges.map((r) => EditorSelection.range(moved(r.anchor), moved(r.head))),
      sel.mainIndex,
    ),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
    ...(userEvent ? { userEvent } : {}),
    ...(addToHistory === false ? { annotations: Transaction.addToHistory.of(false) } : {}),
  };
});

/**
 * Typing never reaches into the properties while they are hidden: Backspace at the top of the words
 * stops there instead of joining the first line to their closing `---`, which would lose them with
 * nothing on screen to show it (found by random testing, 19 October 2026). The ⋯ menu's Edit
 * properties opens them to be edited; Pompom's own changes and undo pass.
 *
 * A rule written straight under them is the one exception: Backspace at its start takes the rule,
 * as it would take an empty line, and the properties stay as written (10 December 2026:
 * Backspace on the rule under his Today note's id did nothing).
 */
const keepPropertiesWhole = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || propertiesShown(tr.startState)) return tr;
  if (!(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
  const end = propertiesEnd(tr.startState);
  if (end === 0) return tr;
  let reaches = false;
  let ranges = 0;
  let joinsAtEnd = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    ranges++;
    if (fromA < end) reaches = true;
    if (fromA === end - 1 && toA === end) joinsAtEnd = true;
  });
  if (!reaches) return tr;
  // Backspace at the start of a rule under the properties: the rule's line goes instead of the join.
  if (tr.isUserEvent("delete.backward") && ranges === 1 && joinsAtEnd) {
    const doc = tr.startState.doc;
    const line = doc.lineAt(end);
    // Four spaces or a tab before it, in a quote too, make it code, whose words stay.
    if (
      line.from === end &&
      /^ {0,3}(?:> {0,4})*[-*_]/.test(line.text) &&
      RULE_LINE.test(line.text)
    ) {
      const to = line.number < doc.lines ? line.to + 1 : line.to;
      return {
        changes: { from: end, to },
        selection: { anchor: end },
        scrollIntoView: tr.scrollIntoView,
        userEvent: "delete.backward",
      };
    }
  }
  return [];
});

const mapOpen = (open: OpenRun[], changes: ChangeDesc) =>
  open.map((r) => ({ ...r, from: changes.mapPos(r.from), to: changes.mapPos(r.to) }));

interface Rhythm {
  set: DecorationSet;
  /** The runs of blank lines open under the cursor. */
  open: OpenRun[];
  parsed: Parsed;
  /** Changes made while an input method composed, still to be parsed. */
  stale: boolean;
  /**
   * The end of the editor's window, as its view last saw it (-1 before it has one): the parse inside
   * a keystroke goes a little past it. Kept from state to state of the one editor.
   */
  seen: { to: number; budget: number };
}

/** How far a keystroke's parse must reach: past the window, and past every cursor. */
function needed(value: Rhythm, tr: Transaction): number {
  if (value.seen.to < 0) return Infinity;
  let to = tr.changes.mapPos(Math.min(value.seen.to, tr.startState.doc.length));
  for (const r of tr.state.selection.ranges) to = Math.max(to, r.to);
  return to + PAST_WINDOW;
}

/** The drawing for a parse: whole, or joined to the last drawing where the parse stopped early. */
function drawn(state: EditorState, parsed: Parsed, last: DecorationSet, changes: ChangeDesc) {
  const fresh = drawRhythm(state, parsed.tree);
  if (parsed.whole) return fresh;
  return { set: joined(fresh.set, last.map(changes), drawnTo(state, parsed)), open: fresh.open };
}

/** What the raw HTML blocks drawn whole hold, in short, to tell whether the rhythm changes. */
function shapesKey(state: EditorState): string {
  return htmlShapes(state)
    .map((x) => `${x.from}-${x.to}:${x.above}:${x.below}:${x.empty}`)
    .join(",");
}

const rhythmField = StateField.define<Rhythm>({
  create(state) {
    const parsed = parse(state);
    return {
      ...drawRhythm(state, parsed.tree),
      parsed,
      stale: false,
      seen: { to: -1, budget: PAST_BUDGET },
    };
  },
  update(value, tr: Transaction) {
    const seen = value.seen;
    // The rest of the note, parsed in idle time for this very text: drawn whole.
    for (const e of tr.effects)
      if (e.is(parsedWhole) && !tr.docChanged && e.value.doc === tr.state.doc && !value.stale) {
        const parsed: Parsed = {
          tree: e.value.tree,
          fragments: TreeFragment.addTree(e.value.tree, value.parsed.fragments),
          whole: true,
        };
        return { ...drawRhythm(tr.state, parsed.tree), parsed, stale: false, seen };
      }
    // While an input method composes, the drawing only moves with the text; the parse keeps what
    // still holds, and both are made again when composition ends.
    if (composing(tr)) {
      if (!tr.docChanged) return value;
      const changed: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        changed.push({ fromA, toA, fromB, toB });
      });
      return {
        set: value.set.map(tr.changes),
        open: value.open,
        parsed: {
          tree: value.parsed.tree,
          fragments: TreeFragment.applyChanges(value.parsed.fragments, changed),
          whole: false,
        },
        stale: true,
        seen,
      };
    }
    if (
      !tr.docChanged &&
      !value.stale &&
      !recomposed(tr) &&
      !focusChanged(tr) &&
      !(tr.selection && tr.state.field(writing, false)) &&
      tr.startState.field(titleHeld, false) === tr.state.field(titleHeld, false) &&
      tr.startState.field(linesMade, false) === tr.state.field(linesMade, false)
    ) {
      // A new render of the note can change what its raw HTML blocks hold: drawn again then.
      if (tr.state.field(renderMap, false) === tr.startState.field(renderMap, false)) return value;
      if (shapesKey(tr.startState) === shapesKey(tr.state)) return value;
      return {
        ...drawRhythm(tr.state, value.parsed.tree),
        parsed: value.parsed,
        stale: false,
        seen,
      };
    }
    const parsed =
      tr.docChanged || value.stale
        ? parse(tr.state, value.parsed, tr, needed(value, tr), seen.budget)
        : value.parsed;
    // Typing inside a block that stays the same block, on the same lines: the drawing only moves.
    // (Both parses whole, or the change well inside both: past where a parse stopped, its tree
    // knows no blocks.)
    if (
      tr.docChanged &&
      !value.stale &&
      !focusChanged(tr) &&
      tr.startState.field(linesMade, false) === tr.state.field(linesMade, false) &&
      within(tr, value.parsed, parsed) &&
      sameBlocks(tr, value.parsed.tree, parsed.tree)
    )
      return {
        set: value.set.map(tr.changes),
        open: mapOpen(value.open, tr.changes),
        parsed,
        stale: false,
        seen,
      };
    return { ...drawn(tr.state, parsed, value.set, tr.changes), parsed, stale: false, seen };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.set),
});

/** Whether every change lies where both parses reach. */
function within(tr: Transaction, before: Parsed, after: Parsed): boolean {
  if (before.whole && after.whole) return true;
  const a = drawnTo(tr.startState, before);
  const b = drawnTo(tr.state, after);
  let ok = true;
  tr.changes.iterChangedRanges((_fromA, toA, _fromB, toB) => {
    if (toA >= a || toB >= b) ok = false;
  });
  return ok;
}

/**
 * The idle parse's work, kept across edits: a change stops it where it got to and carries what it
 * parsed through the change, as CodeMirror's own parse does, so steady typing with short pauses
 * never starts it over from the window, and the whole note's drawing is right in the end. The
 * stopped parse is made into a tree in the next idle slice, never inside the keystroke.
 */
export class IdleParse {
  private job: { doc: Text; parse: PartialParse; fragments: readonly TreeFragment[] } | null = null;
  /** A parse stopped by a change, and the changes since, for the text they lead to. */
  private stopped: {
    doc: Text;
    parse: PartialParse;
    fragments: readonly TreeFragment[];
    changes: ChangeSet;
  } | null = null;
  /** What was parsed, moved through the changes since, for the text it now fits. */
  private carry: { doc: Text; fragments: readonly TreeFragment[] } | null = null;

  /** The text changed from `before` to `doc`. */
  changed(before: Text, changes: ChangeSet, doc: Text) {
    const job = this.job;
    const stopped = this.stopped;
    const carry = this.carry;
    this.job = null;
    this.stopped = null;
    this.carry = null;
    if (job?.doc === before) this.stopped = { ...job, doc, changes };
    else if (stopped?.doc === before)
      this.stopped = { ...stopped, doc, changes: stopped.changes.compose(changes) };
    else if (carry?.doc === before)
      this.carry = { doc, fragments: moved(carry.fragments, changes) };
  }

  /** Parse `doc` on while `more()` says there is time: its whole tree once done, else null. */
  run(doc: Text, fragments: readonly TreeFragment[], more: () => boolean): Tree | null {
    const stopped = this.stopped;
    this.stopped = null;
    if (stopped?.doc === doc) {
      const p = stopped.parse;
      if (p.stoppedAt === null || p.stoppedAt > p.parsedPos) p.stopAt(p.parsedPos);
      let tree = p.advance();
      while (!tree) tree = p.advance();
      const kept = TreeFragment.addTree(tree, stopped.fragments, true);
      this.carry = { doc, fragments: moved(kept, stopped.changes) };
      if (!more()) return null;
    }
    if (this.job?.doc !== doc) {
      const from = this.carry?.doc === doc ? this.carry.fragments : fragments;
      this.job = { doc, parse: parser.startParse(doc.toString(), from), fragments: from };
    }
    const job = this.job as NonNullable<IdleParse["job"]>;
    for (;;) {
      const tree = job.parse.advance();
      if (tree) {
        this.job = null;
        this.carry = null;
        return tree;
      }
      if (!more()) return null;
    }
  }

  stop() {
    this.job = null;
    this.stopped = null;
    this.carry = null;
  }
}

/** Fragments moved through a change: the parts it touched are left out. */
function moved(fragments: readonly TreeFragment[], changes: ChangeSet): readonly TreeFragment[] {
  const changed: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    changed.push({ fromA, toA, fromB, toB });
  });
  return TreeFragment.applyChanges(fragments, changed);
}

/**
 * The rest of the note parsed in idle time, in short slices, after a keystroke's parse stopped past
 * the window; then drawn once. A change to the text carries on from what still holds.
 */
const finishParse = ViewPlugin.fromClass(
  class {
    idle = new IdleParse();
    pending: (() => void) | null = null;
    constructor(readonly view: EditorView) {
      view.state.field(rhythmField).seen.to = view.viewport.to;
      this.schedule();
    }
    update(u: ViewUpdate) {
      u.state.field(rhythmField).seen.to = u.view.viewport.to;
      if (u.docChanged) this.idle.changed(u.startState.doc, u.changes, u.state.doc);
      this.schedule();
    }
    schedule() {
      if (this.pending || rhythmOf(this.view).parsed.whole) return;
      this.pending = idle((deadline) => {
        this.pending = null;
        this.work(deadline);
      });
    }
    work(deadline: number) {
      const view = this.view;
      const r = rhythmOf(view);
      if (r.parsed.whole || !view.dom.isConnected) return;
      // While an input method composes, nothing is drawn anew: the end of composition parses again.
      if (r.stale) return;
      if (view.composing) return this.schedule();
      const doc = view.state.doc;
      const end = now() + deadline;
      const tree = this.idle.run(doc, r.parsed.fragments, () => now() <= end && !inputPending());
      if (tree) view.dispatch({ effects: parsedWhole.of({ doc, tree }) });
      else this.schedule();
    }
    destroy() {
      this.pending?.();
      this.idle.stop();
    }
  },
);
const rhythmOf = (view: EditorView) => view.state.field(rhythmField);

/** A key or a click is waiting: idle work gives way to it. */
const inputPending = () =>
  (
    navigator as Navigator & { scheduling?: { isInputPending?: () => boolean } }
  ).scheduling?.isInputPending?.() === true;

/** Run `f` when the page is idle, with the ms it may take; returns a function that cancels it. */
function idle(f: (ms: number) => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const h = requestIdleCallback((d) => f(Math.max(2, Math.min(6, d.timeRemaining() - 1))), {
      timeout: 200,
    });
    return () => cancelIdleCallback(h);
  }
  const h = setTimeout(() => f(4), 20);
  return () => clearTimeout(h);
}

/**
 * Opening or closing the run under the cursor never moves the line being typed on. Typing on a line,
 * that line stays where it was on screen; moving to another (Enter, the arrows, a click), what is
 * above it stays, the runs that closed above it taken out of the scroll.
 */
/**
 * The lines made while writing that wait above the cursor (linesMade) fold once they are out of
 * view, above the window's top: the place being written stays where it is on screen, as do the
 * words in view above it. Never while an input method composes.
 */
const foldMadeAbove = ViewPlugin.fromClass(
  class {
    asked = false;
    constructor(readonly view: EditorView) {
      window.addEventListener("scroll", this.check, { passive: true });
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged) this.check();
    }
    check = () => {
      if (this.asked || !this.view.state.field(linesMade, false)?.lines.length) return;
      this.asked = true;
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          this.asked = false;
          if (view.composing) return null;
          const st = view.state;
          const made = st.field(linesMade, false)?.lines ?? [];
          const at = st.doc.lineAt(st.selection.main.head).number;
          const near = nearCursor(
            made.map((p) => st.doc.lineAt(p).number),
            at,
          );
          // The window's top, in the editor's own coordinates.
          const top = -view.documentTop;
          // Out of view with the room it adds: that room sits just above the next line with words.
          const gone = made.filter((p) => {
            const n = st.doc.lineAt(p).number;
            if (n >= at || near.has(n)) return false;
            let w = n + 1;
            while (w < at && !st.doc.line(w).text.trim()) w++;
            return view.lineBlockAt(st.doc.line(w).from).top < top;
          });
          return gone.length ? gone : null;
        },
        write: (m) => {
          if (!m) return;
          // Out of the measure (an update may not start inside one), but before this frame is
          // painted. The line's place is read here, after the measure: the editor scrolls an Enter's
          // new line into view after the reads, so a place read with them put the page back above it
          // (the hour of typing, 5 December 2026: the page 72 px up at an Enter, the new line out of
          // sight, and 90 px back at the next letter). Then the fold, and the place put back at once:
          // keepAt makes the editor measure first, keeping its own place, so only what remains is
          // scrolled, one correction in the frame of the fold (it was a second measure a frame later:
          // a frame drawn 18 px higher, then a scroll on top of the editor's own).
          queueMicrotask(() => {
            const view = this.view;
            if (!view.dom.isConnected) return;
            const from = view.state.doc.lineAt(view.state.selection.main.head).from;
            const was = view.coordsAtPos(from, 1)?.top ?? null;
            view.dispatch({ effects: foldMade.of(m) });
            if (was !== null) keepAt(view, from, was);
          });
        },
      });
    };
    destroy() {
      window.removeEventListener("scroll", this.check);
    }
  },
);

const holdLine = ViewPlugin.fromClass(
  class {
    /** As last laid out: the start of the caret's line, its top on the page, each open run's height. */
    lineFrom = -1;
    top: number | null = null;
    heights = new Map<number, number>();
    constructor(readonly view: EditorView) {
      this.measure();
    }
    measure() {
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          const lineFrom = view.state.doc.lineAt(view.state.selection.main.head).from;
          const c = view.coordsAtPos(lineFrom, 1);
          const heights = new Map<number, number>();
          // The lines' own heights, as laid out (a caret's box is only as tall as its letters).
          for (const r of view.state.field(rhythmField).open)
            heights.set(r.from, view.lineBlockAt(r.to).bottom - view.lineBlockAt(r.from).top);
          return { lineFrom, top: c ? c.top + window.scrollY : null, heights };
        },
        write: (m) => {
          this.lineFrom = m.lineFrom;
          this.top = m.top;
          this.heights = m.heights;
        },
      });
    }
    update(u: ViewUpdate) {
      const before = u.startState.field(rhythmField).open;
      const after = u.state.field(rhythmField).open;
      const key = (o: OpenRun[]) => o.map((r) => `${r.from}-${r.to}`).join();
      const moved = mapOpen(before, u.changes);
      if (key(moved) !== key(after) && !u.view.composing && this.lineFrom >= 0) {
        const head = u.state.selection.main.head;
        const lineFrom = u.state.doc.lineAt(head).from;
        const same = u.state.doc.lineAt(u.changes.mapPos(this.lineFrom, -1)).from === lineFrom;
        const oldTop = this.top;
        // Moving to another line: by how much the runs that closed above it shrank.
        let shrank = 0;
        if (!same)
          before.forEach((r, i) => {
            const now = moved[i] as OpenRun;
            if (now.to >= head || after.some((x) => x.from === now.from)) return;
            const h = this.heights.get(r.from);
            if (h !== undefined) shrank += h - r.gap;
          });
        u.view.requestMeasure({
          key: "hold-line",
          read: (view) => {
            const c = view.coordsAtPos(lineFrom, 1);
            return c ? c.top + window.scrollY : null;
          },
          write: (now) => {
            if (same && now !== null && oldTop !== null && Math.abs(now - oldTop) > 0.5)
              window.scrollBy(0, now - oldTop);
            else if (!same && shrank > 0.5) window.scrollBy(0, -shrank);
          },
        });
      }
      this.measure();
    }
  },
);

/** When an input method finishes, one redraw of everything that waited. */
const afterComposition = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {}
  },
  {
    eventHandlers: {
      compositionend(_e, view) {
        requestAnimationFrame(() => {
          if (!view.composing) view.dispatch({ effects: composed.of(null) });
        });
      },
    },
  },
);

/**
 * A selection made with the mouse never takes a heading's # marks with its first word: a double
 * click on the word selects the word, not the marks before it. One holding the heading's words
 * whole takes the marks too (withHeadingMarks).
 */
const keepMarksOut = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || !tr.isUserEvent("select.pointer")) return tr;
  const doc = tr.newDoc;
  let changed = false;
  const ranges = tr.selection.ranges.map((r) => {
    // The heading's words whole: its marks with them.
    const [anchor, head] = tr.docChanged
      ? [r.anchor, r.head]
      : withHeadingMarks(tr.startState, r.anchor, r.head);
    if (anchor !== r.anchor || head !== r.head) {
      changed = true;
      return EditorSelection.range(anchor as number, head as number);
    }
    const line = doc.lineAt(r.from);
    if (r.from === line.from && r.to >= line.to && !r.empty) return r;
    const marks = /^#{1,6} +/.exec(line.text);
    const end = marks ? line.from + marks[0].length : -1;
    if (!marks || r.from >= end) return r;
    // A selection wholly inside the marks: the first click showed them and moved the words, so a
    // double click aimed at the first word landed on them. It takes that word instead.
    if (!r.empty && r.to <= end) {
      changed = true;
      const word = /^\S+/.exec(line.text.slice(end - line.from));
      return EditorSelection.range(end, end + (word ? word[0].length : 0));
    }
    if (r.to <= end) return r;
    changed = true;
    return r.head < r.anchor
      ? EditorSelection.range(r.anchor, end)
      : EditorSelection.range(end, r.head);
  });
  return changed
    ? [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }]
    : tr;
});

/** The rhythm, with Reading's margins as the page's CSS sets them. */
/** Blocks drawn in place of their lines here (a rule, a folded title): where each is. */
export function drawnRanges(state: EditorState): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const set = state.field(rhythmField, false)?.set;
  set?.between(0, state.doc.length, (from, to, d) => {
    const w = (d.spec as { widget?: unknown; block?: boolean }).widget;
    if ((d.spec as { block?: boolean }).block && !(w instanceof Gap) && to > from)
      out.push({ from, to });
  });
  return out;
}

/** For tests: the rhythm's own parse, how far it reaches, and finished as idle time finishes it. */
/**
 * The rest of the note's rhythm drawn now rather than in idle time, for a jump far down: the lines
 * above where it lands are then drawn as they read, so the place does not move when idle time would
 * have finished. Nothing when the drawing is whole already.
 */
export function finishRhythm(state: EditorState): TransactionSpec | null {
  const r = state.field(rhythmField, false);
  if (!r || r.parsed.whole || r.stale) return null;
  return {
    effects: parsedWhole.of({
      doc: state.doc,
      tree: parser.parse(state.doc.toString(), r.parsed.fragments),
    }),
  };
}

export const rhythmParse = {
  /** Where the editor's window ends, as its view would say; and no time past it, by default. */
  see: (state: EditorState, to: number, budget = 0) => {
    Object.assign(state.field(rhythmField).seen, { to, budget });
  },
  whole: (state: EditorState) => state.field(rhythmField).parsed.whole,
  drawing: (state: EditorState) => state.field(rhythmField).set,
  /** What idle time would do after each change: its whole tree once done, as a spec. */
  idle: () => {
    const job = new IdleParse();
    return {
      changed: (tr: Transaction) => job.changed(tr.startState.doc, tr.changes, tr.state.doc),
      run: (state: EditorState, steps: number): TransactionSpec | null => {
        let left = steps;
        const tree = job.run(
          state.doc,
          state.field(rhythmField).parsed.fragments,
          () => --left > 0,
        );
        return tree ? { effects: parsedWhole.of({ doc: state.doc, tree }) } : null;
      },
    };
  },
  finish: (state: EditorState): TransactionSpec => finishRhythm(state) ?? {},
};

export function rhythm(m?: Margins) {
  return [
    ...(m ? [margins.of(m)] : []),
    openedAbove,
    linesMade,
    foldMadeAbove,
    titleHeld,
    rhythmField,
    finishParse,
    afterComposition,
    keepMarksOut,
    holdLine,
    keepCursorShown,
    keepPropertiesWhole,
    keepTitleWhole,
    blankLineKeys,
    ruleLineKeys,
  ];
}
