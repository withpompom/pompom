import type { Nodes } from "mdast";
import { describe, expect, test } from "vitest";
import { parseNote, textOf } from "../../markdown/parse.ts";
import type { PdfPageText } from "./pdf-capture.ts";
import { asPlainWords, excerptOf, NOTE_MOST, pdfNoteParts } from "./pdf-note.ts";

function all(node: Nodes): Nodes[] {
  return [node, ...("children" in node ? node.children.flatMap((n) => all(n as Nodes)) : [])];
}

const page = (n: number, text: string, state: PdfPageText["state"] = "read"): PdfPageText => ({
  n,
  text,
  state,
});

describe("A PDF's words are only words", () => {
  const hostile = [
    "# Heading",
    "Under a line",
    "---",
    "Another",
    "===",
    "[[Some note]] and ![[Private/x.png]] and #private-tag",
    "%%hidden%% and $x$ and $$",
    "[x]: http://example.com/a",
    "[^1]: a footnote",
    "```js",
    "<script>alert(1)</script>",
    "> [!note] a callout",
    "- [ ] 09:00 a task",
    "* a list",
    "1. a numbered one",
    "| a | table |",
    "==highlight== ^block-id `code` *em* _em_ ~~gone~~",
    "https://example.com www.example.com me@example.com",
    "A \\ backslash & an &amp; entity",
  ].join("\n");

  test("each structure is kept as plain words: no link, embed, tag, task or block", () => {
    const md = asPlainWords(hostile);
    const note = parseNote("PDF.md", md);
    expect(note.links).toEqual([]);
    expect(note.tags).toEqual([]);
    expect(note.tasks).toEqual([]);
    expect(note.blockIds).toEqual([]);
    expect(note.headings).toEqual([]);
    for (const n of all(note.tree)) {
      expect([
        "html",
        "yaml",
        "wikiLink",
        "tag",
        "footnoteDefinition",
        "footnoteReference",
        "definition",
        "math",
        "inlineMath",
        "code",
        "inlineCode",
        "link",
        "image",
        "list",
        "table",
        "blockquote",
        "heading",
        "thematicBreak",
        "emphasis",
        "strong",
        "delete",
      ]).not.toContain(n.type);
      expect(n.data?.callout).toBeUndefined();
    }
    // It reads as the PDF had it.
    expect(textOf(note.tree).replace(/\s+/g, " ")).toBe(hostile.replace(/\s+/g, " "));
  });
});

describe("The excerpt", () => {
  test("the first paragraphs after the title, up to about 600 characters", () => {
    const p = page(1, ["Grasp success", "We study grasping.", "x ".repeat(400)].join("\n\n"));
    expect(excerptOf([p], "Grasp success")).toBe("We study grasping.");
  });

  test("a long first paragraph ends at a sentence", () => {
    const long = `${"The robot held the cup. ".repeat(40)}`;
    const e = excerptOf([page(1, long)], "Title");
    expect(e.length).toBeLessThanOrEqual(600);
    expect(e.endsWith("cup.")).toBe(true);
  });
});

describe("The folded text", () => {
  test("folded by ten pages, each page under its heading; pages not read say so", () => {
    const pages = Array.from({ length: 24 }, (_, i) =>
      i === 2 ? page(3, "", "scanned") : page(i + 1, `Words of page ${i + 1}.`),
    );
    const { text } = pdfNoteParts(pages, { title: "T", count: 24, around: 300 });
    expect(text).toContain("> [!note]- Pages 1 to 10\n> ### Page 1\n>\n> Words of page 1.");
    expect(text).toContain("> [!note]- Pages 21 to 24");
    expect(text).toContain("> Page 3 is scanned and not read yet.");
    expect(text).not.toContain("not in this note");
    const note = parseNote("PDF.md", text);
    expect(note.headings.map((h) => h.text)).toContain("Page 24");
  });

  test("a long PDF's note stays under 60 KB, then one line for the rest", () => {
    const pages = Array.from({ length: 600 }, (_, i) => page(i + 1, `${"word ".repeat(500)}end.`));
    const { excerpt, text } = pdfNoteParts(pages.slice(0, 500), {
      title: "T",
      count: 600,
      around: 300,
    });
    expect(Buffer.byteLength(excerpt) + Buffer.byteLength(text) + 300).toBeLessThan(NOTE_MOST);
    expect(text).toMatch(/Pages \d+ to 500 are not in this note: they are in the PDF\./);
    expect(text).toContain("Pages after 500 were not read.");
  });

  test("Chinese reads with no stray spaces", () => {
    const { excerpt } = pdfNoteParts([page(1, "机器人抓取的成功率随动作块的长度而变化。")], {
      title: "研究",
      count: 1,
      around: 0,
    });
    expect(excerpt).toBe("机器人抓取的成功率随动作块的长度而变化。");
  });

  test("no share left: no excerpt and no folds, only the line for the rest", () => {
    const pages = [
      {
        n: 1,
        text: "We study how the length of action chunks changes grasp success.",
        state: "read" as const,
      },
    ];
    const spent = pdfNoteParts(pages, { title: "Paper", count: 1, around: NOTE_MOST - 100 });
    expect(spent.excerpt).toBe("");
    expect(spent.text).not.toContain("[!note]");
    const room = pdfNoteParts(pages, { title: "Paper", count: 1, around: 1024 });
    expect(room.excerpt).toContain("We study");
  });
});
