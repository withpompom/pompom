// The table map (docs/table-editor-plan.md, order of work step 5): core's parse and the browser's
// reader, run over the table corpus, must agree cell for cell; where they do not, the map says so.
import { describe, expect, test } from "vitest";
import { mapAgrees } from "../tables/map.ts";
import { linesOf, readTable } from "../tables/reader.ts";
import { editorText } from "./positions.ts";
import { type RenderEnvironment, renderNote } from "./render.ts";

const env: RenderEnvironment = {
  resolve: (l) => ({ ...l, to: null, status: "broken" }),
  read: () => undefined,
  noteHref: (p) => `/note/${p}`,
  fileHref: (p) => `/file/${p}`,
  tagHref: (t) => `/tag/${t}`,
  mermaid: "browser",
  editable: true,
  asNote: true,
};

/** Each table of a note: core's map, and the browser's reading of the same lines. */
function both(source: string) {
  const text = editorText(source);
  const lines = linesOf(text);
  const { blocks } = renderNote("Tables.md", source, env);
  return (blocks ?? [])
    .filter((b) => b.kind === "table")
    .map((b) => {
      let n = 1;
      while (n < lines.lines && lines.line(n + 1).from <= b.from) n++;
      return { map: b.table, table: readTable(lines, n), text };
    });
}

const base = "| A | B |\n| - | - |\n| x | y |";
const corpus: [string, string][] = [
  ["plain", `${base}\n`],
  ["aligned, wide characters", "|L|C|R|N|\n|:-|:-:|-:|-|\n|中|🐹|é|x|\n|a|b|c|d|\n"],
  ["header only", "| A | B |\n| - | - |\n"],
  ["no outer pipes", "A | B\n-- | --\na | b\nonly words\n"],
  ["one column, no header pipe", "A\n--- |\nx\n"],
  ["backslash runs", "| A | B |\n| - | - |\n| a\\|b | c |\n| d\\\\|e |\n| f\\\\\\|g | h |\n"],
  ["tabs and spaces", "|\tA |  B\t|\n| - | - |\n|  x\t| y   |   \n"],
  ["empty cells", "| A | B | C |\n| - | - | - |\n|  | | |\n||x||\n"],
  ["short and overflow rows", "| A | B |\n| - | - |\n| one |\n| x | y | extra | more |\n"],
  [
    "quote",
    base
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n"),
  ],
  [
    "callout",
    `> [!note]\n${base
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n")}\n`,
  ],
  [
    "list",
    `- item\n\n${base
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n")}\n`,
  ],
  [
    "list, four spaces",
    `10. item\n\n${base
      .split("\n")
      .map((l) => `    ${l}`)
      .join("\n")}\n`,
  ],
  ["CRLF", `${base.replaceAll("\n", "\r\n")}\r\n\r\nAfter\r\n`],
  ["properties", `---\ntitle: Table\n---\n\n${base}\n\nAfter\n`],
  ["after a paragraph", `Before\n${base}\n# After\n`],
  ["block id below", `${base}\n^table-id\n\nAfter\n`],
  ["two tables", `${base}\n\n| Other |\n| - |\n| stay |\n`],
  [
    "inline code and links",
    "| `a\\|b` | [[Note\\|alias]] |\n| - | - |\n| **x** | [y](https://e.com) |\n",
  ],
  [
    "Chinese",
    "| 名字 | 说明 |\n| --- | --- |\n| 苹果 | 红色的水果 |\n| 中文 English 混合 | ok |\n",
  ],
  ["composed later", "| Café | B |\n| - | - |\n| x | y |\n"],
];

describe("core's table map and the browser's reader agree over the corpus", () => {
  test.each(corpus)("%s", (_name, source) => {
    const found = both(source);
    expect(found.length).toBeGreaterThan(0);
    for (const { map, table } of found) {
      expect(map).toBeDefined();
      expect(table).not.toBeNull();
      if (!map || !table) continue;
      expect(mapAgrees(table, map)).toBe(true);
    }
  });
});

test("where the reader alone would run on, the map disagrees, so the table opens as text", () => {
  // HTML just below: core's table ends above it; the browser's reader takes it as a row.
  const [first] = both(`${base}\n<div>Keep me</div>\n`);
  expect(first?.table?.body).toHaveLength(2);
  expect(first?.map?.rows).toBe(2);
  expect(first?.map && first.table && mapAgrees(first.table, first.map)).toBe(false);
});

test("the map is the same wherever the table is in the note", () => {
  const [found] = both(base);
  if (!found?.map) throw new Error("no map");
  const table = readTable(linesOf(`Above.\n${base}`), 2);
  if (!table) throw new Error("no table");
  expect(mapAgrees(table, found.map)).toBe(true);
  // One cell moved by a space is another shape.
  const other = readTable(linesOf("| A  | B |\n| - | - |\n| x | y |"), 1);
  if (!other) throw new Error("no table");
  expect(mapAgrees(other, found.map)).toBe(false);
});

test("a large table's map stays small", () => {
  const rows = Array.from({ length: 400 }, (_, r) => `|${" cell |".repeat(11)} ${r} |`);
  const source = `|${" H |".repeat(12)}\n|${" --- |".repeat(12)}\n${rows.join("\n")}\n`;
  const [found] = both(source);
  expect(found?.map?.rows).toBe(401);
  expect(JSON.stringify(found?.map).length).toBeLessThan(200);
  expect(found?.map && found.table && mapAgrees(found.table, found.map)).toBe(true);
});
