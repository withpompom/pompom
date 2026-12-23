import { parseHTML } from "linkedom";
import { expect, test } from "vitest";
import { parseNote, parseTree } from "../markdown/parse.ts";
import { type RenderEnvironment, renderNote } from "../render/render.ts";
import { cellValue, literalCell } from "./cells.ts";
import { tidyTable } from "./tidy.ts";
import { tableAt, useBlockParser, words } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);
export const hostile = [
  "**bold**",
  "~~gone~~",
  "&copy;",
  "#secret",
  "\\#secret",
  "^id",
  "[[Note]]",
  "<b>",
  "$x$",
  "%%c%%",
  "[^1]",
  "https://example.com",
  "www.example.com",
  "alice@example.com",
  "  padded  ",
  "   ",
  "\tedge\t",
  "two\nlines",
  "e\u0301",
  "\u2126",
  "a|b",
  "\\|",
  "![[chart.png]]",
  "![alt](url)",
  "==light==",
  "<br>",
  "&#32;",
  "`code`",
  "a\\",
  "",
];
test.each(hostile)("literal round trip: %j", (value) => {
  expect(cellValue(literalCell(value))).toBe(value);
});
test("plain values leave out marks, targets and pictures", () => {
  expect(cellValue("**bold** ~~gone~~ [shown](https://example.com) ![alt](pic.png)")).toBe(
    "bold gone shown ",
  );
  expect(
    cellValue("[[Note\\|shown]] ![[picture.png\\|300]] ==light== %%hidden%% $x$<br>next"),
  ).toBe("shown  light  x\nnext");
});

const env: RenderEnvironment = {
  resolve: () => ({ kind: "missing" }) as never,
  read: () => undefined,
  noteHref: () => "",
  fileHref: () => "",
  tagHref: () => "",
  mermaid: "code",
};
test.each(hostile)("core reads a literal cell as text and breaks only: %j", (value) => {
  const source = `| Value |\n| --- |\n| ${literalCell(value)} |`;
  const parsed = parseNote("literal.md", source);
  expect(parsed.tags).toEqual([]);
  const table = parsed.tree.children.find((n) => n.type === "table");
  expect(table?.type).toBe("table");
  if (table?.type !== "table") throw new Error("No table");
  const cell = present(present(table.children[1]).children[0]);
  expect(
    cell.children.every((n) => n.type === "text" || (n.type === "html" && n.value === "<br>")),
  ).toBe(true);
  const { document } = parseHTML(renderNote("literal.md", source, env).html);
  const td = present(document.querySelector("td"));
  expect([...td.querySelectorAll("*")].every((el) => el.tagName === "BR")).toBe(true);
  const shown = [...td.childNodes]
    .map((node) => (node.nodeName === "BR" ? "\n" : node.textContent))
    .join("")
    .replace(/\u2060/g, "");
  // Core normalises NFC; the clipboard's cellValue intentionally does not.
  expect(shown).toBe(value.normalize("NFC"));
  const tidied = tidyTable(source, 0);
  if ("refused" in tidied) throw new Error(tidied.refused);
  expect(
    cellValue(present(words(tidied.text, present(present(tableAt(tidied.text, 0)).body[0]))[0])),
  ).toBe(value);
});
test.each([
  ["`a\\|b`", "a|b"],
  ["\\*not emphasis\\*", "*not emphasis*"],
  ["&copy; &#x4e2d;", "© 中"],
  ["[**shown**](https://example.com/a_(b))", "shown"],
  ["<b>bold</b><BR />tail", "bold\ntail"],
  ["[[Note]]", "Note"],
  ["`**raw**`", "**raw**"],
  ["a\u2060b", "ab"],
])("plain value of %j", (source, value) => expect(cellValue(source)).toBe(value));

test.each([
  ["[[Folder/Note#Heading]]", "Folder/Note"],
  ["[[#Heading]]", "Heading"],
  ["[[ Note \\| shown ]]", "shown"],
  ["[[Note#^block]]", "Note"],
])("wikilink values omit hidden targets and anchors: %j", (source, value) =>
  expect(cellValue(source)).toBe(value),
);

test("combinations of hostile values keep their code points through literal cells", () => {
  let seed = 137;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const atoms = [
    ...hostile,
    "\r\n",
    "\n  \n",
    "`",
    "**",
    "[",
    "]",
    "=",
    "!",
    ">",
    "\\",
    "a\tb",
    "中",
    "👩🏽‍💻",
  ];
  for (let n = 0; n < 500; n++) {
    const value = Array.from({ length: 1 + (next() % 8) }, () => atoms[next() % atoms.length]).join(
      "",
    );
    expect(cellValue(literalCell(value)), JSON.stringify(value)).toBe(value);
  }
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}
