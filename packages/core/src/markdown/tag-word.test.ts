import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseNote } from "./parse.ts";
import { isColourCode } from "./tag-word.ts";

// One rule for every reader of tags (20 November 2026, through Desk: "are there other similar
// situation could cause the issue? fix them all"). Each row: a line, and the tags the parser reads.
const ROWS: [string, string[]][] = [
  // Colours: hex with a digit, 6 or 8 letters, or one letter repeated; other short words stay tags.
  ["#f5f0e6 #2aa198 #fffefa #7c8db0ff #fff0 #123 #000", []],
  ["#fff #eee #ccc #ddd #aaa #bbb #ffff #FFF", []],
  ["#bad #cafe #face #add #bead #fab", ["bad", "cafe", "face", "add", "bead", "fab"]],
  ["#facade #decade #Decade", ["facade", "decade", "Decade"]], // English words, not colours
  // Numbered words: ordinals, rooms, sizes, speeds, times; a decade stays a tag.
  ["#1st #2nd #3rd #10th #21st #3B #4k #2x #10am #1080p", []],
  [
    "#1990s #80s #2026plan #2024年 #3-in-1 #a1 #v2",
    ["1990s", "80s", "2026plan", "2024年", "3-in-1", "a1", "v2"],
  ],
  // No letter: numbers, dates, marks only (a keycap emoji), lone signs.
  ["Issue #123, #2024/05, #️⃣ #_ #- #--", []],
  // Never inside code, maths, links, addresses or HTML.
  ["`#incode` $#inmaths$ [[Note#Heading]] [[Note#^b]] [t](o.md#s) https://x.org/#frag", []],
  ['<a href="#top">up</a> <span style="color:#f00">r</span> &#39; &#x27;', []],
  ["C# and F#, C#/F#, x#y", []],
  // Real tags, in every place a tag may stand.
  [
    '#design (#paren) “#quoted” "#dq" **#bold** _#em_ ~~#gone~~',
    ["design", "paren", "quoted", "dq", "bold", "em", "gone"],
  ],
  ["#中文标签 #标签/子 #research/world-models/", ["中文标签", "标签/子", "research/world-models"]],
];

describe("what a # word is: one rule (tag-word.ts)", () => {
  it.each(ROWS)("%s", (line, tags) => {
    expect(parseNote("Rule.md", `${line}\n`).tags.sort()).toEqual([...tags].sort());
  });

  it("never reads a tag in a code block, front matter values or a colour in a table", () => {
    const note = parseNote(
      "Style.md",
      '---\ncolor: "#f5f0e6"\nlink: "[[A#b]]"\n---\n```\n#incodeblock\n```\n\n| a | b |\n| - | - |\n| #ff0000 | #cell |\n',
    );
    expect(note.tags).toEqual(["cell"]);
  });

  // A word against the rule as written: a tag when it holds a letter and is no colour and no
  // numbered word (a decade excepted). Underscores are left out: `_` pairs may open emphasis.
  it("any word is a tag exactly when the rule says so", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,12}$/), (w) => {
        const numbered = /^\d+[a-z]{1,2}$/.test(w) && !/^\d+0s$/.test(w);
        const tag = /[a-z]/.test(w) && !isColourCode(w) && !numbered;
        if (!tag && /[a-z]/.test(w)) expect(parseNote("P.md", `#${w}\n`).held).toEqual([w]);
        expect(parseNote("P.md", `Before #${w} after\n`).tags).toEqual(tag ? [w] : []);
      }),
    );
  });
});
