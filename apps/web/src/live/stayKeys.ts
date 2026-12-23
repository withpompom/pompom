// The keys and guards of drawn blocks that stay drawn (docs/code-and-pictures-plan.md, section 1),
// behind the switch piece `code-and-pictures`. A selected block: Up and Left go before it, Down and
// Right after it, Enter shows its source, Backspace and Delete take it away with the blank line
// around it. Deleting from beside a block selects it first; typing with it selected goes after it,
// past a blank line, in one change; a cursor that comes to rest inside one (Find, a link to a
// heading) opens it to its source.
import { isolateHistory, undo } from "@codemirror/commands";
import {
  EditorState,
  type Extension,
  Prec,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { blockChord } from "./blocks.ts";
import { wholeRanges } from "./drawn.ts";
import { renderNow, writing } from "./focus.ts";
import { gapCursor, gapTarget, lineInView, underlineIfJoined } from "./gapCursor.ts";
import {
  blocksStay,
  choose,
  chosen,
  echoes,
  echoRuns,
  fromCell,
  gapAt,
  inEchoes,
  openBlock,
  openedBlock,
  picked,
  pick as pickPicture,
  picturesIn,
  type Span,
  setGap,
} from "./stay.ts";

/** The selected block, when the selection is still over it whole. */
function selected(state: EditorState): Span | null {
  const c = state.field(chosen, false);
  const r = state.selection.main;
  if (!c || state.selection.ranges.length > 1 || r.from !== c.from || r.to !== c.to) return null;
  return c;
}

const selectSpec = (r: Span): TransactionSpec => ({
  selection: { anchor: r.from, head: r.to },
  effects: choose.of(r),
  scrollIntoView: true,
  userEvent: "select",
});

/**
 * Whether a blank line after the block leaves it as it is: not for a fence or raw HTML that never
 * closes, which would run on past it (CommonMark's HTML blocks of the first five kinds end only at
 * their closing mark). Pompom never adds a closing mark of its own.
 */
export function endsWhereItIs(state: EditorState, r: Span): boolean {
  const first = state.doc.lineAt(r.from).text;
  const last = state.doc.lineAt(r.to).text;
  const lines = state.doc.lineAt(r.to).number - state.doc.lineAt(r.from).number + 1;
  const fence = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(first);
  if (fence) {
    const mark = fence[1] as string;
    const close = new RegExp(`^\\s*(?:>\\s*)*${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
    return lines > 1 && close.test(last);
  }
  const html = first.trimStart();
  const ends: [RegExp, RegExp][] = [
    [/^<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
    [/^<!--/, /-->/],
    [/^<\?/, /\?>/],
    [/^<!\[CDATA\[/, /\]\]>/],
    [/^<![A-Za-z]/, />/],
  ];
  for (const [opens, closes] of ends)
    if (opens.test(html)) {
      // The closing mark on the block's last line, after where it opened.
      const tail = lines > 1 ? last : last.slice(1);
      return closes.test(tail);
    }
  return true;
}

/** Open a block to its source, the cursor at its start or end. */
const openSpec = (r: Span, at: number): TransactionSpec => ({
  selection: { anchor: at },
  effects: openBlock.of(r),
  scrollIntoView: true,
  userEvent: "select",
});

/** The drawn block whose source ends on the last line with words before a line, past blank lines. */
function blockBefore(state: EditorState, lineNo: number): Span | undefined {
  let n = lineNo - 1;
  while (n >= 1 && !state.doc.line(n).text.trim()) n--;
  if (n < 1) return undefined;
  const end = state.doc.line(n).to;
  return wholeRanges(state).find((r) => r.to === end);
}

function blockAfter(state: EditorState, lineNo: number): Span | undefined {
  let n = lineNo + 1;
  while (n <= state.doc.lines && !state.doc.line(n).text.trim()) n++;
  if (n > state.doc.lines) return undefined;
  const start = state.doc.line(n).from;
  return wholeRanges(state).find((r) => r.from === start);
}

const stayOn = (view: EditorView) =>
  view.state.facet(blocksStay) && view.state.field(writing, false) === true;

const keys = Prec.highest(
  keymap.of([
    {
      key: "ArrowUp",
      run: (view) => leave(view, -1),
    },
    {
      key: "ArrowLeft",
      run: (view) => leave(view, -1),
    },
    {
      key: "ArrowDown",
      run: (view) => leave(view, 1),
    },
    {
      key: "ArrowRight",
      run: (view) => leave(view, 1),
    },
    {
      key: "Enter",
      run: (view) => {
        const r = stayOn(view) && selected(view.state);
        if (!r) return false;
        // An echo has no source to show and nothing is written in it: it stays selected.
        if (inEchoes(view.state, r.from, r.to)) return true;
        view.dispatch(openSpec(r, r.from));
        return true;
      },
    },
    {
      key: "Escape",
      run: (view) => {
        if (!stayOn(view)) return false;
        const open = view.state.field(openedBlock, false);
        if (!open) return false;
        // Drawn again, its last drawing kept until the new one comes; selected, so a second
        // Escape puts the note at rest.
        view.dispatch({
          ...selectSpec(open),
          effects: [openBlock.of(null), choose.of(open), renderNow.of(null)],
        });
        return true;
      },
    },
    { key: "Backspace", run: (view) => remove(view, -1) },
    { key: "Delete", run: (view) => remove(view, 1) },
  ]),
);

/** From a selected block, the arrows go to the line before or after it, never into it. */
function leave(view: EditorView, dir: -1 | 1): boolean {
  const r = stayOn(view) && selected(view.state);
  if (!r) return false;
  const len = view.state.doc.length;
  if (dir < 0 ? r.from === 0 : r.to === len) return true;
  view.dispatch({
    selection: { anchor: dir < 0 ? r.from - 1 : r.to + 1 },
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

/**
 * Backspace and Delete: a selected block goes, with the blank line around it, as the block menu's
 * Delete takes it; from the start of the line after a block (past blank lines), or the end of the
 * line before one, the block is selected first.
 */
function remove(view: EditorView, dir: -1 | 1): boolean {
  if (!stayOn(view) || view.state.readOnly) return false;
  const r = selected(view.state);
  if (r) {
    if (!blockChord(view, "delete"))
      view.dispatch({ changes: { from: r.from, to: r.to }, userEvent: "delete.block" });
    return true;
  }
  const sel = view.state.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return false;
  const line = view.state.doc.lineAt(sel.main.head);
  if (dir < 0 && sel.main.head !== line.from) return false;
  if (dir > 0 && sel.main.head !== line.to) return false;
  // A blank line beside a block is only room: Backspace there takes the line, as usual.
  if (dir < 0 && !line.text.trim() && line.number < view.state.doc.lines) return false;
  const b = dir < 0 ? blockBefore(view.state, line.number) : blockAfter(view.state, line.number);
  if (!b) return false;
  view.dispatch(selectSpec(b));
  return true;
}

/** A selected block taken away with the blank lines between it and the next words, one undo. */
function removalSpec(state: EditorState, r: Span) {
  let from = r.from;
  let to = r.to;
  const last = state.doc.lineAt(r.to).number;
  let n = last + 1;
  while (n <= state.doc.lines && !state.doc.line(n).text.trim()) n++;
  if (n <= state.doc.lines) to = state.doc.line(n).from;
  else {
    let m = state.doc.lineAt(r.from).number - 1;
    while (m >= 1 && !state.doc.line(m).text.trim()) m--;
    if (m >= 1) from = state.doc.line(m).to;
    to = state.doc.length;
  }
  return {
    changes: { from, to },
    selection: { anchor: from },
    userEvent: "delete.block",
    scrollIntoView: true,
  };
}

/**
 * The guard: typing, a paste or a drop never changes a drawn block unseen, and a deletion that
 * would reach into one (a word or a line taken from beside it) selects it instead. A selection you
 * made yourself across a block still deletes as you asked; so do cut, undo and the block menu.
 */
const guard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.startState.facet(blocksStay) || tr.annotation(fromCell)) return tr;
  const input = tr.isUserEvent("input");
  const deletion =
    tr.isUserEvent("delete") && !tr.isUserEvent("delete.cut") && !tr.isUserEvent("delete.block");
  if (!input && !deletion) return tr;
  const start = tr.startState;
  // A picture on a line of its own, selected by a click: what is typed goes after its line, past a
  // blank line, as after any drawn block.
  const pic = input ? start.field(picked, false) : null;
  if (pic && start.selection.ranges.length === 1 && start.selection.main.head === pic.to) {
    const line = start.doc.lineAt(pic.to);
    let text: string | null = null;
    let at = -1;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      at = fromA === toA ? fromA : -2;
      text = inserted.sliceString(0, inserted.length, start.lineBreak);
    });
    if (at === pic.to && text !== null && line.text.trim() === start.sliceDoc(pic.from, pic.to)) {
      const insert = `${start.lineBreak}${start.lineBreak}${text}`;
      return {
        changes: { from: line.to, insert },
        selection: { anchor: line.to + start.toText(insert).length },
        scrollIntoView: true,
        userEvent: tr.annotation(Transaction.userEvent),
        annotations: isolateHistory.of("before"),
      };
    }
  }
  // At the cursor above a picture on a line of its own, a code block, a divider or the Echoes heading:
  // what is typed goes before it, as its own
  // paragraph; a line break opens an empty line before it (17 November 2026). Drawn blocks
  // take the same course below.
  const gap = input ? start.field(gapAt, false) : null;
  const above = gap !== null && gap !== undefined ? gapTarget(start, gap) : null;
  if (
    (above?.kind === "picture" || above?.kind === "code" || above?.kind === "line") &&
    start.selection.ranges.length === 1
  ) {
    let text: string | null = null;
    let at = -1;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      at = fromA === toA && at === -1 ? fromA : -2;
      text = inserted.sliceString(0, inserted.length, start.lineBreak);
    });
    if (at === above.from && text) {
      const t = text as string;
      const lineOnly = /^(?:\r?\n)+$/.test(t);
      // One line break before a divider of dashes: a blank line too (gapCursor.ts's Enter).
      const single = lineOnly && t.split("\n").length === 2 && underlineIfJoined(start, above);
      const brk = start.lineBreak;
      const insert = single ? `${brk}${brk}` : lineOnly ? t : `${t}${brk}${brk}`;
      return {
        changes: { from: above.from, insert },
        selection: { anchor: above.from + (lineOnly ? 0 : start.toText(t).length) },
        scrollIntoView: true,
        userEvent: tr.annotation(Transaction.userEvent),
        annotations: isolateHistory.of("before"),
      };
    }
  }
  const sel = start.selection;
  const many = sel.ranges.length > 1;
  // A drawn picture is one piece too: a deletion reaching it selects it first, and the next takes
  // it whole (Backspace and Delete with it selected go through removePicked, in livePreview.ts).
  const own = start.field(picked, false);
  const deliberate =
    !sel.main.empty && !(own && own.from === sel.main.from && own.to === sel.main.to);
  if (deletion && !many && !deliberate) {
    const open = start.field(openedBlock, false);
    let reach: Span | null = null;
    tr.changes.iterChanges((fromA, toA) => {
      reach ??=
        picturesIn(start, fromA, toA).find(
          (p) => fromA < p.to && toA > p.from && !(open && open.from <= p.from && open.to >= p.to),
        ) ?? null;
    });
    if (reach) {
      const p = reach as Span;
      const was = start.field(picked, false);
      if (was && was.from === p.from && was.to === p.to)
        return { changes: p, selection: { anchor: p.from }, userEvent: "delete.block" };
      return {
        selection: { anchor: p.to },
        effects: pickPicture.of(p),
        userEvent: "select",
        scrollIntoView: true,
      };
    }
  }
  // The Echoes section's own passages are read-only: what touches them is as it was asked when it
  // reaches the section's own guard, which comes after this one (daysSection.ts).
  const ranges = wholeRanges(start).filter((r) => !inEchoes(start, r.from, r.to));
  if (!ranges.length) return tr;
  const pick = selected(start);
  // A selection you made over more than a block: as you asked.
  if (!pick && !many && !sel.main.empty) return tr;
  let hit: { r: Span; fromA: number; toA: number; text: string } | null = null;
  let changes = 0;
  const kept: { from: number; to: number; insert: string }[] = [];
  const brk0 = start.lineBreak;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes++;
    const insert = inserted.sliceString(0, inserted.length, brk0);
    const r = ranges.find((x) => fromA <= x.to && toA >= x.from);
    if (!r) kept.push({ from: fromA, to: toA, insert });
    else {
      hit ??= { r, fromA, toA, text: insert };
      // Typed at a block by one of several cursors: past a blank line after it, or before it, as
      // with one cursor; a deletion there is left out, the block staying as it was.
      if (!input || !insert) return;
      const whole = fromA === r.from && toA === r.to;
      if ((whole || (fromA === toA && fromA === r.to)) && endsWhereItIs(start, r))
        kept.push({ from: r.to, to: r.to, insert: `${brk0}${brk0}${insert}` });
      else if (fromA === toA && fromA === r.from)
        kept.push({ from: r.from, to: r.from, insert: `${insert}${brk0}${brk0}` });
    }
  });
  if (!hit) return tr;
  const { r, fromA, toA, text } = hit as { r: Span; fromA: number; toA: number; text: string };
  // With several cursors, what touches a block is left out and the rest goes in as typed.
  if (many || changes > 1)
    return kept.length
      ? { changes: kept, userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true }
      : [];
  // A word or line deletion with the block already selected takes it, as Backspace does.
  if (deletion && pick && pick.from === r.from && pick.to === r.to) return removalSpec(start, r);
  if (deletion) return selectSpec(r);
  const brk = start.lineBreak;
  const event = tr.annotation(Transaction.userEvent);
  // Typing over the selected block, or just after it: after it, past a blank line.
  const over = pick && pick.from === r.from && pick.to === r.to && fromA === r.from && toA === r.to;
  if (over || (fromA === toA && fromA === r.to)) {
    // A block that never closes (a fence with no end) runs on past where it seems to end: what was
    // typed goes in at its end, as written, and the block opens to show it (Codex review).
    if (!endsWhereItIs(start, r)) {
      const len = start.toText(text).length;
      return {
        changes: { from: r.to, insert: text },
        selection: { anchor: r.to + len },
        effects: openBlock.of({ from: r.from, to: r.to + len }),
        scrollIntoView: true,
        userEvent: event,
        annotations: isolateHistory.of("before"),
      };
    }
    const insert = `${brk}${brk}${text}`;
    return {
      changes: { from: r.to, insert },
      selection: { anchor: r.to + start.toText(insert).length },
      scrollIntoView: true,
      userEvent: event,
      annotations: isolateHistory.of("before"),
    };
  }
  // Just before it: before it, with a blank line between. Enter there opens a line above to write
  // on, as on any line's start, the block moving down whole.
  if (
    fromA === toA &&
    fromA === r.from &&
    start.doc.lineAt(r.from).from === r.from &&
    /^(?:\r?\n)+$/.test(text)
  )
    return {
      changes: { from: r.from, insert: text },
      selection: { anchor: r.from },
      scrollIntoView: true,
      userEvent: event,
      annotations: isolateHistory.of("before"),
    };
  if (fromA === toA && fromA === r.from) {
    const insert = `${text}${brk}${brk}`;
    return {
      changes: { from: r.from, insert },
      selection: { anchor: r.from + start.toText(text).length },
      scrollIntoView: true,
      userEvent: event,
      annotations: isolateHistory.of("before"),
    };
  }
  return [];
});

/**
 * A cursor or selection that comes to rest inside a drawn block, by a jump the arrows cannot make
 * (Find, a link to a heading, a hover card's place), opens it to its source; one that comes to its
 * edge by a key or a click selects it.
 */
const landing = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection || !tr.startState.facet(blocksStay) || tr.annotation(fromCell))
    return tr;
  if (tr.effects.some((e) => e.is(choose) || e.is(openBlock) || e.is(setGap))) return tr;
  if (!tr.state.field(writing, false)) return tr;
  const sel = tr.state.selection;
  if (sel.ranges.length > 1) return tr;
  const { from, to, empty } = sel.main;
  const ranges = wholeRanges(tr.startState);
  const inside = ranges.find((r) => (from > r.from && from < r.to) || (to > r.from && to < r.to));
  if (inside) {
    // A selection over more than the block is yours to keep.
    if (!empty && (from < inside.from || to > inside.to)) return tr;
    return [tr, { effects: openBlock.of(inside), sequential: true }];
  }
  // A caret put just after a drawn block by a jump (a place put back, a command): the block is
  // selected, as a key coming to it does. Left as a caret there, the page drew it on the blank line
  // above and a letter typed went in there (found by the block matrix, 19 November 2026).
  if (empty && !tr.isUserEvent("select")) {
    const end = ranges.find((r) => r.to === from && r.from < r.to);
    if (end)
      return [
        tr,
        {
          effects: choose.of(end),
          selection: { anchor: end.from, head: end.to },
          sequential: true,
        },
      ];
  }
  if (!empty || !tr.isUserEvent("select")) return tr;
  // A picture on a line of its own, come to by a key (18 November 2026: "when the cursor move
  // to the image, the cursor disappeared"): from above, the cursor above it; from below, the
  // picture selected with the cursor after it. Either way it shows selected, with a thin line
  // where typing would go (gapCursor.ts).
  if (!tr.isUserEvent("select.pointer")) {
    const line = tr.state.doc.lineAt(from);
    const pic = gapTarget(tr.state, line.from);
    const open = tr.state.field(openedBlock, false);
    if (
      pic?.kind === "picture" &&
      !pic.row &&
      !(open && open.from <= pic.from && open.to >= pic.to)
    ) {
      // From the line next to it, by the side it came from; by a jump (Cmd-Down, Page Down, a place
      // put back), by where it landed: before the picture or after it (Claude review).
      const was = tr.startState.selection.main.head;
      const wasLine = tr.startState.doc.lineAt(Math.min(was, tr.startState.doc.length)).number;
      if (Math.abs(wasLine - line.number) !== 1) {
        if (from === line.from)
          return [
            tr,
            {
              selection: { anchor: from },
              effects: [setGap.of(from), lineInView(from)],
              sequential: true,
            },
          ];
        if (from >= pic.to)
          return [
            tr,
            {
              selection: { anchor: pic.to },
              effects: [pickPicture.of({ from: pic.from, to: pic.to }), lineInView(pic.to)],
              sequential: true,
            },
          ];
        return tr;
      }
      if (was < line.from)
        return [
          tr,
          {
            selection: { anchor: line.from },
            effects: [setGap.of(line.from), lineInView(line.from)],
            sequential: true,
          },
        ];
      if (was > line.to)
        return [
          tr,
          {
            selection: { anchor: pic.to },
            effects: [pickPicture.of({ from: pic.from, to: pic.to }), lineInView(pic.to)],
            sequential: true,
          },
        ];
    }
  }
  const edge = ranges.find((r) => r.from === from || r.to === from);
  return edge
    ? [
        tr,
        {
          effects: choose.of(edge),
          selection: { anchor: edge.from, head: edge.to },
          sequential: true,
        },
      ]
    : tr;
});

/**
 * An input method's word begun with a block selected: the page changes before the editor sees it,
 * so the blank line goes in after the block first and the word follows it; one Cmd-Z takes both.
 * A word cancelled with nothing written takes the blank line away again.
 */
/**
 * The first words of yours in a selection that touches the Echoes section, above it, among the
 * echoes or after them: what typing there writes over too (daysSection.ts). None when it holds only
 * Pompom's own lines.
 */
export function ownWordsSelected(state: EditorState): Span | null {
  const { from, to } = state.selection.main;
  let start = from;
  for (const run of echoRuns(state)) {
    if (from >= run.to || to <= run.from) continue;
    const end = state.facet(echoes)[0]?.above(state, run) ?? null;
    if (end !== null && start < end) return { from: start, to: end };
    start = Math.max(start, run.after ?? state.doc.length);
  }
  return start < to ? { from: start, to } : null;
}

/**
 * Before an input method's first key with a selection over the Echoes section: the note's own words
 * in it stay selected, to be written over; with none, the word is composed above the section, as
 * its own paragraph. The section itself is never written in (daysSection.ts).
 */
function composeAbove(view: EditorView): boolean {
  const hit = () => {
    const { from, to, empty } = view.state.selection.main;
    return empty ? undefined : echoRuns(view.state).find((h) => from < h.to && to > h.from);
  };
  if (!hit()) return false;
  const runs = echoRuns(view.state);
  const run = runs[0];
  if (!run) return false;
  const above = (r: Span) => view.state.facet(echoes)[0]?.above(view.state, r) ?? null;
  // Your own words are selected too: only they are, for the input method to write over as it does
  // over any selection, so a word cancelled takes none of them. They may stand among the echoes.
  const words = ownWordsSelected(view.state);
  if (words) {
    view.dispatch({
      selection: { anchor: words.from, head: words.to },
      userEvent: "select.pointer",
    });
    return true;
  }
  const own = above(run);
  const brk = view.state.lineBreak;
  const blank = own !== null && !view.state.doc.lineAt(own).text.trim();
  if (blank) {
    view.dispatch({ selection: { anchor: own }, userEvent: "select.pointer" });
    return true;
  }
  const at = own ?? run.from;
  view.dispatch({
    changes: { from: at, insert: `${brk}${brk}` },
    selection: { anchor: own === null ? at : at + 2 },
    userEvent: "input.type",
    annotations: isolateHistory.of("before"),
    filter: false,
  });
  const prepared = view.state.doc;
  view.dom.addEventListener(
    "compositionend",
    () =>
      setTimeout(() => {
        if (view.state.doc.eq(prepared)) undo(view);
      }, 0),
    { once: true },
  );
  return true;
}

/** Before an input method's first key with a block selected: a blank line after it, the cursor there. */
function prepareComposing(view: EditorView) {
  if (!stayOn(view)) return;
  const gap = view.state.field(gapAt, false);
  if (gap !== null && gap !== undefined && gapTarget(view.state, gap)) {
    // At the cursor above a block or a picture: a blank line before it, the word composed on the
    // empty line it leaves; cancelled, it goes again.
    const brk = view.state.lineBreak;
    view.dispatch({
      changes: { from: gap, insert: `${brk}${brk}` },
      selection: { anchor: gap },
      userEvent: "input.type",
      annotations: isolateHistory.of("before"),
      filter: false,
    });
    const prepared = view.state.doc;
    view.dom.addEventListener(
      "compositionend",
      () =>
        setTimeout(() => {
          if (view.state.doc.eq(prepared)) undo(view);
        }, 0),
      { once: true },
    );
    return;
  }
  if (composeAbove(view)) return;
  const r = selected(view.state);
  if (!r || !endsWhereItIs(view.state, r)) return;
  const brk = view.state.lineBreak;
  view.dispatch({
    changes: { from: r.to, insert: `${brk}${brk}` },
    selection: { anchor: r.to + 2 },
    userEvent: "input.type",
    annotations: isolateHistory.of("before"),
    // Past the guard, which would add a second blank line.
    filter: false,
  });
  const prepared = view.state.doc;
  // A word cancelled leaves nothing behind.
  view.dom.addEventListener(
    "compositionend",
    () =>
      setTimeout(() => {
        if (view.state.doc.eq(prepared)) undo(view);
      }, 0),
    { once: true },
  );
}

// The browser places a composition where its own selection is, before compositionstart can move
// it: so the blank line is made on the input method's key (keyCode 229, "Process"), which comes
// first; compositionstart covers an input method that sends no key.
const composeAfter = EditorView.domEventHandlers({
  keydown(e, view) {
    if (e.keyCode === 229 || e.key === "Process") prepareComposing(view);
    return false;
  },
  compositionstart(_e, view) {
    prepareComposing(view);
    return false;
  },
});

/** What a screen reader hears when a block is selected: its kind and that Enter shows its source. */
const sayChosen = ViewPlugin.fromClass(
  class {
    live: HTMLElement;
    constructor(readonly view: EditorView) {
      this.live = document.createElement("div");
      this.live.className = "cm-lp-said";
      this.live.setAttribute("aria-live", "polite");
      view.dom.append(this.live);
    }
    update(u: ViewUpdate) {
      const was = u.startState.field(chosen, false);
      const now = u.state.field(chosen, false);
      if (was === now) return;
      if (!now) {
        this.live.textContent = "";
        return;
      }
      // Said from the drawing once it is drawn with its outline.
      this.view.requestMeasure({
        read: (v) =>
          v.dom
            .querySelector<HTMLElement>(`.cm-lp-drawn[data-from="${now.from}"]`)
            ?.getAttribute("aria-label") ??
          (inEchoes(v.state, now.from, now.to)
            ? "Echo, selected"
            : "Block, selected. Enter shows its source"),
        write: (said) => {
          this.live.textContent = said;
        },
      });
    }
    destroy() {
      this.live.remove();
    }
  },
);

/** Drawn blocks that stay drawn, when the piece is on; nothing at all when it is off. */
export function stayDrawn(on: boolean): Extension {
  return on
    ? [blocksStay.of(true), gapCursor(), keys, guard, landing, composeAfter, sayChosen]
    : [];
}
