// Keys that work as in Obsidian's editor: Cmd-B and Cmd-I, Cmd-L for tasks, Enter on an empty list
// item, and a URL pasted over selected text.

import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import {
  type ChangeSpec,
  EditorSelection,
  EditorState,
  Prec,
  type Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockIdIn } from "./blockIds.ts";
import { enterWithout } from "./continueMarkup.ts";
import { grownRest, itemAbove, listImeKey } from "./listKeys.ts";
import { listWordsStart, listWriting } from "./listMarks.ts";
import { plainHeading } from "./plain.ts";
import { boxOf, tickChanges } from "./repeatTick.ts";
import {
  blankMade,
  LINE_ABOVE,
  loneTyped,
  noteTitle,
  propertiesEnd,
  ruleArrived,
  ruleJustTyped,
  ruleLineSide,
  ruleTyped,
} from "./rhythm.ts";
import { hiddenIdentityAt } from "./seriesId.ts";

/**
 * The parts of a selection a mark can wrap: one per line, without the spaces and line breaks at
 * their ends. A triple click selects a line with its line break, and emphasis cannot cross a line
 * break, so wrapping the selection as it is would leave the closing mark on the next line.
 */
/** What starts a line and makes it what it is: quote marks, a list's marker and box, a heading's #. */
const LEAD = /^(?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}\s+)?/;

function wrappable(state: EditorState, from: number, to: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let pos = from; pos <= to; ) {
    const line = state.doc.lineAt(pos);
    // A line's own marks (a list's dash, a task's box, a heading's #, a quote's >) stay outside:
    // wrapped, the line would stop being a list item, task or heading.
    const lead = LEAD.exec(line.text)?.[0].length ?? 0;
    let a = Math.max(from, line.from + lead);
    let b = Math.min(to, line.to);
    while (a < b && /\s/.test(state.sliceDoc(a, a + 1))) a++;
    while (b > a && /\s/.test(state.sliceDoc(b - 1, b))) b--;
    if (b > a) out.push({ from: a, to: b });
    if (line.to >= to) break;
    pos = line.to + 1;
  }
  return out;
}

/** Wrap the selection in `mark`, or unwrap it if it is wrapped already. No selection: a pair. */
export function toggleMark(mark: string) {
  return (view: EditorView) => {
    const { state } = view;
    const n = mark.length;
    view.dispatch(
      state.changeByRange((r) => {
        const parts = r.empty ? [{ from: r.from, to: r.to }] : wrappable(state, r.from, r.to);
        if (!parts.length) return { range: r };
        // Every part already wrapped (marks outside it, or inside its ends): unwrap them all.
        const outside = parts.every(
          (p) =>
            state.sliceDoc(p.from - n, p.from) === mark && state.sliceDoc(p.to, p.to + n) === mark,
        );
        const inside =
          !outside &&
          parts.every((p) => {
            const t = state.sliceDoc(p.from, p.to);
            return t.length > 2 * n && t.startsWith(mark) && t.endsWith(mark);
          });
        const changes = parts.flatMap((p): { from: number; to?: number; insert?: string }[] =>
          outside
            ? [
                { from: p.from - n, to: p.from },
                { from: p.to, to: p.to + n },
              ]
            : inside
              ? [
                  { from: p.from, to: p.from + n },
                  { from: p.to - n, to: p.to },
                ]
              : [
                  { from: p.from, insert: mark },
                  { from: p.to, insert: mark },
                ],
        );
        const set = state.changes(changes);
        const first = parts[0] as { from: number; to: number };
        const last = parts[parts.length - 1] as { from: number; to: number };
        // The selection keeps covering the words, inside their marks; across several lines it takes
        // the marks in too, so pressing the key again finds each line wrapped and unwraps it.
        const many = parts.length > 1;
        const start = set.mapPos(outside ? first.from - n : first.from, outside || many ? -1 : 1);
        const end = set.mapPos(outside ? last.to + n : last.to, outside || many ? 1 : -1);
        return {
          changes: set,
          range: r.empty
            ? // An empty pair made, or taken away again: the cursor sits between, or where it was.
              EditorSelection.cursor(outside ? r.from - n : r.from + n)
            : EditorSelection.range(
                inside ? set.mapPos(first.from, 1) : start,
                inside ? set.mapPos(last.to, -1) : end,
              ),
        };
      }),
      { userEvent: "input" },
    );
    return true;
  };
}

/** Cmd-L or Cmd-Enter: a line becomes a task, a task is ticked, a ticked one unticked. */
export function cycleTask(view: EditorView) {
  const { state } = view;
  const changes = [];
  const seen = new Set<number>();
  // Every line a selection covers, as in Obsidian: not the line a selection ends at the start of
  // (a triple click reaches the next line's start), and no empty line in a selection of several.
  const lines = state.selection.ranges.flatMap((r) => {
    if (r.empty) return [state.doc.lineAt(r.head)];
    const first = state.doc.lineAt(r.from).number;
    let last = state.doc.lineAt(r.to).number;
    if (last > first && state.doc.line(last).from === r.to) last--;
    const out = [];
    for (let n = first; n <= last; n++) out.push(state.doc.line(n));
    return out.length > 1 ? out.filter((l) => l.text.trim() !== "") : out;
  });
  /** A repeating task's next occurrence, for each line ticked that completes one. */
  const successors: ChangeSpec[] = [];
  for (const line of lines) {
    if (seen.has(line.number)) continue;
    seen.add(line.number);
    const m = /^(\s*)(?:([-*+]|\d+[.)])\s+)?(?:\[([ xX])\]\s+)?/.exec(line.text) as RegExpExecArray;
    const [whole, indent = "", marker, box] = m;
    const next =
      box === undefined
        ? `${indent}${marker ?? "-"} [ ] `
        : `${indent}${marker ?? "-"} [${box === " " ? "x" : " "}] `;
    changes.push({ from: line.from, to: line.from + whole.length, insert: next });
    // The same tick the box makes (repeatTick.ts): with its successor, in this one transaction.
    const at = box === " " && marker !== undefined ? boxOf(line) : null;
    if (at !== null) successors.push(...tickChanges(state, at, true).slice(1));
  }
  // The cursor goes after the new box, so on an empty line you type the task straight away; a
  // successor written at the cursor's line end leaves the cursor where it was.
  const set = state.changes(changes);
  const after = state.changes(successors).map(set);
  view.dispatch({
    changes: set.compose(after),
    selection: state.selection.map(set, 1).map(after, -1),
    userEvent: "input",
  });
  return true;
}

/**
 * With the list-writing piece, a key that belongs to an input method reaches none of these older
 * list keys either (docs/list-writing-plan.md, section 4). Returning false leaves the key to the
 * input method; nothing is prevented.
 */
const imeKey = (v: EditorView) => v.state.facet(listWriting) && (v.composing || listImeKey());

/** Enter on a list item with nothing after its marker: the marker goes and the list ends there. */
function endList(view: EditorView) {
  const { state } = view;
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(r.head);
  if (r.head !== line.to) return false;
  if (!/^\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?\s*$/.test(line.text)) return false;
  view.dispatch({
    changes: { from: line.from, to: line.to },
    selection: { anchor: line.from },
    userEvent: "delete",
  });
  return true;
}

/**
 * Whether a line holds the note's first words: only blank lines, or a title heading and blank
 * lines, stand between it and the properties. The blank lines there are drawn only while the cursor
 * is on them (rhythm.ts), so a new line opened there must take the cursor.
 */
function firstWords(state: EditorState, line: { from: number }): boolean {
  const title = state.facet(noteTitle);
  let pos = propertiesEnd(state);
  let heading = false;
  while (pos < line.from) {
    const ln = state.doc.lineAt(pos);
    if (ln.text.trim()) {
      // Only the title heading, which is folded out of sight, may come before the first words.
      const words = /^\uFEFF?#\s+(.*?)(?:\s+#+)?\s*$/.exec(ln.text)?.[1];
      if (heading || words === undefined || !title || plainHeading(words) !== title) return false;
      heading = true;
    }
    pos = ln.to + 1;
  }
  return true;
}

/**
 * Where the note's first words start: after the properties, blank lines and the title heading, which
 * is folded out of sight. A note opened ready to write puts its cursor here (21 October 2026).
 */
export function wordsStart(state: EditorState): number {
  const title = state.facet(noteTitle);
  let heading = false;
  for (let pos = propertiesEnd(state); pos < state.doc.length; ) {
    const ln = state.doc.lineAt(pos);
    const words = /^\uFEFF?#\s+(.*?)(?:\s+#+)?\s*$/.exec(ln.text)?.[1];
    const isTitle = !heading && words !== undefined && !!title && plainHeading(words) === title;
    if (ln.text.trim() && !isTitle) return ln.from;
    if (isTitle) heading = true;
    if (ln.to >= state.doc.length) break;
    pos = ln.to + 1;
  }
  return state.doc.length;
}

/** Whether a place is in a fenced or indented code block (not inline code). */
function inCodeBlock(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n)
    if (n.name === "FencedCode" || n.name === "CodeBlock") return true;
  return false;
}

/** Whether a line with words comes after this one. */
function wordsBelow(state: EditorState, line: { to: number }): boolean {
  for (let pos = line.to + 1; pos <= state.doc.length; ) {
    const ln = state.doc.lineAt(pos);
    if (ln.text.trim()) return true;
    pos = ln.to + 1;
  }
  return false;
}

/**
 * Enter where the line looks to start, with at most what is never drawn before the cursor (a
 * heading's marks, a link's opening brackets, a byte order mark): the line moves down a line,
 * whole, as at the start of any other line (20 October 2026). Without this, Enter split the
 * heading, leaving an empty heading above plain words, or split the link's brackets. Before the
 * note's first words the new line takes the cursor, to write on: a blank line there is drawn only
 * while the cursor is on it, and Enter seemed to do nothing. So in a list item or a task there.
 * Never in code, where those marks are drawn and are the code's own.
 */
function lineDown(view: EditorView) {
  const { state } = view;
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(r.head);
  // Enter again on a blank line opened above the first words opens one more there, to write on.
  if (
    line.length === 0 &&
    line.from >= propertiesEnd(state) &&
    firstWords(state, line) &&
    wordsBelow(state, line)
  ) {
    view.dispatch({
      changes: { from: r.head, insert: state.lineBreak },
      selection: { anchor: r.head + state.lineBreak.length },
      scrollIntoView: true,
      userEvent: LINE_ABOVE,
    });
    return true;
  }
  if (r.head === line.to) return false;
  // A byte order mark at the note's start stays its first character: the line goes down behind it.
  const bom = line.from === 0 && state.sliceDoc(0, 1) === "\uFEFF" ? 1 : 0;
  const before = state.sliceDoc(line.from + bom, Math.max(r.head, line.from + bom));
  const at = line.from + bom;
  const first = firstWords(state, line);
  // In a code block the marks are the code's own; but at the very start of a fence that begins
  // the note, a line opens above it like any first words. Inline code's backtick is a mark.
  if (inCodeBlock(state, line.from + 1) && !(first && before === "")) return false;
  // The note's first words, after a list item's, a task's or a quote's marker too: a plain line
  // above, to write on (20 October 2026); further down, Enter there continues the list.
  const item = /^\s*(?:(?:>\s*)+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)$/.test(before);
  // What is never drawn where a line starts: a heading's marks, then the opening marks of a link,
  // a picture, bold, italics, a highlight, a strike, code, maths, a comment or an HTML tag.
  const hidden =
    /^(#{1,6}[ \t]+)?((?:!?\[\[|!?\[|\*{1,3}|_{1,3}|==|~~|`+|\$+|%%|<[A-Za-z]+>)*)$/.exec(before);
  if (first && (item || hidden)) {
    if (at >= line.to) return false;
    view.dispatch({
      changes: { from: at, insert: state.lineBreak },
      selection: { anchor: at },
      scrollIntoView: true,
      userEvent: LINE_ABOVE,
    });
    return true;
  }
  if (!hidden || before === "") return false;
  // With the heading's words; before the opening marks, beside them rather than in them.
  const to = r.head - (hidden[2] ?? "").length;
  view.dispatch({
    changes: { from: at, insert: state.lineBreak },
    // A line break is one place in the document, however the file writes it.
    selection: { anchor: to + 1 },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

/**
 * Enter before a footnote's first words: they go down a line and stay the footnote's, four columns
 * in. With no indent they left it, and its later paragraphs became code (19 December 2026).
 */
export function footnoteDown(view: EditorView) {
  const { state } = view;
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(r.head);
  if (r.head >= line.to || inCodeBlock(state, line.from + 1)) return false;
  const before = /^((?:[ \t]*>[ \t]?)*[ \t]*)\[\^[^\]\s]+\]:[ \t]*$/.exec(
    state.sliceDoc(line.from, r.head),
  );
  if (!before) return false;
  const lead = `${before[1]}    `;
  const spaces = /^[ \t]*/.exec(state.sliceDoc(r.head, line.to))?.[0].length ?? 0;
  view.dispatch({
    changes: { from: r.head, to: r.head + spaces, insert: state.lineBreak + lead },
    // A line break is one place in the document, however the file writes it.
    selection: { anchor: r.head + 1 + lead.length },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

/** Enter at the start of an item's words: an empty item above, the line moved down whole (itemAbove). */
function taskAbove(view: EditorView) {
  const spec = itemAbove(view.state);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

/**
 * Enter in a list item, a task or a quote continues it, as in Obsidian. Splitting an item, the text
 * moved to the new item loses the spaces it started with, in the same change as the new line: one
 * Cmd-Z gives back the words and the space between them (18 December 2026: the space went in a step
 * of its own, so one Cmd-Z left two words joined).
 */
export function continueMarkup(view: EditorView) {
  const { state } = view;
  const r = state.selection.main;
  if (r.empty && state.selection.ranges.length === 1) {
    const line = state.doc.lineAt(r.head);
    const rest = state.sliceDoc(r.head, line.to);
    const spaces = /^[ \t]+/.exec(rest)?.[0].length ?? 0;
    // Where a repeating line visibly ends, before its hidden series id (seriesId.ts), or a line
    // before its hidden block id (blockIds.ts): its end, so nothing is trimmed and the id stays on
    // its line. Trimming took the block id's space, and the id went down with the new item, taking
    // an echo with it (28 November 2026).
    const atHidden =
      hiddenIdentityAt(state, r.head)?.from === r.head || blockIdIn(state, r.head)?.from === r.head;
    if (
      !atHidden &&
      spaces > 0 &&
      spaces < rest.length &&
      /^\s*(?:[-*+]|\d+[.)])\s/.test(line.text)
    ) {
      // A note with Windows line ends keeps the two steps: what carries a hidden id back to its line
      // (blockIds.ts, seriesId.ts) writes a bare "\n" there, which one change would leave in the
      // file (Codex's review).
      if (state.lineBreak !== "\n")
        view.dispatch({ changes: { from: r.head, to: r.head + spaces } });
      else {
        const spec = enterWithout(state, spaces);
        if (!spec) return false;
        continued(view, state.update(spec));
        return true;
      }
    }
  }
  return insertNewlineContinueMarkup({
    state: view.state,
    dispatch: (tr) => continued(view, tr),
  });
}

/** The new item made, with what a wider number (9. to 10.) holds moved along, in the same step. */
function continued(view: EditorView, tr: Transaction) {
  const at = tr.startState;
  const moved = at.facet(listWriting) ? grownRest(at, tr.changes) : [];
  if (moved.length === 0) return view.dispatch(tr);
  // The filters have seen the key's own change already.
  const then = at.changes(moved).map(tr.changes);
  view.dispatch({
    changes: tr.changes.compose(then),
    ...(tr.selection ? { selection: tr.selection.map(then, 1) } : {}),
    effects: tr.effects,
    scrollIntoView: true,
    userEvent: "input",
    filter: false,
  });
}

const URL_ONLY = /^(https?:\/\/|mailto:)\S+$/i;
const HOLDS_LINK = /\]\([^)]*\)|\[\[|https?:\/\/|mailto:/i;

/** Whether a place is inside a link or a picture. */
function inLink(state: EditorState, pos: number, side: -1 | 1): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, side); n; n = n.parent as typeof n)
    if (n.name === "Link" || n.name === "Image") return true;
  return false;
}

/**
 * A URL pasted over selected text makes a link of the text. A selection that holds a link or an
 * address, or sits inside a link, is replaced as any paste is: a link inside a link is broken
 * (9 November 2026).
 */
const pasteLink = EditorView.domEventHandlers({
  paste(e, view) {
    const text = e.clipboardData?.getData("text/plain")?.trim() ?? "";
    const r = view.state.selection.main;
    if (r.empty || !URL_ONLY.test(text) || view.state.selection.ranges.length > 1) return false;
    if (
      HOLDS_LINK.test(view.state.sliceDoc(r.from, r.to)) ||
      inLink(view.state, r.from, 1) ||
      inLink(view.state, r.to, -1)
    )
      return false;
    // A link is words on one line, as a mark is: each selected line's words become a link, never
    // its line break, list marker, task box or heading marks.
    const parts = wrappable(view.state, r.from, r.to);
    if (!parts.length) return false;
    e.preventDefault();
    const set = view.state.changes(
      parts.flatMap((p) => [
        { from: p.from, insert: "[" },
        { from: p.to, insert: `](${text})` },
      ]),
    );
    const last = parts[parts.length - 1] as { from: number; to: number };
    view.dispatch({
      changes: set,
      selection: { anchor: set.mapPos(last.to, 1) },
      userEvent: "input.paste",
    });
    return true;
  },
});

/**
 * `---` typed straight under a line of text: markdown would make that line a heading, which is
 * rarely what was meant, so a blank line goes in above and the dashes draw a rule. Only as you
 * type the third dash; notes already written keep their usual meaning, as in any editor.
 *
 * While the cursor stays on the dashes, the blank line has no height and the rule a paragraph's
 * room (rhythm.ts, `ruleJustTyped`), so nothing moves as the third dash goes in (14 November
 * 2026: "the line keep jumping each time a new - added"); the room comes when the cursor leaves.
 */
const ruleNotHeading = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== "-" || from !== to || view.state.selection.ranges.length > 1) return false;
  const { state } = view;
  const line = state.doc.lineAt(from);
  if (line.number === 1 || `${line.text.slice(0, from - line.from)}-` !== "---") return false;
  if (line.text.slice(from - line.from).trim() !== "") return false;
  const above = state.doc.line(line.number - 1).text;
  // Only under plain text: not a blank line, a list, a quote, a heading, a table or a rule.
  if (!above.trim() || /^\s*([-*+>#|]|\d+[.)]\s|```|~~~)/.test(above)) return false;
  // Not the closing dashes of the properties at the top.
  if (state.doc.line(1).text === "---") {
    let closed = false;
    for (let n = 2; n < line.number && !closed; n++) closed = state.doc.line(n).text === "---";
    if (!closed) return false;
  }
  // Not inside code, nor in the properties at the top.
  const node = syntaxTree(state).resolveInner(line.from - 1, -1);
  for (let n: typeof node | null = node; n; n = n.parent)
    if (/Code|Frontmatter|YAML/i.test(n.name)) return false;
  view.dispatch({
    changes: [
      // The note's own line ending, so a note written with CRLF keeps it.
      { from: line.from, insert: state.lineBreak },
      { from, insert: "-" },
    ],
    // A line break is one place in the document, however the file writes it.
    selection: { anchor: from + 2 },
    // The dashes' line, after the blank line: drawn where it was while the cursor stays on it.
    effects: ruleTyped.of(line.from + 1),
    userEvent: "input.type",
  });
  return true;
});

/**
 * Backspace on a `---` just typed under words (above) takes the blank line out with the third
 * dash, so the text is as it was before it, `--` straight under the words, and nothing moves
 * (Claude review of the user's "---" jump, 14 November 2026). One Cmd-Z puts the rule back.
 */
const ruleUntype = (view: EditorView): boolean => {
  const { state } = view;
  const sel = state.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return false;
  const line = state.doc.lineAt(sel.main.head);
  if (state.field(ruleJustTyped, false) !== line.from || line.text !== "---") return false;
  if (sel.main.head !== line.to || line.number < 3) return false;
  const blankLine = state.doc.line(line.number - 1);
  if (blankLine.text !== "") return false;
  view.dispatch({
    changes: [
      { from: blankLine.from, to: line.from },
      { from: line.to - 1, to: line.to },
    ],
    userEvent: "delete.backward",
  });
  return true;
};

/** A line of only dashes, which under text would make that text a heading. */
const DASHES = /^ {0,3}-{3,}[ \t]*$/;
/** Plain text: not blank, a list, a quote, a heading, a table, a fence or a rule. */
const plainText = (t: string) => t.trim() !== "" && !/^\s*([-*+>#|]|\d+[.)]\s|```|~~~)/.test(t);

/**
 * Text that comes to sit straight above a line of dashes by the user's own edit (typed above it,
 * pasted, the blank line between deleted) would turn into a big heading; a blank line goes in
 * between in the same step, so the dashes stay a rule and one Cmd-Z undoes both (12 October
 * 2026). A heading already written that way, and another app's text, are left as they are.
 */
const ruleStaysRule = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const doc = tr.newDoc;
  const back = tr.changes.invertedDesc;
  const lines = new Set<number>();
  tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
    const a = Math.max(1, doc.lineAt(fromB).number - 1);
    const b = Math.min(doc.lines, doc.lineAt(toB).number + 1);
    for (let n = a; n <= b; n++) lines.add(n);
  });
  const old = tr.startState;
  const inserts: { from: number; insert: string }[] = [];
  for (const n of lines) {
    if (n < 2) continue;
    const line = doc.line(n);
    if (!DASHES.test(line.text) || !plainText(doc.line(n - 1).text)) continue;
    // Not the closing dashes of the properties at the top.
    if (doc.line(1).text === "---") {
      let closed = false;
      for (let k = 2; k < n && !closed; k++) closed = doc.line(k).text === "---";
      if (!closed) continue;
    }
    // Was it a heading already, before this edit? Then it was meant: leave it.
    const was = back.mapPos(line.from, 1);
    const oldLine = old.doc.lineAt(Math.min(was, old.doc.length));
    if (
      DASHES.test(oldLine.text) &&
      oldLine.number > 1 &&
      plainText(old.doc.line(oldLine.number - 1).text)
    )
      continue;
    // Not inside code.
    let code = false;
    for (
      let x: SyntaxNode | null = syntaxTree(old).resolveInner(Math.min(was, old.doc.length), 1);
      x;
      x = x.parent
    )
      if (/Code|Frontmatter|YAML/i.test(x.name)) code = true;
    if (code) continue;
    inserts.push({ from: line.from, insert: old.lineBreak });
  }
  if (!inserts.length) return tr;
  return [tr, { changes: inserts, sequential: true }];
});

/**
 * Backspace just after a task's box takes the box away and leaves a bullet: the box and its marks
 * are one step for the cursor, so without this the whole `- [ ] ` would go at once.
 */
function unbox(view: EditorView): boolean {
  const { state } = view;
  const changes: { from: number; to: number }[] = [];
  for (const r of state.selection.ranges) {
    if (!r.empty) return false;
    const line = state.doc.lineAt(r.head);
    const m = /^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s)(\[[ xX]\]\s?)/.exec(line.text);
    if (!m || r.head !== line.from + m[0].length) return false;
    const from = line.from + (m[1] as string).length;
    changes.push({ from, to: from + (m[2] as string).length });
  }
  view.dispatch({ changes, userEvent: "delete.backward", scrollIntoView: true });
  return true;
}

/** Where a task's words start on this line, after its hidden marks and box; null if not a task. */
function taskText(line: { from: number; text: string }): number | null {
  const m = /^(?:\s*>)*\s*(?:[-*+]|\d+[.)])\s\[[ xX]\]\s?/.exec(line.text);
  return m ? line.from + m[0].length : null;
}

/**
 * Home (and Shift-Home) on a task goes to the start of its words, never into the hidden `- [ ] `:
 * a cursor there would show nothing and type in front of the box.
 */
const home = (extend: boolean) => (view: EditorView) => {
  const { state } = view;
  let moved = false;
  const ranges = state.selection.ranges.map((r) => {
    const to = view.moveToLineBoundary(r, false);
    const line = state.doc.lineAt(r.head);
    const start = listWordsStart(state, line) ?? taskText(line);
    // Beside a cursor in a list, one on a rule's line stays on its line.
    let head = ruleLineSide(state, r.head, false) ?? to.head;
    if (start !== null && head >= line.from && head < start) {
      head = start;
      moved = true;
    }
    return extend ? EditorSelection.range(r.anchor, head) : EditorSelection.cursor(head);
  });
  if (!moved) return false;
  view.dispatch({
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
};

/** An embed's source on a line: `![[name]]` or `![alt](address)`. */
const EMBED = /!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\)/g;

/**
 * Left and Right step over an embed's source in one press, as over the picture it draws, instead
 * of a character at a time (11 October 2026: hard to move around an image). A click still puts
 * the cursor inside it, and Backspace still deletes a character at a time.
 */
const overEmbed = (forward: boolean) => (view: EditorView) => {
  const { state } = view;
  let moved = false;
  const ranges = state.selection.ranges.map((r) => {
    if (!r.empty) return r;
    const line = state.doc.lineAt(r.head);
    const at = r.head - line.from;
    for (const m of line.text.matchAll(EMBED)) {
      const from = m.index as number;
      const to = from + m[0].length;
      if (forward && at === from) {
        moved = true;
        return EditorSelection.cursor(line.from + to);
      }
      if (!forward && at === to) {
        moved = true;
        return EditorSelection.cursor(line.from + from);
      }
    }
    return r;
  });
  if (!moved) return false;
  view.dispatch({
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
};

export const obsidianKeys = [
  ruleNotHeading,
  ruleJustTyped,
  ruleArrived,
  loneTyped,
  blankMade,
  Prec.highest(keymap.of([{ key: "Backspace", run: ruleUntype }])),
  ruleStaysRule,
  Prec.highest(
    keymap.of([
      { key: "Mod-b", run: toggleMark("**") },
      { key: "Mod-i", run: toggleMark("*") },
      { key: "Mod-l", run: cycleTask },
      { key: "Mod-Enter", run: cycleTask },
      // Ctrl-Enter too, on the Mac as elsewhere.
      { key: "Ctrl-Enter", run: cycleTask },
      {
        key: "Enter",
        run: (v) =>
          !imeKey(v) &&
          (endList(v) || footnoteDown(v) || lineDown(v) || taskAbove(v) || continueMarkup(v)),
      },
      { key: "Backspace", run: (v) => !imeKey(v) && unbox(v) },
      { key: "Home", run: home(false), shift: home(true) },
      { key: "ArrowRight", run: overEmbed(true) },
      { key: "ArrowLeft", run: overEmbed(false) },
      // Cmd-Left is the line's start on a Mac only; elsewhere Ctrl-Left moves by a word, as everywhere.
      { mac: "Cmd-ArrowLeft", run: home(false), shift: home(true) },
    ]),
  ),
  pasteLink,
];
