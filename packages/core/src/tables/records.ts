import type { Nodes, Root } from "mdast";
import { type EmptyCells, MOST_EMPTY_CELLS, mayFill, shownValue } from "./kinds.ts";
import { readRow } from "./reader.ts";
import { definitionsFor, definitionsOf, treeOf } from "./transform.ts";

export interface RecordCell {
  /** One-based place, so duplicate headers remain distinct. */
  column: number;
  header: string;
  value: string;
}
export interface TableRecordRow {
  /** One-based line in the original note, including quote and list prefixes. */
  line: number;
  cells: RecordCell[];
  /** "Name: Ann; Due: Friday". Made when asked for: a long header is in every row's words. */
  readonly words: string;
}
export interface TableRecord {
  /** Zero-based table index in document order. */
  index: number;
  firstLine: number;
  heading: string | null;
  /** The header row's names, a blank one as "Column n". */
  columns: string[];
  rows: TableRecordRow[];
}

/**
 * Read records without the Node-based core parser, hashing, storage or access decisions. `parsed`
 * is the tree core's parse already made of exactly this text (the index's, per note), so the note
 * is not parsed twice.
 */
export function tableRecords(text: string, parsed?: Root): TableRecord[] {
  // Core's own parse, as the table editor's, judges where each table is (Claude review).
  const tree = parsed ?? treeOf(text);
  const definitions = definitionsOf(text);
  const source = (node: Nodes) =>
    text.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);
  const rowValues = (node: Nodes) => {
    const raw = source(node);
    return readRow(raw, 0).cells.map((cell) => {
      const words = raw.slice(cell.textFrom, cell.textTo);
      return shownValue(words, definitionsFor(words, definitions));
    });
  };
  let heading: string | null = null;
  const tables: TableRecord[] = [];
  const allowance: EmptyCells = { left: MOST_EMPTY_CELLS };
  const walk = (node: Nodes) => {
    if (node.type === "heading") {
      const first = node.children[0]?.position?.start.offset;
      const last = node.children.at(-1)?.position?.end.offset;
      const raw = first === undefined || last === undefined ? "" : text.slice(first, last);
      heading = shownValue(raw, definitionsFor(raw, definitions));
    } else if (node.type === "table" && node.position) {
      const header = node.children[0]
        ? rowValues(node.children[0]).map((v, i) => v || `Column ${i + 1}`)
        : [];
      const rows = node.children.slice(1).flatMap((row) => {
        if (!row.position) return [];
        const values = rowValues(row);
        // Past the most a text's rows are filled up with, a row has the cells it holds.
        const whole = mayFill(allowance, header.length - values.length);
        const cells = (whole ? header : header.slice(0, values.length)).map((name, i) => ({
          column: i + 1,
          header: name,
          value: values[i] ?? "",
        }));
        return {
          line: row.position.start.line,
          cells,
          get words() {
            return cells.map((c) => `${c.header}: ${c.value}`).join("; ");
          },
        };
      });
      tables.push({
        index: tables.length,
        firstLine: node.position.start.line,
        heading,
        columns: header,
        rows,
      });
    } else if ("children" in node) {
      for (const child of node.children) walk(child as Nodes);
    }
  };
  walk(tree);
  return tables;
}
