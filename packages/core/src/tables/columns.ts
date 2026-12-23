import type { Align, Table } from "./reader.ts";
import { finish, writeRow } from "./structural.ts";
import { delimiter, type TableResult, tableAt, unavailable } from "./transform.ts";

function rewrite(
  text: string,
  table: Table,
  align: Align[],
  edit: (cells: string[]) => void,
): TableResult {
  const lines = [table.header, table.delimiter, ...table.body].map((row) => {
    if (row === table.delimiter)
      return writeRow(
        text,
        row,
        align.map((a) => delimiter(a)),
      );
    const real = Array.from({ length: table.columns }, (_, i) => {
      const c = row.cells[i];
      return c ? text.slice(c.from, c.to) : "";
    });
    const overflow = row.cells.slice(table.columns).map((c) => text.slice(c.from, c.to));
    edit(real);
    return writeRow(text, row, real, overflow);
  });
  return finish(text, table, lines);
}
const valid = (t: Table | null, c: number): t is Table =>
  !!t && Number.isInteger(c) && c >= 0 && c < t.columns;
export function insertColumn(
  text: string,
  first: number,
  column: number,
  where: "left" | "right",
): TableResult {
  const t = tableAt(text, first);
  if (!valid(t, column) || !["left", "right"].includes(where)) return unavailable;
  const at = column + (where === "right" ? 1 : 0);
  const align = [...t.align];
  align.splice(at, 0, null);
  return rewrite(text, t, align, (cells) => {
    cells.splice(at, 0, "");
  });
}
/**
 * Move a column one place left or right, or (a number, as a drag drops it) to that column's place,
 * counted from 0 in the table as it is before the move.
 */
export function moveColumn(
  text: string,
  first: number,
  column: number,
  where: "left" | "right" | number,
): TableResult {
  const t = tableAt(text, first);
  if (!valid(t, column)) return unavailable;
  if (typeof where === "number" ? !valid(t, where) : !["left", "right"].includes(where))
    return unavailable;
  const to = typeof where === "number" ? where : column + (where === "right" ? 1 : -1);
  if (to < 0) return { refused: "Already the first column" };
  if (to >= t.columns) return { refused: "Already the last column" };
  if (to === column) return { refused: "The column is already there" };
  const move = <T>(cells: T[]) => {
    const [moved] = cells.splice(column, 1);
    cells.splice(to, 0, moved as T);
  };
  const align = [...t.align];
  move(align);
  return rewrite(text, t, align, move);
}
export function deleteColumn(text: string, first: number, column: number): TableResult {
  const t = tableAt(text, first);
  if (!valid(t, column)) return unavailable;
  if (t.columns === 1) return { refused: "The last column cannot be deleted" };
  const align = [...t.align];
  align.splice(column, 1);
  return rewrite(text, t, align, (cells) => {
    cells.splice(column, 1);
  });
}
/** Accept the reader's `center` spelling too; the interface calls it centre. */
export function alignColumn(
  text: string,
  first: number,
  column: number,
  alignment: "left" | "centre" | "center" | "right",
): TableResult {
  const t = tableAt(text, first);
  if (!valid(t, column) || !["left", "centre", "center", "right"].includes(alignment))
    return unavailable;
  const align = [...t.align];
  align[column] = alignment === "centre" ? "center" : alignment;
  return rewrite(text, t, align, () => {});
}
