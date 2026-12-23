import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { parseNote, textOf } from "./parse.ts";
import { HAS_LONE_DASH, LONE_DASH_LINE, QUOTED_FENCE } from "./remark-obsidian.ts";

it.each([
  ["fence", /^(?:[ \t]*>[ \t]?)*[ \t]*(?:```|~~~)/, QUOTED_FENCE, ""],
  ["lone dash in a note", /\n(?:[ \t]*>[ \t]?)*[ \t]*-[ \t]*\r?(\n|$)/, HAS_LONE_DASH, "intro\n"],
  ["lone dash on a line", /^(?:[ \t]*>[ \t]?)*[ \t]*-[ \t]*$/, LONE_DASH_LINE, ""],
] as const)(
  "reads a %s with the original matches at any quote depth",
  (_, original, current, start) => {
    const check = (prefix: string, left: number) => {
      for (const suffix of ["", "-", "-\t", "-\r\nnext", "```js", "~~~"]) {
        const input = start + prefix + suffix;
        const before = original.exec(input);
        const after = current.exec(input);
        if (
          before?.index !== after?.index ||
          before?.length !== after?.length ||
          before?.[0] !== after?.[0] ||
          before?.[1] !== after?.[1]
        ) {
          throw new Error(`${current} differs on ${JSON.stringify(input)}`);
        }
      }
      if (left > 0) for (const char of " \t>-+*1.a\n") check(prefix + char, left - 1);
    };
    check("", 5);

    // The parser's quick check usually returns before it needs either of the other patterns.
    const input = `${start}${"> ".repeat(2_000)}words`;
    expect(runInNewContext("current.test(input)", { current, input }, { timeout: 10_000 })).toBe(
      false,
    );
  },
  30_000,
);

describe("escaped text", () => {
  it("keeps escaped tags, block ids, callouts and bare addresses literal", () => {
    const source =
      "\\#tag and #real\n\nwords \\^block-id\n\n> \\[!note] text\n\nhttps\\://example.com and mail\\@example.com";
    const note = parseNote("Escapes.md", source);
    expect(note.tags).toEqual(["real"]);
    expect(note.blockIds).toEqual([]);
    expect(note.links).toEqual([]);
    expect(note.tree.children[2]?.data?.callout).toBeUndefined();
    expect(note.tree.children.map(textOf)).toEqual([
      "#tag and #real",
      "words ^block-id",
      "[!note] text",
      "https://example.com and mail@example.com",
    ]);
  });

  it("keeps ordinary syntax active beside escapes and leaves code and destinations alone", () => {
    const note = parseNote(
      "Escapes.md",
      "a\\* #real\n\nwords ^id\n\n> [!note] Title\n\n`\\#code` [link](<https://example.com/a\\>b>)\n\n\\\\#after-backslash",
    );
    expect(note.tags).toEqual(["real"]);
    expect(note.blockIds).toEqual(["id"]);
    expect(note.tree.children[2]?.data?.callout?.type).toBe("note");
    expect(
      note.tree.children[3]?.type === "paragraph" && note.tree.children[3].children[0],
    ).toMatchObject({ type: "inlineCode", value: "\\#code" });
    expect(
      note.tree.children[3]?.type === "paragraph" && note.tree.children[3].children[2],
    ).toMatchObject({ type: "link", url: "https://example.com/a>b" });
    expect(note.tree.children[4] && textOf(note.tree.children[4])).toBe("\\#after-backslash");
  });
});

describe("propertyWords: a link in properties, as words", () => {
  it("keeps display words as written, else the note and its heading or block", async () => {
    const { propertyWords } = await import("./remark-obsidian.ts");
    expect(propertyWords("Note|Issue #42")).toBe("Issue #42");
    expect(propertyWords("Note|A | B")).toBe("A | B");
    expect(propertyWords("World models")).toBe("World models");
    expect(propertyWords("World models#Planning")).toBe("World models › Planning");
    expect(propertyWords("World models#^abc")).toBe("World models › abc");
  });
});

describe('a colour\'s code is no tag (20 November 2026: "all color coding become a tag")', () => {
  it("reads #f5f0e6, #2aa198, #fffefa, #e8920d, #7c8db0ff, #fff0 and #123 as colours, and keeps real tags", () => {
    const note = parseNote(
      "Style.md",
      [
        "- Background: #f5f0e6, paper #faf8f3, card #fffefa",
        "- Accents: #7c8db0 (blue), #2aa198, #e8920d; with alpha #7c8db0ff; short #123 and #fff0",
        "Tags still: #bad #cafe #face #design #2026plan #研究/控制 #a1 #12345 #deadbeef9",
      ].join("\n"),
    );
    expect(note.tags.sort()).toEqual(
      ["bad", "cafe", "face", "design", "2026plan", "研究/控制", "a1", "deadbeef9"].sort(),
    );
  });
});
