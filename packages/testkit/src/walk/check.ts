import type { Pos } from "./note.ts";
import { type Step, snapPos } from "./steps.ts";

export type Problem = { rule: string; message: string; at?: Pos };
const linesOf = (text: string) => text.split(/\r\n|\n|\r/);
const normal = (text: string) => text.replace(/\r\n?|\n/g, "\n");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const words = new Intl.Segmenter("en", { granularity: "word" });

function offset(doc: string, pos: Pos): number {
  const p = snapPos(doc, pos);
  return (
    linesOf(doc)
      .slice(0, p.line - 1)
      .reduce((n, s) => n + s.length + 1, 0) + p.ch
  );
}
function position(doc: string, at: number): Pos {
  const before = doc.slice(0, at).split("\n");
  return { line: before.length, ch: (before.at(-1) as string).length };
}
function previous(doc: string, at: number): number {
  let prev = 0;
  for (const s of graphemes.segment(doc)) {
    if (s.index >= at) break;
    prev = s.index;
  }
  return prev;
}
function next(doc: string, at: number): number {
  for (const s of graphemes.segment(doc)) if (s.index > at) return s.index;
  return doc.length;
}

function wordCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const s of words.segment(text))
    if (s.isWordLike) counts.set(s.segment, (counts.get(s.segment) ?? 0) + 1);
  return counts;
}

// Count only line-kind syntax, not punctuation among words. A numbered list's number is immaterial.
function markOf(line: string): string {
  const s = line.trimStart();
  if (/^[-+*] \[[ xX]\](?:\s|$)/.test(s)) return "task";
  if (/^#{1,6}(?:\s|$)/.test(s)) return s.match(/^#+/)?.[0] ?? "";
  if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(s)) return "rule";
  if (/^[-+*]\s/.test(s)) return "bullet";
  if (/^\d+[.)]\s/.test(s)) return "numbered";
  if (/^>/.test(s)) return "quote";
  if (/^(?:`{3,}|~{3,})/.test(s)) return "code";
  if (/^\|/.test(s)) return "table";
  if (/^(?:={1,}|-{2,})\s*$/.test(s)) return "underline";
  return "";
}
function markCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of linesOf(text)) {
    const mark = markOf(line);
    if (mark) counts.set(mark, (counts.get(mark) ?? 0) + 1);
  }
  return counts;
}

type State = {
  text: string;
  // Original line per UTF-16 unit, retained across edits for untouched-line checks.
  origin: number[];
  touched: Set<number>;
  cursor: number;
  anchor: number;
};
const copy = (s: State): State => ({
  ...s,
  origin: [...s.origin],
  touched: new Set(s.touched),
});

/**
 * Text invariants, not an exact editor oracle: compare word multiplicities after covered deletions,
 * line-kind marks and original lines outside edit ranges. Whitespace on edited lines is free.
 * Positions use the same snapping as the walker. An explicit selection applies to the next
 * insertion (including type/paste/IME with an at); a positioned key clears that selection.
 * Undo/redo here use one recorded mutation per step. The browser owns typing-group assertions.
 */
export function checkSaved(before: string, steps: Step[], after: string): Problem[] {
  const original = linesOf(before);
  const text = normal(before);
  let line = 1;
  let state: State = {
    text,
    origin: text.split("").map((c) => {
      const here = line;
      if (c === "\n") line++;
      return here;
    }),
    touched: new Set(),
    cursor: 0,
    anchor: 0,
  };
  const undo: State[] = [];
  const redo: State[] = [];
  const touch = (from: number, to: number) => {
    // Include both ends, including an empty original line's newline or the final empty line.
    for (let i = from; i <= to; i++) {
      const origin = state.origin[i] ?? state.origin[i - 1];
      if (origin !== undefined) state.touched.add(origin);
    }
    if (!state.text.length) state.touched.add(1);
    if (to === state.text.length && state.text.endsWith("\n")) state.touched.add(original.length);
  };
  const change = (from: number, to: number, insert: string) => {
    insert = normal(insert);
    if (state.text.slice(from, to) === insert) return;
    undo.push(copy(state));
    redo.length = 0;
    touch(from, to);
    const origin = state.origin[from] ?? state.origin[from - 1] ?? 1;
    state.text = state.text.slice(0, from) + insert + state.text.slice(to);
    state.origin.splice(from, to - from, ...Array<number>(insert.length).fill(origin));
    state.cursor = from + insert.length;
    state.anchor = state.cursor;
  };
  const range = () =>
    [Math.min(state.cursor, state.anchor), Math.max(state.cursor, state.anchor)] as const;

  for (const step of steps) {
    if (step.kind === "undo" || step.kind === "redo") {
      const from = step.kind === "undo" ? undo : redo;
      const to = step.kind === "undo" ? redo : undo;
      const saved = from.pop();
      if (saved) {
        to.push(copy(state));
        state = saved;
      }
      continue;
    }
    if (step.kind === "select") {
      state.anchor = offset(state.text, step.anchor);
      state.cursor = offset(state.text, step.head);
      continue;
    }
    if (step.kind === "lineStart") {
      const from = offset(state.text, { line: step.line, ch: 0 });
      if (step.op === "type") change(from, from, step.mark);
      else if (state.text.startsWith(step.mark, from)) change(from, from + step.mark.length, "");
      continue;
    }
    if (step.kind !== "key") {
      if (state.anchor === state.cursor) state.cursor = state.anchor = offset(state.text, step.at);
      change(...range(), step.kind === "ime" ? step.commit : step.text);
      continue;
    }
    if (step.at) state.cursor = state.anchor = offset(state.text, step.at);
    const [from, to] = range();
    const p = position(state.text, state.cursor);
    switch (step.key) {
      case "Backspace":
        change(from === to ? previous(state.text, from) : from, to, "");
        break;
      case "Delete":
        change(from, from === to ? next(state.text, to) : to, "");
        break;
      case "Enter": {
        const start = offset(state.text, { line: p.line, ch: 0 });
        const row = linesOf(state.text)[p.line - 1] ?? "";
        const prefix = /^(\s*(?:[-+*] \[[ xX]\] |[-+*] |\d+[.)] |> ))/.exec(row)?.[0] ?? "";
        if (prefix && row.trim() === prefix.trim()) change(start, start + row.length, "");
        else if (from === to && prefix && p.ch <= prefix.length) change(start, start, "\n");
        else {
          const continued = prefix
            .replace(/\[[xX]\]/, "[ ]")
            .replace(/\d+(?=[.)] )/, (n) => String(Number(n) + 1));
          change(from, to, `\n${continued}`);
        }
        break;
      }
      case "Tab":
      case "Shift+Tab": {
        const row = linesOf(state.text)[p.line - 1] ?? "";
        if (step.key === "Tab" && from === to && !/^\s*(?:>\s*)*(?:[-+*] |\d+[.)] )/.test(row)) {
          change(from, to, "\t");
          break;
        }
        const anchor = position(state.text, state.anchor);
        const cursor = position(state.text, state.cursor);
        const first = position(state.text, from).line;
        const end = position(state.text, to);
        const last = end.ch === 0 && to > from ? end.line - 1 : end.line;
        const rows = linesOf(state.text);
        const start = offset(state.text, { line: first, ch: 0 });
        const finish = offset(state.text, { line: last, ch: (rows[last - 1] ?? "").length });
        const shifts = new Map<number, number>();
        const replacement = rows
          .slice(first - 1, last)
          .map((text, i) => {
            const remove = /^(?:\t| {1,2})/.exec(text)?.[0].length ?? 0;
            const shift = step.key === "Tab" ? 2 : -remove;
            shifts.set(first + i, shift);
            return shift > 0 ? `  ${text}` : text.slice(remove);
          })
          .join("\n");
        change(start, finish, replacement);
        const moved = (pos: Pos) =>
          offset(state.text, {
            line: pos.line,
            ch: Math.max(0, pos.ch + (shifts.get(pos.line) ?? 0)),
          });
        state.anchor = moved(anchor);
        state.cursor = moved(cursor);
        break;
      }
      case "ArrowUp":
        state.cursor = state.anchor = offset(state.text, { line: p.line - 1, ch: p.ch });
        break;
      case "Meta+ArrowDown":
        state.cursor = state.anchor = state.text.length;
        break;
      case "Shift+ArrowLeft":
        state.cursor = previous(state.text, state.cursor);
        break;
    }
  }

  const problems: Problem[] = [];
  const expectedWords = wordCounts(state.text);
  const actualWords = wordCounts(normal(after));
  const obligations = new Set([...expectedWords.keys(), ...actualWords.keys()]);
  for (const word of obligations) {
    const expected = expectedWords.get(word) ?? 0;
    const actual = actualWords.get(word) ?? 0;
    if (actual !== expected)
      problems.push({
        rule: "words",
        message: `${JSON.stringify(word)} occurs ${actual} times; expected ${expected}.`,
      });
  }
  const allowed = markCounts(state.text);
  for (const [mark, count] of markCounts(after)) {
    if (count > (allowed.get(mark) ?? 0))
      problems.push({
        rule: "marks",
        message: `Unasked ${mark} mark (${count} present, ${allowed.get(mark) ?? 0} allowed).`,
      });
  }
  // Line positions follow inserted/deleted newlines through the origin tape, not the old numbers.
  const actualLines = linesOf(after);
  let at = 0;
  linesOf(state.text).forEach((row, i) => {
    const origin = state.origin[at] ?? (at === state.text.length ? original.length : undefined);
    if (
      origin !== undefined &&
      !state.touched.has(origin) &&
      actualLines[i] !== original[origin - 1]
    ) {
      problems.push({
        rule: "untouched",
        message: `Original line ${origin} changed outside the edited lines.`,
        at: { line: i + 1, ch: 0 },
      });
    }
    at += row.length + 1;
  });
  if (!state.touched.size && before !== after && !problems.length)
    problems.push({ rule: "untouched", message: "The note changed without an editing step." });
  // The rules above read every line ending alike, so a note turned from CRLF to LF (or back)
  // would pass them: its ending kind is checked on its own (Claude review).
  const endings = (t: string) => (t.includes("\r\n") ? "crlf" : /\n/.test(t) ? "lf" : "none");
  const was = endings(before);
  const is = endings(after);
  if (
    was !== "none" &&
    is !== "none" &&
    (was !== is || (was === "crlf" && /(?<!\r)\n/.test(after)))
  )
    problems.push({ rule: "endings", message: `The note's line endings changed (${was} before).` });
  return problems;
}

/** Byte-exact for the JavaScript strings the file reader supplies; no newline or BOM normalisation. */
export function checkUndo(before: string, after: string): Problem[] {
  return before === after
    ? []
    : [
        {
          rule: "undo",
          message: "Undo did not restore the original text, including its line endings and BOM.",
        },
      ];
}

// Table source cells: an escaped pipe is content, even inside a code span. Other escapes stay put.
function cells(line: string): string[] {
  const parts: string[] = [];
  let cell = "";
  let slashes = 0;
  for (const char of line.trim()) {
    if (char === "|" && slashes % 2 === 0) {
      parts.push(cell.trim());
      cell = "";
    } else if (char === "|" && slashes % 2 === 1) cell = `${cell.slice(0, -1)}|`;
    else cell += char;
    slashes = char === "\\" ? slashes + 1 : 0;
  }
  parts.push(cell.trim());
  if (line.trimStart().startsWith("|")) parts.shift();
  if (/(?<!\\)(?:\\\\)*\|\s*$/.test(line)) parts.pop();
  return parts;
}

/**
 * Top-level Markdown tables in document order; row zero is the header, never the delimiter. A row
 * longer than the header keeps its extra cells (GFM drops them): the walker reads the source.
 */
export function cellText(doc: string, table: number, row: number, col: number): string {
  if (![table, row, col].every((n) => Number.isInteger(n) && n >= 0)) return "";
  const lines = linesOf(doc);
  let found = -1;
  let fence = "";
  let first = 0;
  if (lines[0]?.replace(/^\uFEFF/, "") === "---") {
    const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
    if (end >= 0) first = end + 1;
  }
  for (let i = first; i < lines.length; i++) {
    const line = lines[i] as string;
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark)
        fence = "";
      continue;
    }
    if (fence || /^ {4}|^\t/.test(line) || !line.includes("|")) continue;
    const delimiter = lines[i + 1];
    if (!delimiter) continue;
    const headings = cells(line);
    const separators = cells(delimiter);
    if (
      headings.length !== separators.length ||
      !separators.length ||
      !separators.every((s) => /^:?-+:?$/.test(s))
    )
      continue;
    found++;
    const rows = [headings];
    i += 2;
    while (
      i < lines.length &&
      (lines[i] as string).trim() &&
      !/^ {0,3}(?:#{1,6} |>|[-+*] |\d+[.)] |`{3,}|~{3,}|<|(?:-{3,}|={1,})\s*$)/.test(
        lines[i] as string,
      )
    ) {
      rows.push(cells(lines[i] as string));
      i++;
    }
    i--;
    if (found === table) return rows[row]?.[col] ?? "";
  }
  return "";
}

function edit(before: string, after: string): { start: number; removed: string; inserted: string } {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let b = before.length;
  let a = after.length;
  while (b > start && a > start && before[b - 1] === after[a - 1]) {
    b--;
    a--;
  }
  return { start, removed: before.slice(start, b), inserted: after.slice(start, a) };
}

/** Compare the smallest changed text, allowing different surrounding line/cell words. */
export function sameEdit(
  lineBefore: string,
  lineAfter: string,
  cellBefore: string,
  cellAfter: string,
): Problem[] {
  const decodePipes = (s: string) => s.replace(/\\\|/g, "|");
  const line = edit(lineBefore, lineAfter);
  const cell = edit(decodePipes(cellBefore), decodePipes(cellAfter));
  return line.removed === cell.removed &&
    line.inserted === cell.inserted &&
    (lineBefore !== decodePipes(cellBefore) || line.start === cell.start)
    ? []
    : [
        {
          rule: "same-edit",
          message: "The cell and the line did not keep the same inserted and removed text.",
        },
      ];
}
