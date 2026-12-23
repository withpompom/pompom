// Tab, Shift-Tab and Enter inside a fenced code block (docs/code-and-pictures-plan.md, section 3,
// item 3): Tab indents by the block's own indent (a tab if it uses tabs, else the two or four spaces
// it already uses, else its language's usual one), Shift-Tab takes one back, and Enter keeps the
// line's indent, with a quote's marks or a list's indent around the block kept as written. Outside
// code, the keys keep their usual meaning.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  Prec,
} from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

/** A fenced block: its opening and closing lines, and what stands before the code on each line. */
export interface CodeBlock {
  /** The line of the opening fence. */
  open: number;
  /** The line of the closing fence, or the note's last line past it when it never closes. */
  close: number;
  closed: boolean;
  /** How many quotes hold the block. */
  quotes: number;
  /** The opening fence's own indent, inside its quotes: a list item's, the page's, not the code's. */
  indent: string;
  /** The language as written after the fence, lower case. */
  lang: string;
}

/** The fenced code block holding a position, if any. */
export function codeBlockAt(state: EditorState, pos: number): CodeBlock | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "FencedCode") node = node.parent;
  if (!node) return null;
  let quotes = 0;
  for (let p = node.parent; p; p = p.parent) if (p.name === "Blockquote") quotes++;
  const doc = state.doc;
  const open = doc.lineAt(node.from).number;
  const last = doc.lineAt(node.to);
  const closed =
    last.number > open && /^(?:[ \t]*>[ \t]?)*[ \t]*(`{3,}|~{3,})[ \t]*$/.test(last.text);
  const fence = unquote(doc.line(open).text, quotes);
  const info = node.getChild("CodeInfo");
  return {
    open,
    close: last.number,
    closed,
    quotes,
    // A list item's marker counts as indent: its lines of code stand under the fence.
    indent: " ".repeat(Math.max(0, fence.search(/`{3}|~{3}/))),
    lang: info ? state.sliceDoc(info.from, info.to).toLowerCase() : "",
  };
}

function unquote(text: string, quotes: number): string {
  for (let q = 0; q < quotes; q++) text = text.replace(/^[ \t]*>[ \t]?/, "");
  return text;
}

/** How long the part of a line before its code is: its quotes' marks and the fence's indent. */
function prefixLength(text: string, block: CodeBlock): number {
  const inner = unquote(text, block.quotes);
  const ws = /^[ \t]*/.exec(inner)?.[0].length ?? 0;
  return text.length - inner.length + Math.min(ws, block.indent.length);
}

/** The lines of code, between the fences. */
function isBody(block: CodeBlock, n: number): boolean {
  return n > block.open && (n < block.close || (!block.closed && n === block.close));
}

const TWO = new Set([
  "js",
  "javascript",
  "jsx",
  "ts",
  "typescript",
  "tsx",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "html",
  "xml",
  "css",
  "scss",
  "less",
  "ruby",
  "rb",
  "lua",
  "nix",
]);
const TABS = new Set(["go", "golang", "make", "makefile"]);

/** The block's own indent: a tab if it uses tabs, else the spaces it uses, else its language's. */
export function unitOf(state: EditorState, block: CodeBlock): string {
  let least = 0;
  for (let n = block.open + 1; n <= block.close; n++) {
    if (!isBody(block, n)) continue;
    const text = state.doc.line(n).text;
    const code = text.slice(prefixLength(text, block));
    if (!code.trim()) continue;
    if (code.startsWith("\t")) return "\t";
    const spaces = /^ */.exec(code)?.[0].length ?? 0;
    if (spaces > 0 && (least === 0 || spaces < least)) least = spaces;
  }
  if (least === 2) return "  ";
  if (least >= 3) return "    ";
  const lang = block.lang.split(/[\s{]/)[0] ?? "";
  return TABS.has(lang) ? "\t" : TWO.has(lang) ? "  " : "    ";
}

/** The code lines a selection touches, each once. */
function touched(state: EditorState, block: CodeBlock): Line[] {
  const out = new Map<number, Line>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    // A selection ending at the start of a line leaves that line out, as editors do.
    let b = state.doc.lineAt(r.to).number;
    if (b > a && state.doc.line(b).from === r.to) b--;
    for (let n = a; n <= b; n++) if (isBody(block, n)) out.set(n, state.doc.line(n));
  }
  return [...out.values()];
}

/** The block all the selection is in, on its code lines; else null, and the key does as before. */
function blockOfSelection(state: EditorState, enter = false): CodeBlock | null {
  const main = state.selection.main;
  const block = codeBlockAt(state, main.head);
  if (!block) return null;
  for (const r of state.selection.ranges) {
    for (const pos of [r.from, r.to]) {
      const n = state.doc.lineAt(pos).number;
      // Enter at the end of the opening fence starts the first line of code.
      if (!(isBody(block, n) || (enter && n === block.open && pos === state.doc.line(n).to)))
        return null;
    }
  }
  return block;
}

function tab(view: EditorView): boolean {
  const { state } = view;
  const block = blockOfSelection(state);
  if (!block || state.readOnly || view.composing) return false;
  const unit = unitOf(state, block);
  // A cursor, or words selected within one line: the indent is typed there, as code editors do.
  const doc = state.doc;
  if (state.selection.ranges.every((r) => doc.lineAt(r.from).number === doc.lineAt(r.to).number)) {
    view.dispatch(state.replaceSelection(unit), {
      userEvent: "input.indent",
      scrollIntoView: true,
    });
    return true;
  }
  const changes: ChangeSpec[] = [];
  for (const line of touched(state, block)) {
    if (!line.text.slice(prefixLength(line.text, block)).trim()) continue;
    changes.push({ from: line.from + prefixLength(line.text, block), insert: unit });
  }
  view.dispatch({ changes, userEvent: "input.indent", scrollIntoView: true });
  return true;
}

function untab(view: EditorView): boolean {
  const { state } = view;
  const block = blockOfSelection(state);
  if (!block || state.readOnly) return false;
  const unit = unitOf(state, block);
  const changes: ChangeSpec[] = [];
  for (const line of touched(state, block)) {
    const at = prefixLength(line.text, block);
    const code = line.text.slice(at);
    const take = code.startsWith("\t")
      ? 1
      : Math.min(/^ */.exec(code)?.[0].length ?? 0, unit === "\t" ? 4 : unit.length);
    if (take) changes.push({ from: line.from + at, to: line.from + at + take });
  }
  // Nothing to take back: the key is still used, so the focus never leaves the text.
  if (changes.length) view.dispatch({ changes, userEvent: "delete.dedent", scrollIntoView: true });
  return true;
}

/**
 * Enter at the end of a fence just typed: the first line of code, with the closing fence under it,
 * as the slash menu's Code block writes them, in one change that one Cmd-Z takes back.
 */
function closeFence(view: EditorView, block: CodeBlock): boolean {
  const { state } = view;
  const r = state.selection.main;
  if (state.selection.ranges.length > 1 || !r.empty) return false;
  const line = state.doc.lineAt(r.head);
  if (line.number !== block.open || r.head !== line.to || block.closed) return false;
  const open = unquote(line.text, block.quotes);
  const fence = /`{3,}|~{3,}/.exec(open)?.[0];
  if (!fence) return false;
  const at = line.text.length - open.length + open.indexOf(fence);
  // A quote's marks stay; a list's marker becomes the indent that keeps the code in its item.
  const keep = line.text.slice(0, at).replace(/[^\s>]/g, " ");
  const first = state.lineBreak + keep;
  const insert = `${first}${state.lineBreak}${keep}${fence}`;
  view.dispatch({
    changes: { from: r.head, insert },
    selection: EditorSelection.cursor(r.head + state.toText(first).length),
    annotations: isolateHistory.of("full"),
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
}

function enter(view: EditorView): boolean {
  const { state } = view;
  const block = blockOfSelection(state, true);
  if (!block || state.readOnly || view.composing) return false;
  if (closeFence(view, block)) return true;
  const brk = state.lineBreak;
  view.dispatch(
    state.changeByRange((r) => {
      const line = state.doc.lineAt(r.from);
      const at = prefixLength(line.text, block);
      // On the opening fence, only what stands before the fence; on a line of code, its indent too,
      // up to the cursor.
      const keep =
        line.number === block.open
          ? line.text.slice(0, at)
          : line.text.slice(0, at) +
            (/^[ \t]*/.exec(line.text.slice(at, Math.max(at, r.from - line.from)))?.[0] ?? "");
      const insert = brk + keep;
      return {
        changes: { from: r.from, to: r.to, insert },
        range: EditorSelection.cursor(r.from + state.toText(insert).length),
      };
    }),
    { userEvent: "input", scrollIntoView: true },
  );
  return true;
}

/**
 * Backspace on the last of an empty block's three opening backticks (or tildes): the closing fence
 * goes with it, in the same change, so it never opens a block of its own that turns the rest of the
 * note into code (15 November 2026, through Desk: "back delete three "`", the closing "```" still
 * there and take effect"). Only for a block with no code in it: one with code keeps its closing
 * fence, as written. One Cmd-Z puts both back.
 */
function unfence(view: EditorView): boolean {
  const { state } = view;
  const r = state.selection.main;
  if (state.selection.ranges.length > 1 || !r.empty || state.readOnly || view.composing)
    return false;
  const line = state.doc.lineAt(r.head);
  if (r.head !== line.to) return false;
  const block = codeBlockAt(state, r.head);
  if (!block || !block.closed || block.open !== line.number) return false;
  const open = unquote(line.text, block.quotes).trim();
  if (!/^(`{3}|~{3})$/.test(open)) return false;
  for (let n = block.open + 1; n < block.close; n++)
    if (unquote(state.doc.line(n).text, block.quotes).trim()) return false;
  const close = state.doc.line(block.close);
  view.dispatch({
    changes: [
      { from: r.head - 1, to: r.head },
      { from: line.to, to: close.to },
    ],
    selection: EditorSelection.cursor(r.head - 1),
    userEvent: "delete.backward",
    scrollIntoView: true,
  });
  return true;
}

/** The keys in code, ahead of the note's own Tab, Enter and Backspace. */
export const codeKeys = Prec.highest(
  keymap.of([
    { key: "Tab", run: tab, shift: untab },
    { key: "Enter", run: enter },
    { key: "Backspace", run: unfence },
  ]),
);
