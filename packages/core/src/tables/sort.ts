import { columnKinds, tableCells } from "./kinds.ts";
import { sortedRows } from "./order.ts";
import { finish } from "./structural.ts";
import { rowText, type TableResult, tableAt, unavailable } from "./transform.ts";

export function sortTable(
  text: string,
  first: number,
  column: number,
  direction: "asc" | "desc",
): TableResult {
  const t = tableAt(text, first);
  if (
    !t ||
    !Number.isInteger(column) ||
    column < 0 ||
    column >= t.columns ||
    !["asc", "desc"].includes(direction)
  )
    return unavailable;
  const cells = tableCells(text, t);
  const kinds = columnKinds(cells);
  const rows = sortedRows(cells, kinds, column, direction);
  return finish(text, t, [
    rowText(text, t.header),
    rowText(text, t.delimiter),
    ...rows.flatMap((i) => {
      const row = t.body[i];
      return row ? [rowText(text, row)] : [];
    }),
  ]);
}
