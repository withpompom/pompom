// Where files pasted or dropped on a note are written (19 December 2026). Pictures put in together
// become one row: beside each other, on a line of their own. Any other set of files keeps a line
// each, where it was let go.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { placeBeside } from "./daysSection.ts";
import { besidesPictures } from "./livePreview.ts";
import { propertiesEnd } from "./rhythm.ts";

/** Any picture's source, the note's own or the web's. */
const SOURCES = /!\[\[[^\]\n]*\]\]|!\[(?:\\.|[^\]\\\n])*\]\((?:\\.|[^)\\\n])*\)/g;
/** What a line begins with before its words: quote marks, then a list's marker and a task's box. */
const START =
  /^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))?(\[[^\]\n]\][ \t]+)?/;
const QUOTE = /^(?:[ \t]*>[ \t]?)*/;
/** Blocks a row may not touch: a line straight above or below would join them or end them. */
const APART =
  /^(?:Table|FencedCode|CodeBlock|HTMLBlock|CommentBlock|ProcessingInstructionBlock|SetextHeading\d|LinkReference|HorizontalRule)$/;
const CODE = /^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock|ProcessingInstructionBlock)$/;

const isPicture = (embed: string) => /^!\[\[[^\]\n]+\]\]$/.test(embed) && !besidesPictures(embed);

/** The note's blocks, read to its end where that is quick: a block cut short has a wrong end. */
const treeOf = (state: EditorState) =>
  ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);

/** The block of that kind a place is in, its edges included. */
function blockAt(state: EditorState, at: number): SyntaxNode | null {
  for (const side of [1, -1] as const)
    for (let n: SyntaxNode | null = treeOf(state).resolveInner(at, side); n; n = n.parent)
      if (APART.test(n.name)) return n;
  return null;
}

/** How many columns a line's start takes, a tab going to the next stop of four. */
function columns(text: string): number {
  let column = 0;
  for (const c of text) column += c === "\t" ? 4 - (column % 4) : 1;
  return column;
}

/** How wide a list's marker is after what stands before it. */
const widthOf = (before: string, marker: string) => columns(before + marker) - columns(before);

/** The spaces that keep a row on an empty line in the item above it, when a list goes on below. */
function itemIndent(state: EditorState, empty: number, quote: string): string {
  const { doc } = state;
  const at = doc.line(empty).from;
  let list: SyntaxNode | null = treeOf(state).resolveInner(at, 1);
  while (list && !(/^(?:Bullet|Ordered)List$/.test(list.name) && list.from < at && list.to > at))
    list = list.parent;
  if (!list) return "";
  let n = empty - 1;
  while (n > 1 && !doc.line(n).text.replace(QUOTE, "").trim()) n--;
  const above = doc.line(n);
  let item: SyntaxNode | null = treeOf(state).resolveInner(above.to, -1);
  while (item && item.name !== "ListItem") item = item.parent;
  if (!item) return "";
  const first = doc.lineAt(item.from);
  const marker =
    /^(?:[-*+]|\d{1,9}[.)])[ \t]*/.exec(state.sliceDoc(item.from, first.to))?.[0] ?? "";
  const wide = columns(first.text.slice(0, item.from - first.from) + marker);
  return " ".repeat(Math.max(0, wide - columns(quote)));
}

/**
 * The change that puts `embeds` in at `at`. Words on that line are never parted: a row let go
 * before them goes above, and anywhere else on the line below, inside the same quote or item.
 * Beside a table, code, a heading's underline or a rule, a blank line keeps the two apart.
 */
export function placeFiles(
  state: EditorState,
  at: number,
  embeds: readonly string[],
  sep: string,
): { from: number; to?: number; insert: string } {
  if (embeds.length < 2 || !embeds.every((e) => isPicture(e.trim())))
    return placeBeside(state, at, embeds.join(sep));
  const row = embeds.map((e) => e.trim()).join(" ");
  const beside = placeBeside(state, at, row);
  // Moved off the Echoes section: as it is.
  if (beside.from !== at || beside.insert !== row) return beside;

  const properties = propertiesEnd(state);
  if (properties && at < properties) {
    // The note's properties stay first.
    if (state.doc.lineAt(properties).from !== properties)
      return { from: state.doc.length, insert: sep + sep + row };
    return placeFiles(state, properties, embeds, sep);
  }

  const { doc } = state;
  const line = doc.lineAt(at);
  const [start = "", quote = "", indent = "", marker = "", box = ""] = START.exec(line.text) ?? [];
  const words = line.from + start.length;
  const text = line.text.slice(start.length);
  const blank = quote.trimEnd() + sep;
  const lead = quote + indent + " ".repeat(widthOf(quote + indent, marker));
  /** The words on a neighbouring line, its quote marks left out. */
  const said = (n: number) =>
    n < 1 || n > doc.lines ? "" : doc.line(n).text.replace(QUOTE, "").trim();

  const block = blockAt(state, Math.min(words, line.to));
  if (block) {
    const first = doc.lineAt(block.from);
    const last = doc.lineAt(Math.max(block.from, block.to - 1));
    // The block's own place: its first line's quote marks, and its item's indent.
    const [own = "", q = "", i = "", m = ""] = START.exec(first.text) ?? [];
    const apart = sep + q.trimEnd() + sep + q + i + " ".repeat(widthOf(q + i, m));
    const within = at > block.from && at < block.to;
    const fence = block.name === "FencedCode";
    const open = fence && block.getChildren("CodeMark").length < 2;
    const opening = fence && line.number === first.number;
    const closing = fence && !open && line.number === last.number;
    // In code the source is wanted where the cursor is, never on a fence's own line.
    if (CODE.test(block.name) && !opening && !closing && (within || (open && at > block.from)))
      return beside;
    // In a table, in that cell: between two of its bars, or before or after one.
    const cell =
      line.text.slice(0, at - line.from).trim() &&
      line.text.slice(at - line.from).trim() &&
      !/^[\s|:-]+$/.test(text);
    if (block.name === "Table" && within && cell) return beside;
    if (at <= block.from || opening) return { from: first.from + own.length, insert: row + apart };
    return {
      from: last.to,
      insert: apart + row + (said(last.number + 1) ? sep + q.trimEnd() : ""),
    };
  }

  if (!box && !besidesPictures(text).trim()) {
    if (!text.trim() && marker)
      // An empty item holds the row.
      return { from: line.to, insert: (/[ \t]$/.test(start) ? "" : " ") + row };
    if (!text.trim()) {
      // An empty line: the row is a paragraph of its own there, in the item it follows while the
      // list goes on. The line's own spaces go: deep ones would make code of it.
      const inner = quote + itemIndent(state, line.number, quote);
      return {
        from: line.from,
        to: line.to,
        insert:
          (said(line.number - 1) ? blank : "") +
          inner +
          row +
          (said(line.number + 1) ? sep + quote.trimEnd() : ""),
      };
    }
    // A row already there, which these join: never inside a picture's own source.
    let from = Math.max(at, words);
    for (const m of text.matchAll(SOURCES)) {
      const begins = words + m.index;
      if (from > begins && from < begins + m[0].length) from = begins + m[0].length;
    }
    const before = state.sliceDoc(words, from);
    const after = state.sliceDoc(from, line.to);
    return {
      from,
      insert: (/\S$/.test(before) ? " " : "") + row + (/^\S/.test(after) ? " " : ""),
    };
  }

  // A task's box and a callout's title stay first, so their row always goes below.
  const title = !!quote && /^\[![^\]\n]+\]/.test(text);
  if (at <= words && !box && !title) return { from: words, insert: row + sep + lead };
  // A block's name (^name) is read at the end of its paragraph, so the paragraph ends there.
  const named = /(?:^|\s)\^[\w-]+[ \t]*$/.test(text);
  // Under a heading the row is a paragraph of its own, not the start of the words below it.
  const heading = /^#{1,6}(?:\s|$)/.test(text) && !marker;
  return {
    from: line.to,
    insert:
      sep +
      (named ? blank : "") +
      lead +
      row +
      (heading && said(line.number + 1) ? sep + quote.trimEnd() : ""),
  };
}
