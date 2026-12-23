// The note's sections as Contents needs them: the headings kept current without reading the whole
// note on each key, folds driven from outside the editor, and level changes. A section runs from
// its heading to the next heading of the same level or higher, subsections included.
import { isolateHistory } from "@codemirror/commands";
import { foldable, foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import { type ChangeSet, type EditorState, Prec, type TransactionSpec } from "@codemirror/state";
import { type EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { keysHere } from "../keysHere.ts";
import { foldedAt, parsedTo } from "./folds.ts";
import { control } from "./resting.ts";
import { noteTitle } from "./rhythm.ts";

export interface Heading {
  /** 1-based line in the note. */
  line: number;
  /** Where the heading starts in the text. */
  from: number;
  /** As written, for matching heading links. */
  text: string;
  /** As a reader sees it: the words without their markdown, for the contents. */
  label: string;
  level: number;
  /** Something under it to fold. */
  foldable: boolean;
  /** Folded in the editor now. */
  folded: boolean;
}

/** The words of a heading's line, without its marks. */
export const headingText = (line: string) => line.replace(/^\s*#+\s*/, "").replace(/\s+#+\s*$/, "");

/** Where a heading's section ends: the start of the next heading at its level or higher. */
export function sectionEnd(heads: readonly Heading[], i: number, docLength: number): number {
  const level = (heads[i] as Heading).level;
  for (let j = i + 1; j < heads.length; j++) {
    const h = heads[j] as Heading;
    if (h.level <= level) return h.from;
  }
  return docLength;
}

/** The index of the heading after the last one in a section (the first of the next section). */
export function sectionNext(heads: readonly Heading[], i: number): number {
  const level = (heads[i] as Heading).level;
  let j = i + 1;
  while (j < heads.length && (heads[j] as Heading).level > level) j++;
  return j;
}

/** What is in a section: its own words up to the next heading of any level, in characters. */
export function ownSizes(heads: readonly Heading[], docLength: number): number[] {
  return heads.map((h, i) => {
    const next = heads[i + 1]?.from ?? docLength;
    return Math.max(0, next - h.from);
  });
}

/** Whether there is anything under a heading to fold. */
export function hasBody(state: EditorState, lineTo: number, end: number): boolean {
  for (let at = lineTo; at < end; at += 400)
    if (/\S/.test(state.sliceDoc(at, Math.min(end, at + 400)))) return true;
  return false;
}

/** The headings' folded marks, from the editor's folds. */
export function withFolds(state: EditorState, heads: Heading[]): Heading[] {
  const starts = new Set<number>();
  foldedRanges(state).between(0, state.doc.length, (from) => void starts.add(from));
  let changed = false;
  const next = heads.map((h) => {
    const folded = starts.has(state.doc.lineAt(h.from).to);
    if (folded === h.folded) return h;
    changed = true;
    return { ...h, folded };
  });
  return changed ? next : heads;
}

// ---------------------------------------------------------------------------------------------
// Keeping the headings current while typing.

/** Lines whose change can make or unmake a heading, or hide one inside a code block. */
const RISKY =
  /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(?:#{1,6}(?:\s|$)|`{3}|~{3})|^\s{0,3}(?:=+|-+|\*{3,}|_{3,})\s*$|^\s{0,3}</;
const UNDERLINE = /^\s{0,3}(?:=+|-+)\s*$/;

/**
 * What an edit does to the headings: "moved" (only their positions change, which mapping through
 * the change gives) or "again" (read the note again). Only changes to lines that look like a
 * heading, a fence or an underline, or that span many lines, need the whole note read again, so
 * typing a line of ordinary words costs the list nothing.
 */
export function outlineChange(
  u: Pick<ViewUpdate, "changes" | "startState" | "state">,
): "moved" | "again" {
  let again = false;
  const look = (state: EditorState, from: number, to: number) => {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    if (last - first > 20) return true;
    for (let n = first; n <= last; n++) if (RISKY.test(state.doc.line(n).text)) return true;
    // An underline below, or two lines down: a heading's text can run over two lines.
    for (let n = last + 1; n <= Math.min(last + 2, state.doc.lines); n++)
      if (UNDERLINE.test(state.doc.line(n).text)) return true;
    return false;
  };
  u.changes.iterChanges((fromA, toA, fromB, toB) => {
    if (!again && (look(u.startState, fromA, toA) || look(u.state, fromB, toB))) again = true;
  });
  return again ? "again" : "moved";
}

/**
 * The headings after an edit that only moved them. The heading before each change is asked again
 * whether it has anything under it to fold: words typed under an empty heading, or all of them
 * taken away.
 */
export function mapHeadings(heads: Heading[], changes: ChangeSet, state: EditorState): Heading[] {
  const out = heads.map((h) => {
    const from = changes.mapPos(h.from, 1);
    return { ...h, from, line: state.doc.lineAt(from).number };
  });
  const touched = new Set<number>();
  changes.iterChangedRanges((_fromA, _toA, fromB) => {
    const i = sectionIndexAt(out, fromB);
    if (i >= 0) touched.add(i);
  });
  for (const i of touched) {
    const h = out[i] as Heading;
    const next = out[i + 1];
    h.foldable =
      (!!next && next.level > h.level) ||
      hasBody(state, state.doc.lineAt(h.from).to, next?.from ?? state.doc.length);
  }
  return out;
}

/** The same fields in the same order: the list drawn again only when this differs. */
export const sameOutline = (a: readonly Heading[], b: readonly Heading[]) =>
  a.length === b.length &&
  a.every((h, i) => {
    const n = b[i] as Heading;
    return (
      h.level === n.level &&
      h.text === n.text &&
      h.label === n.label &&
      h.folded === n.folded &&
      h.foldable === n.foldable
    );
  });

// ---------------------------------------------------------------------------------------------
// Folds, from Contents.

/** Where the cursor goes when it was inside what is folded: the end of the heading's line. */
function leave(view: EditorView, from: number, to: number) {
  const { head } = view.state.selection.main;
  return head > from && head <= to ? { selection: { anchor: from } } : {};
}

/**
 * Fold or unfold the section under a heading; `want` forces one way. False if nothing to do. The note
 * is parsed to its end first (the section may run there: a fence opened above makes the rest code).
 */
export function foldSection(view: EditorView, line: number, want?: boolean): boolean {
  if (line < 1 || line > view.state.doc.lines) return false;
  const l = view.state.doc.line(line);
  const found = foldedAt(view.state, l.to);
  if (found && want !== true) {
    view.dispatch({ effects: unfoldEffect.of(found) });
    return true;
  }
  if (found) return false;
  if (want === false) return false;
  const range = foldable(parsedTo(view.state), l.from, l.to);
  if (!range) return false;
  view.dispatch({ effects: foldEffect.of(range), ...leave(view, range.from, range.to) });
  return true;
}

/**
 * Fold every section at a level; if all of them are folded already, unfold them. One change, so
 * one step for the arrow beside each. Returns what was done.
 */
export function foldLevel(
  view: EditorView,
  heads: readonly Heading[],
  level: number,
): "folded" | "unfolded" | null {
  const at = heads.filter((h) => h.level === level && h.foldable);
  if (!at.length) return null;
  const open = at.filter((h) => !foldedAt(view.state, view.state.doc.lineAt(h.from).to));
  if (open.length) {
    const parsed = parsedTo(view.state);
    const ranges = open
      .map((h) => {
        const l = parsed.doc.lineAt(h.from);
        return foldable(parsed, l.from, l.to);
      })
      .filter((r): r is { from: number; to: number } => !!r);
    if (!ranges.length) return null;
    const head = view.state.selection.main.head;
    const inside = ranges.find((r) => head > r.from && head <= r.to);
    view.dispatch({
      effects: ranges.map((r) => foldEffect.of(r)),
      ...(inside ? { selection: { anchor: inside.from } } : {}),
    });
    return "folded";
  }
  const effects = at.flatMap((h) => {
    const f = foldedAt(view.state, view.state.doc.lineAt(h.from).to);
    return f ? [unfoldEffect.of(f)] : [];
  });
  view.dispatch({ effects });
  return "unfolded";
}

// ---------------------------------------------------------------------------------------------
// Levels.

const ATX = /^([\s>]*(?:(?:[-*+]|\d+[.)])\s+)*)(#{1,6})(?=\s|$)/;

/** Why a section cannot change level by this step, or undefined if it can. */
export function levelOff(heads: readonly Heading[], i: number, by: -1 | 1): string | undefined {
  const h = heads[i];
  if (!h) return "Not here";
  const end = sectionNext(heads, i);
  let lo = 6;
  let hi = 1;
  for (let j = i; j < end; j++) {
    const l = (heads[j] as Heading).level;
    lo = Math.min(lo, l);
    hi = Math.max(hi, l);
  }
  if (by < 0 && lo <= 1) return "Already the top level";
  if (by > 0 && hi >= 6) return "Already as deep as it goes";
  return undefined;
}

/**
 * Raise (-1) or lower (+1) a heading and every heading under it by one level, as one change. A
 * heading underlined with = or - is written with # marks. False if it cannot.
 */
export function shiftLevel(
  view: { state: EditorState; dispatch(spec: TransactionSpec): void },
  heads: readonly Heading[],
  i: number,
  by: -1 | 1,
): boolean {
  if (view.state.readOnly || levelOff(heads, i, by)) return false;
  const doc = view.state.doc;
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let j = i; j < sectionNext(heads, i); j++) {
    const h = heads[j] as Heading;
    const line = doc.lineAt(h.from);
    const m = ATX.exec(line.text);
    if (m) {
      const marks = m[2] as string;
      const at = line.from + (m[1] as string).length;
      changes.push({ from: at, to: at + marks.length, insert: "#".repeat(h.level + by) });
      continue;
    }
    // Underlined: the text line and the line of = or - become one line of # marks.
    const under = line.number + 1 <= doc.lines ? doc.line(line.number + 1) : null;
    if (!under || !UNDERLINE.test(under.text) || !line.text.trim()) return false;
    changes.push({
      from: line.from,
      to: under.to,
      insert: `${"#".repeat(h.level + by)} ${line.text.trim()}`,
    });
  }
  // Its own step in the undo history, never joined with typing or an input method's text after it.
  view.dispatch({
    changes,
    userEvent: "input.level",
    scrollIntoView: true,
    // From Contents, at rest too.
    annotations: [isolateHistory.of("full"), control.of(true)],
  });
  return true;
}

/** The heading whose section holds a position, or -1 before the first heading. */
export function sectionIndexAt(heads: readonly Heading[], pos: number): number {
  let at = -1;
  for (let i = 0; i < heads.length; i++) {
    if ((heads[i] as Heading).from <= pos) at = i;
    else break;
  }
  return at;
}

/** A new empty heading after a section, at its level, with the cursor in it. */
export function addSectionAfter(
  view: { state: EditorState; dispatch(spec: TransactionSpec): void; focus(): void },
  heads: readonly Heading[],
  i: number,
): boolean {
  const h = heads[i];
  if (!h || view.state.readOnly) return false;
  const doc = view.state.doc;
  const end = sectionEnd(heads, i, doc.length);
  const marks = `${"#".repeat(h.level)} `;
  const before = doc.sliceString(Math.max(0, end - 2), end);
  const gap = end === 0 || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const eol = view.state.lineBreak;
  const insert =
    end === doc.length
      ? `${gap.replaceAll("\n", eol)}${marks}`
      : `${gap.replaceAll("\n", eol)}${marks}${eol}${eol}`;
  const at = end + gap.length + marks.length;
  view.dispatch({
    changes: { from: end, insert },
    selection: { anchor: at },
    scrollIntoView: true,
    userEvent: "input.section",
    // Its own step: the heading's words typed next are undone first, the new section after. Made
    // at rest too: writing starts in it.
    annotations: [isolateHistory.of("full"), control.of(true)],
  });
  view.focus();
  return true;
}

/** A link to a heading, written to the clipboard: "Copied", or why not. */
export async function copySectionLink(view: EditorView, h: Heading): Promise<string> {
  const link = `[[${view.state.facet(noteTitle)}#${h.text}]]`;
  try {
    await navigator.clipboard.writeText(link);
    return "Copied";
  } catch {
    return keysHere("Use Cmd-C");
  }
}

/**
 * Level keys in the note: Cmd-Alt-Shift-Left and Right (Ctrl-Alt-Shift on Windows). Alt-Shift with
 * the arrows selects by word on a Mac and switches the keyboard language on Windows, so neither is
 * taken. They act on the section the cursor is in.
 */
export function levelKeys(heads: () => Heading[] | null) {
  const run = (by: -1 | 1) => (view: EditorView) => {
    const h = heads();
    if (!h) return true;
    const i = sectionIndexAt(h, view.state.selection.main.head);
    if (i < 0) return false;
    shiftLevel(view, h, i, by);
    return true;
  };
  return Prec.highest(
    keymap.of([
      { key: "Mod-Alt-Shift-ArrowLeft", run: run(-1) },
      { key: "Mod-Alt-Shift-ArrowRight", run: run(1) },
    ]),
  );
}
