import { columnKinds, tableCells } from "./kinds.ts";
import { type Direction, placeFor, tableOrder } from "./order.ts";
import type { Table } from "./reader.ts";
import { cellWidth } from "./tidy.ts";
import { type Changed, ending, type Refused, replaceTable, rowPrefix } from "./transform.ts";

export type RowPlacement = { row: number } & (
  | { placed: "in order"; by: string; direction: Direction }
  | { placed: "at the foot" }
);
export type AddedRow = (Changed & RowPlacement) | Refused;

/** Add values to the table's existing order, without rewriting or moving its other rows. */
export function addRow(table: Table, file: string, cells: readonly string[]): AddedRow {
  const existing = tableCells(file, table);
  const values = Array<string>(table.columns).fill("");
  for (const cell of cells) {
    const equals = cell.indexOf("=");
    if (equals < 0) return { refused: "Give each cell as column=value" };
    const name = cell.slice(0, equals).trim();
    const column = /^[-+]?\d+(?:\.\d+)?$/.test(name)
      ? Number(name) - 1
      : existing.header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
    if (!Number.isInteger(column) || column < 0 || column >= table.columns) {
      // A number is always a column's place; a header written as a number is named by its place.
      const header = existing.header.findIndex((h) => h.trim() === name);
      return {
        refused:
          header >= 0
            ? `${name} is read as a column's place; give ${header + 1} for the column headed ${name}`
            : `No column named ${name}`,
      };
    }
    // Preserve existing Markdown escapes. A pipe after an even number of backslashes needs one
    // more; a pipe already escaped must not become a cell boundary again.
    values[column] = cell
      .slice(equals + 1)
      .replace(/\r\n|\r|\n/g, " ")
      .replace(/(\\*)\|/g, (match, slashes: string) =>
        slashes.length % 2 ? match : `${slashes}\\|`,
      )
      .trim();
  }
  const kinds = columnKinds(existing);
  const order = tableOrder(existing, kinds);
  const at = placeFor(existing, kinds, values);
  const widthOf = (cell: Table["delimiter"]["cells"][number] | undefined) =>
    cell
      ? Math.max(
          cellWidth(file.slice(cell.textFrom, cell.textTo)),
          cellWidth(file.slice(cell.from, cell.to)) - 2,
        )
      : 0;
  // Padded to the columns only in a table whose header is padded to them (a tidied table); in an
  // untidied one the row is written as its rows are, a space each side.
  const aligned = table.delimiter.cells.every(
    (cell, i) => widthOf(cell) === widthOf(table.header.cells[i]),
  );
  const padded = values.map((value, i) => {
    const width = aligned ? widthOf(table.delimiter.cells[i]) : 0;
    const spare = Math.max(0, width - cellWidth(value));
    const align = table.align[i];
    const left = align === "right" ? spare : align === "center" ? Math.floor(spare / 2) : 0;
    return " ".repeat(left + 1) + value + " ".repeat(spare - left + 1);
  });
  const above = (at === 0 ? table.delimiter : table.body[at - 1]) ?? table.delimiter;
  const added = `${rowPrefix(file, above)}|${padded.join("|")}|`;
  // Spliced in after the row above, every other byte of the table kept as it is, line breaks
  // included (Codex review): the new line takes the break that follows the row above, or the one
  // before it at the table's foot, so a note of mixed breaks is not made one kind.
  const after = /^\r?\n/.exec(file.slice(above.to))?.[0];
  const before = /\r?\n$/.exec(file.slice(table.from, above.from))?.[0];
  const sep = after ?? before ?? ending(file);
  const result = replaceTable(
    file,
    table,
    `${file.slice(table.from, above.to)}${sep}${added}${file.slice(above.to, table.to)}`,
    true,
  );
  if ("refused" in result) return result;
  return {
    ...result,
    row: at + 1,
    ...(order
      ? {
          placed: "in order" as const,
          by: kinds[order.column]?.header ?? "",
          direction: order.direction,
        }
      : { placed: "at the foot" as const }),
  };
}
