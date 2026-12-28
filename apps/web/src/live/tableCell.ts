// The table cell editor (docs/table-editor-plan.md, "One cell editor at a time"; built from the spike
// of order of work step 2). On with the preview's `tables` piece (`pompom features`, on by default),
// as the server says in /api/status; `localStorage` "pompom.tableSpike" ("1" on, "0" off) or
// `window.__pompomTableSpike` set before the page loads overrides it, for tests and for trying it.
//
// A click on a cell of a drawn top-level table places a small CodeMirror editor of its own in that
// cell's drawing, holding only the cell's text. The note's editor stays the one source of truth:
//
// - Every change in the cell editor becomes, at once, one transaction on the note at the cell's
//   range (`fromCell`). The cell editor never applies its own change: it takes the change back from
//   the note, after the note accepted it, so a change refused by the note (held still, at rest, a
//   row that would lose a cell) never shows in the cell.
// - A change from the note (undo, a change from elsewhere) updates the cell editor's text from the
//   note's (`fromNote`), and is never sent back.
// - Undo belongs to the note: the cell editor has no history; Cmd-Z runs the note's undo.
// - The table's drawing is held while a cell is edited (`heldTable`): the same widget, so its DOM is
//   kept, not rebuilt, and no render is installed over it. Rows changed from elsewhere are patched
//   in place.
// - While an input method composes in the cell, the note is told (`setCellComposing`): no render is
//   asked for or installed, no move to another cell, no close until it ends.
import { defaultKeymap, isolateHistory } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  Annotation,
  ChangeSet,
  type ChangeSpec,
  Compartment,
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  placeholder,
  runScopeHandlers,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import {
  type Cell,
  type ColumnKind,
  cellOf,
  cellWrite,
  choiceTones,
  columnAt,
  columnValues,
  escapePipes,
  keepCells,
  makeTable,
  mapAgrees,
  moneyParts,
  readRow,
  readTable,
  rowAt,
  rowCount,
  rowOf,
  type SumCell,
  styledFigure,
  sumCells,
  type Table,
  type TableMap,
  type TableResult,
} from "../../../../packages/core/src/tables/index.ts";
import { call, pieceKnown, pieces } from "../api.ts";
import { dayName } from "../route.ts";
import { announce } from "./assist.ts";
import { redoStep, undoStep } from "./captureStep.ts";
import { cellLinkParts, linksOfCell } from "./cellLinks.ts";
import { clickDeps } from "./clicks.ts";
import { renderText } from "./drawn.ts";
import {
  composed,
  endFresh,
  focusIn,
  formOpen,
  openedLink,
  renderNow,
  renderSoon,
} from "./focus.ts";
import {
  caretLink,
  escapedBars,
  type LinkSpan,
  linkEdit,
  linksDrawn,
  linksIn,
  normalised,
} from "./linkEdges.ts";
import { caretOpen, control, isResting, restExt, resting } from "./resting.ts";
import { spellNote } from "./spelling.ts";
import { fromCell, openBlock } from "./stay.ts";
import { attachCards, mapCardTables } from "./tableCards.ts";
import { kindsSource } from "./tableKindsSource.ts";
import { newRowDrawn, newRowParts, openNewRow } from "./tableNewRow.ts";
import { attachPrivate } from "./tablePrivate.ts";
import { remindRows } from "./tableRemind.ts";
import { attachSticky } from "./tableSticky.ts";
import {
  closeTableMenu,
  Handles,
  type MenuRow,
  markLanded,
  openTableMenu,
  tableMenuOpen,
} from "./tableTools.ts";
import { ValuesList } from "./tableValues.ts";
import {
  adoptDrawnOrder,
  applyView,
  attachViewTools,
  carryEnds,
  drawnRows,
  fileOrderTrs,
  keptEffect,
  markFileOrder,
  onlyEffect,
  onlyValues,
  rowOfTr,
  rowsMoved,
  rowsWent,
  setTableView,
  setViewHost,
  sortEffect,
  type TableView,
  tableAtBox,
  tableViewParts,
  trOf,
  VIEW_MOVES,
  viewAt,
} from "./tableView.ts";
import { trashCard } from "./trashCard.ts";

// ---------------------------------------------------------------------------------------------
// The switch.

let editingOn: boolean | undefined;
/**
 * Whether tables are edited cell by cell: the override if one is set, else the `tables` piece as the
 * server says it. Off until the server has answered (asked as the page opens, long before a press),
 * and kept once known: a change of piece needs a restart, which reloads the page.
 */
export function tableEditingOn(): boolean {
  if (editingOn !== undefined) return editingOn;
  try {
    const forced = (window as Window & { __pompomTableSpike?: boolean }).__pompomTableSpike;
    const stored = localStorage.getItem("pompom.tableSpike");
    if (typeof forced === "boolean") editingOn = forced;
    else if (stored === "1" || stored === "0") editingOn = stored === "1";
  } catch {
    // No storage: the piece decides.
  }
  if (editingOn !== undefined) return editingOn;
  const known = pieceKnown("tables");
  if (known !== undefined) editingOn = known;
  return known === true;
}

// ---------------------------------------------------------------------------------------------
// The held drawing: the table being edited stays drawn as it was when editing began.

export interface Held {
  /** From the table's first line's start to its last line's end. */
  from: number;
  to: number;
  html: string;
  /** The drawing's shift (drawn.ts): kept, so the widget stays the same one. */
  shift: number;
  /** An input method is composing in the cell. */
  composing: boolean;
  /** A cell editor is open in it (otherwise held only until a fresh drawing comes). */
  editing: boolean;
}

export const holdTable = StateEffect.define<Held | null>();
export const setCellComposing = StateEffect.define<boolean>();

export const heldTable = StateField.define<Held | null>({
  create: () => null,
  update(value, tr) {
    let v = value;
    if (v && tr.docChanged) {
      const from = tr.changes.mapPos(v.from, -1);
      const to = tr.changes.mapPos(v.to, 1);
      v = to <= from ? null : { ...v, from, to };
    }
    for (const e of tr.effects) {
      if (e.is(holdTable)) v = e.value;
      else if (e.is(setCellComposing) && v) v = { ...v, composing: e.value };
    }
    return v;
  },
});

/** A change taken from the note into the cell editor: never sent back. */
const fromNote = Annotation.define<boolean>();
/**
 * A change to the table made by the cell editor's keys that is not the cell's own text (a row
 * added by Tab or Enter): marked `fromCell` for the guards, but followed as a change from the note,
 * so the drawing's rows are patched and the editor moves to where the note's selection went.
 */
const tableEdit = Annotation.define<boolean>();

// ---------------------------------------------------------------------------------------------
// Counts, for the spike's tests: how many changes went each way (no echo).

interface Counts {
  toNote: number;
  toCell: number;
  refused: number;
  opened: number;
  closed: number;
  measured: number;
}
const counts: Counts = { toNote: 0, toCell: 0, refused: 0, opened: 0, closed: 0, measured: 0 };
if (typeof window !== "undefined")
  (window as Window & { __pompomTableSpikeCounts?: Counts }).__pompomTableSpikeCounts = counts;

// ---------------------------------------------------------------------------------------------
// The controller: one per note, holding at most one cell editor.

interface Place {
  row: number;
  col: number;
}

class CellController {
  cell: EditorView | null = null;
  td: HTMLTableCellElement | null = null;
  /** The drawn table and its box, kept: the edited cell's row may be taken out from under it. */
  tableEl: HTMLTableElement | null = null;
  box: HTMLElement | null = null;
  /** The cell's drawing, set aside while its editor is in it. */
  saved: Node[] = [];
  /** The cell's words in the note (edge spaces typed in it included). */
  range = { from: 0, to: 0 };
  /** The cell between its pipes: a change from elsewhere across both of them took the cell away. */
  outer = { from: 0, to: 0 };
  gone = false;
  /** The table's first line's start, mapped through every change. */
  tableFrom = 0;
  place: Place = { row: 0, col: 0 };
  /** A short row's missing cell: written (with its pipes) on the first change. */
  missing = false;
  /** The cell's range set by the change being sent (a missing cell just written). */
  expect: { from: number; to: number } | null = null;
  /** The cell editor's change waiting for the note to accept it. */
  pending: Transaction | null = null;
  /** Each drawn row's source, header first: to patch rows changed from elsewhere. */
  rowTexts: string[] = [];
  /** The text the cell had when its editor opened: unchanged, its drawing is put back. */
  openedWith = "";
  composing = false;
  closeAfterCompose = false;
  moving = false;
  readOnly = new Compartment();
  /** What a screen reader hears for the cell: "Row 3, Pads, editing". */
  label = "";
  /** Where the cell editor goes once the table change being made (`tableEdit`) is in. */
  after: { row: number; col: number; at?: number } | null = null;
  /** Cell selection: a rectangle of cells, from where it started (`anchor`) to `head`. */
  sel: { anchor: Place; head: Place } | null = null;
  /** A cell to open once the fresh drawing of its table comes (after its columns changed). */
  reopen: {
    tableFrom: number;
    row: number;
    col: number;
    at: number;
    /** Selected (cell selection) rather than edited. */
    select?: boolean;
    /**
     * Made by / Table, where the cursor landed with the table: the cursor moved from there, a key
     * typed or the note left (Escape to rest) before the drawing comes, and the cursor stays where
     * it went, no cell opening (Codex recheck).
     */
    caret?: number;
  } | null = null;
  resize: ResizeObserver | null = null;
  /** The quick sum's words as last drawn, and as last heard with the selection (step 4). */
  sumSaid = "";
  sumHeard = "";
  /** The table's kinds, kept while the note is unchanged (step 4: a selection moved reads once). */
  kindsKept: { doc: Text; from: number; kinds: ColumnKind[] } | null = null;
  /** The column's values offered under the cell (smart tables, step 3), when it is a choice column. */
  values: ValuesList | null = null;

  /** The last table map from core checked against the reader while a cell is edited. */
  checked: TableMap | undefined = undefined;

  constructor(readonly view: EditorView) {}

  /** The fresh drawing's table map for the edited table, if one has come. */
  freshMap(state: EditorState): TableMap | undefined {
    if (!mapField) return undefined;
    const at = this.tableFrom;
    return state
      .field(mapField, false)
      ?.find((b) => b.kind === "table" && b.fresh && b.from <= at && b.to >= at)?.table;
  }

  update(u: ViewUpdate) {
    // Tables shown as tables on a narrow screen keep their place through the change (tableCards.ts).
    if (u.docChanged) mapCardTables(u.view, u.changes);
    const held = u.state.field(heldTable);
    if (!this.cell && this.reopen) this.maybeReopen(u);
    // Cells selected: the held drawing's rows follow any change (an undo, a cut), the marks kept.
    if (!this.cell && this.sel) {
      if (u.docChanged) {
        this.tableFrom = u.changes.mapPos(this.tableFrom, -1);
        if (u.transactions.some((t) => t.docChanged && !t.annotation(fromCell)))
          defer(() => this.patchSelected());
      }
      return;
    }
    if (!this.cell) {
      // Held after the editor closed: let go once a fresh drawing of the table has come, or the
      // cursor goes into its lines to write them as source.
      if (held && !held.editing) this.maybeRelease(u, held);
      return;
    }
    // Its drawing went out of the window and was taken down by the editor: the cell editor goes too.
    if (this.td && !this.td.isConnected) {
      defer(() => this.close({}));
      return;
    }
    // A fresh drawing came while a cell is edited: core must still read the table as the reader
    // does, or the cell editor closes and the table is written as text. Only a new map is read
    // (a map moved through a key keeps its table map), so no key pays for it.
    const fresh = this.freshMap(u.state);
    if (fresh && fresh !== this.checked) {
      this.checked = fresh;
      const table = readTable(u.state.doc, u.state.doc.lineAt(this.tableFrom).number);
      if (table && !mapAgrees(table, fresh)) {
        if (this.box) say(this.box, AS_TEXT);
        const head = u.state.selection.main.head;
        defer(() => this.close({ focusNote: head }));
        return;
      }
    }
    if (!u.docChanged && !u.transactions.some((t) => t.selection)) return;
    this.follow(u);
  }

  /** The cell an action took to a table whose columns changed: opened in its fresh drawing. */
  maybeReopen(u: ViewUpdate) {
    const want = this.reopen;
    if (!want || !mapField) return;
    if (u.docChanged) {
      // Anything typed meanwhile: the place may not be the one meant, so it is let go.
      if (u.transactions.some((t) => t.docChanged && !t.annotation(fromCell))) {
        this.reopen = null;
        return;
      }
      want.tableFrom = u.changes.mapPos(want.tableFrom, -1);
      if (want.caret !== undefined) want.caret = u.changes.mapPos(want.caret, -1);
    }
    if (want.caret !== undefined) {
      const head = u.state.selection.main;
      const moved =
        u.transactions.some((t) => t.selection) && (!head.empty || head.head !== want.caret);
      // The note left for elsewhere on the page (Escape to rest, the command bar); a window that
      // only lost the focus to another app keeps it, and the cell opens on the way back.
      const left =
        isResting(u.state) || (document.hasFocus() && !u.view.dom.contains(document.activeElement));
      if (moved || left) {
        this.reopen = null;
        return;
      }
    }
    // The fresh drawing of the table: its box starts where the drawing does, which may be before
    // the table's own first line.
    const block = u.state
      .field(mapField, false)
      ?.find(
        (b) => b.kind === "table" && b.fresh && b.from <= want.tableFrom && b.to >= want.tableFrom,
      );
    if (!block) return;
    this.reopen = null;
    defer(() => {
      const box = boxOf(this.view, block.from) as (HTMLElement & { drawnHtml?: string }) | null;
      const t = box?.querySelector("table");
      const td = t ? trOf(t, want.row)?.cells[want.col] : undefined;
      if (!box || !td || this.cell) return;
      const opened = this.open(box, td, box.drawnHtml ?? "", Number(box.dataset.shift), want.at);
      if (opened && want.select) this.select(want, want);
    });
  }

  maybeRelease(u: ViewUpdate, held: Held) {
    if (!u.transactions.length || !mapField) return;
    const map = u.state.field(mapField, false);
    const fresh = map?.some(
      (b) => b.kind === "table" && b.fresh && b.from <= held.to && b.to >= held.from,
    );
    const sel = u.state.selection.main;
    const inside = this.view.hasFocus && sel.head >= held.from && sel.head <= held.to;
    if (fresh || inside) defer(() => this.view.dispatch({ effects: holdTable.of(null) }));
  }

  // -- Opening and moving ----------------------------------------------------------------------

  /** Open the cell editor in a drawn cell: from a click, or from Tab, Enter and the arrows. */
  open(box: HTMLElement, td: HTMLTableCellElement, html: string, shift: number, at?: number) {
    const state = this.view.state;
    const tableEl = td.closest("table");
    if (!tableEl) return false;
    const tr = td.parentElement as HTMLTableRowElement;
    const row = rowOfTr(tr);
    const col = Array.from(tr.cells).indexOf(td);
    const from = Number(box.dataset.from);
    const table = readTable(state.doc, state.doc.lineAt(from).number);
    // Only a top-level table that reads as one: anything else opens as source, as today.
    if (table?.depth !== 0 || row < 0 || col < 0) return false;
    if (tooLarge(state, table)) {
      say(box, TOO_LARGE);
      return false;
    }
    if (coreDisagrees(state, table)) {
      say(box, AS_TEXT);
      return false;
    }
    // An old drawing with a row more or fewer than the table now: its rows are not the table's.
    if (tableEl.rows.length !== rowCount(table)) {
      say(box, CHANGED);
      return false;
    }
    const found = cellOf(table, row, col);
    if (!found) return false;
    if (state.readOnly && !isResting(state)) return false;
    const held = state.field(heldTable);
    const effects: StateEffect<unknown>[] = [];
    // Held over exactly the lines the drawing covers now, so the widget stays the same one.
    const block = mapField
      ? state
          .field(mapField, false)
          ?.find((b) => b.kind === "table" && b.from <= table.to && b.to >= table.from)
      : undefined;
    const heldTo = block ? state.doc.lineAt(block.to).to : table.to;
    if (!held?.editing)
      effects.push(
        holdTable.of({
          from: table.from,
          to: heldTo,
          html: held?.html ?? html,
          shift: held?.shift ?? shift,
          composing: false,
          editing: true,
        }),
      );
    // A note at rest is brought to be written in, as focusing it does (resting.ts, writeOnFocus).
    if (isResting(state)) effects.push(resting.reconfigure(restExt(false)), endFresh.of(null));
    this.tableFrom = table.from;
    this.checked = this.freshMap(state);
    this.place = { row, col };
    this.label = labelOf(state, table, row, col);
    this.rowTexts = [table.header, ...table.body].map((r) => state.sliceDoc(r.from, r.to));
    if (found.missing) {
      this.missing = true;
      this.range = { from: found.at, to: found.at };
      this.outer = { ...this.range };
    } else {
      this.missing = false;
      this.range = { from: found.cell.textFrom, to: found.cell.textTo };
      this.outer = { from: found.cell.from, to: found.cell.to };
    }
    this.gone = false;
    const text = this.missing ? "" : state.sliceDoc(this.range.from, this.range.to);
    this.openedWith = text;
    const offset = at === undefined ? text.length : Math.max(0, Math.min(text.length, at));
    const head = this.range.from + (this.missing ? 0 : offset);
    this.view.dispatch({
      effects,
      selection: { anchor: head },
      annotations: fromCell.of(true),
    });
    // Should the drawing have been made again by that (it should not), the cell in the new one.
    let target = td;
    if (!td.isConnected) {
      const again = this.view.contentDOM
        .querySelector<HTMLElement>(`.cm-lp-drawn-table[data-from="${table.from}"]`)
        ?.querySelector("table");
      const found = again ? trOf(again, row)?.cells[col] : undefined;
      if (!found) {
        this.view.dispatch({ effects: holdTable.of(null) });
        return false;
      }
      target = found;
    }
    this.mount(target, text, offset);
    counts.opened++;
    return true;
  }

  /** The cell editor, made in the cell's drawing. */
  mount(td: HTMLTableCellElement, text: string, offset: number, selectAll = false) {
    this.td = td;
    this.tableEl = td.closest("table");
    this.box = td.closest<HTMLElement>(".cm-lp-drawn");
    this.saved = Array.from(td.childNodes);
    // Its width is fixed while it is edited, so nothing beside it moves: only its row may grow.
    const style = getComputedStyle(td);
    const width =
      td.getBoundingClientRect().width -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      parseFloat(style.borderLeftWidth || "0") -
      parseFloat(style.borderRightWidth || "0");
    const host = document.createElement("div");
    host.className = "cm-table-cell";
    host.style.width = `${Math.max(8, width)}px`;
    for (const n of this.saved) n.parentNode?.removeChild(n);
    td.appendChild(host);
    td.classList.add("is-editing");
    const cell = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: text,
        selection: selectAll
          ? EditorSelection.single(0, text.length)
          : EditorSelection.cursor(offset),
        extensions: [
          EditorView.lineWrapping,
          // An empty header cell keeps its faint "Column N" while open, until typing replaces it.
          td.tagName === "TH" ? placeholder(`Column ${td.cellIndex + 1}`) : [],
          this.readOnly.of(EditorState.readOnly.of(this.view.state.readOnly)),
          EditorView.contentAttributes.of({
            "aria-label": this.label,
            spellcheck: "true",
            autocorrect: "off",
          }),
          keymap.of(this.keys()),
          EditorView.updateListener.of((u) => {
            if (u.docChanged || u.selectionSet) this.values?.refresh(u.docChanged);
            // A link's form closed with the focus gone elsewhere: the cell closes as on a blur.
            if (u.startState.field(formOpen, false) && !u.state.field(formOpen, false))
              setTimeout(() => this.closeIfAway(), 0);
          }),
          // The ordinary text keys; Enter, Tab and the rest above come first.
          keymap.of(defaultKeymap),
          // A link whose note is in the trash: its card at the link in the cell, where the click
          // was (linkMake.ts, Stream E's review, 4 December 2026).
          trashCard,
          // Links drawn as in the note's lines, with its card and keys (cellLinks.ts).
          cellLinkParts({
            on: this.view.state.facet(linksDrawn),
            deps: this.view.state.facet(clickDeps),
            known: this.missing ? [] : linksOfCell(this.view.state, this.range.from, this.range.to),
            render: this.view.state.facet(renderText),
            parent: this.view.dom,
          }),
          EditorView.domEventHandlers({
            // Cmd-S saves the note, as in its text: the note's own key, run for it.
            keydown: (e) => {
              if (e.key.toLowerCase() !== "s" || !(e.metaKey || e.ctrlKey) || e.altKey)
                return false;
              e.preventDefault();
              runScopeHandlers(this.view, e, "editor");
              return true;
            },
            compositionstart: () => {
              this.composing = true;
              this.view.dispatch({ effects: setCellComposing.of(true) });
              return false;
            },
            compositionend: () => {
              this.composing = false;
              // Draw again once composing has ended, after the editor took the committed text.
              defer(() => {
                // The list opens again on the committed text.
                this.values?.refresh(false);
                if (this.view.state.field(heldTable)?.composing)
                  this.view.dispatch({ effects: [setCellComposing.of(false), composed.of(null)] });
                if (this.closeAfterCompose) {
                  this.closeAfterCompose = false;
                  this.closeIfAway();
                }
              });
              return false;
            },
            blur: () => {
              setTimeout(() => this.closeIfAway(), 0);
              return false;
            },
          }),
          EditorView.theme({
            "&": { background: "transparent", font: "inherit", color: "inherit" },
            "&.cm-focused": { outline: "none" },
            ".cm-content": { padding: "0", fontFamily: "inherit", caretColor: "var(--ink)" },
            ".cm-line": { padding: "0" },
            ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "visible" },
          }),
        ],
      }),
      dispatchTransactions: (trs, view) => {
        for (const tr of trs) this.fromCellEditor(tr, view);
      },
    });
    this.cell = cell;
    // The opening place kept off a link's hidden pieces, as any move of the cursor is.
    if (cell.state.facet(linksDrawn)) {
      const kept = normalised(cell.state, cell.state.selection, null, true);
      if (kept) cell.dispatch({ selection: kept });
    }
    // A height change in the cell (wrapping, a font loading) asks the note to measure again.
    this.resize = new ResizeObserver(() => {
      counts.measured++;
      this.view.requestMeasure();
    });
    this.resize.observe(host);
    this.values = this.offerValues(td, cell);
    cell.focus();
    if (this.box) handlesOf.get(this.box)?.focusOn(this.place);
  }

  /** The column's values under a body cell of a choice column; none for anything else. */
  offerValues(td: HTMLTableCellElement, cell: EditorView): ValuesList | null {
    if (!kindsSource.get || this.place.row === 0 || td.tagName !== "TD") return null;
    const state = this.view.state;
    const column = kindsSource.get(state, this.tableFrom)?.[this.place.col];
    if (column?.kind !== "choice") return null;
    const tones = new Map(choiceTones(column).map((t) => [t.key, t.tone]));
    const offer = {
      values: columnValues(column).map((v) => ({
        value: v.value,
        count: v.count,
        tone: tones.get(v.key) ?? 0,
      })),
      multi: column.multiSelect,
    };
    if (!offer.values.length) return null;
    const note = state.facet(spellNote)();
    const ask = note
      ? {
          note,
          text: state.doc.toString(),
          line: state.doc.lineAt(this.tableFrom).number,
          column: this.place.col + 1,
        }
      : null;
    return new ValuesList(offer, td, cell, ask);
  }

  // -- The cell editor's changes go to the note ------------------------------------------------

  fromCellEditor(tr: Transaction, cell: EditorView) {
    if (tr.annotation(fromNote)) {
      cell.update([tr]);
      return;
    }
    if (tr.startState !== cell.state) return;
    if (!tr.docChanged) {
      cell.update([tr]);
      if (tr.selection) this.mirrorSelection();
      return;
    }
    const send = this.toNote(tr);
    if (!send) {
      counts.refused++;
      // Not taken: the cell's DOM is put back by its editor (CodeMirror resets a refused change).
      return;
    }
    this.pending = send.exact ? tr : null;
    this.expect = send.expect;
    counts.toNote++;
    const userEvent = tr.annotation(Transaction.userEvent);
    // A value taken from the list is a step of its own in the note's history, as in the cell's.
    const isolate = tr.annotation(isolateHistory);
    this.view.dispatch({
      changes: send.changes,
      selection: send.selection,
      annotations: [
        fromCell.of(true),
        ...(isolate ? [isolateHistory.of(isolate)] : []),
        // Pompom's own edit of a link (Edit link's Apply) travels with the change.
        ...(tr.annotation(linkEdit) ? [linkEdit.of(true)] : []),
      ],
      ...(userEvent ? { userEvent } : {}),
      scrollIntoView: false,
    });
    // Not accepted by the note (held still, at rest): nothing reached the cell, which stays as it was.
    this.pending = null;
    this.expect = null;
  }

  /**
   * The cell editor's change, as the note's: the pipe rule and one line enforced, the row checked to
   * keep its cells. Null when refused.
   */
  toNote(tr: Transaction): {
    changes: ChangeSpec[];
    selection: EditorSelection;
    exact: boolean;
    expect: { from: number; to: number } | null;
  } | null {
    if (this.view.state.readOnly) {
      if (!isResting(this.view.state) && this.box) say(this.box, HELD);
      return null;
    }
    let changes = tr.changes;
    let doc = tr.newDoc.toString();
    let sel = tr.newSelection.main;
    // One line: a change that adds a line break is refused.
    if (doc.includes("\n")) return null;
    // The pipe rule: any pipe that would split the cell gets one more backslash.
    const escaped = escapePipes(doc);
    let exact = escaped === doc;
    if (!exact) {
      const fix: ChangeSpec[] = [];
      for (let i = 0, j = 0; i < doc.length; i++, j++) {
        if (escaped[j] !== doc[i]) {
          fix.push({ from: i, insert: "\\" });
          j++;
        }
      }
      const fixSet = ChangeSet.of(fix, doc.length);
      changes = changes.compose(fixSet);
      sel = sel.map(fixSet, 1);
      doc = escaped;
    }
    // A backslash at the cell's end would escape the pipe after it: a space between them.
    const tail = /\\+$/.exec(doc);
    if (tail && tail[0].length % 2 === 1) {
      const fixSet = ChangeSet.of([{ from: doc.length, insert: " " }], doc.length);
      changes = changes.compose(fixSet);
      doc += " ";
      exact = false;
    }
    // Nothing changed after all (the backslash of a `\|` deleted and put straight back).
    if (doc === tr.startState.doc.toString()) return null;
    const state = this.view.state;
    const base = this.range.from;
    if (this.missing) {
      const row = state.doc.lineAt(base);
      const table = readTable(state.doc, state.doc.lineAt(this.tableFrom).number);
      const r = table && rowOf(table, this.place.row);
      if (!r) return null;
      const w = cellWrite(row.text, r, this.place.col, doc);
      const from = w.at + w.textAt;
      return {
        changes: [{ from: w.at, insert: w.insert }],
        selection: EditorSelection.single(from + sel.anchor, from + sel.head),
        exact,
        expect: { from, to: from + doc.length },
      };
    }
    const specs: { from: number; to: number; insert: string }[] = [];
    changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      specs.push({ from: base + fromA, to: base + toA, insert: inserted.toString() });
    });
    // The row keeps its cells: read again with the change, it must give the same cells, the
    // edited one still holding the cell's words. An emptied edge cell of a row without outer
    // pipes gives the row its outer pipes, in the same step.
    const line = state.doc.lineAt(base);
    const kept = keepCells(line.text, line.from, specs);
    if (!kept) return null;
    const local = ChangeSet.of(
      kept.edits.map((c) => ({ from: c.from - line.from, to: c.to - line.from, insert: c.insert })),
      line.length,
    );
    const afterText = local.apply(state.doc.slice(line.from, line.to)).toString();
    const after = readRow(afterText, line.from);
    const edited = after.cells[this.place.col];
    const at = base + kept.shift;
    // Spaces at the cell's edges are not its words to the reader, so they may fall outside.
    const lead = doc.length - doc.replace(/^[ \t]+/, "").length;
    const words = doc.replace(/[ \t]+$/, "").length;
    if (!edited || edited.from > at + lead || edited.to < at + words) return null;
    return {
      changes: kept.edits,
      selection: EditorSelection.single(at + sel.anchor, at + sel.head),
      exact,
      expect: kept.edits !== specs ? { from: at, to: at + doc.length } : null,
    };
  }

  /** The cell editor's selection, mirrored in the note, so the note's undo comes back to it. */
  mirrorSelection() {
    if (!this.cell) return;
    const s = this.cell.state.selection.main;
    const base = this.range.from;
    const len = this.view.state.doc.length;
    this.view.dispatch({
      selection: EditorSelection.single(
        Math.min(len, base + s.anchor),
        Math.min(len, base + s.head),
      ),
      annotations: fromCell.of(true),
    });
  }

  // -- The note's changes come to the cell editor ----------------------------------------------

  follow(u: ViewUpdate) {
    const cell = this.cell;
    if (!cell) return;
    let ownOnly = true;
    for (const t of u.transactions) {
      if (!t.annotation(fromCell) || t.annotation(tableEdit)) ownOnly = false;
      if (!t.docChanged) continue;
      if (!t.annotation(fromCell)) {
        const { from, to } = this.outer;
        t.changes.iterChangedRanges((a, z) => {
          if (a < from && z > to) this.gone = true;
        });
      }
      // A row added by Tab or Enter goes in at the table's end, which may be the edited cell's end
      // (a table without outer pipes): it is not the cell's text, so the cell's end stays before it.
      const edge = t.annotation(tableEdit) ? -1 : 1;
      this.outer = {
        from: t.changes.mapPos(this.outer.from, -1),
        to: t.changes.mapPos(this.outer.to, edge),
      };
      this.tableFrom = t.changes.mapPos(this.tableFrom, -1);
      this.range = {
        from: t.changes.mapPos(this.range.from, -1),
        to: t.changes.mapPos(this.range.to, edge),
      };
      if (t.annotation(fromCell) && this.expect) {
        this.range = this.expect;
        this.missing = false;
        const line = t.state.doc.lineAt(this.expect.from);
        const c = readRow(line.text, line.from).cells[this.place.col];
        if (c) this.outer = { from: c.from, to: c.to };
      }
    }
    // A change to the table's rows made by a key here: the drawing's rows brought in step, and the
    // cell editor taken to where the change put its cell.
    if (this.after && u.transactions.some((t) => t.annotation(tableEdit))) {
      const to = this.after;
      this.after = null;
      defer(() => this.land(to));
      return;
    }
    const state = u.state;
    if (u.docChanged && ownOnly) {
      // The edited row's source, kept for patching rows later.
      const line = state.doc.lineAt(this.range.from);
      this.rowTexts[this.place.row] = line.text;
    } else if (u.docChanged) {
      if (!this.relocate(u)) return;
    }
    // The cell's text, from the note's.
    const want = this.missing ? "" : state.sliceDoc(this.range.from, this.range.to);
    const have = cell.state.doc.toString();
    const sel = state.selection.main;
    const inCell = sel.from >= this.range.from && sel.to <= this.range.to;
    if (want !== have) {
      if (
        this.pending &&
        this.pending.startState === cell.state &&
        this.pending.newDoc.toString() === want
      ) {
        cell.update([this.pending]);
      } else {
        const diff = minimalChange(have, want);
        cell.dispatch({
          changes: diff,
          ...(inCell
            ? {
                selection: EditorSelection.single(
                  sel.anchor - this.range.from,
                  sel.head - this.range.from,
                ),
              }
            : {}),
          annotations: fromNote.of(true),
        });
      }
      counts.toCell++;
    } else if (!ownOnly && inCell && u.transactions.some((t) => t.selection)) {
      cell.dispatch({
        selection: EditorSelection.single(sel.anchor - this.range.from, sel.head - this.range.from),
        annotations: fromNote.of(true),
      });
    }
    this.pending = null;
    // Read-only follows the note (held while it is renamed or moved).
    if (cell.state.readOnly !== state.readOnly)
      defer(() =>
        this.cell?.dispatch({
          effects: this.readOnly.reconfigure(EditorState.readOnly.of(state.readOnly)),
        }),
      );
    // The note's selection left the cell from the note's side (undo, redo): the focus follows it.
    if (!ownOnly && u.transactions.some((t) => t.selection) && !inCell && !this.composing) {
      const held = state.field(heldTable);
      const table = readTable(state.doc, state.doc.lineAt(this.tableFrom).number);
      if (held && table && sel.head >= table.from && sel.head <= table.to) {
        const row = rowAt(table, sel.head);
        const r = row >= 0 ? rowOf(table, row) : undefined;
        const col = r ? columnAt(r, sel.head) : -1;
        if (row >= 0 && col >= 0 && col < table.columns) {
          const c = r?.cells[col] as Cell;
          defer(() => this.moveTo({ row, col }, sel.head - c.textFrom));
          return;
        }
      }
      defer(() => this.close({ focusNote: sel.head }));
    }
  }

  /**
   * After a change from elsewhere: the table read again, the edited cell found by its range, and
   * the rows that changed patched in the drawing. False when the editor had to close.
   */
  relocate(u: ViewUpdate): boolean {
    const state = u.state;
    const first = state.doc.lineAt(Math.min(this.tableFrom, state.doc.length)).number;
    const table = readTable(state.doc, first);
    if (table?.depth !== 0) {
      // The table went: the focus goes after where it was.
      const at = Math.min(this.tableFrom, state.doc.length);
      defer(() => this.close({ focusNote: at, release: true }));
      return false;
    }
    const held = state.field(heldTable);
    if (held && held.to !== table.to)
      defer(() => {
        const h = this.view.state.field(heldTable);
        if (h) this.view.dispatch({ effects: holdTable.of({ ...h, to: table.to }) });
      });
    const texts = [table.header, ...table.body].map((r) => state.sliceDoc(r.from, r.to));
    if (!this.patchRows(table, texts)) {
      defer(() => this.close({ release: true }));
      return false;
    }
    // The edited cell: the one whose pipes still hold its range.
    const row = rowAt(table, this.range.from);
    const r = row >= 0 ? rowOf(table, row) : undefined;
    const col = r ? columnAt(r, this.range.from) : -1;
    const c = r?.cells[col];
    if (
      this.gone ||
      !r ||
      col < 0 ||
      col >= table.columns ||
      !c ||
      this.range.to > c.to ||
      this.missing
    ) {
      // Its row or cell went: to the nearest cell left.
      const place = {
        row: Math.min(this.place.row, rowCount(table) - 1),
        col: Math.min(this.place.col, table.columns - 1),
      };
      defer(() => this.moveTo(place, undefined, true));
      return false;
    }
    this.place = { row, col };
    return true;
  }

  /**
   * The drawing's rows brought in step with the table's source, in place: rows gone are removed,
   * rows added are drawn as their source's words, rows changed show their words as typed. False
   * when the table's shape changed beyond that (its columns).
   */
  patchRows(table: Table, texts: string[]): boolean {
    const tableEl = this.tableEl;
    if (!tableEl?.isConnected) return false;
    const old = this.rowTexts;
    if (tableEl.rows[0]?.cells.length !== table.columns) return false;
    // A table drawn in a view's order (tableView.ts): patched in the file's order, a row added shown
    // at the view's foot, and every row marked again with its row in the file.
    const viewed = !!tableEl.dataset.viewed;
    let p = 0;
    while (p < old.length && p < texts.length && old[p] === texts[p]) p++;
    let s = 0;
    while (
      s < old.length - p &&
      s < texts.length - p &&
      old[old.length - 1 - s] === texts[texts.length - 1 - s]
    )
      s++;
    const rows = fileOrderTrs(tableEl);
    const removed = rows.slice(p, old.length - s);
    const added = texts.slice(p, texts.length - s);
    const common = Math.min(removed.length, added.length);
    for (let k = 0; k < common; k++) this.fillRow(removed[k] as HTMLTableRowElement, table, p + k);
    for (let k = common; k < removed.length; k++) removed[k]?.remove();
    const made: HTMLTableRowElement[] = [];
    if (added.length > common) {
      const anchor = rows[old.length - s] ?? null;
      const parent =
        (viewed ? tableEl.tBodies[0] : anchor?.parentElement) ?? tableEl.tBodies[0] ?? tableEl;
      for (let k = common; k < added.length; k++) {
        const tr = document.createElement("tr");
        this.fillRow(tr, table, p + k);
        if (viewed) parent.appendChild(tr);
        else parent.insertBefore(tr, anchor && anchor.parentElement === parent ? anchor : null);
        made.push(tr);
      }
    }
    this.rowTexts = texts;
    if (viewed) {
      markFileOrder([
        ...rows.slice(0, p),
        ...removed.slice(0, common),
        ...made,
        ...rows.slice(old.length - s),
      ] as HTMLTableRowElement[]);
      if (this.box) applyView(this.view, this.box);
    }
    return true;
  }

  /** A drawn row's cells set to its source's words (the edited cell left alone). */
  fillRow(tr: HTMLTableRowElement, table: Table, index: number) {
    const r = rowOf(table, index);
    if (!r) return;
    const tag = index === 0 ? "th" : "td";
    while (tr.cells.length < table.columns) tr.appendChild(document.createElement(tag));
    for (let k = 0; k < table.columns; k++) {
      const el = tr.cells[k];
      if (!el || el === this.td) continue;
      const c = r.cells[k];
      const words = c ? this.view.state.sliceDoc(c.textFrom, c.textTo) : "";
      if (el.textContent === words) continue;
      el.textContent = words;
      plainCell(el);
    }
  }

  // -- Keys -------------------------------------------------------------------------------------

  keys() {
    const guard = (run: (v: EditorView) => boolean) => (v: EditorView) =>
      v.composing || this.composing ? false : run(v);
    return [
      // The values list first: Tab takes the chosen value and moves on, Enter takes it and stays.
      { key: "Tab", run: guard(() => (this.values?.takeChosen(), this.step(1))) },
      { key: "Shift-Tab", run: guard(() => this.step(-1)) },
      { key: "Enter", run: guard(() => this.values?.takeChosen() || this.vertical(1, true)) },
      // A line break in a cell is `<br>`; a code span cannot hold one.
      { key: "Shift-Enter", run: guard((v) => this.lineBreak(v)) },
      {
        key: "Escape",
        run: guard(
          (v) =>
            // A link's source shown in the cell: Escape draws it again (linkEdges.ts) first.
            !(v.state.field(openedLink, false) && v.state.facet(linksDrawn)) &&
            (this.values?.escape() || this.escape()),
        ),
      },
      { key: "ArrowUp", run: guard((v) => this.values?.move(-1) || this.edgeVertical(v, -1)) },
      { key: "ArrowDown", run: guard((v) => this.values?.move(1) || this.edgeVertical(v, 1)) },
      { key: "ArrowLeft", run: guard((v) => this.edgeSide(v, -1)) },
      { key: "ArrowRight", run: guard((v) => this.edgeSide(v, 1)) },
      // Undo belongs to the note.
      { key: "Mod-z", run: guard(() => undoStep(this.view)), preventDefault: true },
      { key: "Mod-Shift-z", run: guard(() => redoStep(this.view)), preventDefault: true },
      { key: "Mod-y", run: guard(() => redoStep(this.view)), preventDefault: true },
      // Past a cell's edge, Shift and an arrow start a cell selection; Cmd-A twice selects all cells.
      { key: "Shift-ArrowLeft", run: guard((v) => this.edgeSelect(v, 0, -1)) },
      { key: "Shift-ArrowRight", run: guard((v) => this.edgeSelect(v, 0, 1)) },
      { key: "Shift-ArrowUp", run: guard((v) => this.edgeSelect(v, -1, 0)) },
      { key: "Shift-ArrowDown", run: guard((v) => this.edgeSelect(v, 1, 0)) },
      { key: "Mod-a", run: guard((v) => this.allCells(v)) },
      // One cursor in a cell.
      { key: "Mod-Alt-ArrowUp", run: () => true },
      { key: "Mod-Alt-ArrowDown", run: () => true },
      // A task in a cell is text, and a cell has one line to move: these do nothing here, and are
      // never passed on to the note's own keys. The whole table's move (Alt-Shift-M) and Cmd-/
      // come with the menus (order of work, step 7); until then they are consumed too.
      ...consumedKeys(MAC).map((key) => ({ key, run: () => true, preventDefault: true })),
      // The row's and column's menu, and the table's.
      { key: "Mod-/", run: guard(() => this.menuHere()), preventDefault: true },
      // Option-Enter, the block menu's key: the cell's menu, with a link's rows first at one.
      { key: "Alt-Enter", run: guard((v) => this.menuHere(v)), preventDefault: true },
      // Rows (the row menu's actions, by key): through core's commands.
      ...this.rowKeys().map((k) => ({ ...k, run: guard(k.run), preventDefault: true })),
    ];
  }

  rowKeys(): { key: string; run: () => boolean }[] {
    return ACTIONS.flatMap((a) =>
      (a.keys ?? []).map((key) => ({ key, run: () => this.actHere(a.id) })),
    );
  }

  table(): Table | null {
    const state = this.view.state;
    return readTable(
      state.doc,
      state.doc.lineAt(Math.min(this.tableFrom, state.doc.length)).number,
    );
  }

  /** The file's rows as drawn, header first (a view may sort them or show only some). */
  drawn(): number[] {
    const table = this.table();
    if (this.tableEl?.dataset.viewed) return drawnRows(this.tableEl);
    return Array.from({ length: table ? rowCount(table) : 0 }, (_, i) => i);
  }

  /**
   * The row drawn after (or before) `row`: in a view's order, the keys follow the drawing. -1 before
   * the first, and the table's row count past the last.
   */
  nextRow(row: number, dir: 1 | -1, table: Table): number {
    if (!this.tableEl?.dataset.viewed) return row + dir;
    const d = drawnRows(this.tableEl);
    const i = d.indexOf(row) + dir;
    return i < 0 ? -1 : i >= d.length ? rowCount(table) : (d[i] as number);
  }

  /** Tab and Shift-Tab: the next or previous cell, its text selected. */
  step(dir: 1 | -1): boolean {
    const table = this.table();
    if (!table) return true;
    let { row, col } = this.place;
    col += dir;
    if (col >= table.columns) {
      col = 0;
      row = this.nextRow(row, 1, table);
    } else if (col < 0) {
      col = table.columns - 1;
      row = this.nextRow(row, -1, table);
    }
    if (row >= rowCount(table)) return this.addRow(table, 0);
    if (row < 0) return true;
    // After the key's own handling: the editor that took the key is not destroyed inside it.
    defer(() => this.moveTo({ row, col }, undefined, false, true));
    return true;
  }

  vertical(dir: 1 | -1, enter = false): boolean {
    const table = this.table();
    if (!table) return true;
    const row = this.nextRow(this.place.row, dir, table);
    if (enter && row >= rowCount(table)) return this.addRow(table, this.place.col);
    if (row < 0 || row >= rowCount(table)) return true;
    const col = this.place.col;
    defer(() => this.moveTo({ row, col }));
    return true;
  }

  edgeVertical(v: EditorView, dir: 1 | -1): boolean {
    const sel = v.state.selection.main;
    if (!sel.empty) return false;
    // Within a wrapped cell the keys move by visual line; from its first or last, to the next cell.
    const here = v.coordsAtPos(sel.head);
    const edge = v.coordsAtPos(dir > 0 ? v.state.doc.length : 0);
    if (here && edge && Math.abs(here.top - edge.top) > 2) return false;
    return this.vertical(dir);
  }

  edgeSide(v: EditorView, dir: 1 | -1): boolean {
    const sel = v.state.selection.main;
    if (!sel.empty) return false;
    if (dir < 0 ? sel.head > 0 : sel.head < v.state.doc.length) return false;
    const table = this.table();
    if (!table) return true;
    let { row, col } = this.place;
    col += dir;
    if (col >= table.columns) {
      col = 0;
      row = this.nextRow(row, 1, table);
    } else if (col < 0) {
      col = table.columns - 1;
      row = this.nextRow(row, -1, table);
    }
    if (row < 0 || row >= rowCount(table)) return true;
    defer(() => this.moveTo({ row, col }, dir < 0 ? Number.MAX_SAFE_INTEGER : 0));
    return true;
  }

  /**
   * Tab in the last cell, or Enter in the last row: a row added after the last, and the cell
   * editor moved into it (at `col`). One undo step. The new row is the alignment row with every
   * dash and colon made a space, so a tidy table stays tidy; written without outer pipes, it gets
   * them, or its empty edge cells would vanish. It goes before anything after the table (a block
   * id stays the table's), so it never takes in the text after it.
   */
  addRow(table: Table, col: number): boolean {
    const state = this.view.state;
    if (state.readOnly) {
      if (!isResting(state) && this.box) say(this.box, HELD);
      return true;
    }
    defer(() => {
      if (!this.cell || this.composing) return;
      const now = this.table();
      if (!now || now.from !== table.from || now.to !== table.to) return;
      const at = now.to;
      const insert = `\n${blankRow(this.view.state.sliceDoc(now.delimiter.from, now.delimiter.to), now)}`;
      const added = readRow(insert.slice(1), at + 1);
      const c = Math.min(col, now.columns - 1);
      const cell = added.cells[c];
      if (!cell) return;
      this.after = { row: rowCount(now), col: c };
      this.view.dispatch({
        changes: { from: at, insert: lines(insert) },
        selection: { anchor: cell.textFrom },
        annotations: [fromCell.of(true), tableEdit.of(true), isolateHistory.of("full")],
        userEvent: "input",
        scrollIntoView: false,
      });
    });
    return true;
  }

  /**
   * A row or column action (a key, a handle's menu, a "+"): core's command on the editor's text,
   * unsaved words included, applied as one undo step. It is an action that waits: bound to the
   * note's text when asked, and cancelled, saying so, if that changed before the answer came. With
   * the cell editor in the table, it goes where the action put its cell.
   */
  act(
    tableFrom: number,
    place: Place,
    action: TableAction,
    done?: (box: HTMLElement | null, to: Place) => void,
    /** Keep this order (tableView.ts): the view's own change with the rows', and the drawing's
     * rows marked just before (`before`, giving back what undoes that if refused). */
    extra?: {
      effects?: (next: Table, changes: ChangeSet) => StateEffect<unknown>[];
      before?: () => () => void;
      /** Checked when the answer comes: false when what was asked for is no longer what is shown. */
      still?: () => boolean;
    },
  ): boolean {
    const state = this.view.state;
    const doc = state.doc;
    const table = readTable(doc, doc.lineAt(Math.min(tableFrom, doc.length)).number);
    const box = boxOf(this.view, tableFrom) ?? this.box;
    if (table?.depth !== 0) return true;
    if (state.readOnly && !isResting(state)) {
      tell(box, HELD);
      return true;
    }
    // What cannot apply is said at once, as core would say it, with no round trip.
    const why = viewMoveOff(state, table, action, place) ?? action.cannot?.(place, table) ?? null;
    if (why) {
      tell(box, why);
      return true;
    }
    // The cell editor (or none) when asked: the cell goes where the action puts it only if it is
    // still the same editing, on the same cell, when the answer comes.
    const asked = this.cell;
    const line = doc.lineAt(table.from).number;
    void call<{ changes: { from: number; to: number; insert: string }[] }>(action.command, {
      note: state.facet(spellNote)(),
      line,
      text: doc.toString(),
      ...action.input(place),
    }).then(
      (r) => {
        const now = this.view.state;
        if (now.doc !== doc || this.composing || (extra?.still && !extra.still())) {
          tell(box, CHANGED);
          return;
        }
        if (now.readOnly && !isResting(now)) {
          tell(box, HELD);
          return;
        }
        if (!r.changes.length) return;
        const changes = coreChanges(r.changes, doc.length);
        const next = readTable(changes.apply(doc), line);
        if (!next) return;
        // Read now, not when asked: the cell being edited, or the cells selected, in this table.
        const editing = !!this.cell && this.tableFrom === table.from;
        const selecting = !this.cell && !!this.sel && this.tableFrom === table.from;
        const cur = { ...this.place };
        const offset = editing && this.cell ? this.cell.state.selection.main.head : undefined;
        // On the edited cell (a key, Cmd-/, its own row's or column's handle), it goes where the
        // action puts it; from another row's or column's handle, it stays with its own words,
        // wherever the action moves them.
        const own =
          (editing || selecting) &&
          this.cell === asked &&
          cur.row === place.row &&
          cur.col === place.col;
        const moved = action.target(place, next);
        const t = own ? moved : (action.map?.(cur, place, table, next) ?? cur);
        const to = {
          row: Math.max(0, Math.min(t.row, next.body.length)),
          col: Math.max(0, Math.min(t.col, next.columns - 1)),
        };
        const found = cellOf(next, to.row, to.col);
        const at =
          found && !found.missing
            ? found.cell.textFrom + Math.min(offset ?? 0, found.cell.textTo - found.cell.textFrom)
            : undefined;
        const same = next.columns === table.columns;
        const still = editing && same;
        if (still) this.after = { ...to, ...(offset === undefined ? {} : { at: offset }) };
        // A column changed or the table sorted in the file: a view by a column (its sort, Show
        // only) ends with it, the words found kept (decided
        // 14 November 2026: the column it named may be another now).
        const v = viewAt(now, table.from);
        const ends =
          !extra && v && (v.sort || v.only) && (action.of === "column" || !same)
            ? [
                setTableView.of({
                  from: table.from,
                  view: { ...v, sort: null, order: null, only: null, hidden: [] },
                }),
              ]
            : [];
        const undoBefore = extra?.before?.();
        this.view.dispatch({
          changes,
          effects: [...(extra?.effects?.(next, changes) ?? []), ...ends],
          ...(editing && at !== undefined ? { selection: { anchor: at } } : {}),
          annotations: [
            fromCell.of(true),
            // A handle's drop or menu works at rest too, as a control does.
            control.of(true),
            ...(still ? [tableEdit.of(true)] : []),
            isolateHistory.of("full"),
          ],
          userEvent: action.event,
          scrollIntoView: false,
        });
        // Refused after all (held since): nothing said as done.
        if (this.view.state.doc === now.doc) {
          undoBefore?.();
          return;
        }
        if (editing && !still) {
          // The columns changed under the cell editor: it closes, and opens again in the fresh
          // drawing, in the cell the action put it in.
          this.reopen = { tableFrom: table.from, ...to, at: offset ?? 0 };
          this.close({ release: true });
        } else if (selecting && same) {
          // Cells selected: the held drawing's rows brought in step, the selection on its cell.
          this.patchSelected();
          if (this.sel) this.select(to, to);
        } else if (selecting) {
          this.reopen = { tableFrom: table.from, ...to, at: 0, select: true };
          this.unselect(true);
        }
        announce(action.said);
        done?.(boxOf(this.view, table.from), moved);
      },
      (e: unknown) => {
        tell(box, (e as Error).message || CHANGED);
      },
    );
    return true;
  }

  /** The menu rows for a row's or column's actions (or both), with the table's own at the end. */
  menuRows(tableFrom: number, place: Place, of: "row" | "column" | "both"): MenuRow[] {
    const state = this.view.state;
    const table = readTable(
      state.doc,
      state.doc.lineAt(Math.min(tableFrom, state.doc.length)).number,
    );
    if (!table) return [];
    // Bound to the note's text when the menu opened: changed since (typing elsewhere, an undo, a
    // change from outside), the row or column it names may be another, so nothing is done.
    const since = state.doc;
    const bound = (run: () => void) => () => {
      if (this.view.state.doc !== since) {
        tell(boxOf(this.view, table.from) ?? this.box, CHANGED);
        return;
      }
      run();
    };
    const rows: MenuRow[] = ACTIONS.filter((a) => of === "both" || a.of === of).map((a) => ({
      label: a.label,
      key: a.keys?.[0],
      off: viewMoveOff(state, table, a, place) ?? a.cannot?.(place, table) ?? null,
      run: bound(() => this.act(table.from, place, a)),
    }));
    // Show only (smart tables, step 5): a choice or tags column's values, while you look.
    if (of !== "row") rows.push(...this.onlyRows(table.from, place.col, bound));
    // Remind me before (smart tables, step 9): a date column's each date, or a date cell's row.
    rows.push(...remindRows(this.view, table.from, place, of, bound, () => this.settle()));
    // + New row's fields from the keys too (Cmd-/), not only from the handle under the table.
    if (of !== "column" && table.depth === 0)
      rows.push({
        label: "New row…",
        run: bound(() => {
          this.settle();
          // Closing a cell may draw the table afresh: the row opens in whichever box is there,
          // or in the next one drawn.
          openNewRow(this.view, boxOf(this.view, table.from), table.from);
        }),
      });
    rows.push(
      {
        label: "Tidy pipes",
        run: bound(() => this.act(table.from, place, TIDY)),
      },
      {
        label: "Edit as Markdown",
        run: bound(() => this.asMarkdown(table.from)),
      },
    );
    return rows;
  }

  /** A column's Show only rows: Show all while some are shown only, then each value. */
  onlyRows(tableFrom: number, col: number, bound: (run: () => void) => () => void): MenuRow[] {
    const state = this.view.state;
    const v = viewAt(state, tableFrom);
    const out: MenuRow[] = [];
    const show = (pick: { key: string; value: string } | null) =>
      bound(() => {
        this.settle();
        const effect = onlyEffect(this.view.state, tableFrom, col, pick);
        if (effect) this.view.dispatch({ effects: effect });
        announce(pick ? `Showing only ${pick.value}` : "Showing all rows");
      });
    if (v?.only) out.push({ label: "Show all", run: show(null) });
    for (const pick of onlyValues(state, tableFrom, col).slice(0, 12))
      if (!(v?.only?.column === col && v.only.key === pick.key))
        out.push({ label: `Show only ${pick.value}`, run: show(pick) });
    return out;
  }

  /** Before a view moves rows: the cell editor closed and cells unselected. */
  settle() {
    if (this.cell) this.close({});
    else if (this.sel) this.unselect(true);
  }

  /**
   * Keep this order: the table editor's sort (T6) by the view's column and direction, as one undo.
   * The order is first read again from the words as they are, exactly as core's sort reads them,
   * so the rows written are the rows drawn; the drawing's rows then take their new places in the
   * file, so nothing moves.
   */
  keep(box: HTMLElement, v: TableView) {
    if (!v.sort) return;
    this.settle();
    const state = this.view.state;
    const fresh = sortEffect(state, v.from, v.sort.column, v.sort.direction);
    if (fresh) this.view.dispatch({ effects: fresh });
    const now = viewAt(this.view.state, v.from);
    const action = ACTIONS.find(
      (a) => a.id === (v.sort?.direction === "desc" ? "col-sort-desc" : "col-sort-asc"),
    );
    if (!now || !action || !box.querySelector("table")) return;
    // The table's drawing when the answer comes: the box asked from, or the one drawn since (an
    // edited cell's fresh drawing), whose rows are drawn in the same view's order.
    const live = (): HTMLElement | null => {
      if (box.isConnected) return box;
      for (const b of this.view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-drawn-table")) {
        const from = Number(b.dataset.from);
        if (Number.isFinite(from) && from <= this.view.state.doc.length) {
          const t = readTable(this.view.state.doc, this.view.state.doc.lineAt(from).number);
          if (t?.from === v.from) return b;
        }
      }
      return null;
    };
    this.act(
      v.from,
      { row: 0, col: v.sort.column },
      { ...action, said: "Kept in this order" },
      undefined,
      {
        effects: (next, changes) => {
          // The drawing held as it is (its rows already in the kept order) until the fresh one
          // comes, rather than the table shown as text meanwhile.
          const held = this.view.state.field(heldTable);
          const block = mapField
            ? this.view.state
                .field(mapField, false)
                ?.find((b) => b.kind === "table" && b.from <= v.to && b.to >= v.from)
            : undefined;
          const at = live() ?? box;
          const html = (at as HTMLElement & { drawnHtml?: string }).drawnHtml;
          const hold =
            held || html === undefined
              ? []
              : [
                  holdTable.of({
                    from: next.from,
                    to: Math.max(next.to, changes.mapPos(block?.to ?? v.to, 1)),
                    html,
                    shift: Number(at.dataset.shift),
                    composing: false,
                    editing: false,
                  }),
                ];
          return [keptEffect(now), ...hold];
        },
        before: () => adoptDrawnOrder(live()?.querySelector("table") as HTMLTableElement),
        // Another sort or Unsort since, or no drawing to hold: the order asked to keep is not
        // the one shown, so nothing is written.
        still: () => viewAt(this.view.state, v.from) === now && !!live()?.querySelector("table"),
      },
    );
  }

  /** Cmd-/ in a cell: the row's and column's menu, under the cell. */
  menuHere(cell?: EditorView): boolean {
    const td = this.td;
    if (!td) return true;
    const place = { ...this.place };
    const table = this.table();
    const name = table ? labelOf(this.view.state, table, place.row, place.col) : "";
    openTableMenu(
      td,
      name.replace(/, editing$/, ""),
      [...(cell ? linkRowsOf(cell) : []), ...this.menuRows(this.tableFrom, place, "both")],
      this.backFromMenu,
    );
    return true;
  }

  /** A table's menu closed: the focus back to the cell, or, closed by a click elsewhere, the cell
   * editor closed as a blur would have. */
  backFromMenu = (giveBack: boolean) => {
    if (giveBack) {
      // To the cell being edited, or to the table with its cells selected.
      if (this.cell) this.cell.focus();
      else if (this.sel) this.tableEl?.focus({ preventScroll: true });
      return;
    }
    setTimeout(() => {
      if (this.cell) this.closeIfAway();
      else if (
        this.sel &&
        !this.tableEl?.contains(document.activeElement) &&
        !tableMenuOpen() &&
        (typeof document.hasFocus !== "function" || document.hasFocus())
      )
        this.unselect(true);
    }, 0);
  };

  /** "Edit as Markdown": the table's source opened in the note, as its Show the source does. */
  asMarkdown(tableFrom: number) {
    const state = this.view.state;
    const table = readTable(
      state.doc,
      state.doc.lineAt(Math.min(tableFrom, state.doc.length)).number,
    );
    if (!table) return;
    if (this.cell) this.close({ release: true });
    this.view.dispatch({
      selection: { anchor: table.from },
      effects: openBlock.of({ from: table.from, to: table.to }),
      userEvent: "select",
    });
    this.view.focus();
  }

  /** A drawn table's handles, made once for its box. */
  attach(box: HTMLElement) {
    if (handlesOf.has(box)) return;
    // A row of fields open under this table's earlier drawing comes back under this one.
    newRowDrawn(this.view, box);
    const from = () => Number(box.dataset.from);
    // The edited cell's (or the selection's) column and row, for a handle's menu in that table.
    const here = () => (this.cell || this.sel) && this.box === box;
    const colOf = () => (here() ? this.place.col : 0);
    const rowOf = () => (here() ? this.place.row : 0);
    const title = (row: number, col: number, of: "row" | "column") => {
      const state = this.view.state;
      const table = readTable(
        state.doc,
        state.doc.lineAt(Math.min(from(), state.doc.length)).number,
      );
      if (!table) return of === "row" ? "Row" : "Column";
      return labelOf(state, table, row, col)
        .replace(/, editing$/, "")
        .split(", ")[of === "row" ? 0 : 1] as string;
    };
    const back = this.backFromMenu;
    handlesOf.set(
      box,
      new Handles(box, {
        rowMenu: (row, anchor) =>
          openTableMenu(
            anchor,
            title(row, 0, "row"),
            this.menuRows(from(), { row, col: colOf() }, "row"),
            back,
          ),
        columnMenu: (col, anchor) =>
          openTableMenu(
            anchor,
            title(0, col, "column"),
            this.menuRows(from(), { row: rowOf(), col }, "column"),
            back,
          ),
        addRow: () => {
          const state = this.view.state;
          const table = readTable(
            state.doc,
            state.doc.lineAt(Math.min(from(), state.doc.length)).number,
          );
          const below = ACTIONS.find((a) => a.id === "row-below");
          // The "+" adds at the foot, in a view too (where a row's own Insert below is off).
          if (table && below)
            this.act(
              table.from,
              { row: table.body.length, col: colOf() },
              { ...below, id: FOOT_ROW },
            );
        },
        newRow: () => openNewRow(this.view, box, from()),
        addColumn: () => {
          const state = this.view.state;
          const table = readTable(
            state.doc,
            state.doc.lineAt(Math.min(from(), state.doc.length)).number,
          );
          const right = ACTIONS.find((a) => a.id === "col-right");
          if (table && right) this.act(table.from, { row: rowOf(), col: table.columns - 1 }, right);
        },
        version: () => this.view.state.doc,
        locked: (of) => {
          if (of !== "row" || !rowsMoved(this.view.state, from())) return false;
          say(box, VIEW_MOVES);
          return true;
        },
        drop: (of, at, to, since, words) => {
          // Bound to the note's text when the drag began: anything changed since, nothing moves.
          if (this.view.state.doc !== since) return say(box, CHANGED);
          const place = of === "row" ? { row: at, col: colOf() } : { row: rowOf(), col: at };
          const start = from();
          this.act(start, place, dropAction(of, to), (_, where) =>
            markLanded(start, of, of === "row" ? where.row : where.col, words),
          );
        },
      }),
    );
  }

  /** An action on the edited cell's row or column, from a key. */
  actHere(id: string): boolean {
    const action = ACTIONS.find((a) => a.id === id);
    if (!this.cell || !action) return true;
    return this.act(this.tableFrom, this.place, action);
  }

  /** After a change to the table's rows from here: the drawing's rows patched, the editor moved. */
  land(to: { row: number; col: number; at?: number }) {
    const table = this.table();
    const box = this.box;
    if (table?.depth !== 0 || !box) return this.close({ focusNote: this.tableFrom, release: true });
    const state = this.view.state;
    const texts = [table.header, ...table.body].map((r) => state.sliceDoc(r.from, r.to));
    this.moving = true;
    this.unmount();
    this.moving = false;
    if (!this.patchRows(table, texts)) return this.close({ release: true });
    const row = Math.min(to.row, rowCount(table) - 1);
    const td = (this.tableEl ? trOf(this.tableEl, row) : undefined)?.cells[
      Math.min(to.col, table.columns - 1)
    ] as HTMLTableCellElement | undefined;
    const held = state.field(heldTable);
    if (!td || !held || !this.open(box, td, held.html, held.shift, to.at))
      return this.close({ release: true });
    td.scrollIntoView({ block: "nearest", inline: "nearest" });
    handlesOf.get(box)?.draw();
  }

  /** Shift-Enter: a line break in the cell, written `<br>`; nothing inside a code span. */
  lineBreak(v: EditorView): boolean {
    const sel = v.state.selection.main;
    const text = v.state.doc.toString();
    if (inCodeSpan(text, sel.from) || inCodeSpan(text, sel.to)) {
      if (this.box) say(this.box, NO_BREAK_IN_CODE);
      return true;
    }
    v.dispatch(v.state.replaceSelection("<br>"), { userEvent: "input" });
    return true;
  }

  /** Shift and an arrow at the cell's edge: a cell selection from this cell to the next. */
  edgeSelect(v: EditorView, dr: number, dc: number): boolean {
    const sel = v.state.selection.main;
    const len = v.state.doc.length;
    if (dc < 0 && sel.head > 0) return false;
    if (dc > 0 && sel.head < len) return false;
    if (dr !== 0) {
      const here = v.coordsAtPos(sel.head);
      const edge = v.coordsAtPos(dr > 0 ? len : 0);
      if (here && edge && Math.abs(here.top - edge.top) > 2) return false;
    }
    const place = { ...this.place };
    const table = this.table();
    if (!table) return true;
    const row = dr ? this.nextRow(place.row, dr > 0 ? 1 : -1, table) : place.row;
    defer(() => this.select(place, { row, col: place.col + dc }));
    return true;
  }

  /** Cmd-A: the cell's words; again, with them all selected, every cell of the table. */
  allCells(v: EditorView): boolean {
    const sel = v.state.selection.main;
    if (sel.from > 0 || sel.to < v.state.doc.length) return false;
    const table = this.table();
    if (!table) return true;
    const d = this.drawn();
    const last = { row: d[d.length - 1] ?? 0, col: table.columns - 1 };
    defer(() => this.select({ row: 0, col: 0 }, last));
    return true;
  }

  /**
   * Escape from a cell: the cell stays selected (cell selection).
   */
  escape(): boolean {
    // Escape from a cell keeps it selected: the table has the focus (cell selection); Escape again
    // leaves the table.
    const place = { ...this.place };
    defer(() => this.select(place, place));
    return true;
  }

  /**
   * Leave the table into the note's text (Escape from cell selection). The cursor goes to an empty
   * line of its own, after the table and its block id line (if any), with a blank line above it
   * and, if the note goes on, a blank line below: lines already there are used, missing ones added
   * (one undo step), so typing never joins the table or changes the block after it.
   */
  leaveTable(): boolean {
    defer(() => {
      this.unselect();
      const table = this.table();
      const state = this.view.state;
      if (!table) return this.close({ focusNote: this.range.to });
      const leave = leaveAfter(state, table.to);
      if (leave.insert) {
        // The held drawing keeps its end: the lines added after it are the note's text, not the table's.
        const held = state.field(heldTable);
        this.view.dispatch({
          changes: { from: leave.at, insert: lines(leave.insert) },
          effects: held ? holdTable.of({ ...held, to: Math.min(held.to, leave.at) }) : [],
          annotations: [fromCell.of(true), isolateHistory.of("full")],
          userEvent: "input",
          scrollIntoView: false,
        });
      }
      this.close({ focusNote: leave.cursor });
    });
    return true;
  }

  // -- Cell selection ---------------------------------------------------------------------------

  /**
   * The selection's rectangle as drawn: `rows` the file's rows it covers, top to bottom in the
   * drawing's order (a view's order, rows Show only hides left out), and its columns.
   */
  rect(): { rows: number[]; left: number; right: number } | null {
    const s = this.sel;
    if (!s) return null;
    const d = this.drawn();
    const a = Math.max(0, d.indexOf(s.anchor.row));
    const h = Math.max(0, d.indexOf(s.head.row));
    return {
      rows: d.slice(Math.min(a, h), Math.max(a, h) + 1),
      left: Math.min(s.anchor.col, s.head.col),
      right: Math.max(s.anchor.col, s.head.col),
    };
  }

  /**
   * Cell selection from `anchor` to `head`: the cell editor goes, the table keeps its drawing
   * (held), and the table has the focus as a grid, the selected cells marked.
   */
  select(anchor: Place, head: Place) {
    const tableEl = this.tableEl;
    const box = this.box;
    if (!tableEl?.isConnected || !box) return this.close({});
    const table = this.table();
    if (!table) return this.close({});
    const d = this.drawn();
    const clamp = (p: Place) => ({
      row: d.includes(p.row) ? p.row : p.row < 0 ? (d[0] ?? 0) : (d[d.length - 1] ?? 0),
      col: Math.max(0, Math.min(p.col, table.columns - 1)),
    });
    this.moving = true;
    this.unmount();
    this.moving = false;
    this.sel = { anchor: clamp(anchor), head: clamp(head) };
    this.place = { ...this.sel.head };
    this.paint();
    if (!tableEl.dataset.grid) {
      tableEl.dataset.grid = "1";
      tableEl.addEventListener("keydown", (e) => this.selectionKey(e));
      tableEl.addEventListener("copy", (e) => this.copyCells(e, false));
      tableEl.addEventListener("cut", (e) => this.copyCells(e, true));
      tableEl.addEventListener("blur", () =>
        setTimeout(() => {
          if (
            this.sel &&
            !tableEl.contains(document.activeElement) &&
            !this.box?.querySelector(".cm-table-sum")?.contains(document.activeElement) &&
            !tableMenuOpen()
          )
            if (document.hasFocus()) this.unselect(true);
        }, 0),
      );
    }
    tableEl.tabIndex = -1;
    tableEl.setAttribute("role", "grid");
    tableEl.setAttribute("aria-multiselectable", "true");
    tableEl.focus({ preventScroll: true });
    handlesOf.get(box)?.focusOn(this.place);
    const r = this.rect();
    const n = r ? r.rows.length * (r.right - r.left + 1) : 0;
    // The quick sum heard with the selection, only when it changed.
    const sum = this.sumSaid && this.sumSaid !== this.sumHeard ? `. ${this.sumSaid}` : "";
    this.sumHeard = this.sumSaid;
    announce(
      n > 1
        ? `${n} cells selected${sum}`
        : `${labelOf(this.view.state, table, this.place.row, this.place.col).replace(/editing$/, "selected")}`,
    );
  }

  /** The selected cells marked, the others not; their quick sum under the table. */
  paint() {
    const tableEl = this.tableEl;
    const r = this.rect();
    if (!tableEl) return;
    this.sumLine(r);
    const rows = new Set(r?.rows);
    Array.from(tableEl.rows).forEach((tr) => {
      const i = rowOfTr(tr);
      Array.from(tr.cells).forEach((td, j) => {
        const on = !!r && rows.has(i) && j >= r.left && j <= r.right;
        td.classList.toggle("is-selected", on);
        if (r) td.setAttribute("aria-selected", String(on));
        else td.removeAttribute("aria-selected");
      });
    });
  }

  /**
   * Quick sums (smart tables, step 4; docs/smart-table-plan.md, "3. Quick sums"): while two or more
   * cells are selected and some hold numbers or money, the table's line says their sum, average and
   * count, each figure a button that copies it. Cells that are not numbers are left out and said;
   * different currencies give the count only. Nothing is written. Read as the selection changes,
   * never while keys come in a cell.
   */
  sumLine(r: ReturnType<CellController["rect"]>) {
    const box = this.box;
    const tableEl = this.tableEl;
    if (!box || !tableEl) return;
    // One cell is nothing to sum: no table read at all (Claude review: each arrow read it).
    const figures = r && r.rows.length * (r.right - r.left + 1) > 1 ? this.quickSum(r) : null;
    let line = box.querySelector<HTMLElement>(":scope > .cm-table-sum");
    if (!figures) {
      this.sumSaid = "";
      line?.remove();
      return;
    }
    const said = figures.map((f) => `${f.label} ${f.figure ?? ""}`.trim()).join(" · ");
    this.sumSaid = said;
    if (!line) {
      line = document.createElement("p");
      line.className = "cm-table-sum";
      // Heard once through the selection's own announcement (select), not as a second live region.
      line.setAttribute("aria-live", "off");
      // A press on a figure keeps the cells selected (the table keeps the focus).
      line.addEventListener("mousedown", (e) => e.preventDefault());
      // The figures by keyboard (rule 12): Tab from the selected cells comes here (selectionKey);
      // Escape, or Shift-Tab from the first, goes back to the cells; leaving elsewhere ends it.
      line.addEventListener("keydown", (e) => {
        const figs = Array.from(line?.querySelectorAll("button") ?? []);
        if (e.key === "Escape" || (e.key === "Tab" && e.shiftKey && e.target === figs[0])) {
          e.preventDefault();
          e.stopPropagation();
          tableEl.focus({ preventScroll: true });
        }
      });
      line.addEventListener("focusout", () =>
        setTimeout(() => {
          const at = document.activeElement;
          if (
            !this.sel ||
            tableEl.contains(at) ||
            this.box?.querySelector(".cm-table-sum")?.contains(at)
          )
            return;
          if (!tableMenuOpen() && document.hasFocus()) this.unselect(true);
        }, 0),
      );
      box.appendChild(line);
    }
    if (line.dataset.said !== said) {
      line.dataset.said = said;
      const parts: Node[] = [];
      figures.forEach((f, i) => {
        if (i) parts.push(document.createTextNode(" · "));
        parts.push(document.createTextNode(f.figure === undefined ? f.label : `${f.label} `));
        if (f.figure === undefined) return;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "cm-table-sum-figure";
        b.textContent = f.figure;
        b.setAttribute("aria-label", `Copy ${f.label.toLowerCase()}, ${f.figure}`);
        const figure = f.figure;
        b.addEventListener("click", () => {
          if (!navigator.clipboard) return announce("Could not copy");
          void navigator.clipboard.writeText(figure).then(
            () => {
              b.classList.add("is-copied");
              announce(`Copied ${figure}`);
              setTimeout(() => b.classList.remove("is-copied"), 1200);
            },
            () => announce("Could not copy"),
          );
        });
        parts.push(b);
      });
      line.replaceChildren(...parts);
    }
    // Under the table, ending where the last column's words end (inside its cell's padding, not
    // under the "+" beside it): out of the flow, so nothing below moves.
    const t = tableEl.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const last = tableEl.rows[0]?.cells[tableEl.rows[0].cells.length - 1];
    const right = last
      ? last.getBoundingClientRect().right - parseFloat(getComputedStyle(last).paddingRight || "0")
      : t.right;
    line.style.left = `${t.left - b.left}px`;
    line.style.width = `${Math.max(0, right - t.left)}px`;
    line.style.top = `${t.bottom - b.top}px`;
  }

  /** The selected cells' sum, average and count, as the line shows them; null for nothing to sum. */
  quickSum(
    r: NonNullable<ReturnType<CellController["rect"]>>,
  ): { label: string; figure?: string }[] | null {
    const state = this.view.state;
    // Kept while the note is unchanged, so moving a selection reads the table once.
    const kept = this.kindsKept;
    const kinds =
      kept && kept.doc === state.doc && kept.from === this.tableFrom
        ? kept.kinds
        : kindsSource.get?.(state, this.tableFrom);
    if (!kinds) return null;
    this.kindsKept = { doc: state.doc, from: this.tableFrom, kinds };
    const cells: SumCell[] = [];
    // The header row is never summed.
    for (const row of r.rows)
      for (let col = r.left; col <= r.right; col++) {
        if (row === 0) continue;
        const column = kinds[col];
        const cell = column?.cells[row - 1];
        if (column && cell) cells.push({ source: cell.source, value: cell.value, column });
      }
    if (cells.length < 2) return null;
    const s = sumCells(cells);
    if (!s.count) return null;
    if (s.mixedCurrencies || !s.display)
      return [{ label: "Count", figure: String(s.count) }, { label: "Different currencies" }];
    // Written as the first counted cell is: its number style, and its currency where it has one.
    const first = cells[s.first];
    const style = first?.column.numberStyle ?? { decimal: ".", group: "," };
    const money = first?.column.kind === "money" ? moneyParts(first.value ?? "") : null;
    const written = (d: string) => {
      const n = styledFigure(d, style);
      return money && first?.value ? first.value.trim().replace(money.number, () => n) : n;
    };
    // The sum exactly, with the cells' own decimals (never rounded); the average to at least two.
    const [whole, fraction = ""] = (s.sum ?? "0").split(".");
    const sum = s.scale ? `${whole}.${fraction.padEnd(s.scale, "0")}` : (whole as string);
    const average =
      s.scale > 2
        ? (sumCells(cells, Math.min(100, s.scale)).display?.average ?? "")
        : s.display.average;
    return s.excluded
      ? [
          { label: `Sum of ${s.count} of ${s.total} cells`, figure: written(sum) },
          { label: "Average", figure: written(average) },
        ]
      : [
          { label: "Sum", figure: written(sum) },
          { label: "Average", figure: written(average) },
          { label: "Count", figure: String(s.count) },
        ];
  }

  /** Cell selection ended: the marks taken off; `release` lets the drawing go (the focus left). */
  unselect(release = false) {
    if (!this.sel) return;
    this.sel = null;
    this.paint();
    const tableEl = this.tableEl;
    tableEl?.removeAttribute("role");
    tableEl?.removeAttribute("aria-multiselectable");
    if (this.box) handlesOf.get(this.box)?.focusOn(null);
    if (release) this.close({});
  }

  /** The keys in cell selection (docs/table-editor-plan.md, "Cell selection" and "Keys"). */
  selectionKey(e: KeyboardEvent) {
    const s = this.sel;
    const table = this.table();
    if (!s || !table || e.isComposing) return;
    // A key from the cell editor bubbling up (its Escape made this selection a moment ago).
    if (e.defaultPrevented || (e.target as Element | null)?.closest?.(".cm-table-cell")) return;
    const mod = e.metaKey || e.ctrlKey;
    const r = this.rect() as NonNullable<ReturnType<CellController["rect"]>>;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const arrows: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const d = arrows[e.key];
    if (d && !mod && !e.altKey) {
      stop();
      // Up and Down by the rows as drawn.
      const head = {
        row: d[0] ? this.nextRow(s.head.row, d[0] > 0 ? 1 : -1, table) : s.head.row,
        col: s.head.col + d[1],
      };
      if (e.shiftKey) this.select(s.anchor, head);
      else this.select(head, head);
      return;
    }
    if (e.key === "Escape") {
      stop();
      this.leaveTable();
      return;
    }
    if (e.key === "Tab") {
      // With a quick sum showing, Tab goes to its figures, which copy (rule 12).
      const figure = this.box?.querySelector<HTMLElement>(":scope > .cm-table-sum button");
      if (figure && !e.shiftKey) {
        stop();
        figure.focus({ preventScroll: true });
        return;
      }
      // Tab leaves the table, to the next control on the page: the browser moves the focus.
      this.unselect(true);
      return;
    }
    const top = r.rows[0] ?? 0;
    if (e.key === "Enter" && !mod) {
      stop();
      this.editFrom({ row: top, col: r.left });
      return;
    }
    if ((e.key === "Backspace" || e.key === "Delete") && !mod && !e.altKey) {
      stop();
      this.empty();
      return;
    }
    if (mod && !e.altKey && e.key.toLowerCase() === "a") {
      stop();
      const drawn = this.drawn();
      this.select(
        { row: 0, col: 0 },
        { row: drawn[drawn.length - 1] ?? 0, col: table.columns - 1 },
      );
      return;
    }
    if (mod && !e.altKey && e.key.toLowerCase() === "z") {
      stop();
      if (e.shiftKey) redoStep(this.view);
      else undoStep(this.view);
      return;
    }
    if (mod && e.key === "/") {
      stop();
      const td = this.tableEl ? trOf(this.tableEl, top)?.cells[r.left] : undefined;
      if (td)
        openTableMenu(
          td,
          labelOf(this.view.state, table, top, r.left)
            .replace(/, editing$/, "")
            .trim(),
          this.menuRows(this.tableFrom, { row: top, col: r.left }, "both"),
          this.backFromMenu,
        );
      return;
    }
    // A letter typed: it replaces the top-left cell's words, and that cell is edited.
    if (e.key.length === 1 && !mod && !e.altKey) {
      stop();
      this.editFrom({ row: top, col: r.left }, e.key);
    }
  }

  /** Editing the cell at `place` from cell selection: at its end, or its words replaced by `typed`. */
  editFrom(place: Place, typed?: string) {
    const tableEl = this.tableEl;
    const box = this.box;
    this.unselect();
    const td = (tableEl ? trOf(tableEl, place.row) : undefined)?.cells[place.col] as
      | HTMLTableCellElement
      | undefined;
    const held = this.view.state.field(heldTable);
    if (!td || !box || !held || !this.open(box, td, held.html, held.shift))
      return this.close({ release: true });
    if (typed !== undefined && this.cell) {
      const cell = this.cell;
      cell.dispatch({
        changes: { from: 0, to: cell.state.doc.length, insert: typed },
        selection: { anchor: typed.length },
        userEvent: "input.type",
      });
    }
  }

  /** The selected cells emptied: one undo step. */
  empty() {
    const state = this.view.state;
    const table = this.table();
    const r = this.rect();
    if (!table || !r) return;
    if (state.readOnly && !isResting(state)) {
      if (this.box) say(this.box, HELD);
      return;
    }
    const changes: { from: number; to: number; insert: string }[] = [];
    let emptied = 0;
    for (const i of r.rows) {
      const row: { from: number; to: number; insert: string }[] = [];
      for (let j = r.left; j <= r.right; j++) {
        const c = cellOf(table, i, j);
        if (c && !c.missing && c.cell.textTo > c.cell.textFrom)
          row.push({ from: c.cell.textFrom, to: c.cell.textTo, insert: "" });
      }
      if (!row.length) continue;
      // An emptied edge cell of a row without outer pipes: the row gets them, keeping its cells.
      const line = state.doc.lineAt(row[0]?.from ?? 0);
      const kept = keepCells(line.text, line.from, row);
      if (!kept) {
        if (this.box) say(this.box, CHANGED);
        return;
      }
      changes.push(...kept.edits);
      emptied += row.length;
    }
    if (!changes.length) return;
    // Rows in a view's order: the changes in the file's.
    changes.sort((a, b) => a.from - b.from);
    this.view.dispatch({
      changes,
      annotations: [fromCell.of(true), control.of(true), isolateHistory.of("full")],
      userEvent: "delete",
      scrollIntoView: false,
    });
    if (this.view.state.doc === state.doc) return;
    this.patchSelected();
    announce(emptied === 1 ? "Cell emptied" : `${emptied} cells emptied`);
  }

  /**
   * The cells selected are gone (Cmd-Z took out the last row, or a column): with the focus here, the
   * cursor goes to the line under the table, so the next key still reaches the note.
   */
  dropSelection() {
    const here = !!this.box?.contains(document.activeElement);
    const end = this.table()?.to;
    this.unselect();
    this.close(here ? { focusNote: end === undefined ? this.tableFrom : end + 1 } : {});
  }

  /** After a change while cells are selected: the drawing's rows brought in step, the marks kept. */
  patchSelected() {
    const table = this.table();
    if (!table) return this.dropSelection();
    const state = this.view.state;
    const texts = [table.header, ...table.body].map((r) => state.sliceDoc(r.from, r.to));
    const old = this.rowTexts;
    // The rows as drawn until now: a view's order, or the file's.
    const was = this.tableEl?.dataset.viewed ? drawnRows(this.tableEl) : old.map((_, i) => i);
    if (!this.patchRows(table, texts)) return this.dropSelection();
    // Each end stays on a row that was selected; carryEnds says where when rows went (Cmd-Z).
    const sel = this.sel;
    if (sel) {
      const went = rowsWent(old, texts);
      const ends = carryEnds(sel.anchor.row, sel.head.row, was, went, this.drawn());
      if (!ends) return this.dropSelection();
      this.sel = { anchor: { ...sel.anchor, row: ends[0] }, head: { ...sel.head, row: ends[1] } };
      this.place = { ...this.sel.head };
    }
    this.paint();
  }

  /**
   * A row written from outside the cells (+ New row) while the old drawing stays: its rows brought in
   * step with the table, so a cell clicked before the fresh drawing comes is the one drawn there.
   */
  inStep(box: HTMLElement, before: string[]) {
    const tableEl = box.querySelector("table");
    if (this.cell || this.sel || !tableEl || tableEl.rows.length !== before.length) return;
    const state = this.view.state;
    const table = readTable(state.doc, state.doc.lineAt(Number(box.dataset.from)).number);
    if (table?.depth !== 0) return;
    this.box = box;
    this.tableEl = tableEl;
    this.tableFrom = table.from;
    this.rowTexts = before;
    this.patchRows(
      table,
      [table.header, ...table.body].map((r) => state.sliceDoc(r.from, r.to)),
    );
    handlesOf.get(box)?.draw();
  }

  /**
   * Copying the selected cells: Pompom's own format (each cell's source, as written) and
   * tab-separated text of the sources for other apps (step 8 makes it their plain values and adds
   * an HTML table). Cut empties them once the copy is made.
   */
  copyCells(e: ClipboardEvent, cut: boolean) {
    const table = this.table();
    const r = this.rect();
    if (!table || !r || !e.clipboardData) return;
    e.preventDefault();
    const state = this.view.state;
    const grid: string[][] = [];
    // As drawn: a view's order, rows Show only hides left out.
    for (const i of r.rows) {
      const row: string[] = [];
      for (let j = r.left; j <= r.right; j++) {
        const c = cellOf(table, i, j);
        row.push(c && !c.missing ? state.sliceDoc(c.cell.textFrom, c.cell.textTo) : "");
      }
      grid.push(row);
    }
    e.clipboardData.setData("application/x-pompom-cells", JSON.stringify(grid));
    e.clipboardData.setData("text/plain", grid.map((row) => row.join("\t")).join("\n"));
    if (cut) this.empty();
  }

  /** The cell editor moved to another cell of the table: made again there. */
  moveTo(place: Place, at?: number, fromElsewhere = false, selectAll = false) {
    const tableEl = this.tableEl;
    const box = this.box;
    if (!tableEl?.isConnected || !box) return this.close({});
    const td = trOf(tableEl, place.row)?.cells[place.col] as HTMLTableCellElement | undefined;
    this.moving = true;
    this.unmount(fromElsewhere);
    this.moving = false;
    if (!td) {
      this.close({ release: true });
      return;
    }
    const held = this.view.state.field(heldTable);
    if (!held || !this.open(box, td, held.html, held.shift, at)) {
      this.close({ release: true });
      return;
    }
    if (selectAll && this.cell) {
      const len = this.cell.state.doc.length;
      this.cell.dispatch({ selection: EditorSelection.single(0, len) });
    }
    td.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // -- Closing ----------------------------------------------------------------------------------

  /** After a blur: closed if the focus went elsewhere on the page (not to another app). */
  closeIfAway() {
    // A table's menu has the focus for a moment: the cell waits for it.
    if (!this.cell || this.moving || this.cell.hasFocus || tableMenuOpen()) return;
    // A link's card with its form (Edit link) has the focus: the cell waits for it.
    if (this.cell.state.field(formOpen, false)) return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    if (this.composing) {
      this.closeAfterCompose = true;
      return;
    }
    this.close({});
  }

  /** The cell editor taken out of its cell: its words shown as typed until a fresh drawing comes. */
  unmount(_fromElsewhere = false) {
    const cell = this.cell;
    const td = this.td;
    this.cell = null;
    this.td = null;
    this.resize?.disconnect();
    this.resize = null;
    this.values?.destroy();
    this.values = null;
    if (!cell || !td) return;
    if (this.box) handlesOf.get(this.box)?.focusOn(null);
    const text = cell.state.doc.toString();
    cell.destroy();
    td.classList.remove("is-editing");
    td.replaceChildren();
    if (text === this.openedWith) for (const n of this.saved) td.appendChild(n);
    else {
      td.textContent = text;
      plainCell(td);
    }
    this.saved = [];
    counts.closed++;
  }

  close(o: { focusNote?: number; release?: boolean }) {
    this.unmount();
    const held = this.view.state.field(heldTable);
    const effects: StateEffect<unknown>[] = [];
    if (held)
      effects.push(
        holdTable.of(o.release ? null : { ...held, editing: false, composing: false }),
        // The cell's fresh drawing, asked for at once rather than after the pause.
        renderNow.of(null),
      );
    // The focus back in the note's words from the table inside them (a click past the table after a
    // cell selection): the note was told the focus left when the table took it, but not that it
    // came back, so it stayed at rest and Escape from a block opened there put the note at rest
    // instead of selecting the block. It is told here.
    if (this.view.hasFocus) effects.push(focusIn.of(true));
    const len = this.view.state.doc.length;
    this.view.dispatch({
      effects,
      ...(o.focusNote !== undefined
        ? { selection: { anchor: Math.min(o.focusNote, len) }, userEvent: "select" }
        : {}),
    });
    if (o.focusNote !== undefined) this.view.focus();
  }

  destroy() {
    closeTableMenu();
    this.unmount();
  }
}

/**
 * A cell given new words before a fresh drawing comes: what was drawn from its old words (a date's
 * countdown, a smart table's kind: tableKinds.ts) is taken off, so nothing stale shows meanwhile.
 */
export function plainCell(el: HTMLElement) {
  for (const c of Array.from(el.classList))
    if (
      /^(?:cm-tk.*|cm-table-date|is-(?:number|money|percent|tick|identifier|choice|multi|soon|far|past))$/.test(
        c,
      )
    )
      el.classList.remove(c);
  delete el.dataset.pad;
  delete el.dataset.until;
  delete el.dataset.count;
  el.style.removeProperty("--tk-percent");
}

/** The render map's field, without importing drawn.ts (which imports this module). */
interface MapLike {
  kind: string;
  from: number;
  to: number;
  fresh: boolean;
  /** A table's map from core (docs/table-editor-plan.md, "Both must agree"). */
  table?: TableMap;
}

/**
 * Whether core's parse reads this table otherwise than the browser's reader, by the fresh drawing's
 * table map: then it is not edited cell by cell, but opens as text. No fresh drawing: not known
 * yet, so it goes on (the next fresh drawing is checked).
 */
function coreDisagrees(state: EditorState, table: Table): boolean {
  const block = mapField
    ? state
        .field(mapField, false)
        ?.find((b) => b.kind === "table" && b.fresh && b.from <= table.to && b.to >= table.from)
    : undefined;
  return block?.table ? !mapAgrees(table, block.table) : false;
}

/** Said when a table the readers disagree on will not open cell by cell. */
export const AS_TEXT =
  "This table is written in a way I cannot edit cell by cell, so it opens as text";
/** Said when a table is past the size edited cell by cell (plan, "Very large tables"). */
export const TOO_LARGE = "This table is too large to edit cell by cell, so it opens as text";
/** Said when a change in a cell waits because the note is being renamed or moved. */
export const HELD = "Held while the note changes";
/** Said when an action that waits finds the table changed before it ran. */
export const CHANGED = "The table changed, so nothing was done";
/** A row or column action: its menu row, its keys, the command it runs and where the cell goes. */
export interface TableAction {
  id: string;
  /** The menu's words. */
  label: string;
  /** "row", "column", or the whole table's. */
  of: "row" | "column";
  /** The keys that run it in a cell (CodeMirror's names); the first is shown in the menu. */
  keys?: string[];
  command: string;
  input(place: Place): Record<string, unknown>;
  /** Where the cell goes in the changed table. */
  target(place: Place, next: Table): Place;
  /** Where another cell (the one being edited) goes when the action is on `place`; the same
   * place when left out. */
  map?(cell: Place, place: Place, table: Table, next: Table): Place;
  /** Why it cannot apply here (core's own words), or null. */
  cannot?(place: Place, table: Table): string | null;
  /** Said once it is done. */
  said: string;
  event: "move" | "delete" | "input";
}

const headerMoves = (p: Place) => (p.row === 0 ? "The header row cannot move" : null);
const first = (p: Place) => headerMoves(p) ?? (p.row === 1 ? "Already the first row" : null);
const last = (p: Place, t: Table) =>
  headerMoves(p) ?? (p.row === t.body.length ? "Already the last row" : null);
const row = (where: string) => (p: Place) => ({ row: p.row, where });
const column =
  (extra: Record<string, unknown> = {}) =>
  (p: Place) => ({
    column: p.col + 1,
    ...extra,
  });
const same = (p: Place) => p;

/** A row or column moved from `from` to `to`: where each other one goes. */
export const moving = (i: number, from: number, to: number) =>
  i === from
    ? to
    : from < to && i > from && i <= to
      ? i - 1
      : to < from && i >= to && i < from
        ? i + 1
        : i;
/** Rows (or columns) from `at` on pushed along one (`by` 1) or pulled back one (`by` -1). */
const rowsShift =
  (at: (p: Place) => number, by: 1 | -1) =>
  (c: Place, p: Place): Place =>
    c.row >= at(p) ? { ...c, row: c.row + by } : c;
const colsShift =
  (at: (p: Place) => number, by: 1 | -1) =>
  (c: Place, p: Place): Place =>
    c.col >= at(p) ? { ...c, col: c.col + by } : c;
const rowMove =
  (dest: (p: Place, t: Table) => number) =>
  (c: Place, p: Place, t: Table): Place => ({ ...c, row: moving(c.row, p.row, dest(p, t)) });
const colMove =
  (dest: (p: Place) => number) =>
  (c: Place, p: Place): Place => ({ ...c, col: moving(c.col, p.col, dest(p)) });

/** A drag's drop: the row or column at `place` moved to `to` (its place in the table as it was). */
export function dropAction(of: "row" | "column", to: number): TableAction {
  return of === "row"
    ? {
        id: "row-drop",
        label: "Move",
        of,
        command: "table row move",
        input: (p) => ({ row: p.row, to }),
        target: (p) => ({ row: to, col: p.col }),
        map: rowMove(() => to),
        cannot: headerMoves,
        said: `Row moved to row ${to}`,
        event: "move",
      }
    : {
        id: "col-drop",
        label: "Move",
        of,
        command: "table column move",
        input: (p) => ({ column: p.col + 1, to: to + 1 }),
        target: (p) => ({ row: p.row, col: to }),
        map: colMove(() => to),
        said: `Column moved to column ${to + 1}`,
        event: "move",
      };
}

/** Row actions that move rows or insert among them: off while a view sorts or hides rows. */
const VIEW_OFF = new Set([
  "row-above",
  "row-below",
  "row-up",
  "row-down",
  "row-top",
  "row-bottom",
  "row-duplicate",
  "row-drop",
]);
/**
 * Why a row action cannot apply while a view draws rows in another order or hides some ("Show the
 * file's order to move rows"); a row added at the table's end (its "+") still is, at the view's foot.
 */
/** The add-row "+": Insert below the file's last row, which a view allows (VIEW_OFF lacks it). */
const FOOT_ROW = "row-foot";

function viewMoveOff(
  state: EditorState,
  table: Table,
  action: TableAction,
  place: Place,
): string | null {
  if (!VIEW_OFF.has(action.id) || !rowsMoved(state, table.from)) return null;
  return VIEW_MOVES;
}

/** Every row and column action, in the menus' order (docs/table-editor-plan.md, "Rows and columns"). */
export const ACTIONS: TableAction[] = [
  {
    id: "row-above",
    label: "Insert above",
    of: "row",
    command: "table row insert",
    input: row("above"),
    target: (p) => ({ row: p.row, col: p.col }),
    cannot: (p) => (p.row === 0 ? "Nothing can go above the header row" : null),
    map: rowsShift((p) => p.row, 1),
    said: "Row added above",
    event: "input",
  },
  {
    id: "row-below",
    label: "Insert below",
    of: "row",
    keys: ["Mod-Enter"],
    command: "table row insert",
    input: row("below"),
    target: (p) => ({ row: p.row + 1, col: p.col }),
    map: rowsShift((p) => p.row + 1, 1),
    said: "Row added below",
    event: "input",
  },
  {
    id: "row-up",
    label: "Move up",
    of: "row",
    keys: ["Alt-Shift-ArrowUp"],
    command: "table row move",
    input: row("up"),
    target: (p) => ({ row: p.row - 1, col: p.col }),
    cannot: first,
    map: rowMove((p) => p.row - 1),
    said: "Row moved up",
    event: "move",
  },
  {
    id: "row-down",
    label: "Move down",
    of: "row",
    keys: ["Alt-Shift-ArrowDown"],
    command: "table row move",
    input: row("down"),
    target: (p) => ({ row: p.row + 1, col: p.col }),
    cannot: last,
    map: rowMove((p) => p.row + 1),
    said: "Row moved down",
    event: "move",
  },
  {
    id: "row-top",
    label: "Move to top",
    of: "row",
    keys: ["Mod-Alt-Shift-ArrowUp"],
    command: "table row move",
    input: row("top"),
    target: (p) => ({ row: 1, col: p.col }),
    cannot: first,
    map: rowMove(() => 1),
    said: "Row moved to the top",
    event: "move",
  },
  {
    id: "row-bottom",
    label: "Move to bottom",
    of: "row",
    keys: ["Mod-Alt-Shift-ArrowDown"],
    command: "table row move",
    input: row("bottom"),
    target: (p, t) => ({ row: t.body.length, col: p.col }),
    cannot: last,
    map: rowMove((_, t) => t.body.length),
    said: "Row moved to the end",
    event: "move",
  },
  {
    id: "row-duplicate",
    label: "Duplicate",
    of: "row",
    command: "table row duplicate",
    input: (p) => ({ row: p.row }),
    target: (p) => ({ row: p.row + 1, col: p.col }),
    map: rowsShift((p) => p.row + 1, 1),
    said: "Row duplicated",
    event: "input",
  },
  {
    id: "row-delete",
    label: "Delete row",
    of: "row",
    keys: ["Alt-Shift-Backspace", "Alt-Shift-Delete"],
    command: "table row delete",
    input: (p) => ({ row: p.row }),
    target: (p, t) => ({ row: Math.min(p.row, t.body.length), col: p.col }),
    cannot: (p) => (p.row === 0 ? "The header row cannot be deleted" : null),
    map: rowsShift((p) => p.row + 1, -1),
    said: "Row deleted",
    event: "delete",
  },
  {
    id: "col-left",
    label: "Insert left",
    of: "column",
    command: "table column insert",
    input: column({ where: "left" }),
    target: same,
    map: colsShift((p) => p.col, 1),
    said: "Column added on the left",
    event: "input",
  },
  {
    id: "col-right",
    label: "Insert right",
    of: "column",
    command: "table column insert",
    input: column({ where: "right" }),
    target: (p) => ({ row: p.row, col: p.col + 1 }),
    map: colsShift((p) => p.col + 1, 1),
    said: "Column added on the right",
    event: "input",
  },
  {
    id: "col-move-left",
    label: "Move left",
    of: "column",
    command: "table column move",
    input: column({ where: "left" }),
    target: (p) => ({ row: p.row, col: p.col - 1 }),
    cannot: (p) => (p.col === 0 ? "Already the first column" : null),
    map: colMove((p) => p.col - 1),
    said: "Column moved left",
    event: "move",
  },
  {
    id: "col-move-right",
    label: "Move right",
    of: "column",
    command: "table column move",
    input: column({ where: "right" }),
    target: (p) => ({ row: p.row, col: p.col + 1 }),
    cannot: (p, t) => (p.col === t.columns - 1 ? "Already the last column" : null),
    map: colMove((p) => p.col + 1),
    said: "Column moved right",
    event: "move",
  },
  ...(["left", "centre", "right"] as const).map(
    (align): TableAction => ({
      id: `col-align-${align}`,
      label: `Align ${align}`,
      of: "column",
      command: "table column align",
      input: column({ align }),
      target: same,
      said: `Column aligned ${align}`,
      event: "input",
    }),
  ),
  {
    id: "col-sort-asc",
    label: "Sort A to Z",
    of: "column",
    command: "table sort",
    input: column({ direction: "asc" }),
    target: same,
    said: "Sorted, A to Z",
    event: "move",
  },
  {
    id: "col-sort-desc",
    label: "Sort Z to A",
    of: "column",
    command: "table sort",
    input: column({ direction: "desc" }),
    target: same,
    said: "Sorted, Z to A",
    event: "move",
  },
  {
    id: "col-delete",
    label: "Delete column",
    of: "column",
    command: "table column delete",
    input: column(),
    target: (p, t) => ({ row: p.row, col: Math.min(p.col, t.columns - 1) }),
    cannot: (_, t) => (t.columns === 1 ? "The last column cannot be deleted" : null),
    map: colsShift((p) => p.col + 1, -1),
    said: "Column deleted",
    event: "delete",
  },
];

/** "Tidy pipes" in the menus: the whole table lined up (core's `table tidy`). */
const TIDY: TableAction = {
  id: "tidy",
  label: "Tidy pipes",
  of: "row",
  command: "table tidy",
  input: () => ({}),
  target: same,
  said: "Pipes lined up",
  event: "input",
};

/** Each drawn table's handles, by its box. */
const handlesOf = new WeakMap<HTMLElement, Handles>();

/** The drawn box of the table starting at `from`, if it is drawn. */
function boxOf(view: EditorView, from: number): HTMLElement | null {
  return view.contentDOM.querySelector<HTMLElement>(`.cm-lp-drawn-table[data-from="${from}"]`);
}

/** Said when Shift-Enter is pressed inside a code span. */
export const NO_BREAK_IN_CODE = "A code span cannot hold a line break";

/**
 * Body rows and bytes past which a table opens as text (plan, "Very large tables"): about 400 rows
 * in 0.1 (13 November 2026), while opening large tables is made fast. A test may raise it with
 * `window.__pompomTableRows`, to time the 1,000 rows the next slice reaches.
 */
const MAX_ROWS_01 = 400;
export function maxRows(): number {
  const raised = (globalThis as { __pompomTableRows?: number }).__pompomTableRows;
  return typeof raised === "number" ? raised : MAX_ROWS_01;
}
export const MAX_BYTES = 50_000;

/**
 * Keys that do nothing in a cell, and are not passed on to the note's own keys. Ctrl-Enter only on
 * a Mac: on Linux and Windows Mod is Ctrl, and Ctrl-Enter is Insert below there, as Cmd-Enter is on
 * a Mac (found by the editing suite on Linux, 18 November 2026: the row was never added).
 */
export function consumedKeys(mac: boolean): string[] {
  return [
    "Mod-l",
    ...(mac ? ["Ctrl-Enter"] : []),
    "Alt-ArrowUp",
    "Alt-ArrowDown",
    // The whole table's move to another note: the block menu's, from outside the table.
    "Alt-Shift-m",
  ];
}
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Whether a table is past the size edited cell by cell. */
function tooLarge(state: EditorState, table: Table): boolean {
  if (table.body.length > maxRows()) return true;
  // UTF-8 bytes, counted without making a copy of a large table's text twice.
  const text = state.sliceDoc(table.from, table.to);
  if (text.length >= MAX_BYTES) return true;
  return text.length * 3 >= MAX_BYTES && new TextEncoder().encode(text).length >= MAX_BYTES;
}

/** The cell's name for a screen reader: its row and its column's header, then "editing". */
function labelOf(state: EditorState, table: Table, row: number, col: number): string {
  const h = table.header.cells[col];
  const name = (h ? state.sliceDoc(h.textFrom, h.textTo) : "").replace(/\s+/g, " ").trim();
  const column = name ? name.slice(0, 60) : `column ${col + 1}`;
  return `${row === 0 ? "Header row" : `Row ${row}`}, ${column}, editing`;
}

/**
 * A link's rows at the cell's caret (Option-Enter): Open, Edit link and Show the source, as the
 * block menu has them in the note's lines (docs/links-drawn-plan.md, 4.5 and 4.8).
 */
function linkRowsOf(cell: EditorView): MenuRow[] {
  const open = cell.state.facet(caretOpen)?.(cell);
  const link = cell.state.facet(caretLink)?.(cell);
  return [
    ...(open ? [{ label: "Open", run: open }] : []),
    ...(link?.edit ? [{ label: "Edit link", run: link.edit }] : []),
    ...(link ? [{ label: "Show the source", run: link.source }] : []),
  ];
}

/** Said under the table when it is drawn; heard either way. */
function tell(box: HTMLElement | null, text: string) {
  if (box) say(box, text);
  else announce(text);
}

/**
 * A short line said under the table, seen and heard: why it opens as text, or why a key did
 * nothing. It goes after a few seconds; a second one replaces the first.
 */
function say(box: HTMLElement, text: string) {
  announce(text);
  let line = box.querySelector<HTMLElement>(":scope > .cm-table-say");
  if (!line) {
    line = document.createElement("p");
    line.className = "cm-table-say";
    // Heard through announce; the line is for the eyes.
    line.setAttribute("aria-hidden", "true");
    box.appendChild(line);
  }
  line.textContent = text;
  const shown = line;
  const timer = Number(shown.dataset.timer);
  if (timer) clearTimeout(timer);
  shown.dataset.timer = String(
    setTimeout(() => {
      shown.remove();
    }, 4000),
  );
}

/**
 * An empty row for a table: its alignment row with every dash, colon and space made a space, so
 * the pipes line up as the table's do; with outer pipes, where the alignment row has none.
 */
export function blankRow(delimiter: string, table: Table): string {
  const d = table.delimiter;
  if (d.leadingPipe && d.trailingPipe) return delimiter.replace(/[^|]/g, " ").replace(/ +$/, "");
  return `|${"  |".repeat(table.columns)}`;
}

/** Whether a place in a cell's source is inside a code span (between its backtick runs). */
export function inCodeSpan(text: string, pos: number): boolean {
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let n = 0;
    while (text[i + n] === "`") n++;
    // The closing run: exactly as long.
    let j = i + n;
    let close = -1;
    while (j < text.length) {
      if (text[j] !== "`") {
        j++;
        continue;
      }
      let m = 0;
      while (text[j + m] === "`") m++;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      i += n;
      continue;
    }
    if (pos >= i + n && pos <= close) return true;
    i = close + n;
  }
  return false;
}

/**
 * Where the cursor goes on leaving a table into the text: an empty line of its own after the
 * table (and its block id line), a blank line above it, and a blank line below it if the note goes
 * on; `insert` adds the missing ones at `at`.
 */
export function leaveAfter(
  state: EditorState,
  tableTo: number,
): { at: number; insert: string; cursor: number } {
  const doc = state.doc;
  let end = doc.lineAt(tableTo);
  if (end.number < doc.lines) {
    const next = doc.line(end.number + 1);
    if (/^[ \t]*\^[\w-]+[ \t]*$/.test(next.text)) end = next;
  }
  let blank = 0;
  while (end.number + blank + 1 <= doc.lines && doc.line(end.number + blank + 1).text.trim() === "")
    blank++;
  const goesOn = end.number + blank + 1 <= doc.lines;
  const add = Math.max(0, (goesOn ? 3 : 2) - blank);
  const insert = "\n".repeat(add);
  // The cursor's line is the second after the table's end, once the missing lines are in (an
  // added line is empty, so the second line then starts two after the end).
  const cursor = add > 0 ? end.to + 2 : doc.line(end.number + 2).from;
  return { at: end.to, insert, cursor };
}

let mapField: StateField<MapLike[]> | null = null;
export function setDrawnMapField(f: StateField<MapLike[]>) {
  mapField = f;
}

/** Work that dispatches, done after the update that asked for it. */
const defer = (f: () => void) => queueMicrotask(f);

/** The smallest change turning `a` into `b`: their common start and end kept. */
function minimalChange(a: string, b: string): ChangeSpec {
  let p = 0;
  while (p < a.length && p < b.length && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (
    s < a.length - p &&
    s < b.length - p &&
    a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)
  )
    s++;
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) };
}

const cellPlugin = ViewPlugin.fromClass(CellController);

/** The view's line asks the cell editor of the note it is in. */
setViewHost({
  settle: (box) => controllerOf(box)?.settle(),
  keep: (box, v) => controllerOf(box)?.keep(box, v),
  announce,
});
/** Each table box's note editor, for the view's host. */
const editorOf = new WeakMap<HTMLElement, EditorView>();
function controllerOf(box: HTMLElement): CellController | null {
  const view = editorOf.get(box);
  return view?.plugin(cellPlugin) ?? null;
}

/**
 * A press on a drawn table's cell, with the spike on: the cell editor opens there. False when the
 * press is not one for it (a link, a box, a table that is not top-level), so it acts as before.
 */
export function pressCell(
  view: EditorView,
  box: HTMLElement,
  e: MouseEvent,
  html: string,
  shift: number,
): boolean {
  if (!tableEditingOn() || e.button !== 0) return false;
  const target = e.target as HTMLElement;
  if (target.closest(".cm-table-cell")) return true;
  if (target.closest("a, input, button, img")) return false;
  const td = target.closest<HTMLTableCellElement>("td, th");
  if (!td || !box.contains(td)) return false;
  const ctl = view.plugin(cellPlugin);
  if (!ctl) return false;
  // The clicked place in the cell's words: the drawn text before the click, found in the source.
  let at: number | undefined;
  const caret = (
    document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
    }
  ).caretPositionFromPoint?.(e.clientX, e.clientY);
  if (caret && td.contains(caret.offsetNode)) {
    const before = document.createRange();
    before.setStart(td, 0);
    before.setEnd(caret.offsetNode, caret.offset);
    const source = sourceOfCell(view.state, box, td);
    if (source !== null)
      at = placeInCell(
        td.textContent ?? "",
        before.toString().length,
        source,
        view.state.facet(linksDrawn),
      );
  }
  e.preventDefault();
  const tableEl = td.closest("table") as HTMLTableElement;
  const tr = td.parentElement as HTMLTableRowElement;
  const place = { row: rowOfTr(tr), col: Array.from(tr.cells).indexOf(td) };
  if (ctl.sel) ctl.unselect();
  if (ctl.cell) {
    if (ctl.composing) return true;
    if (ctl.tableEl === tableEl) {
      ctl.moveTo(place, at);
      dragFrom(ctl, tableEl, place);
      return true;
    }
    ctl.close({});
  }
  const opened = ctl.open(box, td, html, shift, at);
  if (opened) dragFrom(ctl, tableEl, place);
  return opened;
}

/**
 * Opens the cell editor in `td` of a drawn table, its cursor at the end of the cell's words, as a
 * click there would (Overdue's table dates in To do: the date cell ready to edit). False when it
 * cannot open there (the spike off, a table that is not top-level, too large).
 */
export function openCellAt(view: EditorView, box: HTMLElement, td: HTMLTableCellElement): boolean {
  if (!tableEditingOn()) return false;
  const ctl = view.plugin(cellPlugin);
  const html = (box as HTMLElement & { drawnHtml?: string }).drawnHtml;
  if (!ctl || html === undefined) return false;
  if (ctl.sel) ctl.unselect();
  if (ctl.cell) {
    if (ctl.composing) return false;
    ctl.close({});
  }
  return ctl.open(box, td, html, Number(box.dataset.shift));
}

/** The old drawing's rows after a row was written from outside the cells: `before`, its rows' source. */
export function drawingInStep(view: EditorView, box: HTMLElement, before: string[]) {
  if (box.isConnected) view.plugin(cellPlugin)?.inStep(box, before);
}

/** A press held and moved across cells: a cell selection from the pressed cell to the one under it. */
function dragFrom(ctl: CellController, tableEl: HTMLTableElement, anchor: Place) {
  const move = (e: MouseEvent) => {
    if (!(e.buttons & 1)) return up();
    const td = (e.target as HTMLElement | null)?.closest?.<HTMLTableCellElement>("td, th");
    if (!td || !tableEl.contains(td) || td.closest(".cm-table-cell")) return;
    const tr = td.parentElement as HTMLTableRowElement;
    const head = { row: rowOfTr(tr), col: Array.from(tr.cells).indexOf(td) };
    if (
      ctl.sel
        ? ctl.sel.head.row === head.row && ctl.sel.head.col === head.col
        : head.row === anchor.row && head.col === anchor.col
    )
      return;
    if (ctl.composing) return;
    e.preventDefault();
    if (ctl.tableEl !== tableEl) return up();
    ctl.select(anchor, head);
  };
  const up = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", up, true);
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", up, true);
}

/**
 * Where a click in a cell's drawing lands in its source, with links drawn while writing: a link's
 * hidden pieces are never matched by drawn letters (only its title's are), so `[[ab\|ab]]` is
 * placed by its words, not its target; a place in a hidden piece or at a title's inner edge goes
 * to the link's nearer outer edge, as the cell editor's own cursor would.
 */
export function placeInCell(drawn: string, offset: number, source: string, linksOn: boolean) {
  if (!linksOn) return drawnToSource(drawn, offset, source);
  const links = cellLinksOf(source);
  const hidden = links.flatMap(
    (l): Array<[number, number, string?]> =>
      l.whole
        ? [[l.from, l.to, wholeWords(source.slice(l.from, l.to))]]
        : [
            [l.from, l.titleFrom],
            [l.titleTo, l.to],
          ],
  );
  const at = drawnToSource(drawn, offset, source, hidden);
  for (const l of links) {
    if (at <= l.from || at >= l.to) continue;
    if (l.whole) return at - l.from <= l.to - at ? l.from : l.to;
    if (at <= l.titleFrom) return l.from;
    if (at >= l.titleTo) return l.to;
  }
  return at;
}

/**
 * The words a wikilink drawn whole shows at rest, as Reading words it: a day ("Thu 19 Nov"), a
 * note and its heading ("Tea › Green"), a heading of this note alone ("Green"), a block's note.
 * Undefined for anything else (maths), which is then never matched.
 */
function wholeWords(written: string): string | undefined {
  const m = /^\[\[([^[\]|\n]+?)(?:\\?\|)?\]\]$/.exec(written);
  if (!m) return undefined;
  const words = (m[1] ?? "").replace(/\\$/, "").trim();
  const hash = words.indexOf("#");
  const path = hash >= 0 ? words.slice(0, hash) : words;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const daily = /^Daily\/\d{4}-\d{2}-\d{2}(?:\.md)?$/.test(path)
    ? dayName(path.endsWith(".md") ? path : `${path}.md`)
    : undefined;
  if (hash < 0) return daily ?? name;
  const rest = words.slice(hash + 1);
  if (rest.startsWith("^")) return hash === 0 ? undefined : (daily ?? name);
  const steps = rest.split("#").join(" › ");
  return hash === 0 ? steps : `${daily ?? name} › ${steps}`;
}

/** The links of a cell's words, read as the cell editor reads them (cellLinks.ts). */
function cellLinksOf(source: string): LinkSpan[] {
  const state = EditorState.create({
    doc: source,
    extensions: [markdown({ base: markdownLanguage }), escapedBars.of(true)],
  });
  ensureSyntaxTree(state, state.doc.length, 50);
  return linksIn(state, 0, source.length);
}

/** A drawn cell's source, read from the note by its place in the table; null if not found. */
function sourceOfCell(
  state: EditorState,
  box: HTMLElement,
  td: HTMLTableCellElement,
): string | null {
  const tableEl = td.closest("table");
  const tr = td.parentElement as HTMLTableRowElement | null;
  if (!tableEl || !tr) return null;
  const from = Number(box.dataset.from);
  if (!Number.isFinite(from) || from > state.doc.length) return null;
  const table = readTable(state.doc, state.doc.lineAt(from).number);
  const found = table && cellOf(table, rowOfTr(tr), Array.from(tr.cells).indexOf(td));
  if (!found || found.missing) return found?.missing ? "" : null;
  return state.sliceDoc(found.cell.textFrom, found.cell.textTo);
}

/**
 * Where a click in a cell's drawing lands in its source. The drawn text is the source with its
 * marks taken out (`**`, a link's target, an entity's name), so each drawn character is found in
 * the source in order, the first match after the last; the place is just after the last character
 * before the click. Where the drawing is not the source's own letters (maths, a picture), a
 * character is not found, and the place stays at the edge of the last one found.
 */
export function drawnToSource(
  drawn: string,
  offset: number,
  source: string,
  /**
   * What is not drawn as the source's own letters: a link's brackets and target, never matched;
   * or a link drawn whole as other words (a day, "Note › Heading"), matched as those words.
   */
  hidden: Array<[number, number, string?]> = [],
): number {
  // After the last drawn letter (a click in the cell's empty space): the source's end.
  if (offset >= drawn.length) return source.length;
  // The source in pieces a place may not fall inside: an entity (`&amp;`) is one, drawn as one
  // character; every other character is its own.
  const pieces: { from: number; to: number; shows: string }[] = [];
  for (let i = 0; i < source.length; ) {
    const off = hidden.find(([a, b]) => a <= i && i < b);
    if (off) {
      pieces.push({ from: i, to: off[1], shows: off[2] ?? "" });
      i = off[1];
      continue;
    }
    const entity = /^&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/.exec(
      source.slice(i, i + 40),
    );
    const shows = entity ? decodeEntity(entity[0]) : null;
    if (entity && shows !== null) {
      pieces.push({ from: i, to: i + entity[0].length, shows });
      i += entity[0].length;
    } else {
      const ch = String.fromCodePoint(source.codePointAt(i) as number);
      pieces.push({ from: i, to: i + ch.length, shows: ch });
      i += ch.length;
    }
  }
  let p = 0;
  let placed = 0;
  for (let i = 0; i < offset; ) {
    const ch = String.fromCodePoint(drawn.codePointAt(i) as number);
    let k = p;
    let step = ch.length;
    for (; k < pieces.length; k++) {
      const shows = (pieces[k] as { shows: string }).shows;
      if (shows === ch) break;
      // A link drawn whole as other words: those words, at once.
      if (shows.length > ch.length && drawn.startsWith(shows, i)) {
        step = shows.length;
        break;
      }
    }
    if (k >= pieces.length) break;
    i += step;
    placed = (pieces[k] as { to: number }).to;
    p = k + 1;
  }
  return placed;
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};
/** What an entity is drawn as; null when it is not one (then its letters are drawn as written). */
function decodeEntity(entity: string): string | null {
  const body = entity.slice(1, -1);
  if (body[0] === "#") {
    const n =
      body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "\ufffd";
  }
  if (NAMED[body] !== undefined) return NAMED[body] as string;
  if (typeof document === "undefined") return null;
  const t = document.createElement("textarea");
  t.innerHTML = entity;
  return t.value === entity ? null : t.value;
}

/**
 * A drawn table's box, as it is made: with the spike on, its handles and "+" buttons, for a
 * top-level table that is not too large to edit cell by cell.
 */
export function tableBox(view: EditorView, box: HTMLElement) {
  if (!tableEditingOn()) return;
  const ctl = view.plugin(cellPlugin);
  const state = view.state;
  const from = Number(box.dataset.from);
  if (!ctl || !Number.isFinite(from) || from > state.doc.length) return;
  const table = readTable(state.doc, state.doc.lineAt(from).number);
  if (table?.depth !== 0 || tooLarge(state, table)) return;
  ctl.attach(box);
  editorOf.set(box, view);
  const tools = attachViewTools(view, box);
  // A long table's header kept in sight, a wide one's first column (smart tables, step 10).
  attachSticky(box);
  // Rows as cards on a narrow screen (smart tables, step 11), with the table's own tools.
  attachCards(view, box, {
    sorted: () => tools.sorted(),
    sortTo: (column, direction) => tools.sortTo(column, direction),
    onlyRows: (column) => {
      const at = tableAtBox(view.state, box);
      if (!at) return [];
      const since = view.state.doc;
      return ctl.onlyRows(at.from, column, (run) => () => {
        if (view.state.doc !== since) {
          tell(box, CHANGED);
          return;
        }
        run();
      });
    },
    openFind: () => tools.openFind(),
    newRow: () => openNewRow(view, box, tableAtBox(view.state, box)?.from ?? from),
    from: () => tableAtBox(view.state, box)?.from ?? null,
  });
  // The private suggestion under a table holding document numbers (smart tables, step 12).
  attachPrivate(view, box);
}

/**
 * Text written with "\n" between its lines, as the note's own lines. A note kept with CRLF line
 * ends has "\r\n" as its editor's line separator, where a "\n" inside a string would be one
 * character of a single line; a Text carries its lines whatever the separator.
 */
export const lines = (text: string): Text => Text.of(text.split("\n"));

/** Core's changes (on the note's text with "\n" line breaks) as changes to the editor's note. */
export function coreChanges(
  changes: readonly { from: number; to: number; insert: string }[],
  length: number,
): ChangeSet {
  return ChangeSet.of(
    changes.map((c) => ({ from: c.from, to: c.to, insert: lines(c.insert) })),
    length,
  );
}

/** The spike's parts in the note's editor (always there; they do nothing until a cell is pressed). */
export function tableCell() {
  // The pieces asked now, so the answer is in before the first press on a cell.
  void pieces();
  return [heldTable, cellPlugin, pastedTable, pasteCells, ...tableViewParts(), newRowParts()];
}

// ---------------------------------------------------------------------------------------------
// Making tables (docs/table-editor-plan.md, "Making tables"; order of work, step 8's two parts in
// 0.1): "Table" in the / menu, and cells pasted on an empty line.

/**
 * "Table" in the / menu with the table editor on: core's `makeTable` (the same as `table make`) on
 * the line, the `/table` typed there taken away in the same change (one Cmd-Z gives it back), and
 * the cell editor opened in the first header cell once the table is drawn. Worked out here in the
 * page, at once: never a wait on the server, however busy it is (15 November 2026, through
 * Desk: "the first few /table work fast, then start slowing down. also, the /table after an image
 * sees wait forever"). Where core cannot make one there (`otherwise`), the / menu writes its table
 * as text, as before, so the menu always does something.
 */
export function makeTableHere(view: EditorView, from: number, to: number, otherwise: () => void) {
  const state = view.state;
  const ctl = view.plugin(cellPlugin);
  if (!ctl || (state.readOnly && !isResting(state))) return otherwise();
  const typed = ChangeSet.of([{ from, to }], state.doc.length);
  const emptied = typed.apply(state.doc);
  let made: TableResult;
  try {
    made = makeTable(emptied.toString(), emptied.lineAt(from).from);
  } catch {
    return otherwise();
  }
  const cursor = "refused" in made ? undefined : made.selection?.anchor;
  if ("refused" in made || !made.changes.length || cursor === undefined) return otherwise();
  view.dispatch({
    changes: typed.compose(coreChanges(made.changes, emptied.length)),
    selection: { anchor: cursor },
    // Drawn at once, not after the pause that follows typing (15 November 2026, through
    // Desk: "/Table ... takes quite a bit long time to take effect and draw table lines").
    effects: renderSoon.of(null),
    annotations: isolateHistory.of("full"),
    userEvent: "input.complete",
  });
  // Where the cursor landed, after the editor's own filters had their say.
  ctl.reopen = { tableFrom: cursor, row: 0, col: 0, at: 0, caret: view.state.selection.main.head };
  announce("Table made, 3 columns");
}

/** A table made by a paste, while it is unchanged: "Keep as text" turns it back into the paste. */
interface Pasted {
  /** The range the conversion wrote (blank lines it added included). */
  from: number;
  to: number;
  /** The text as pasted, which "Keep as text" puts back. */
  pasted: string;
  /** Where the table ends, for the button under it. */
  end: number;
}
const setPasted = StateEffect.define<Pasted | null>();

class KeepAsText extends WidgetType {
  constructor(readonly at: number) {
    super();
  }
  override eq(other: KeepAsText) {
    return other.at === this.at;
  }
  toDOM(view: EditorView) {
    const line = document.createElement("div");
    line.className = "cm-table-keep";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cm-table-keep-button";
    b.textContent = "Keep as text";
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => keepAsText(view));
    line.append(b);
    return line;
  }
  override ignoreEvent() {
    return true;
  }
}

/** The table a paste made, kept while no change touches it. */
const pastedTable = StateField.define<Pasted | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPasted)) return e.value;
    if (!value || !tr.docChanged) return value;
    let touched = false;
    tr.changes.iterChangedRanges((a, z) => {
      if (z >= value.from && a <= value.to) touched = true;
    });
    if (touched) return null;
    return {
      ...value,
      from: tr.changes.mapPos(value.from, 1),
      to: tr.changes.mapPos(value.to, -1),
      end: tr.changes.mapPos(value.end, -1),
    };
  },
  provide: (f) =>
    EditorView.decorations.from(
      f,
      (v): DecorationSet =>
        v
          ? Decoration.set([
              Decoration.widget({ widget: new KeepAsText(v.end), block: true, side: 1 }).range(
                v.end,
              ),
            ])
          : Decoration.none,
    ),
});

/** "Keep as text": the table made by the paste turned back into the text pasted, one undo step. */
export function keepAsText(view: EditorView): boolean {
  const p = view.state.field(pastedTable, false);
  if (!p) return false;
  const state = view.state;
  if (state.readOnly && !isResting(state)) {
    announce(HELD);
    return false;
  }
  view.dispatch({
    changes: { from: p.from, to: p.to, insert: lines(p.pasted) },
    selection: { anchor: p.from + p.pasted.length },
    effects: setPasted.of(null),
    // The button works at rest too, as a control does.
    annotations: [control.of(true), isolateHistory.of("full")],
    userEvent: "input",
  });
  if (view.state.doc === state.doc) return false;
  if (!isResting(view.state)) view.focus();
  announce("Kept as text");
  return true;
}

/**
 * Cells pasted on an empty line (copied from Numbers, Excel or Google Sheets: lines of cells
 * separated by tabs): the paste goes in as text, one undo step, then core's `table convert` makes
 * it a table, a second step, with "Keep as text" under it while the table is unchanged. Anything
 * else is an ordinary paste.
 */
const pasteCells = EditorView.domEventHandlers({
  paste(e, view) {
    if (!tableEditingOn() || (e.target as Element | null)?.closest?.(".cm-table-cell"))
      return false;
    const raw = e.clipboardData?.getData("text/plain") ?? "";
    const text = raw.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    const state = view.state;
    const sel = state.selection;
    const first = text.split("\n", 1)[0] ?? "";
    if (sel.ranges.length > 1 || !sel.main.empty || !first.includes("\t")) return false;
    // A list line copied with its tab indent is no row of cells: LiveEditor's paste levels it.
    if (/^[ \t]+(?:[-*+]|\d{1,9}[.)])[ \t]/.test(first)) return false;
    const line = state.doc.lineAt(sel.main.head);
    // Held, or at rest (where nothing is pasted): not this paste's to take.
    if (line.text !== "" || state.readOnly || isResting(state)) return false;
    e.preventDefault();
    // The pasted lines stand as a block of their own: a blank line kept between them and words
    // just above or below, which would otherwise take them in as one paragraph (decided
    // 13 November 2026: plan, step 8 (e)).
    const above = line.number > 1 && state.doc.line(line.number - 1).text.trim() !== "";
    const below =
      line.number < state.doc.lines && state.doc.line(line.number + 1).text.trim() !== "";
    const at = line.from + (above ? 1 : 0);
    view.dispatch({
      changes: {
        from: line.from,
        insert: lines(`${above ? "\n" : ""}${text}${below ? "\n" : ""}`),
      },
      selection: { anchor: at + text.length },
      annotations: isolateHistory.of("before"),
      userEvent: "input.paste",
    });
    const doc = view.state.doc;
    // Where the caret was after the paste: moved since, it stays where it went.
    const pastedSel = view.state.selection;
    const count = text.split("\n").length;
    void call<{ changes: { from: number; to: number; insert: string }[]; cursor?: number }>(
      "table convert",
      {
        note: view.state.facet(spellNote)(),
        line: line.number + (above ? 1 : 0),
        lines: count,
        text: doc.toString(),
      },
    ).then(
      (r) => {
        if (view.state.doc !== doc || !r.changes.length || r.cursor === undefined) return;
        const changes = coreChanges(r.changes, doc.length);
        const after = changes.apply(doc);
        const table = readTable(after, after.lineAt(r.cursor).number);
        const first = r.changes[0] as { from: number; to: number; insert: string };
        const rows = table ? table.body.length : 0;
        view.dispatch({
          changes,
          ...(view.state.selection.eq(pastedSel)
            ? { selection: { anchor: table ? table.to : r.cursor } }
            : {}),
          effects: setPasted.of(
            table
              ? {
                  from: first.from,
                  to: first.from + first.insert.length,
                  pasted: doc.sliceString(first.from, first.to),
                  end: table.to,
                }
              : null,
          ),
          annotations: isolateHistory.of("full"),
          userEvent: "input",
        });
        if (view.state.doc === doc) return;
        announce(`Pasted ${rows} ${rows === 1 ? "row" : "rows"} as a table`);
      },
      () => {
        // Not cells after all (uneven lines, a quote): it stays as pasted.
      },
    );
    return true;
  },
});
