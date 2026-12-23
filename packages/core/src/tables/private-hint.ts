import { cellValue } from "./cells.ts";
import { type ColumnKind, cellDefinitions, type TableCells } from "./kinds.ts";

// English whole words (including plurals and possessives); Chinese names can sit within a cell.
const documentName =
  /(?:^|[^\p{L}\p{N}_])(?:passports?|licences?|licenses?|id[\s-]+cards?|irps?|visas?)(?=$|[^\p{L}\p{N}_])|护照|驾照|身份证/iu;

/** Only the table's own visible prose, never code, link destinations or other notes. */
export function holdsDocumentNumbers(table: TableCells, kinds: readonly ColumnKind[]): boolean {
  if (!kinds.some((kind) => kind.kind === "identifier")) return false;
  const namesDocument = (source: string) =>
    documentName.test(cellValue(source, cellDefinitions(table, source), true));
  return table.header.some(namesDocument) || table.body.some((row) => row.some(namesDocument));
}
