import {
  type ColumnKind,
  cellDefinitions,
  cellFits,
  columnKinds,
  kindDate,
  moneyParts,
  readNumber,
  shownValue,
  type TableCells,
} from "./kinds.ts";

export type Direction = "asc" | "desc";
export interface TableOrder {
  /** Zero-based column. Equal values count as rising. */
  column: number;
  direction: Direction;
}
export interface SortKey {
  /** Typed values, then odd values, then empty cells, in both directions. */
  rank: 0 | 1 | 2;
  value: string;
}

/** The single key reader for the view, order detection, insertion and Keep this order. */
export function sortKey(column: ColumnKind, source: string, value = shownValue(source)): SortKey {
  if (!value) return { rank: 2, value: "" };
  if (!cellFits(column, source, value)) return { rank: 1, value };
  let key: string | null = value;
  if (column.kind === "date") key = kindDate(value);
  const style = column.numberStyle;
  if (column.kind === "number") key = style ? readNumber(value, style) : null;
  if (column.kind === "percent") key = style ? readNumber(value.slice(0, -1), style) : null;
  if (column.kind === "money") {
    const money = moneyParts(value);
    key = style && money ? readNumber(money.number, style) : null;
  }
  if (column.kind === "tick") key = /^(?:\[x\]|✓)$/i.test(value) ? "1" : "0";
  return key === null ? { rank: 1, value } : { rank: 0, value: key };
}

/** Compare canonical decimals without rounding long integers or small fractional differences. */
function compareNumbers(a: string, b: string): number {
  const parts = (v: string) => {
    const negative = v.startsWith("-");
    const [whole = "0", fraction = ""] = (negative ? v.slice(1) : v).split(".");
    return { negative, whole, fraction };
  };
  const x = parts(a),
    y = parts(b);
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const length = Math.max(x.fraction.length, y.fraction.length);
  const xf = x.fraction.padEnd(length, "0"),
    yf = y.fraction.padEnd(length, "0");
  const cmp =
    x.whole.length - y.whole.length ||
    (x.whole < y.whole ? -1 : x.whole > y.whole ? 1 : xf < yf ? -1 : xf > yf ? 1 : 0);
  return x.negative ? -cmp : cmp;
}

/** Equal and odd keys return zero, so callers retain their file order. */
export function compareKeys(
  column: ColumnKind,
  direction: Direction,
): (a: SortKey, b: SortKey) => number {
  const values = column.cells.filter((c) => !c.empty).map((c) => c.value);
  const chinese = values.filter((v) => /^\p{Script=Han}/u.test(v)).length > values.length / 2;
  const collator = new Intl.Collator(chinese ? "zh" : "en", {
    numeric: true,
    sensitivity: "base",
    ...(chinese ? { collation: "pinyin" } : {}),
  });
  const numeric = ["number", "money", "percent", "tick"].includes(column.kind);
  return (a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.rank !== 0) return 0;
    const cmp = numeric
      ? compareNumbers(a.value, b.value)
      : column.kind === "date"
        ? a.value < b.value
          ? -1
          : a.value > b.value
            ? 1
            : 0
        : collator.compare(a.value, b.value);
    return direction === "asc" ? cmp : -cmp;
  };
}

const keysOf = (column: ColumnKind) => column.cells.map((c) => sortKey(column, c.source, c.value));

/**
 * The column as ordering reads it. Under three filled cells a column draws as text, but two numbers
 * or dates still order as themselves, as table sort always did (Claude review: 1.5 before 1.25);
 * sorting, finding the order and placing a row all read it so (Codex review: they disagreed).
 */
function orderKind(
  table: TableCells,
  kinds: readonly ColumnKind[],
  column: number,
): ColumnKind | undefined {
  const kind = kinds[column];
  if (kind?.kind === "text" && kind.cells.filter((c) => !c.empty).length < 3)
    return columnKinds(table, { minimum: 1 })[column] ?? kind;
  return kind;
}

/** Body row indices in view order. Kinds must come from the same table snapshot. */
export function sortedRows(
  table: TableCells,
  kinds: readonly ColumnKind[],
  column: number,
  direction: Direction,
): number[] {
  const kind = orderKind(table, kinds, column);
  if (!kind) return table.body.map((_, i) => i);
  const keys = keysOf(kind);
  const compare = compareKeys(kind, direction);
  return keys
    .map((key, i) => ({ key, i }))
    .sort((a, b) => compare(a.key, b.key) || a.i - b.i)
    .map((row) => row.i);
}

/** Three rows or more: dates from the left, numbers from the left, then the first column. */
export function tableOrder(table: TableCells, kinds: readonly ColumnKind[]): TableOrder | null {
  if (table.body.length < 3) return null;
  const columns = [
    ...new Set([
      ...kinds.filter((c) => c.kind === "date").map((c) => c.column),
      // Money and percent are numbers too (decided 14 November
      // 2026: the plan says "number columns").
      ...kinds
        .filter((c) => c.kind === "number" || c.kind === "money" || c.kind === "percent")
        .map((c) => c.column),
      0,
    ]),
  ];
  for (const column of columns) {
    const kind = orderKind(table, kinds, column);
    // A column with nothing typed in it orders nothing (Claude review: an empty first column
    // read as rising put every new row at the top).
    if (!kind || kind.cells.every((c) => c.empty)) continue;
    const keys = keysOf(kind);
    for (const direction of ["asc", "desc"] as const) {
      const compare = compareKeys(kind, direction);
      if (
        keys.every((key, i) => {
          const previous = keys[i - 1];
          return !previous || compare(previous, key) <= 0;
        })
      )
        return { column, direction };
    }
  }
  return null;
}

/** Zero-based insertion position among body rows, after ties. Never moves an existing row. */
export function placeFor(
  table: TableCells,
  kinds: readonly ColumnKind[],
  newRowCells: readonly string[],
): number {
  const order = tableOrder(table, kinds);
  if (!order) return table.body.length;
  const kind = orderKind(table, kinds, order.column);
  if (!kind) return table.body.length;
  const source = newRowCells[order.column] ?? "";
  const key = sortKey(kind, source, shownValue(source, cellDefinitions(table, source)));
  if (key.rank === 2) return table.body.length;
  const compare = compareKeys(kind, order.direction);
  const at = keysOf(kind).findIndex((existing) => compare(existing, key) > 0);
  return at < 0 ? table.body.length : at;
}

/**
 * Whether body rows drawn in `rows`' order are in order by a column (smart tables, step 5: a view
 * sorted while you look says "Out of order" once an edit leaves its rows out of order). Read by the
 * same keys as `sortedRows`, so a view just sorted is always in order.
 */
export function rowsInOrder(
  table: TableCells,
  kinds: readonly ColumnKind[],
  rows: readonly number[],
  column: number,
  direction: Direction,
): boolean {
  const kind = orderKind(table, kinds, column);
  if (!kind) return true;
  const keys = keysOf(kind);
  const compare = compareKeys(kind, direction);
  for (let i = 1; i < rows.length; i++) {
    const a = keys[rows[i - 1] as number];
    const b = keys[rows[i] as number];
    if (a && b && compare(a, b) > 0) return false;
  }
  return true;
}
