import { rowOf } from "./reader.ts";
import { finish } from "./structural.ts";
import { rowPrefix, rowText, type TableResult, tableAt, unavailable } from "./transform.ts";

/** Row 0 is the header; body rows are numbered from 1. */
export function insertRow(
  text: string,
  first: number,
  row: number,
  where: "above" | "below",
): TableResult {
  const t = tableAt(text, first);
  if (!t || !Number.isInteger(row) || !rowOf(t, row) || !["above", "below"].includes(where))
    return unavailable;
  if (row === 0 && where === "above") return { refused: "Nothing can go above the header row" };
  const at = where === "above" ? row - 1 : row;
  const above = at === 0 ? t.delimiter : t.body[at - 1];
  if (!above) return unavailable;
  const added = `${rowPrefix(text, above)}|${"  |".repeat(t.columns)}`;
  const body = t.body.map((r) => rowText(text, r));
  body.splice(at, 0, added);
  return finish(text, t, [rowText(text, t.header), rowText(text, t.delimiter), ...body]);
}
/**
 * Move a body row up, down, to the top or bottom, or (a number, as a drag drops it) to that body
 * row's place, counted from 1 in the table as it is before the move.
 */
export function moveRow(
  text: string,
  first: number,
  row: number,
  where: "up" | "down" | "top" | "bottom" | number,
): TableResult {
  const t = tableAt(text, first);
  if (
    !t ||
    !Number.isInteger(row) ||
    !rowOf(t, row) ||
    (typeof where === "number"
      ? !Number.isInteger(where) || where < 1 || where > t.body.length
      : !["up", "down", "top", "bottom"].includes(where))
  )
    return unavailable;
  if (row === 0) return { refused: "The header row cannot move" };
  if (typeof where === "number") {
    if (where === row) return { refused: "The row is already there" };
  } else {
    if (row === 1 && (where === "up" || where === "top"))
      return { refused: "Already the first row" };
    if (row === t.body.length && (where === "down" || where === "bottom"))
      return { refused: "Already the last row" };
  }
  const at =
    typeof where === "number"
      ? where - 1
      : where === "up"
        ? row - 2
        : where === "down"
          ? row
          : where === "top"
            ? 0
            : t.body.length - 1;
  if (at >= t.body.length || at === row - 1) return unavailable;
  const body = t.body.map((r) => rowText(text, r));
  const [moved] = body.splice(row - 1, 1);
  if (moved === undefined) return unavailable;
  body.splice(at, 0, moved);
  return finish(text, t, [rowText(text, t.header), rowText(text, t.delimiter), ...body]);
}
export function duplicateRow(text: string, first: number, row: number): TableResult {
  const t = tableAt(text, first);
  const r = t && Number.isInteger(row) ? rowOf(t, row) : undefined;
  if (!t || !r) return unavailable;
  const body = t.body.map((r) => rowText(text, r));
  const above = row === 0 ? t.delimiter : r;
  const copy = rowPrefix(text, above) + rowText(text, r).slice(rowPrefix(text, r).length);
  body.splice(row, 0, copy);
  return finish(text, t, [rowText(text, t.header), rowText(text, t.delimiter), ...body]);
}
export function deleteRow(text: string, first: number, row: number): TableResult {
  const t = tableAt(text, first);
  if (!t || !Number.isInteger(row) || !rowOf(t, row)) return unavailable;
  if (row === 0) return { refused: "The header row cannot be deleted" };
  const body = t.body.filter((_, i) => i !== row - 1).map((r) => rowText(text, r));
  return finish(text, t, [rowText(text, t.header), rowText(text, t.delimiter), ...body]);
}
