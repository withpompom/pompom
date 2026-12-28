// Smart tables, step 5 (docs/smart-table-plan.md, "4. Find and sort while you look"): a table
// sorted, some of its rows shown only, or its rows found, while you look. Nothing is written and
// nothing is kept: the view lives in the note's editor state only, so it ends when the note is
// closed or opened afresh, and Back brings it back with the place (S6). Keep this order is the one
// way to keep it, by the table editor's own sort (T6), as one undo.
//
// The drawing moves its rows, never rebuilds them: each body row is marked with its row in the
// file (`data-row`, from 1; the header is row 0), so the cell editor, cell selection, the handles
// and ticks find a drawn row's place in the file through `rowOfTr` and `trOf`, whatever the order
// it is drawn in. The view's order is held as drawn until you ask again: a row you edit never
// moves, a row added shows at the foot, and an edit that leaves the rows out of order says so.
import { type EditorState, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import {
  type ColumnKind,
  columnValues,
  type Direction,
  readTable,
  rowsInOrder,
  sortedRows,
  type Table,
  tableCells,
} from "../../../../packages/core/src/tables/index.ts";

// ---------------------------------------------------------------------------------------------
// The view, in the note's editor state.

export interface TableView {
  /** The table's first line's start, mapped through every change. */
  from: number;
  /** Its last line's end, as last read: a change after it leaves the rows alone. */
  to: number;
  /** Body rows (from 0, in the file) in the order drawn; null in the file's order. */
  order: number[] | null;
  /** The column the order was asked by (from 0). */
  sort: { column: number; direction: Direction } | null;
  /** Show only the rows holding a column's value. */
  only: { column: number; key: string; value: string } | null;
  /** Body rows (from 0) hidden by Show only, held as drawn: an edit never hides a row. */
  hidden: number[];
  /** Words to find: rows that do not hold them are dimmed, never hidden. */
  find: string;
}

/** A table's view set (null: back to the file's order, nothing shown only, nothing found). */
export const setTableView = StateEffect.define<{ from: number; view: TableView | null }>();

const empty = (v: TableView) => !v.order && !v.sort && !v.only && !v.hidden.length && !v.find;

/**
 * Where each row of `old` went in `next` (both header first), or -1 where it went: the rows kept
 * at the start and the end are the same rows; between them, a row with the same words is the same
 * row, then rows are paired in turn (a row edited in place stays the same row) and the rest were
 * taken out or added. The cell editor's patching of a held drawing refills its rows in place and
 * marks each with its row in the file again, so the two need not pair alike.
 */
export function carryRows(old: readonly string[], next: readonly string[]): number[] {
  let p = 0;
  while (p < old.length && p < next.length && old[p] === next[p]) p++;
  let s = 0;
  while (
    s < old.length - p &&
    s < next.length - p &&
    old[old.length - 1 - s] === next[next.length - 1 - s]
  )
    s++;
  // Between them: a row whose words are unchanged is the same row wherever it went (undoing Keep
  // this order, or rows moved in the source); the rest are paired in turn, so a row edited in
  // place stays the same row, and what is left over was taken out or added.
  const mid = new Map<number, number>();
  const free = new Map<string, number[]>();
  for (let j = p; j < next.length - s; j++) {
    const at = free.get(next[j] as string);
    if (at) at.push(j);
    else free.set(next[j] as string, [j]);
  }
  const taken = new Set<number>();
  for (let i = p; i < old.length - s; i++) {
    const j = free.get(old[i] as string)?.shift();
    if (j !== undefined) {
      mid.set(i, j);
      taken.add(j);
    }
  }
  const restNew: number[] = [];
  for (let j = p; j < next.length - s; j++) if (!taken.has(j)) restNew.push(j);
  let k = 0;
  for (let i = p; i < old.length - s; i++) {
    if (mid.has(i)) continue;
    const j = restNew[k++];
    mid.set(i, j ?? -1);
  }
  return old.map((_, i) => {
    if (i < p) return i;
    if (i >= old.length - s) return i - old.length + next.length;
    return mid.get(i) ?? -1;
  });
}

/**
 * `carryRows` for a change made while the drawing is held. With as many rows as before, cells changed
 * where they stand and every row is still itself, unless the same rows only changed places.
 */
export function rowsWent(old: readonly string[], next: readonly string[]): number[] {
  const moved = [...old].sort().join("\n") === [...next].sort().join("\n");
  return old.length === next.length && !moved ? old.map((_, i) => i) : carryRows(old, next);
}

/**
 * Where a cell selection's two ends stand once the table's rows changed: on the first and the last
 * of its own rows still there. With none left (Cmd-Z took them all out) both go to one row, the
 * nearest as drawn, below first, so the selection never reaches over rows nobody selected; null when
 * only the header is left, which is never selected for a row that went. `was` and `drawn` are the
 * rows as drawn before and now, `went` what `carryRows` gives.
 */
export function carryEnds(
  anchor: number,
  head: number,
  was: readonly number[],
  went: readonly number[],
  drawn: readonly number[],
): [number, number] | null {
  const a = was.indexOf(anchor);
  const h = was.indexOf(head);
  if (a < 0 || h < 0) return null;
  const now = (rows: readonly number[], header: boolean) =>
    rows
      .filter((r) => header || r > 0)
      .map((r) => went[r] ?? -1)
      .filter((r) => drawn.includes(r));
  const first = Math.min(a, h);
  const last = Math.max(a, h);
  const own = now(was.slice(first, last + 1), true);
  const top = own[0];
  const foot = own[own.length - 1];
  if (top !== undefined && foot !== undefined) return a <= h ? [top, foot] : [foot, top];
  const near = now([...was.slice(last + 1), ...was.slice(0, first).reverse()], false)[0];
  return near === undefined ? null : [near, near];
}

/** A view carried onto the table's rows after a change: `map` from carryRows (header first). */
export function carryView(v: TableView, map: readonly number[], rows: number): TableView {
  const body = (i: number) => {
    const m = map[i + 1];
    return m !== undefined && m > 0 ? m - 1 : null;
  };
  const kept = (list: readonly number[]) =>
    list.map(body).filter((i): i is number => i !== null && i < rows);
  let order = v.order;
  if (order) {
    const carried = kept(order);
    const seen = new Set(carried);
    // A row added shows at the foot of the view.
    for (let i = 0; i < rows; i++) if (!seen.has(i)) carried.push(i);
    order = carried;
  }
  return { ...v, order, hidden: kept(v.hidden) };
}

/** Whether a change can add, take out or reorder a table's rows (a line break typed or deleted). */
function linesChange(tr: Transaction, from: number, to: number): boolean {
  let changes = false;
  const doc = tr.startState.doc;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (changes || toA < from || fromA > to) return;
    if (inserted.lines > 1 || doc.lineAt(fromA).number !== doc.lineAt(toA).number) changes = true;
  });
  return changes;
}

const rowTexts = (state: EditorState, t: Table) =>
  [t.header, ...t.body].map((r) => state.sliceDoc(r.from, r.to));

function carry(v: TableView, tr: Transaction): TableView | null {
  const from = tr.changes.mapPos(v.from, -1);
  const to = tr.changes.mapPos(v.to, 1);
  if (!linesChange(tr, v.from, v.to))
    return from === v.from && to === v.to ? v : { ...v, from, to };
  const doc = tr.state.doc;
  if (from > doc.length) return null;
  const before = readTable(tr.startState.doc, tr.startState.doc.lineAt(v.from).number);
  const after = readTable(doc, doc.lineAt(from).number);
  // The table went (or is not where it was): its view goes with it.
  if (!before || after?.depth !== 0) return null;
  const map = carryRows(rowTexts(tr.startState, before), rowTexts(tr.state, after));
  return { ...carryView(v, map, after.body.length), from: after.from, to: after.to };
}

function valid(json: unknown): TableView[] {
  if (!Array.isArray(json)) return [];
  const nums = (a: unknown): a is number[] =>
    Array.isArray(a) && a.every((n) => Number.isInteger(n) && n >= 0);
  return json.filter(
    (v): v is TableView =>
      !!v &&
      typeof v === "object" &&
      Number.isInteger(v.from) &&
      Number.isInteger(v.to) &&
      (v.order === null || nums(v.order)) &&
      nums(v.hidden) &&
      (v.sort === null ||
        (!!v.sort &&
          Number.isInteger(v.sort.column) &&
          (v.sort.direction === "asc" || v.sort.direction === "desc"))) &&
      (v.only === null ||
        (!!v.only &&
          Number.isInteger(v.only.column) &&
          typeof v.only.key === "string" &&
          typeof v.only.value === "string")) &&
      typeof v.find === "string",
  );
}

/**
 * Each table's view in this note's editor: mapped through every change, kept for Back with the
 * rest of the editor's state (LiveEditor, S6), never written anywhere.
 */
export const tableViews = StateField.define<readonly TableView[]>({
  create: () => [],
  update(value, tr) {
    let v = value;
    if (tr.docChanged && v.length) {
      const next = v.map((t) => carry(t, tr)).filter((t): t is TableView => t !== null);
      if (next.length !== v.length || next.some((t, i) => t !== v[i])) v = next;
    }
    for (const e of tr.effects) {
      if (!e.is(setTableView)) continue;
      const { from, view } = e.value;
      v = v.filter((t) => t.from !== from);
      if (view && !empty(view)) v = [...v, view];
    }
    return v;
  },
  toJSON: (v) => v,
  fromJSON: (json) => valid(json),
});

/** The view of the table starting at `from`, if it has one. */
export function viewAt(state: EditorState, from: number): TableView | null {
  return state.field(tableViews, false)?.find((t) => t.from === from) ?? null;
}

/** Whether the table's rows are drawn otherwise than in the file (sorted, or some hidden). */
export function rowsMoved(state: EditorState, from: number): boolean {
  const v = viewAt(state, from);
  return !!v && (!!v.order || v.hidden.length > 0);
}

/** Said when a row would move or be inserted in a sorted or filtered view. */
export const VIEW_MOVES = "Show the file's order to move rows";

// ---------------------------------------------------------------------------------------------
// A drawn row and its row in the file.

/** A drawn row's row in the file: 0 for the header, from 1 for the body. */
export function rowOfTr(tr: HTMLTableRowElement): number {
  const marked = tr.dataset.row;
  return marked !== undefined ? Number(marked) : tr.rowIndex;
}

/** The drawn row of the file's row `row` (0 the header). */
export function trOf(tableEl: HTMLTableElement, row: number): HTMLTableRowElement | undefined {
  if (row === 0 || !tableEl.dataset.viewed) return tableEl.rows[row];
  return (
    tableEl.tBodies[0]?.querySelector<HTMLTableRowElement>(`:scope > tr[data-row="${row}"]`) ??
    undefined
  );
}

/** The file's rows as drawn, header first, leaving out rows hidden by Show only. */
export function drawnRows(tableEl: HTMLTableElement): number[] {
  if (!tableEl.dataset.viewed) return Array.from(tableEl.rows, (_, i) => i);
  const out: number[] = [];
  for (const tr of Array.from(tableEl.rows)) if (!tr.hidden) out.push(rowOfTr(tr));
  return out;
}

/** The drawn rows in the file's order, header first (the cell editor patches them so). */
export function fileOrderTrs(tableEl: HTMLTableElement): HTMLTableRowElement[] {
  const rows = Array.from(tableEl.rows);
  if (!tableEl.dataset.viewed) return rows;
  const [head, ...body] = rows;
  body.sort((a, b) => rowOfTr(a) - rowOfTr(b));
  return head ? [head, ...body] : body;
}

/** After patching rows in the file's order (`trs`, header first): each marked with its row. */
export function markFileOrder(trs: readonly HTMLTableRowElement[]) {
  trs.forEach((tr, i) => {
    if (i > 0) tr.dataset.row = String(i);
  });
}

// ---------------------------------------------------------------------------------------------
// Reading what the view needs: kinds come from tableKinds.ts (set there, so this module imports
// neither it nor the cell editor).

let kindsOf: ((state: EditorState, table: Table) => ColumnKind[] | null) | null = null;
export function setViewKinds(f: typeof kindsOf) {
  kindsOf = f;
}

/** The table at a drawn box, read from the note where the box says it starts. */
export function tableAtBox(state: EditorState, box: HTMLElement): Table | null {
  const from = Number(box.dataset.from);
  if (!Number.isFinite(from) || from > state.doc.length) return null;
  const t = readTable(state.doc, state.doc.lineAt(from).number);
  return t?.depth === 0 ? t : null;
}

/** The body rows by a column, for now (core's `table sort` reads the same keys, so Keep agrees). */
function sortOrder(state: EditorState, table: Table, column: number, direction: Direction) {
  const kinds = kindsOf?.(state, table);
  if (!kinds) return null;
  return sortedRows(tableCells(state.doc.toString(), table), kinds, column, direction);
}

/** Whether the rows drawn in `order` are still in order by the view's column. */
function stillInOrder(state: EditorState, table: Table, v: TableView): boolean {
  if (!v.sort || !v.order) return true;
  const kinds = kindsOf?.(state, table);
  if (!kinds) return true;
  return rowsInOrder(
    tableCells(state.doc.toString(), table),
    kinds,
    v.order,
    v.sort.column,
    v.sort.direction,
  );
}

/** A choice or tags column's values, most used first, for Show only. */
export function onlyValues(
  state: EditorState,
  tableFrom: number,
  column: number,
): { value: string; key: string }[] {
  const table = readTable(
    state.doc,
    state.doc.lineAt(Math.min(tableFrom, state.doc.length)).number,
  );
  const kind = table ? kindsOf?.(state, table)?.[column] : undefined;
  if (!kind || (kind.kind !== "choice" && kind.kind !== "tags")) return [];
  return columnValues(kind).map((v) => ({ value: v.value, key: v.key }));
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase();

/** The words a find holds: every one must be in a row for it to match. */
const findWords = (find: string) => fold(find).split(/\s+/).filter(Boolean);

const blank = (from: number, to: number): TableView => ({
  from,
  to,
  order: null,
  sort: null,
  only: null,
  hidden: [],
  find: "",
});

// ---------------------------------------------------------------------------------------------
// Changing the view.

/** The view of the table at `tableFrom` changed by `f`, as one effect (null when the table went). */
function changed(
  state: EditorState,
  tableFrom: number,
  f: (v: TableView, table: Table) => TableView,
) {
  const table = readTable(
    state.doc,
    state.doc.lineAt(Math.min(tableFrom, state.doc.length)).number,
  );
  if (table?.depth !== 0) return null;
  const v = viewAt(state, table.from) ?? blank(table.from, table.to);
  return setTableView.of({ from: table.from, view: f({ ...v, to: table.to }, table) });
}

/** Sorted by a column for now, or back to the file's order (`direction` null). */
export function sortEffect(
  state: EditorState,
  tableFrom: number,
  column: number,
  direction: Direction | null,
) {
  return changed(state, tableFrom, (v, table) => {
    if (!direction) return { ...v, sort: null, order: null };
    const order = sortOrder(state, table, column, direction);
    return order ? { ...v, sort: { column, direction }, order } : v;
  });
}

/** Show only the rows holding `key` in a column, or all again (`key` null). */
export function onlyEffect(
  state: EditorState,
  tableFrom: number,
  column: number,
  pick: { key: string; value: string } | null,
) {
  return changed(state, tableFrom, (v, table) => {
    if (!pick) return { ...v, only: null, hidden: [] };
    const kind = kindsOf?.(state, table)?.[column];
    if (!kind) return v;
    const hidden: number[] = [];
    kind.cells.forEach((c, i) => {
      const parts = c.parts.length ? c.parts : [c.value];
      if (!parts.some((p) => p.trim().toLowerCase() === pick.key)) hidden.push(i);
    });
    return { ...v, only: { column, ...pick }, hidden };
  });
}

/** Words to find in the table's rows. */
export function findEffect(state: EditorState, tableFrom: number, find: string) {
  return changed(state, tableFrom, (v) => ({ ...v, find }));
}

/**
 * Keep this order: once the table editor's sort has written the rows in the view's order, the
 * view takes the file's order (nothing moves), the rows Show only hides kept hidden.
 */
export function keptEffect(v: TableView) {
  const order = v.order ?? [];
  const at = new Map(order.map((row, i) => [row, i]));
  const hidden = v.hidden.map((row) => at.get(row) ?? row);
  return setTableView.of({ from: v.from, view: { ...v, sort: null, order: null, hidden } });
}

/** The drawn rows marked with their new rows in the file, as drawn now (Keep this order). */
export function adoptDrawnOrder(tableEl: HTMLTableElement): () => void {
  const body = Array.from(tableEl.tBodies[0]?.rows ?? []);
  const was = body.map((tr) => tr.dataset.row);
  body.forEach((tr, i) => {
    tr.dataset.row = String(i + 1);
  });
  tableEl.dataset.viewed = "1";
  // Refused after all: marked as they were.
  return () =>
    body.forEach((tr, i) => {
      const w = was[i];
      if (w === undefined) delete tr.dataset.row;
      else tr.dataset.row = w;
    });
}

// ---------------------------------------------------------------------------------------------
// Drawing the view.

/** What the table's line is asked to do (set by the cell editor, which owns the table's edits). */
export interface ViewHost {
  /** Before the rows move: the cell editor closed and cells unselected, the focus kept. */
  settle(box: HTMLElement): void;
  /** Keep this order: the table editor's sort by the view's column and direction, one undo. */
  keep(box: HTMLElement, v: TableView): void;
  /** Heard by a screen reader, politely (assist.ts, which this module does not import). */
  announce(text: string): void;
}
let host: ViewHost | null = null;
export function setViewHost(h: ViewHost) {
  host = h;
}
const announce = (text: string) => host?.announce(text);

const tools = new WeakMap<HTMLElement, ViewTools>();
/** A find's count waiting to be heard, by box. */
const heardLater = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
/** The table (by its start) whose find field has the focus. */
let findFocused: number | null = null;

/**
 * The view drawn on a table's box: its rows moved into the view's order, hidden or dimmed, the
 * sorted column marked, and the table's line. Called when the table is drawn (its rows then in the
 * file's order), when its view changes, and after the cell editor patched its rows.
 */
export function applyView(view: EditorView, box: HTMLElement) {
  const tableEl = box.querySelector("table");
  if (!tableEl) return;
  const state = view.state;
  const table = tableAtBox(state, box);
  const v = table ? viewAt(state, table.from) : null;
  if (!v && !tableEl.dataset.viewed) return;
  const tbody = tableEl.tBodies[0];
  const body = Array.from(tbody?.rows ?? []);
  if (!tableEl.dataset.viewed) {
    // A fresh drawing is in the file's order.
    body.forEach((tr, i) => {
      tr.dataset.row = String(i + 1);
    });
    tableEl.dataset.viewed = "1";
  }
  // The drawing and the note disagree (an old drawing, a held one not patched yet): left as it is
  // until it is drawn again.
  if (!table || !tbody || body.length !== table.body.length) return;
  const byRow = new Map(body.map((tr) => [rowOfTr(tr), tr]));
  let order = v?.order ?? body.map((_, i) => i);
  if (order.length !== body.length) {
    // Rows the view has not heard of (a row typed as source just below the table): at its foot.
    const seen = new Set(order.filter((i) => i < body.length));
    order = [...seen, ...body.map((_, i) => i).filter((i) => !seen.has(i))];
  }
  const want = order.map((i) => byRow.get(i + 1));
  if (want.length === body.length && want.every(Boolean)) {
    // Moved only where the order differs, so an unchanged view moves nothing.
    if (want.some((tr, i) => tr !== body[i])) tbody.append(...(want as HTMLTableRowElement[]));
  }
  const hidden = new Set((v?.hidden ?? []).map((i) => i + 1));
  const words = findWords(v?.find ?? "");
  let shown = 0;
  let matching = 0;
  for (const tr of body) {
    const off = hidden.has(rowOfTr(tr));
    if (tr.hidden !== off) tr.hidden = off;
    if (off) continue;
    shown++;
    const hay = words.length ? fold(tr.textContent ?? "") : "";
    const miss = words.length > 0 && !words.every((w) => hay.includes(w));
    if (!miss) matching++;
    tr.classList.toggle("is-not-match", miss);
    if (miss) tr.setAttribute("aria-description", "Not a match");
    else tr.removeAttribute("aria-description");
  }
  const head = tableEl.tHead?.rows[0] ?? tableEl.rows[0];
  Array.from(head?.cells ?? []).forEach((th, i) => {
    if (v?.sort?.column === i)
      th.setAttribute("aria-sort", v.sort.direction === "asc" ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  });
  box.classList.toggle("is-viewed", !!v);
  drawLine(view, box, tableEl, v, {
    total: table.body.length,
    shown,
    matching,
    inOrder: v ? stillInOrder(state, table, v) : true,
  });
  tools.get(box)?.place();
}

const headerName = (tableEl: HTMLTableElement, column: number) =>
  (tableEl.rows[0]?.cells[column]?.textContent ?? "").replace(/\s+/g, " ").trim() ||
  `Column ${column + 1}`;

/** What the line says, in the order it says it: the sort, Show only, the find. */
export function lineWords(
  v: TableView,
  header: string,
  n: { total: number; shown: number; matching: number; inOrder: boolean },
): { said: string; actions: string[] }[] {
  const out: { said: string; actions: string[] }[] = [];
  if (v.sort && v.order) {
    if (!n.inOrder) out.push({ said: "Out of order", actions: ["Sort again", "Unsort"] });
    else
      out.push({
        said: `Sorted by ${header} for now`,
        actions: [
          n.shown < n.total ? `Keep this order, all ${n.total} rows` : "Keep this order",
          "Unsort",
        ],
      });
  }
  if (v.only) out.push({ said: `Showing ${n.shown} of ${n.total}`, actions: ["Show all"] });
  if (v.find && findWords(v.find).length)
    out.push({ said: `${n.matching} of ${n.shown} match`, actions: [] });
  return out;
}

/** The left of the table's line: what the view does, with its buttons, and the find field. */
function drawLine(
  view: EditorView,
  box: HTMLElement,
  tableEl: HTMLTableElement,
  v: TableView | null,
  n: { total: number; shown: number; matching: number; inOrder: boolean },
) {
  let line = box.querySelector<HTMLElement>(":scope > .cm-table-view-line");
  const finding = tools.get(box)?.finding ?? false;
  if (!v && !finding) {
    line?.remove();
    return;
  }
  if (!line) {
    line = document.createElement("div");
    line.className = "cm-table-view-line";
    // A press here is the line's, never the note's: no cursor put in the table's source.
    line.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      if (!(e.target as Element).closest("input")) e.preventDefault();
    });
    // Right under the table, before the handles and anything said; in cards, under their bar
    // (tableCards.ts), so the find field is not after every card.
    const bar = box.querySelector<HTMLElement>(":scope.is-cards > .cm-table-cards-bar");
    (bar ?? tableEl).after(line);
  }
  const parts = v
    ? lineWords(v, v.sort ? headerName(tableEl, v.sort.column) : "", n)
    : ([] as ReturnType<typeof lineWords>);
  const said = parts.map((p) => [p.said, ...p.actions].join(" · ")).join(" — ");
  const field = tools.get(box)?.field ?? null;
  if (line.dataset.said === said && (!finding || line.contains(field))) return;
  const before = line.dataset.said;
  line.dataset.said = said;
  const nodes: Node[] = [];
  if (finding && field) nodes.push(field);
  parts.forEach((p, i) => {
    const seg = document.createElement("span");
    seg.className = "cm-table-view-part";
    seg.append(p.said);
    for (const a of p.actions) {
      seg.append(" · ");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cm-table-view-action";
      b.textContent = a;
      b.addEventListener("click", () => act(view, box, a));
      seg.append(b);
    }
    if (i || nodes.length) nodes.push(document.createTextNode("   "));
    nodes.push(seg);
  });
  if (finding && field && line.firstChild === field) {
    // The field left where it is: moving a focused field blurs it and makes the browser lay the
    // whole table out again before focusing it back (half a 400-row sort's time).
    while (field.nextSibling) field.nextSibling.remove();
    line.append(...nodes.slice(1));
  } else {
    const hadFocus = field && document.activeElement === field;
    line.replaceChildren(...nodes);
    if (hadFocus) field?.focus({ preventScroll: true });
  }
  // Heard as it changes ("Showing 2 of 5"), once, politely.
  const heard = parts.map((p) => p.said).join(". ");
  if (heard && before !== said) {
    // The find's count is heard once the typing pauses, not at every key.
    clearTimeout(heardLater.get(box));
    const onlyCount = (x: string | undefined) => (x ?? "").replace(/\d+ of \d+ match/, "");
    if (onlyCount(before) === onlyCount(said) && finding)
      heardLater.set(
        box,
        setTimeout(() => announce(heard), 700),
      );
    else announce(heard);
  }
}

/** A button on the table's line pressed. */
function act(view: EditorView, box: HTMLElement, action: string) {
  const state = view.state;
  const table = tableAtBox(state, box);
  const v = table ? viewAt(state, table.from) : null;
  if (!table || !v) return;
  if (action.startsWith("Keep this order")) {
    host?.keep(box, v);
    return;
  }
  host?.settle(box);
  const effect =
    action === "Sort again" && v.sort
      ? sortEffect(state, table.from, v.sort.column, v.sort.direction)
      : action === "Unsort"
        ? sortEffect(state, table.from, 0, null)
        : action === "Show all" && v.only
          ? onlyEffect(state, table.from, v.only.column, null)
          : null;
  if (effect) view.dispatch({ effects: effect });
  if (action === "Unsort") announce("The file's order");
  if (action === "Show all") announce("Showing all rows");
}

// ---------------------------------------------------------------------------------------------
// The sort arrows and the find field.

/** The arrows, drawn (a text arrow shows as an emoji in some fonts). */
const svg = (d: string) =>
  `<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARROW = {
  none: svg("M3.5 4.5 6 2l2.5 2.5M3.5 7.5 6 10l2.5-2.5"),
  asc: svg("M6 10V2M3 5l3-3 3 3"),
  desc: svg("M6 2v8M3 7l3 3 3-3"),
} as const;

/**
 * A table's sort arrows (one beside each column's name) and its magnifier, made once per box,
 * beside the handles: shown while the pointer is over the header (the arrows) or the table (the
 * magnifier), always for the sorted column, and faintly on a touch screen.
 */
export class ViewTools {
  readonly layer: HTMLDivElement;
  readonly magnifier: HTMLButtonElement;
  arrows: HTMLButtonElement[] = [];
  /** The find field, while finding. */
  field: HTMLInputElement | null = null;
  finding = false;
  private frame = 0;

  constructor(
    readonly view: EditorView,
    readonly box: HTMLElement,
  ) {
    this.layer = document.createElement("div");
    this.layer.className = "cm-table-view-tools";
    this.layer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.magnifier = document.createElement("button");
    this.magnifier.type = "button";
    this.magnifier.className = "cm-table-find";
    this.magnifier.setAttribute("aria-label", "Find in this table");
    this.magnifier.dataset.tooltip = "Find in this table";
    this.magnifier.tabIndex = -1;
    this.magnifier.innerHTML =
      '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.3 10.3 14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    this.magnifier.addEventListener("click", () => this.openFind());
    this.layer.append(this.magnifier);
    box.append(this.layer);
    tools.set(box, this);
    box.addEventListener("mouseenter", () => this.place());
    box.addEventListener("mousemove", (e) => {
      const th = (e.target as Element | null)?.closest?.("thead th, .cm-table-sort");
      box.classList.toggle("is-head-hovered", !!th);
    });
    box.addEventListener("mouseleave", () => box.classList.remove("is-head-hovered"));
    box.querySelector("table")?.addEventListener("scroll", () => this.place(), { passive: true });
    this.place();
    this.restoreFind();
  }

  /** The arrows made for the header's columns, and every tool placed by the drawing's edges. */
  place() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw() {
    const tableEl = this.box.querySelector("table");
    const head = tableEl?.rows[0];
    if (!tableEl || !head || !this.box.isConnected) return;
    const state = this.view.state;
    const table = tableAtBox(state, this.box);
    const v = table ? viewAt(state, table.from) : null;
    const cells = Array.from(head.cells);
    while (this.arrows.length < cells.length) this.arrows.push(this.arrow(this.arrows.length));
    while (this.arrows.length > cells.length) this.arrows.pop()?.remove();
    const b = this.box.getBoundingClientRect();
    const t = tableEl.getBoundingClientRect();
    cells.forEach((th, i) => {
      const a = this.arrows[i] as HTMLButtonElement;
      const c = th.getBoundingClientRect();
      const on = v?.sort?.column === i ? v.sort.direction : null;
      const name = headerName(tableEl, i);
      const shape = on ?? "none";
      if (a.dataset.shape !== shape) {
        a.dataset.shape = shape;
        a.innerHTML = ARROW[shape];
      }
      a.classList.toggle("is-on", !!on);
      a.setAttribute(
        "aria-label",
        on === "asc"
          ? `Sorted by ${name} for now; sort the other way`
          : on === "desc"
            ? `Sorted by ${name} for now, falling; show the file's order`
            : `Sort by ${name} for now`,
      );
      a.dataset.tooltip = a.getAttribute("aria-label") ?? "";
      // In the cell's right padding, centred on its line; out of sight once scrolled away.
      a.style.left = `${c.right - b.left - 15}px`;
      a.style.top = `${c.top - b.top + c.height / 2 - 9}px`;
      a.hidden = c.right - 8 < t.left || c.right - 8 > t.right;
    });
    // The magnifier on the table's top edge, at its right end.
    // (The table is a block as wide as the note: its columns end at the header's last cell.)
    const end = cells[cells.length - 1]?.getBoundingClientRect().right ?? t.right;
    this.magnifier.style.left = `${Math.min(end, t.right, b.right) - b.left - 24}px`;
    this.magnifier.style.top = `${t.top - b.top - 9}px`;
  }

  private arrow(column: number): HTMLButtonElement {
    const a = document.createElement("button");
    a.type = "button";
    a.className = "cm-table-sort";
    a.tabIndex = -1;
    a.addEventListener("click", () => this.sort(column));
    this.layer.append(a);
    return a;
  }

  /** An arrow pressed: sorted rising, then falling, then back to the file's order. */
  sort(column: number) {
    const state = this.view.state;
    const table = tableAtBox(state, this.box);
    if (!table) return;
    const v = viewAt(state, table.from);
    const now = v?.sort?.column === column ? v.sort.direction : null;
    const next: Direction | null = now === null ? "asc" : now === "asc" ? "desc" : null;
    host?.settle(this.box);
    const effect = sortEffect(this.view.state, table.from, column, next);
    if (!effect) return;
    this.view.dispatch({ effects: effect });
    if (!next) announce("The file's order");
  }

  /** The column and direction sorted by while you look, if any (the cards' Sort menu). */
  sorted(): { column: number; direction: Direction } | null {
    const table = tableAtBox(this.view.state, this.box);
    return (table ? viewAt(this.view.state, table.from)?.sort : null) ?? null;
  }

  /** Sorted by a column and direction while you look, or the file's order (the cards' Sort). */
  sortTo(column: number, direction: Direction | null) {
    const table = tableAtBox(this.view.state, this.box);
    if (!table) return;
    host?.settle(this.box);
    const effect = sortEffect(this.view.state, table.from, column, direction);
    if (!effect) return;
    this.view.dispatch({ effects: effect });
    announce(
      direction
        ? `Sorted by ${headerName(this.box.querySelector("table") as HTMLTableElement, column)} for now`
        : "The file's order",
    );
  }

  /** The magnifier pressed: the find field on the table's line, focused. */
  openFind() {
    this.makeField();
    this.finding = true;
    this.box.classList.add("is-finding");
    host?.settle(this.box);
    applyView(this.view, this.box);
    // Drawn without a view yet: the line made for the field alone.
    if (this.field && !this.field.isConnected) {
      const tableEl = this.box.querySelector("table");
      if (tableEl)
        drawLine(this.view, this.box, tableEl, null, {
          total: 0,
          shown: 0,
          matching: 0,
          inOrder: true,
        });
    }
    this.field?.focus({ preventScroll: true });
  }

  /**
   * The table drawn again (its text changed, or Back) while finding: the field made again with the
   * words being found, so dimmed rows always have their field; focused again if the old one was.
   */
  private restoreFind() {
    const state = this.view.state;
    const table = tableAtBox(state, this.box);
    const v = table ? viewAt(state, table.from) : null;
    if (!table || !v?.find) return;
    this.makeField();
    this.finding = true;
    this.box.classList.add("is-finding");
    applyView(this.view, this.box);
    if (findFocused !== table.from) return;
    // Once the new drawing is in the page, and only if the focus went nowhere else meanwhile.
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (this.field?.isConnected && (!a || a === document.body))
        this.field.focus({ preventScroll: true });
    });
  }

  /** The find field, made once, holding the words the table's view finds. */
  private makeField() {
    const state = this.view.state;
    const table = tableAtBox(state, this.box);
    const words = (table ? viewAt(state, table.from)?.find : "") ?? "";
    if (this.field) return;
    {
      const f = document.createElement("input");
      f.value = words;
      f.type = "search";
      f.className = "cm-table-find-field";
      f.placeholder = "Find in table";
      f.setAttribute("aria-label", "Find in this table");
      f.spellcheck = false;
      let composing = false;
      const apply = () => {
        const state = this.view.state;
        const table = tableAtBox(state, this.box);
        const effect = table ? findEffect(state, table.from, f.value) : null;
        if (effect) this.view.dispatch({ effects: effect });
      };
      f.addEventListener("compositionstart", () => {
        composing = true;
      });
      f.addEventListener("compositionend", () => {
        composing = false;
        apply();
      });
      f.addEventListener("input", (e) => {
        if (!composing && !(e as InputEvent).isComposing) apply();
      });
      f.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          this.closeFind();
        } else if (e.key === "Enter") e.preventDefault();
      });
      f.addEventListener("blur", () => {
        if (f.isConnected) findFocused = null;
        setTimeout(() => {
          if (this.field === f && !f.value && document.activeElement !== f) this.closeFind(false);
        }, 0);
      });
      // Which table's field has the focus, so a drawing made again gives it back.
      f.addEventListener("focus", () => {
        findFocused = tableAtBox(this.view.state, this.box)?.from ?? null;
      });
      this.field = f;
    }
  }

  /** Finding ended: the words cleared, the rows undimmed, the field gone. */
  closeFind(announceIt = true) {
    this.finding = false;
    this.box.classList.remove("is-finding");
    const f = this.field;
    this.field = null;
    f?.remove();
    const state = this.view.state;
    const table = tableAtBox(state, this.box);
    const v = table ? viewAt(state, table.from) : null;
    if (table && v?.find) {
      const effect = findEffect(state, table.from, "");
      if (effect) this.view.dispatch({ effects: effect });
    } else applyView(this.view, this.box);
    if (announceIt) announce("Find closed");
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.layer.remove();
  }
}

/** A drawn table's arrows and magnifier, made once for its box (with the handles). */
export function attachViewTools(view: EditorView, box: HTMLElement): ViewTools {
  return tools.get(box) ?? new ViewTools(view, box);
}

/** The view drawn again on every table box whose view changed. */
const redraw = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      const before = u.startState.field(tableViews, false);
      const after = u.state.field(tableViews, false);
      if (before === after) return;
      // Only a change to what is drawn, not a view's place moved by typing.
      const shape = (list: readonly TableView[] | undefined) =>
        (list ?? []).map((t) => [t.order, t.hidden, t.sort, t.only, t.find]);
      const a = shape(before);
      const b = shape(after);
      if (a.length === b.length && a.every((x, i) => x.every((y, j) => y === b[i]?.[j]))) return;
      for (const box of this.view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-drawn-table"))
        applyView(this.view, box);
    }
  },
);

/** The view's parts in the note's editor. */
export function tableViewParts() {
  return [tableViews, redraw];
}
