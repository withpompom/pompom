// The cursor above a drawn block or a picture (17 November 2026, "a"): a block drawn whole
// (a table, a callout, a formula, a diagram) or a picture on a line of its own has no line of its
// own above it to write on when it starts the note or follows another block, and the editor's caret
// at the start of its source is hard to see and to reach. Up or Left from it selected, or a click in
// the space just above it, puts the cursor there, drawn as a thin line across its top; typing or an
// input method writes a paragraph before it (stayKeys.ts's guard), Enter an empty line before it,
// each one Cmd-Z. Down or Right from there selects it again; Up or Left goes on to the line before.
// A code block too (17 November 2026, "b"): Up from its first line of code, or Left from that
// line's start, goes to the cursor above it, its fence staying out of sight; Down or Right from
// there goes back to its first line of code. Down from the line above a code block still goes onto
// its fence, which then shows: the way to change it as written.
// A divider and the heading of the Echoes section too (2 December 2026, by hand: a note whose
// body was only its Echoes gave no place to write above them): a click above either put the cursor
// before its source, where a letter joined the dashes or the heading's marks and undid them.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, Prec } from "@codemirror/state";
import { EditorView, keymap, layer, RectangleMarker, type ViewUpdate } from "@codemirror/view";
import { sectionHeadingAt } from "./daysSection.ts";
import { wholeRanges } from "./drawn.ts";
import { writing } from "./focus.ts";
import { propertiesEnd } from "./rhythm.ts";
import {
  blocksStay,
  choose,
  chosen,
  gapAt,
  inEchoes,
  openedBlock,
  picked,
  pick as pickPicture,
  picturesIn,
  type Span,
  setGap,
} from "./stay.ts";

/** What the cursor above stands over: a drawn block's source, or a picture alone on its line. */
export interface GapTarget extends Span {
  /** "line": a divider, or the Echoes section's heading, a line of its own that is not words. */
  kind: "block" | "picture" | "code" | "line";
  /** Over the first picture of an album, a row of pictures on one line. */
  row?: boolean;
}

/** A fenced code block whose opening fence starts the line at `at`, with a line of code after it. */
function codeAt(state: EditorState, at: number): Span | null {
  const line = state.doc.lineAt(at);
  if (!/^ {0,3}(```|~~~)/.test(line.text) || line.number >= state.doc.lines) return null;
  for (
    let n = syntaxTree(state).resolveInner(line.from + line.text.search(/\S/) + 1, 1);
    n.parent;
    n = n.parent
  )
    if (n.name === "FencedCode") {
      // Only a block of its own, not one inside a list item (what is typed before it would join
      // the item), and with a line of code before its closing fence (Claude review).
      const next = state.doc.line(line.number + 1);
      return n.parent?.name === "Document" &&
        n.from >= line.from &&
        n.from <= line.to &&
        n.to > next.to
        ? { from: line.from, to: n.to }
        : null;
    }
  return null;
}

/**
 * A divider of the note's own (not one in a list or a quote) or the Echoes heading, on the line at
 * `at`, when it is the first block of the note's words: never a fence of the properties, and a
 * divider or the Echoes heading further down keeps its clicks as they were (Claude review).
 */
function lineAt0(state: EditorState, at: number): Span | null {
  const line = state.doc.lineAt(at);
  const words = propertiesEnd(state);
  if (line.from < words || state.sliceDoc(words, line.from).trim()) return null;
  if (sectionHeadingAt(state, line.from)) return { from: line.from, to: line.to };
  const start = line.from + line.text.search(/\S|$/);
  for (let n = syntaxTree(state).resolveInner(start, 1); n.parent; n = n.parent)
    if (n.name === "HorizontalRule")
      return n.parent.name === "Document" && n.from === start && n.to === line.to
        ? { from: line.from, to: line.to }
        : null;
  return null;
}

/** The block or the picture whose source starts at a position, if the cursor above may stand there. */
export function gapTarget(state: EditorState, at: number): GapTarget | null {
  if (at < 0 || at > state.doc.length) return null;
  const line = state.doc.lineAt(at);
  if (line.from !== at) return null;
  // Nothing is written between the Echoes section's own lines: only above its heading.
  if (inEchoes(state, at) && !sectionHeadingAt(state, at)) return null;
  const block = wholeRanges(state).find((r) => r.from === at);
  if (block && state.doc.lineAt(block.to).to === block.to) return { ...block, kind: "block" };
  const code = codeAt(state, at);
  if (code) return { ...code, kind: "code" };
  const own = lineAt0(state, at);
  if (own) return { ...own, kind: "line" };
  const source = line.text.trimEnd();
  if (!source.startsWith("!")) return null;
  const pics = picturesIn(state, line.from, line.to);
  const pic = pics.find((p) => p.from === line.from && p.to === line.from + source.length);
  if (pic) return { ...pic, kind: "picture" };
  const first = pics[0];
  // A picture of the row shown as written: words being changed, not a row to stand above. The cursor
  // at its start went above it, and what was typed there with it (Show the source, 17 December 2026).
  const open = state.field(openedBlock, false);
  if (open && state.doc.lineAt(open.from).from === line.from) return null;
  return first && first.from === line.from && rowOf(state, line.from, line.to, pics)
    ? { ...first, kind: "picture", row: true }
    : null;
}

/** A line of two or more pictures and nothing else, drawn as one row (an album). */
function rowOf(state: EditorState, from: number, to: number, pics: Span[]): boolean {
  if (pics.length < 2) return false;
  let at = from;
  for (const p of pics) {
    if (state.sliceDoc(at, p.from).trim()) return false;
    at = p.to;
  }
  return !state.sliceDoc(at, to).trim();
}

/**
 * The row of pictures the cursor stands at the start of, by itself: a click on the blank line before
 * a row leaves it there without the cursor above. What is written there goes above the row too.
 */
export function rowAtCursor(state: EditorState): GapTarget | null {
  const sel = state.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return null;
  const t = gapTarget(state, sel.main.head);
  return t?.row ? t : null;
}

/** A line holding one picture or a row of them, and nothing else. */
export function onlyPictures(state: EditorState, line: { from: number; to: number }): boolean {
  const pics = picturesIn(state, line.from, line.to);
  const one = pics.length === 1 ? pics[0] : undefined;
  return one
    ? state.sliceDoc(line.from, line.to).trim() === state.sliceDoc(one.from, one.to)
    : rowOf(state, line.from, line.to, pics);
}

/**
 * The cursor come to rest at an album's start by any means but a click (Enter or Backspace at its
 * top edge, a jump): the cursor above it, since the row's own caret has no height to be drawn with
 * (found by the block matrix, 19 November 2026).
 */
const rowGap = EditorState.transactionExtender.of((tr) => {
  // Only where the cursor was put (a key, a jump, undo): a change from elsewhere leaves a caret a
  // click left there as it was, and an input method's word in the making is never touched.
  if (!tr.selection && !tr.isUserEvent("undo") && !tr.isUserEvent("redo")) return null;
  if (tr.isUserEvent("input.type.compose")) return null;
  if (tr.effects.some((e) => e.is(setGap)) || tr.isUserEvent("select.pointer")) return null;
  const state = tr.state;
  if (!state.facet(blocksStay) || state.field(writing, false) !== true) return null;
  const sel = state.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return null;
  const at = sel.main.head;
  if (state.field(gapAt, false) === at) return null;
  const t = gapTarget(state, at);
  // A line (a divider, the Echoes heading) starting the words, after an undo or a redo put the
  // cursor back at its start: the cursor above it again, as before the words typed there (Claude
  // review). A key that moves there keeps its caret (18 November 2026: Down from a first-line
  // rule goes on to the next line).
  const back = tr.isUserEvent("undo") || tr.isUserEvent("redo");
  return t?.row || (back && t?.kind === "line") ? { effects: setGap.of(at) } : null;
});

const stayOn = (view: EditorView) =>
  view.state.facet(blocksStay) && view.state.field(writing, false) === true;

/** The block selected whole, or the picture selected by a click, that the cursor above may stand over. */
function selectedTarget(state: EditorState): GapTarget | null {
  const sel = state.selection;
  if (sel.ranges.length > 1) return null;
  const c = state.field(chosen, false);
  if (c && sel.main.from === c.from && sel.main.to === c.to) {
    const t = gapTarget(state, c.from);
    return t?.kind === "block" && t.to === c.to ? t : null;
  }
  const p = state.field(picked, false);
  if (p && sel.main.empty && sel.main.head === p.to) {
    const t = gapTarget(state, state.doc.lineAt(p.from).from);
    return t?.kind === "picture" && !t.row && t.from === p.from ? t : null;
  }
  return null;
}

/**
 * Scrolled to with room for the thin line, drawn up to 11 px from what it stands over: a key that
 * came to a picture filling the window left the line just under the window's bottom (found by the
 * block matrix, 19 November 2026).
 */
export const lineInView = (at: number) =>
  EditorView.scrollIntoView(at, { y: "nearest", yMargin: PICTURE_AWAY + 15 });

/** The cursor above a block or a picture, its line drawn and the editor's caret hidden. */
export function gapSpec(at: number, byKey = true) {
  return {
    selection: { anchor: at },
    // A key scrolls with room for the line; a click leaves the page where it is (rule 15).
    effects: byKey ? [setGap.of(at), lineInView(at)] : setGap.of(at),
    scrollIntoView: true,
    userEvent: "select",
  } as const;
}

/**
 * After the cursor was put at a place by a click outside the lines (the space above the note's first
 * line, LiveEditor.tsx): the cursor above, when a block or a picture starts there.
 */
export function gapIfThere(view: EditorView): void {
  const sel = view.state.selection;
  if (!view.state.facet(blocksStay) || sel.ranges.length > 1) return;
  // A block drawn whole that the cursor arrived at is selected by stayKeys.ts's landing: the cursor
  // above it instead, as for a picture (Claude review).
  const c = view.state.field(chosen, false);
  const at = sel.main.empty
    ? sel.main.head
    : c && c.from === sel.main.from && c.to === sel.main.to
      ? c.from
      : -1;
  if (gapTarget(view.state, at)) view.dispatch(gapSpec(at, false));
}

/** Up or Left: from a selected block or picture to the cursor above it; from there, the line before. */
function before(view: EditorView): boolean {
  if (!stayOn(view)) return false;
  const at = view.state.field(gapAt, false);
  if (at !== null && at !== undefined) {
    // At the note's start there is nothing before it: the cursor stays.
    if (at === 0) return true;
    view.dispatch({ selection: { anchor: at - 1 }, scrollIntoView: true, userEvent: "select" });
    return true;
  }
  const t = selectedTarget(view.state);
  if (!t) return false;
  view.dispatch(gapSpec(t.from));
  return true;
}

/**
 * Up from a code block's first line of code (from its first visual row), or Left from that line's
 * start: the cursor above the block, its fence staying out of sight.
 */
function aboveCode(view: EditorView, up: boolean): boolean {
  if (!stayOn(view)) return false;
  const sel = view.state.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return false;
  const at = view.state.field(gapAt, false);
  if (at !== null && at !== undefined) return false;
  const line = view.state.doc.lineAt(sel.main.head);
  if (line.number < 2) return false;
  const fence = view.state.doc.line(line.number - 1);
  const t = gapTarget(view.state, fence.from);
  if (t?.kind !== "code") return false;
  if (up) {
    // Within a long first line that wraps, Up moves along it first.
    if (view.moveVertically(sel.main, false).head >= line.from) return false;
  } else if (sel.main.head !== line.from) return false;
  view.dispatch(gapSpec(t.from));
  return true;
}

/** Down or Right from the cursor above: the block or the picture under it, selected. */
function onto(view: EditorView, right = false): boolean {
  if (!stayOn(view)) return false;
  const at = view.state.field(gapAt, false);
  if (at === null || at === undefined) return false;
  const t = gapTarget(view.state, at);
  if (!t) return false;
  // Over an album: Down goes on to the line after it, as past any line; Right selects its first
  // picture, the first step through the row (21 December 2026: it went past them all); a letter typed
  // with it selected goes after the row.
  if (t.row && !right) {
    const line = view.state.doc.lineAt(t.from);
    view.dispatch({
      selection: { anchor: Math.min(line.to + 1, view.state.doc.length) },
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  }
  if (t.kind === "line") {
    // Past the Echoes heading, Pompom's scaffolding and no place to write in: a letter at its end
    // would change its words and the section would no longer be known (review of a-echoes-top).
    // A divider: onto its source, as onto a code block's.
    const past = sectionHeadingAt(view.state, t.from)
      ? Math.min(view.state.doc.lineAt(t.from).to + 1, view.state.doc.length)
      : t.to;
    view.dispatch({ selection: { anchor: past }, scrollIntoView: true, userEvent: "select" });
    return true;
  }
  if (t.kind === "code") {
    view.dispatch({
      selection: { anchor: view.state.doc.lineAt(t.from).to + 1 },
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  }
  view.dispatch(
    t.kind === "block"
      ? {
          selection: { anchor: t.from, head: t.to },
          effects: choose.of({ from: t.from, to: t.to }),
          scrollIntoView: true,
          userEvent: "select",
        }
      : {
          selection: { anchor: t.to },
          effects: pickPicture.of({ from: t.from, to: t.to }),
          scrollIntoView: true,
          userEvent: "select",
        },
  );
  return true;
}

/**
 * A divider of dashes alone (`---`, not `- - -` or `***`): under a line of words it would be read as
 * that line's heading underline, so an empty line opened before it keeps a blank line between
 * (review of a-echoes-top, 4 December 2026).
 */
export function underlineIfJoined(state: EditorState, t: GapTarget): boolean {
  return t.kind === "line" && /^ {0,3}-+[ \t]*$/.test(state.doc.lineAt(t.from).text);
}

/**
 * Enter at the cursor above: an empty line before the block, the cursor on it; before a divider of
 * dashes, a blank line too, so what is typed there never makes the divider a heading's underline.
 */
function enter(view: EditorView): boolean {
  if (!stayOn(view) || view.state.readOnly) return false;
  const at = view.state.field(gapAt, false);
  const t = at === null || at === undefined ? null : gapTarget(view.state, at);
  if (at === null || at === undefined || !t) return false;
  const brk = view.state.lineBreak;
  view.dispatch({
    changes: { from: at, insert: underlineIfJoined(view.state, t) ? brk + brk : brk },
    selection: { anchor: at },
    scrollIntoView: true,
    userEvent: "input",
    annotations: isolateHistory.of("before"),
    // Past the guard, which would treat it as typing at the block.
    filter: false,
  });
  return true;
}

/**
 * Backspace and Delete at the cursor above, which never reach into the block's hidden source (a
 * code block's fence, Claude review). Backspace takes a blank line above away, the block moving up
 * with the cursor over it; with words or nothing above, the cursor goes to the line before.
 * Delete selects the block or the picture, as from beside it; before a code block it does nothing.
 */
function erase(view: EditorView, dir: -1 | 1): boolean {
  if (!stayOn(view) || view.state.readOnly) return false;
  const at = view.state.field(gapAt, false);
  if (at === null || at === undefined) return false;
  const t = gapTarget(view.state, at);
  if (!t) return false;
  if (dir > 0) {
    // Before an album, as before a code block or a line, Delete does nothing: no one picture is its own.
    if (t.kind !== "code" && t.kind !== "line" && !t.row) onto(view);
    return true;
  }
  if (at === 0) return true;
  const above = view.state.doc.lineAt(at - 1);
  if (!above.text.trim()) {
    view.dispatch({
      changes: { from: above.from, to: at },
      selection: { anchor: above.from },
      effects: setGap.of(above.from),
      userEvent: "delete",
      scrollIntoView: true,
      // Past the guard, which would select the block.
      filter: false,
    });
    return true;
  }
  view.dispatch({ selection: { anchor: at - 1 }, scrollIntoView: true, userEvent: "select" });
  return true;
}

const keys = Prec.highest(
  keymap.of([
    { key: "ArrowUp", run: (v) => before(v) || aboveCode(v, true) },
    { key: "ArrowLeft", run: (v) => before(v) || aboveCode(v, false) },
    { key: "ArrowDown", run: (v) => onto(v) },
    { key: "ArrowRight", run: (v) => onto(v, true) },
    { key: "Enter", run: enter },
    { key: "Backspace", run: (v) => erase(v, -1) },
    { key: "Delete", run: (v) => erase(v, 1) },
  ]),
);

/** The element the cursor above is drawn over: the drawn block, or the picture. */
function targetElement(view: EditorView, t: GapTarget): HTMLElement | null {
  if (t.kind === "block")
    return view.contentDOM.querySelector<HTMLElement>(
      `.cm-lp-drawn:not(.cm-lp-drawn-inline)[data-from="${t.from}"]`,
    );
  const { node } = view.domAtPos(t.from);
  const el = node instanceof HTMLElement ? node : node.parentElement;
  const line = el?.closest<HTMLElement>(".cm-line");
  // A code block: its shut fence, the box's top edge.
  if (t.kind === "code") return line ?? null;
  // The Echoes heading, or a divider being written: its line; a divider at rest is drawn whole in
  // place of its line (rhythm.ts).
  if (t.kind === "line")
    return (
      line ??
      [...view.contentDOM.querySelectorAll<HTMLElement>("hr.cm-lp-hr")].find(
        (hr) => view.posAtDOM(hr) === t.from,
      ) ??
      null
    );
  // The picture, or the quiet card drawn in its place when its file will not load (Claude review).
  const box = line?.querySelector<HTMLElement>(".cm-lp-picture");
  return (
    box?.querySelector<HTMLElement>("img") ??
    (box?.firstElementChild as HTMLElement | null) ??
    box ??
    null
  );
}

/**
 * Words typed at the cursor above, or at a row's start without it (the browser wrote them into the
 * row's line): in at its place, and the guard (stayKeys.ts) puts them before it.
 */
function typeAtGap(view: EditorView, text: string, e: Event): boolean {
  if (!stayOn(view) || view.state.readOnly) return false;
  const at = view.state.field(gapAt, false) ?? rowAtCursor(view.state)?.from;
  if (at === undefined) return false;
  if (!gapTarget(view.state, at)) return false;
  e.preventDefault();
  view.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: "input.type",
    scrollIntoView: true,
  });
  return true;
}

/**
 * Where what the cursor above stands over starts, for a click and for the thin line: the box's top,
 * but for a line that draws its room inside itself (the Echoes heading's padding, with its hairline
 * 12 px down, styles.css), the hairline; a click anywhere in that room is a click above it.
 */
function topOf(el: HTMLElement): { top: number; line: number; until: number } {
  const top = el.getBoundingClientRect().top;
  if (!el.classList.contains("cm-days-heading")) return { top, line: top, until: top };
  const room = Number.parseFloat(getComputedStyle(el).paddingTop) || 0;
  return { top, line: top + Math.min(12, room), until: top + room };
}

/** How far above the block's top the line sits: clear of a selected block's outline. */
const ABOVE = 4;
/** How far from a picture the line sits: apart from its edge and its ring, so it reads as a cursor. */
const PICTURE_AWAY = 9;

/**
 * Words typed with a picture of a row selected: the browser has no place in the page between two
 * pictures, so it dropped them (17 December 2026). In here, and the guard puts them after the row.
 */
function typeAtRow(view: EditorView, text: string, e: Event): boolean {
  const { state } = view;
  const p = state.field(picked, false);
  const sel = state.selection;
  if (!p || !stayOn(view) || state.readOnly) return false;
  if (sel.ranges.length > 1 || !sel.main.empty || sel.main.head !== p.to) return false;
  const line = state.doc.lineAt(p.to);
  if (picturesIn(state, line.from, line.to).length < 2 || !onlyPictures(state, line)) return false;
  e.preventDefault();
  view.dispatch({
    changes: { from: p.to, insert: text },
    selection: { anchor: p.to + text.length },
    userEvent: "input.type",
    scrollIntoView: true,
  });
  return true;
}

/**
 * A press in the space just above a block or a picture (its top margin, the editor's padding above
 * the note's first line): the cursor above it, not a place in the line before.
 */
const press = EditorView.domEventHandlers({
  // A key that writes a character, at the cursor above: there is no place in the page for the
  // browser to put it, so it goes in here, and the guard puts it before the block.
  keydown(e, view) {
    // AltGr (Ctrl and Alt on Windows and Linux) types characters such as @ and { on many layouts.
    const altGr = e.getModifierState?.("AltGraph") === true;
    if (e.isComposing || e.keyCode === 229 || e.metaKey || (e.ctrlKey && !altGr)) return false;
    if ([...e.key].length !== 1) return false;
    return typeAtGap(view, e.key, e) || typeAtRow(view, e.key, e);
  },
  // Text that comes with no key of its own: the emoji viewer, dictation, a character palette.
  beforeinput(e, view) {
    if (e.inputType !== "insertText" || !e.data) return false;
    return typeAtGap(view, e.data, e) || typeAtRow(view, e.data, e);
  },
  mousedown(e, view) {
    if (e.defaultPrevented) return false;
    if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.detail > 1)
      return false;
    if (!view.state.facet(blocksStay)) return false;
    if (!stayOn(view)) {
      // At rest the press is the resting page's (resting.ts): it starts writing at the place on
      // release. A press above a block, or in the Echoes heading's room, then takes the cursor above
      // it, as while writing (2 December 2026: the room above the Echoes started no line).
      // Only for a line (the Echoes heading, a divider), so clicks at rest elsewhere stay as they were.
      onRelease?.();
      onRelease = null;
      const at = pressedAbove(view, e);
      if (at === null || gapTarget(view.state, at)?.kind !== "line") return false;
      const doc = view.state.doc;
      // This press's release only: the next press, wherever it is, forgets it (a release outside
      // the window never comes), and a note changed meanwhile has no `at` to trust (Claude review).
      const up = () => {
        forget();
        setTimeout(() => {
          const now = view.state.doc;
          const r = view.state.selection.main;
          if (
            (now === doc || now.eq(doc)) &&
            stayOn(view) &&
            r.empty &&
            // Where the release put it: the block's line, or the line just before it.
            [0, 1].includes(now.lineAt(at).number - now.lineAt(r.head).number) &&
            gapTarget(view.state, at)
          )
            view.dispatch(gapSpec(at, false));
        }, 0);
      };
      const forget = () => {
        document.removeEventListener("mouseup", up, true);
        document.removeEventListener("mousedown", forget, true);
        if (onRelease === forget) onRelease = null;
      };
      document.addEventListener("mouseup", up, true);
      setTimeout(() => {
        if (onRelease === forget) document.addEventListener("mousedown", forget, true);
      }, 0);
      onRelease = forget;
      return false;
    }
    const at = pressedAbove(view, e);
    if (at === null) return false;
    e.preventDefault();
    view.dispatch(gapSpec(at, false));
    view.focus();
    return true;
  },
});

/** The release a press at rest above a line waits for, forgotten by the next press. */
let onRelease: (() => void) | null = null;

/** Where a press above a block (or in the room the Echoes heading draws inside itself) puts the cursor above. */
function pressedAbove(view: EditorView, e: MouseEvent): number | null {
  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  const line = view.state.doc.lineAt(pos);
  const candidates = [line.from];
  if (line.number < view.state.doc.lines) candidates.push(line.to + 1);
  for (const at of candidates) {
    const t = gapTarget(view.state, at);
    if (!t) continue;
    const el = targetElement(view, t);
    if (!el) continue;
    // A picture whose source shows on its line: a click on that source is a click in its words,
    // the cursor where it lands (the picture's top sits within reach just under the source).
    if (t.kind === "picture" && el.closest(".cm-line")?.querySelector(".cm-lp-editing-link"))
      continue;
    const { top, until } = topOf(el);
    // Within a short reach above its top (or in the room it draws inside itself), and not on the
    // words of the line before.
    if (e.clientY >= until || e.clientY < top - 16) continue;
    if (at !== line.from && e.clientY <= view.lineBlockAt(pos).bottom + view.documentTop) continue;
    return at;
  }
  return null;
}

/**
 * Where the thin line goes: across the top of what the cursor above stands over, or under a picture
 * alone on its line that is selected, the cursor after it (18 November 2026: the picture shows
 * selected "plus the thin gap cursor where typing would land").
 */
function lineAt(state: EditorState): { t: GapTarget; under: boolean } | null {
  const at = state.field(gapAt, false);
  if (at !== null && at !== undefined) {
    const t = gapTarget(state, at);
    return t ? { t, under: false } : null;
  }
  const t = selectedTarget(state);
  return t?.kind === "picture" ? { t, under: true } : null;
}

/** The thin line across the top or under, as wide as the note's lines, drawn where the caret would be. */
const drawn = layer({
  above: true,
  class: "cm-lp-gap-layer",
  update: (u: ViewUpdate) => {
    const was = u.startState.field(gapAt, false) ?? u.startState.field(picked, false);
    const now = u.state.field(gapAt, false) ?? u.state.field(picked, false);
    // Nothing to draw before or after: no measuring on every key (the typing budget).
    if ((was === null || was === undefined) && (now === null || now === undefined)) return false;
    return (
      was !== now ||
      u.selectionSet ||
      u.docChanged ||
      u.geometryChanged ||
      u.viewportChanged ||
      u.focusChanged
    );
  },
  markers(view) {
    const place = view.hasFocus ? lineAt(view.state) : null;
    const t = place?.t;
    const el = t && targetElement(view, t);
    if (!place || !el) return [];
    const box = el.getBoundingClientRect();
    const scroller = view.scrollDOM.getBoundingClientRect();
    const left = scroller.left - view.scrollDOM.scrollLeft * view.scaleX;
    const top = scroller.top - view.scrollDOM.scrollTop * view.scaleY;
    const lines = view.contentDOM.querySelector<HTMLElement>(".cm-line") ?? view.contentDOM;
    const row = lines.getBoundingClientRect();
    const style = getComputedStyle(lines);
    const from = row.left + (Number.parseFloat(style.paddingLeft) || 0);
    const to = row.right - (Number.parseFloat(style.paddingRight) || 0);
    // Clear of a picture's ring (drawn selected with it): apart from it, so it reads as a cursor.
    const away = t.kind === "picture" ? PICTURE_AWAY : ABOVE;
    // As wide as the note's lines, and never narrower than what it stands over. Over a picture, as
    // wide as the picture, so it reads as the picture's (19 November 2026, through Desk: the
    // line ran past a tall picture's edge).
    const pic = t.kind === "picture";
    const x = pic ? box.left : Math.min(from, box.left);
    const width = (pic ? box.right : Math.max(to, box.right)) - x;
    return [
      new RectangleMarker(
        "cm-lp-gap-cursor",
        (x - left) / view.scaleX,
        // Never above the scroller's own top, which would hide it: at the note's start it lies
        // along the picture's or the block's top edge.
        place.under
          ? (box.bottom + away - 1 - top) / view.scaleY
          : Math.max(view.scrollDOM.scrollTop, (topOf(el).line - away - 1 - top) / view.scaleY),
        width / view.scaleX,
        2,
      ),
    ];
  },
});

/** While the cursor above shows, the editor's own caret is not drawn. */
const hideCaret = EditorView.editorAttributes.compute([gapAt], (state) => {
  const at = state.field(gapAt, false);
  const none: Record<string, string> = {};
  return at === null || at === undefined ? none : { class: "cm-lp-gap-on", "data-gap": String(at) };
});

export function gapCursor(): Extension {
  return [gapAt, keys, Prec.highest(press), drawn, hideCaret, rowGap];
}
