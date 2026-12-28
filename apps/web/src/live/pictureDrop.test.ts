// Pictures dropped or pasted together make one row (19 December 2026): on a line of its own, no
// words parted, and the row really drawn as one. Any other set of files keeps a line each.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { daysSection } from "./daysSection.ts";
import { writing } from "./focus.ts";
import { build, type LiveLinks } from "./livePreview.ts";
import { placeFiles } from "./pictureDrop.ts";
import { blocksStay, chosen, openedBlock, picked, pictureShapes } from "./stay.ts";

const links = { resolve: (target: string) => target } as unknown as LiveLinks;
const extensions = [
  markdown({ base: markdownLanguage }),
  writing,
  chosen,
  openedBlock,
  picked,
  pictureShapes,
  blocksStay.of(true),
];
const A = "![[a.png]]";
const B = "![[b.jpg]]";
const ROW = `${A} ${B}`;

/** The note after the files go in at `|`, and how many of its lines are drawn as a row. */
function put(marked: string, embeds: string[], sep = "\n") {
  // A table's own bars: the place is then written ¦.
  const here = marked.includes("¦") ? "¦" : "|";
  const at = marked.indexOf(here);
  const state = EditorState.create({ doc: marked.replace(here, ""), extensions });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const after = state.update({ changes: placeFiles(state, at, embeds, sep) }).state;
  ensureSyntaxTree(after, after.doc.length, 5000);
  let rows = 0;
  build({ state: after, visibleRanges: [{ from: 0, to: after.doc.length }] }, links).between(
    0,
    after.doc.length,
    (_from, _to, value) => {
      if (value.spec.class === "cm-lp-picture-row") rows++;
    },
  );
  return { text: after.doc.toString(), rows };
}

describe("pictures put in together", () => {
  const cases: Array<[string, string, string]> = [
    ["an empty line", "Words\n\n|\n\nEnd", `Words\n\n${ROW}\n\nEnd`],
    ["an empty note", "|", ROW],
    ["the end of a line of words", "Words|\n\nEnd", `Words\n${ROW}\n\nEnd`],
    ["the middle of the words", "Some |words\n\nEnd", `Some words\n${ROW}\n\nEnd`],
    ["before the words", "Top\n\n|Words", `Top\n\n${ROW}\nWords`],
    ["a heading", "## Head|ing\n\nEnd", `## Heading\n${ROW}\n\nEnd`],
    ["before a heading", "|## Heading", `${ROW}\n## Heading`],
    ["an empty item", "- one\n- |", `- one\n- ${ROW}`],
    ["an item's words", "- one|\n- two", `- one\n  ${ROW}\n- two`],
    ["before an item's words", "- |one\n- two", `- ${ROW}\n  one\n- two`],
    ["before an item's marker", "|- one", `- ${ROW}\n  one`],
    ["a numbered item", "10. one|", `10. one\n    ${ROW}`],
    ["a quotation", "> Said|", `> Said\n> ${ROW}`],
    ["a list in a quotation", "> - one|", `> - one\n>   ${ROW}`],
    ["after a picture", "![[c.png]]|", `![[c.png]] ${ROW}`],
    ["before a picture", "|![[c.png]]", `${ROW} ![[c.png]]`],
    ["in a row, at a space", "![[c.png]] |![[d.png]]", `![[c.png]] ${ROW} ![[d.png]]`],
    ["an empty line under words", "Words\n|", `Words\n\n${ROW}`],
    ["an empty line over words", "Top\n\n|\nWords", `Top\n\n${ROW}\n\nWords`],
    ["an empty line over a rule", "x\n\n|\n---", `x\n\n${ROW}\n\n---`],
    ["before a rule", "x\n\n|---", `x\n\n${ROW}\n\n---`],
    ["a heading with words under it", "## H|\nWords", `## H\n${ROW}\n\nWords`],
    ["a heading underlined", "Ti|tle\n===\nWords", `Title\n===\n\n${ROW}\n\nWords`],
    ["before a heading underlined", "|Title\n---", `${ROW}\n\nTitle\n---`],
    ["a task's words", "- [ ] Buy|\n- [ ] Pay", `- [ ] Buy\n  ${ROW}\n- [ ] Pay`],
    ["before a task's words", "- [ ] |Buy", `- [ ] Buy\n  ${ROW}`],
    ["an empty task", "- [ ] |", `- [ ] \n  ${ROW}`],
    ["a task in a quotation", "> - [ ] t|", `> - [ ] t\n>   ${ROW}`],
    ["a named block", "Wo|rds ^id\n\nEnd", `Words ^id\n\n${ROW}\n\nEnd`],
    ["a named item", "- one ^id|\n- two", `- one ^id\n\n  ${ROW}\n- two`],
    ["a callout's title", "|> [!note] T\n> b", `> [!note] T\n> ${ROW}\n> b`],
    ["before a link's address", "|[r]: http://x", `${ROW}\n\n[r]: http://x`],
    ["after code", "```\nc\n```|\n\nEnd", `\`\`\`\nc\n\`\`\`\n\n${ROW}\n\nEnd`],
    ["before code", "|```\nc\n```", `${ROW}\n\n\`\`\`\nc\n\`\`\``],
    ["code in an item", "- ```\n  c\n  ```|", `- \`\`\`\n  c\n  \`\`\`\n\n  ${ROW}`],
    [
      "the end of a table's row",
      "| a | b |\n| - | - |\n| c | d ||\n| e | f |".replace("d ||", "d |¦"),
      `| a | b |\n| - | - |\n| c | d |\n| e | f |\n\n${ROW}`,
    ],
    ["before a table", "¦| a |\n| - |\n| c |", `${ROW}\n\n| a |\n| - |\n| c |`],
    ["inside a picture's source", "![[c|.png]] ![[d.png]]", `![[c.png]] ${ROW} ![[d.png]]`],
    ["after a note shown in place", "![[Note]]|", `![[Note]]\n${ROW}`],
    ["after a picture on the web", "![x](https://a/b.png)|", `![x](https://a/b.png)\n${ROW}`],
    ["an item with a tab", "-\tone|", `-\tone\n    ${ROW}`],
    ["a bare marker", "-|", `- ${ROW}`],
    ["the note's properties", "|---\nt: x\n---\n\nWords", `---\nt: x\n---\n\n${ROW}\n\nWords`],
    [
      "an empty line in a nested item",
      "- a\n  - b\n|\n    more of b",
      `- a\n  - b\n\n    ${ROW}\n\n    more of b`,
    ],
    [
      "an empty line between nested items",
      "- a\n  - b\n|\n  - c",
      `- a\n  - b\n\n    ${ROW}\n\n  - c`,
    ],
    ["an empty line between items", "- one\n|\n- two", `- one\n\n  ${ROW}\n\n- two`],
    ["an empty line in a quoted list", "> - a\n> |\n> - b", `> - a\n>\n>   ${ROW}\n>\n> - b`],
    ["an empty line after a list", "- one\n\n|\n\nEnd", `- one\n\n${ROW}\n\nEnd`],
    ["an empty line of deep spaces", "Words\n    |\n\nx", `Words\n\n${ROW}\n\nx`],
    ["a lone tab", "\t|", ROW],
    ["the closing fence", "```\nc\n|```\n\nEnd", `\`\`\`\nc\n\`\`\`\n\n${ROW}\n\nEnd`],
    ["the opening fence", "```|js\nc\n```", `${ROW}\n\n\`\`\`js\nc\n\`\`\``],
    ["beside a task's own picture", "- [ ] ![[p.png]]|", `- [ ] ![[p.png]]\n  ${ROW}`],
    ["Chinese words", "今天|去了海边", `今天去了海边\n${ROW}`],
  ];
  for (const [name, before, after] of cases)
    it(`${name}: one row, no words parted`, () => {
      expect(put(before, [A, B])).toEqual({ text: after, rows: 1 });
    });

  it("inside a table's cell or code, where it was put", () => {
    const table = EditorState.create({ doc: "| a | b |\n| - | - |\n| c | d |", extensions });
    ensureSyntaxTree(table, table.doc.length, 5000);
    const at = table.doc.toString().indexOf("c") + 1;
    expect(placeFiles(table, at, [A, B], "\n")).toEqual({ from: at, insert: ROW });
    const last = table.doc.toString().indexOf("d") + 1;
    expect(placeFiles(table, last, [A, B], "\n")).toEqual({ from: last, insert: ROW });
    expect(put("```\nco|de\n```", [A, B]).text).toBe(`\`\`\`\nco${ROW}de\n\`\`\``);
    expect(put("```\ncode|", [A, B]).text).toBe(`\`\`\`\ncode${ROW}`);
  });

  it("a picture's name with a size or brackets of its own is still a picture", () => {
    expect(put("|", ["![[Attachments/Photo (1).HEIC]]", "![[b.png|300]]"]).text).toBe(
      "![[Attachments/Photo (1).HEIC]] ![[b.png|300]]",
    );
  });
});

describe("other files", () => {
  it("one picture goes where it was put", () => {
    expect(put("Some |words", [A]).text).toBe(`Some ${A}words`);
  });
  it("a picture with a PDF: a line each", () => {
    expect(put("Words|", [A, "![[c.pdf]]"]).text).toBe(`Words${A}\n![[c.pdf]]`);
  });
});

it("at the Echoes section, which is read-only: above it, still one row", () => {
  const doc =
    "---\ndays_section: Echoes from your daily notes\n---\n\n# Note\n\nMine.\n\n## Echoes from your daily notes\n\n### Friday, 2 October 2026\n\n![[Daily/2026-10-02#^a1]]\n";
  const state = EditorState.create({
    doc,
    extensions: [
      ...extensions,
      daysSection(
        "N.md",
        () => new Date(2026, 9, 2),
        () => false,
      ),
    ],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  const { from, insert } = placeFiles(state, doc.indexOf("^a1"), [A, B], "\n");
  expect(from).toBe(doc.indexOf("Mine.") + "Mine.".length);
  expect(insert).toBe(`\n\n${ROW}`);
});
