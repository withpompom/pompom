import { describe, expect, it } from "vitest";
import { type BlockChange, type DiffBlock, diffMaps, diffNotes, noteBlocks } from "./diff.ts";

/** A block whose text is its own source lines; `key` is what it says when that differs. */
const block = (
  kind: DiffBlock["kind"],
  text: string,
  from: number,
  to = from,
  key = text,
): DiffBlock => ({
  kind,
  text,
  key,
  lines: { from, to },
});

describe("properties", () => {
  it("reports a property added, changed and removed, field by field", () => {
    const before = "---\ntitle: A\nstatus: draft\nowner: me\n---\nBody\n";
    const after = "---\ntitle: A\nstatus: done\nreviewer: sam\n---\nBody\n";
    expect(diffNotes(before, after)).toEqual({
      changed: true,
      properties: [
        { field: "status", change: "changed", old: "draft", new: "done" },
        { field: "owner", change: "removed", values: ["me"] },
        { field: "reviewer", change: "added", values: ["sam"] },
      ],
      blocks: [],
    });
  });

  it("reports a tag added to a list", () => {
    const before = "---\ntags:\n  - ai\n---\nBody\n";
    const after = "---\ntags:\n  - ai\n  - robotics\n---\nBody\n";
    expect(diffNotes(before, after).properties).toEqual([
      { field: "tags", change: "added", values: ["robotics"] },
    ]);
  });

  it("reports a tag swapped as one removed and one added", () => {
    const before = "---\ntags: [a, b]\n---\n";
    const after = "---\ntags: [a, c]\n---\n";
    expect(diffNotes(before, after).properties).toEqual([
      { field: "tags", change: "removed", values: ["b"] },
      { field: "tags", change: "added", values: ["c"] },
    ]);
  });

  it("reports properties of a note that had none", () => {
    const after = "---\ntags:\n  - a\ntitle: X\n---\nBody\n";
    expect(diffNotes("Body\n", after)).toEqual({
      changed: true,
      properties: [
        { field: "tags", change: "added", values: ["a"] },
        { field: "title", change: "added", values: ["X"] },
      ],
      blocks: [],
    });
  });

  it("compares front matter that does not parse as text", () => {
    const before = "---\nfoo: [unclosed\n---\nBody\n";
    const after = "---\nfoo: [unclosed2\n---\nBody\n";
    expect(diffNotes(before, after)).toEqual({
      changed: true,
      properties: [],
      propertiesText: {
        before: "foo: [unclosed",
        after: "foo: [unclosed2",
        parts: [
          { op: "removed", text: "foo: [unclosed" },
          { op: "added", text: "foo: [unclosed2" },
        ],
      },
      blocks: [],
    });
  });
});

describe("blocks", () => {
  it("shows a moved paragraph as a move", () => {
    const before = "# T\n\nAlpha one.\n\nBeta two.\n\nGamma three.\n";
    const after = "# T\n\nBeta two.\n\nGamma three.\n\nAlpha one.\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "moved",
        // The blank line before a paragraph goes with it.
        before: block("paragraph", "\nAlpha one.\n", 2, 3, "Alpha one."),
        after: block("paragraph", "\nAlpha one.\n", 6, 7, "Alpha one."),
      },
    ]);
  });

  it("shows a paragraph moved and edited as a move with its change", () => {
    const before = "Alpha one two three four.\n\nBeta.\n\nGamma.\n";
    const after = "Beta.\n\nGamma.\n\nAlpha one two THREE four.\n";
    expect(diffNotes(before, after).blocks).toEqual([
      // Beta is now the first block, so it has lost the blank line that went with it.
      {
        type: "changed",
        before: block("paragraph", "\nBeta.\n", 2, 3, "Beta."),
        after: block("paragraph", "Beta.\n", 1, 1, "Beta."),
        unit: "word",
        parts: [
          { op: "removed", text: "\n" },
          { op: "equal", text: "Beta.\n" },
        ],
      },
      {
        type: "moved",
        before: block(
          "paragraph",
          "Alpha one two three four.\n",
          1,
          1,
          "Alpha one two three four.",
        ),
        after: block(
          "paragraph",
          "\nAlpha one two THREE four.\n",
          4,
          5,
          "Alpha one two THREE four.",
        ),
        unit: "word",
        parts: [
          { op: "equal", text: "Alpha one two " },
          { op: "removed", text: "three" },
          { op: "added", text: "THREE" },
          { op: "equal", text: " four." },
        ],
      },
    ]);
  });

  it("shows a renamed heading as a change", () => {
    expect(diffNotes("# Intro\n\nText.\n", "# Introduction\n\nText.\n").blocks).toEqual([
      {
        type: "changed",
        before: block("heading", "# Intro\n", 1, 1, "# Intro"),
        after: block("heading", "# Introduction\n", 1, 1, "# Introduction"),
        unit: "word",
        parts: [
          { op: "equal", text: "# " },
          { op: "removed", text: "Intro" },
          { op: "added", text: "Introduction" },
        ],
      },
    ]);
  });

  it("shows a list item added in the middle, and nothing else", () => {
    expect(diffNotes("- one\n- two\n- four\n", "- one\n- two\n- three\n- four\n").blocks).toEqual([
      { type: "added", after: block("listItem", "- three\n", 3, 3, "three") },
    ]);
  });

  it("shows a renumbered item as changed, since its source differs, with the number as the change", () => {
    expect(diffNotes("1. a\n2. b\n", "1. a\n2. new\n3. b\n").blocks).toEqual([
      { type: "added", after: block("listItem", "2. new\n", 2, 2, "new") },
      {
        type: "changed",
        before: block("listItem", "2. b\n", 2, 2, "b"),
        after: block("listItem", "3. b\n", 3, 3, "b"),
        unit: "word",
        parts: [
          { op: "removed", text: "2" },
          { op: "added", text: "3" },
          { op: "equal", text: ". b\n" },
        ],
      },
    ]);
  });

  it("shows a removed paragraph where it was", () => {
    expect(diffNotes("One.\n\nTwo.\n\nThree.\n", "One.\n\nThree.\n").blocks).toEqual([
      { type: "removed", before: block("paragraph", "\nTwo.\n", 2, 3, "Two.") },
    ]);
  });

  it("shows a changed table row", () => {
    const before = "| Name | Qty |\n| --- | --- |\n| apple | 3 |\n| pear | 5 |\n";
    const after = "| Name | Qty |\n| --- | --- |\n| apple | 3 |\n| pear | 7 |\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block("tableRow", "| pear | 5 |\n", 4, 4, "| pear | 5 |"),
        after: block("tableRow", "| pear | 7 |\n", 4, 4, "| pear | 7 |"),
        unit: "word",
        parts: [
          { op: "equal", text: "| pear | " },
          { op: "removed", text: "5" },
          { op: "added", text: "7" },
          { op: "equal", text: " |" },
        ],
      },
    ]);
  });

  it("compares a code block by line", () => {
    const before = "```js\nconst a = 1;\nconst b = 2;\nconsole.log(a);\n```\n";
    const after = "```js\nconst a = 1;\nconst b = 3;\nconsole.log(a);\n```\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block("code", before, 1, 5, before.trimEnd()),
        after: block("code", after, 1, 5, after.trimEnd()),
        unit: "line",
        parts: [
          { op: "equal", text: "```js\nconst a = 1;\n" },
          { op: "removed", text: "const b = 2;\n" },
          { op: "added", text: "const b = 3;\n" },
          { op: "equal", text: "console.log(a);\n```" },
        ],
      },
    ]);
  });

  it("shows a changed callout as one block", () => {
    const before = "> [!note] Title\n> Body one.\n";
    const after = "> [!note] Title\n> Body two.\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block(
          "callout",
          "> [!note] Title\n> Body one.\n",
          1,
          2,
          "> [!note] Title\n> Body one.",
        ),
        after: block(
          "callout",
          "> [!note] Title\n> Body two.\n",
          1,
          2,
          "> [!note] Title\n> Body two.",
        ),
        unit: "word",
        parts: [
          { op: "equal", text: "> [!note] Title\n> Body " },
          { op: "removed", text: "one" },
          { op: "added", text: "two" },
          { op: "equal", text: "." },
        ],
      },
    ]);
  });
});

describe("block structure", () => {
  it("keeps a code block with a blank line inside as one block", () => {
    const before = "Intro.\n\n```\na\n\nb\n```\n\nEnd.\n";
    const after = "Intro.\n\n```\na\n\nc\n```\n\nEnd.\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        // The blank line before the fence goes with the block: lines 2 to 7.
        before: block("code", "\n```\na\n\nb\n```\n", 2, 7, "```\na\n\nb\n```"),
        after: block("code", "\n```\na\n\nc\n```\n", 2, 7, "```\na\n\nc\n```"),
        unit: "line",
        parts: [
          { op: "equal", text: "```\na\n\n" },
          { op: "removed", text: "b\n" },
          { op: "added", text: "c\n" },
          { op: "equal", text: "```" },
        ],
      },
    ]);
  });

  it("counts lines from the top of the note, front matter included", () => {
    const before = "---\ntitle: A\n---\n\nOne.\n\nTwo items.\n";
    const after = "---\ntitle: A\n---\n\nOne.\n\nTwo things.\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "\nTwo items.\n", 6, 7, "Two items."),
        after: block("paragraph", "\nTwo things.\n", 6, 7, "Two things."),
        unit: "word",
        parts: [
          { op: "equal", text: "Two " },
          { op: "removed", text: "items" },
          { op: "added", text: "things" },
          { op: "equal", text: "." },
        ],
      },
    ]);
  });

  it("treats nested list items as blocks of their own", () => {
    expect(diffNotes("- a\n  - b\n  - c\n", "- a\n  - b\n  - d\n").blocks).toEqual([
      { type: "removed", before: block("listItem", "  - c\n", 3, 3, "c") },
      { type: "added", after: block("listItem", "  - d\n", 3, 3, "d") },
    ]);
  });

  it("keeps the rest of a list item with the item", () => {
    const before = "- a\n\n  more text here\n\nEnd.\n";
    const after = "- a\n\n  more words here\n\nEnd.\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block("listItem", "- a\n\n  more text here\n", 1, 3, "a\n\n  more text here"),
        after: block("listItem", "- a\n\n  more words here\n", 1, 3, "a\n\n  more words here"),
        unit: "word",
        parts: [
          { op: "equal", text: "a\n\n  more " },
          { op: "removed", text: "text" },
          { op: "added", text: "words" },
          { op: "equal", text: " here" },
        ],
      },
    ]);
  });

  it("sees extra blank lines as a change of the block that owns them, the one after", () => {
    // B owns the blank lines before it: line 2 before, lines 2 to 4 after, then B on line 5.
    expect(diffNotes("A\n\nB\n", "A\n\n\n\nB\n")).toEqual({
      changed: true,
      properties: [],
      blocks: [
        {
          type: "changed",
          before: block("paragraph", "\nB\n", 2, 3, "B"),
          after: block("paragraph", "\n\n\nB\n", 2, 5, "B"),
          unit: "word",
          parts: [
            { op: "removed", text: "\n" },
            { op: "added", text: "\n\n\n" },
            { op: "equal", text: "B\n" },
          ],
        },
      ],
    });
  });
});

describe("words and characters", () => {
  const only = (before: string, after: string) => {
    const blocks = diffNotes(before, after).blocks;
    expect(blocks).toHaveLength(1);
    const change = blocks[0];
    if (change?.type !== "changed") throw new Error("expected a change");
    return change.parts;
  };

  it("shows two added characters for 世界模型 to 世界模型综述", () => {
    expect(only("世界模型\n", "世界模型综述\n")).toEqual([
      { op: "equal", text: "世界模型" },
      { op: "added", text: "综述" },
    ]);
  });

  it("shows a changed English word", () => {
    expect(only("The quick brown fox jumps.\n", "The quick red fox jumps.\n")).toEqual([
      { op: "equal", text: "The quick " },
      { op: "removed", text: "brown" },
      { op: "added", text: "red" },
      { op: "equal", text: " fox jumps." },
    ]);
  });

  it("handles Chinese and English in one paragraph", () => {
    expect(only("我喜欢 robotics 和 AI。\n", "我喜欢 robotics 与 AI 研究。\n")).toEqual([
      { op: "equal", text: "我喜欢 robotics " },
      { op: "removed", text: "和" },
      { op: "added", text: "与" },
      { op: "equal", text: " AI" },
      { op: "added", text: " 研究" },
      { op: "equal", text: "。" },
    ]);
  });

  it("shows words changed side by side as one removal and one addition", () => {
    expect(only("Say hello big world today.\n", "Say howdy small earth today.\n")).toEqual([
      { op: "equal", text: "Say " },
      { op: "removed", text: "hello big world" },
      { op: "added", text: "howdy small earth" },
      { op: "equal", text: " today." },
    ]);
  });
});

describe("line endings and empty notes", () => {
  it("reads Windows line endings", () => {
    const before = "# T\r\n\r\nOne.\r\n\r\nTwo.\r\n";
    const after = "# T\r\n\r\nOne.\r\n\r\nTwo changed.\r\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "\r\nTwo.\r\n", 4, 5, "Two."),
        after: block("paragraph", "\r\nTwo changed.\r\n", 4, 5, "Two changed."),
        unit: "word",
        parts: [
          { op: "equal", text: "Two" },
          { op: "added", text: " changed" },
          { op: "equal", text: "." },
        ],
      },
    ]);
  });

  it("sees a change of line endings, because the source differs, and gives each side as written", () => {
    // A block owns the line endings of its lines, so each paragraph is changed: `A` by its own
    // ending, `B` by its ending and the one of the blank line before it.
    expect(diffNotes("A\n\nB\n", "A\r\n\r\nB\r\n")).toEqual({
      changed: true,
      properties: [],
      blocks: [
        {
          type: "changed",
          before: block("paragraph", "A\n", 1, 1, "A"),
          after: block("paragraph", "A\r\n", 1, 1, "A"),
          unit: "word",
          parts: [
            { op: "equal", text: "A" },
            { op: "removed", text: "\n" },
            { op: "added", text: "\r\n" },
          ],
        },
        {
          type: "changed",
          before: block("paragraph", "\nB\n", 2, 3, "B"),
          after: block("paragraph", "\r\nB\r\n", 2, 3, "B"),
          unit: "word",
          parts: [
            { op: "removed", text: "\n" },
            { op: "added", text: "\r\n" },
            { op: "equal", text: "B" },
            { op: "removed", text: "\n" },
            { op: "added", text: "\r\n" },
          ],
        },
      ],
    });
  });

  it("gives a multi-line block with its own line endings", () => {
    // `x\r\ny` and `x\ny` are the same words, but not the same source.
    expect(diffNotes("x\r\ny\n", "x\ny\n").blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "x\r\ny\n", 1, 2, "x\ny"),
        after: block("paragraph", "x\ny\n", 1, 2, "x\ny"),
        unit: "word",
        parts: [
          { op: "equal", text: "x" },
          { op: "removed", text: "\r\n" },
          { op: "added", text: "\n" },
          { op: "equal", text: "y\n" },
        ],
      },
    ]);
  });

  it("handles two empty notes", () => {
    expect(diffNotes("", "")).toEqual({ changed: false, properties: [], blocks: [] });
  });

  it("shows a note written from nothing, and a note emptied", () => {
    expect(diffNotes("", "Hello\n").blocks).toEqual([
      { type: "added", after: block("paragraph", "Hello\n", 1, 1, "Hello") },
    ]);
    expect(diffNotes("Hello\n", "").blocks).toEqual([
      { type: "removed", before: block("paragraph", "Hello\n", 1, 1, "Hello") },
    ]);
  });
});

describe("restoring a block from its text and range", () => {
  it("keeps a nested list item's marker and indentation in its text", () => {
    // Line 2 is `  - old words`; its key leaves out the indentation and marker.
    expect(diffNotes("- parent\n  - old words\n", "- parent\n  - new words\n").blocks).toEqual([
      {
        type: "changed",
        before: block("listItem", "  - old words\n", 2, 2, "old words"),
        after: block("listItem", "  - new words\n", 2, 2, "new words"),
        unit: "word",
        parts: [
          { op: "removed", text: "old" },
          { op: "added", text: "new" },
          { op: "equal", text: " words" },
        ],
      },
    ]);
  });

  it("keeps an HTML block that goes on past a blank line as one block", () => {
    // One html block on lines 1 to 5. Words: `<` `script` `>` `\n` `a` `\n\n` `b` ...
    expect(
      diffNotes("<script>\na\n\nb\n</script>\n", "<script>\na\n\nc\n</script>\n").blocks,
    ).toEqual([
      {
        type: "changed",
        before: block("html", "<script>\na\n\nb\n</script>\n", 1, 5, "<script>\na\n\nb\n</script>"),
        after: block("html", "<script>\na\n\nc\n</script>\n", 1, 5, "<script>\na\n\nc\n</script>"),
        unit: "word",
        parts: [
          { op: "equal", text: "<script>\na\n\n" },
          { op: "removed", text: "b" },
          { op: "added", text: "c" },
          { op: "equal", text: "\n</script>" },
        ],
      },
    ]);
  });

  it("keeps an HTML comment with a blank line inside as one block", () => {
    expect(diffNotes("<!--\na\n\nb\n-->\n", "<!--\na\n\nc\n-->\n").blocks).toEqual([
      {
        type: "changed",
        before: block("html", "<!--\na\n\nb\n-->\n", 1, 5, "<!--\na\n\nb\n-->"),
        after: block("html", "<!--\na\n\nc\n-->\n", 1, 5, "<!--\na\n\nc\n-->"),
        unit: "word",
        parts: [
          { op: "equal", text: "<!--\na\n\n" },
          { op: "removed", text: "b" },
          { op: "added", text: "c" },
          { op: "equal", text: "\n-->" },
        ],
      },
    ]);
  });

  it("finds the blocks after an HTML block that spans blank lines", () => {
    const before = "<!--\nx\n\ny\n-->\n\nTail old\n";
    const after = "<!--\nx\n\ny\n-->\n\nTail new\n";
    expect(diffNotes(before, after).blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "\nTail old\n", 6, 7, "Tail old"),
        after: block("paragraph", "\nTail new\n", 6, 7, "Tail new"),
        unit: "word",
        parts: [
          { op: "equal", text: "Tail " },
          { op: "removed", text: "old" },
          { op: "added", text: "new" },
        ],
      },
    ]);
  });

  it("reads a note that starts with a byte-order mark and has front matter", () => {
    // Front matter is lines 1 to 3, the body is line 4.
    const before = "﻿---\nx: a\n---\nBody old\n";
    const after = "﻿---\nx: a\n---\nBody new\n";
    expect(diffNotes(before, after)).toEqual({
      changed: true,
      properties: [],
      blocks: [
        {
          type: "changed",
          before: block("paragraph", "Body old\n", 4, 4, "Body old"),
          after: block("paragraph", "Body new\n", 4, 4, "Body new"),
          unit: "word",
          parts: [
            { op: "equal", text: "Body " },
            { op: "removed", text: "old" },
            { op: "added", text: "new" },
          ],
        },
      ],
    });
  });

  it("keeps the byte-order mark in the text of a block on line 1, not in its key", () => {
    expect(diffNotes("﻿Hello\n", "﻿Hello there\n").blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "﻿Hello\n", 1, 1, "Hello"),
        after: block("paragraph", "﻿Hello there\n", 1, 1, "Hello there"),
        unit: "word",
        parts: [
          { op: "equal", text: "Hello" },
          { op: "added", text: " there" },
        ],
      },
    ]);
  });

  it("counts a byte-order mark alone as a change of the block it sits in", () => {
    expect(diffNotes("Hello\n", "﻿Hello\n").blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "Hello\n", 1, 1, "Hello"),
        after: block("paragraph", "﻿Hello\n", 1, 1, "Hello"),
        unit: "word",
        parts: [
          { op: "added", text: "﻿" },
          { op: "equal", text: "Hello\n" },
        ],
      },
    ]);
  });

  it("sees trailing spaces in indented code", () => {
    expect(diffNotes("    x  ", "    x").blocks).toEqual([
      {
        type: "changed",
        before: block("code", "    x  ", 1),
        after: block("code", "    x", 1),
        unit: "line",
        parts: [
          { op: "removed", text: "    x  " },
          { op: "added", text: "    x" },
        ],
      },
    ]);
  });

  it("keeps the blank lines at the end of an unclosed fence in text and range", () => {
    // Four lines: ```, code, and two blank ones.
    expect(diffNotes("```\ncode\n\n\n", "```\ncode2\n\n\n").blocks).toEqual([
      {
        type: "changed",
        before: block("code", "```\ncode\n\n\n", 1, 4, "```\ncode\n\n"),
        after: block("code", "```\ncode2\n\n\n", 1, 4, "```\ncode2\n\n"),
        unit: "line",
        parts: [
          { op: "equal", text: "```\n" },
          { op: "removed", text: "code\n" },
          { op: "added", text: "code2\n" },
          { op: "equal", text: "\n" },
        ],
      },
    ]);
  });

  it("gives every block's text as the exact source lines of its range", () => {
    const notes = [
      [
        "---\ntitle: T\ntags: [a]\n---",
        "# Heading",
        "A paragraph with trailing spaces.  \nSecond line.   ",
        "- one\n  - nested two\n    - deeper three\n  continued\n- four\n\n  after blank",
        "1. first\n2. second\n   - inner\n3. third",
        "- [ ] task\n- [x] done",
        "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
        "```ts\nconst x = 1;\n\nconst y = 2;\n```",
        "    indented code  \n\n    more",
        // A blank line inside $$ makes it words, as the editor draws it (decided 11 October 2026).
        "$$\nx^2\n+ y\n$$",
        "> [!note] Title\n> callout body",
        "> a plain quote\n> second",
        "<div>\nhtml\n</div>",
        "<!--\ncomment\n\nspans blanks\n-->",
        "***",
        "[ref]: https://example.com",
        "世界模型综述 and English mixed",
        "```\nunclosed fence\n\n\n",
      ].join("\n\n"),
      "﻿# With a mark\r\n\r\nBody  \r\n\r\n- a\r\n  - b\r\n",
      "﻿---\r\ntitle: x\r\n---\r\nBody\r\n\r\n```\r\ncode\r\n\r\n```\r\n",
      "- - same line\n- b",
      "Line one\n\n\n\nLine two after many blank lines",
      "Cafe\u0301 au lait\r\n\r\n- e\u0301tude\r\n  - nested\u0301\r\n\r\nn\u0303 end",
      "Last line has no newline\n\n- item\n  - nested item without newline",
      "> - quoted list\n>   - deeper\n>\n> ```\n> code  \n> ```\n\n1. a\n   > q\n   - b\n   ```x\n   y\n   ```\n- - -  x\n  more",
      "- ```\r\n  x  \r\n  ```\r\n- a\r\n\t- b  \r\n",
    ];
    const seen = new Set<string>();
    for (const note of notes) {
      const lines = note.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? [];
      const exact = (b: DiffBlock) => lines.slice(b.lines.from - 1, b.lines.to).join("");
      const changes = [...diffNotes(note, "").blocks, ...diffNotes("", note).blocks];
      expect(changes.length).toBeGreaterThan(0);
      for (const c of changes) {
        const b = c.type === "removed" ? c.before : c.type === "added" ? c.after : undefined;
        expect(b).toBeDefined();
        expect((b as DiffBlock).text).toBe(exact(b as DiffBlock));
        seen.add((b as DiffBlock).kind);
      }
    }
    expect([...seen].sort()).toEqual(
      [
        "callout",
        "code",
        "heading",
        "html",
        "listItem",
        "math",
        "other",
        "paragraph",
        "quote",
        "rule",
        "tableRow",
        "tableRule",
      ].sort(),
    );
  });
});

/** The lines of a text, each with its own line ending. */
const pieces = (text: string) => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];

/** What a screen does: put a block's old text back into the new note, or in again if it was removed. */
function restore(newText: string, change: BlockChange): string {
  const now = pieces(newText);
  if (change.type === "added") throw new Error("not restorable here");
  // The text holds its own line endings, so it goes back as it is.
  const text = change.before.text;
  if (change.type === "removed") {
    const at = change.before.lines.from - 1;
    return [...now.slice(0, at), text, ...now.slice(at)].join("");
  }
  return [
    ...now.slice(0, change.after.lines.from - 1),
    text,
    ...now.slice(change.after.lines.to),
  ].join("");
}

describe("restoring one block gives back the old note", () => {
  // Each pair differs in exactly one block, so restoring that block must give back the old text.
  const pairs: Array<[string, string, string]> = [
    ["CRLF paragraph", "A old\r\nsecond\r\n\r\nB\r\n", "A new\r\nsecond\r\n\r\nB\r\n"],
    ["decomposed Unicode", "e\u0301 old\n\nx\n", "e\u0301 new\n\nx\n"],
    ["markers on one line", "- - child\n- next\n", "- child\n- next\n"],
    ["bullet to number", "- a\n- b\n", "1. a\n- b\n"],
    ["nesting lost", "- parent\n  - child\n", "- parent\n- child\n"],
    ["trailing space in a fence in a list", "- ```\n  x  \n", "- ```\n  x\n"],
    ["trailing space in a fence in a quote", "> ```\n> x  \n", "> ```\n> x\n"],
    ["trailing space in a list's pre", "- <pre>\n  x  \n  </pre>\n", "- <pre>\n  x\n  </pre>\n"],
    ["no trailing newline", "One\n\nTwo", "One\n\nTwo!"],
    ["list item, no trailing newline", "- a\n- b one", "- a\n- b two"],
    ["item removed", "- a\n- b\n- c\n", "- a\n- c\n"],
    ["item removed, CRLF", "- a\r\n- b\r\n- c\r\n", "- a\r\n- c\r\n"],
    ["table row removed", "| a |\n| --- |\n| 1 |\n| 2 |\n", "| a |\n| --- |\n| 2 |\n"],
    ["nested item removed", "- a\n  - b\n  - c\n- d\n", "- a\n  - c\n- d\n"],
    ["deep markers on one line, removed", "- - - x\n- y\n", "- y\n"],
  ];
  for (const [name, oldText, newText] of pairs) {
    it(`${name}`, () => {
      const { blocks, changed } = diffNotes(oldText, newText);
      expect(changed).toBe(true);
      expect(blocks.length).toBeGreaterThan(0);
      for (const c of blocks) {
        if (c.type === "added") continue;
        expect(restore(newText, c)).toBe(oldText);
      }
    });
  }
});

describe("exact text and structure edits", () => {
  it("keeps CRLF and decomposed Unicode in the text, and the NFC form in the key", () => {
    // One paragraph on lines 1 and 2 in both versions.
    expect(diffNotes("A old\r\nsecond\r\n", "A new\r\nsecond\r\n").blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "A old\r\nsecond\r\n", 1, 2, "A old\nsecond"),
        after: block("paragraph", "A new\r\nsecond\r\n", 1, 2, "A new\nsecond"),
        unit: "word",
        parts: [
          { op: "equal", text: "A " },
          { op: "removed", text: "old" },
          { op: "added", text: "new" },
          { op: "equal", text: "\nsecond" },
        ],
      },
    ]);
    const [change] = diffNotes("e\u0301 old", "e\u0301 new").blocks;
    expect(change).toMatchObject({
      before: { text: "e\u0301 old", key: "\u00e9 old" },
      after: { text: "e\u0301 new", key: "\u00e9 new" },
    });
  });

  it("gives list markers that share a line as one block", () => {
    // "- - child" is one line: one block for both markers, then "- next" on line 2.
    expect(diffNotes("- - child\n- next", "").blocks).toEqual([
      { type: "removed", before: block("listItem", "- - child\n", 1, 1, "child") },
      { type: "removed", before: block("listItem", "- next", 2, 2, "next") },
    ]);
  });

  it("shows a nested marker made plain as one change of that line, not a removal of it", () => {
    expect(diffNotes("- - child\n- next", "- child\n- next").blocks).toEqual([
      {
        type: "changed",
        before: block("listItem", "- - child\n", 1, 1, "child"),
        after: block("listItem", "- child\n", 1, 1, "child"),
        unit: "word",
        parts: [
          { op: "equal", text: "- " },
          { op: "removed", text: "- " },
          { op: "equal", text: "child\n" },
        ],
      },
    ]);
  });

  it("sees a bullet become a number, and a nested item moved out", () => {
    const [a] = diffNotes("- a", "1. a").blocks;
    expect(a).toMatchObject({
      type: "changed",
      before: { text: "- a", lines: { from: 1, to: 1 } },
      after: { text: "1. a", lines: { from: 1, to: 1 } },
    });
    const { blocks, changed } = diffNotes("- parent\n  - child", "- parent\n- child");
    expect(changed).toBe(true);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "changed",
      before: { text: "  - child", lines: { from: 2, to: 2 } },
      after: { text: "- child", lines: { from: 2, to: 2 } },
    });
  });

  it("sees trailing spaces inside a fence in a list or a quote, and in a list's pre", () => {
    const cases: Array<[string, string, string, string]> = [
      ["- ```\n  x  ", "- ```\n  x", "- ```\n  x  ", "- ```\n  x"],
      ["> ```\n> x  ", "> ```\n> x", "> ```\n> x  ", "> ```\n> x"],
      [
        "- <pre>\n  x  \n  </pre>",
        "- <pre>\n  x\n  </pre>",
        "- <pre>\n  x  \n  </pre>",
        "- <pre>\n  x\n  </pre>",
      ],
    ];
    for (const [before, after, textBefore, textAfter] of cases) {
      const d = diffNotes(before, after);
      expect(d.changed).toBe(true);
      expect(d.blocks).toHaveLength(1);
      expect(d.blocks[0]).toMatchObject({
        type: "changed",
        before: { text: textBefore },
        after: { text: textAfter },
      });
    }
  });
});

describe("property edge cases", () => {
  it("compares properties that refer to themselves, and sees only the body change", () => {
    const before = "---\nx: &x {self: *x}\n---\nBody old\n";
    const after = "---\nx: &x {self: *x}\n---\nBody new\n";
    const result = diffNotes(before, after);
    expect(result.properties).toEqual([]);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]?.type).toBe("changed");
  });

  it("tells .nan, .inf and null apart", () => {
    expect(diffNotes("---\nx: .nan\n---\n", "---\nx: null\n---\n").properties).toEqual([
      { field: "x", change: "changed", old: Number.NaN, new: null },
    ]);
    expect(diffNotes("---\nx: .inf\n---\n", "---\nx: null\n---\n").properties).toEqual([
      { field: "x", change: "changed", old: Number.POSITIVE_INFINITY, new: null },
    ]);
    expect(diffNotes("---\nx: .nan\n---\nA\n", "---\nx: .nan\n---\nB\n").properties).toEqual([]);
  });

  it("ignores the order of mapping keys, but not the order of list items", () => {
    expect(diffNotes("---\nm: {a: 1, b: 2}\n---\n", "---\nm: {b: 2, a: 1}\n---\n")).toEqual({
      changed: false,
      properties: [],
      blocks: [],
    });
    expect(
      diffNotes("---\nl: [{a: 1}, {b: 2}]\n---\n", "---\nl: [{b: 2}, {a: 1}]\n---\n").properties,
    ).toEqual([
      {
        field: "l",
        change: "changed",
        old: [{ a: 1 }, { b: 2 }],
        new: [{ b: 2 }, { a: 1 }],
      },
    ]);
    expect(
      diffNotes("---\nm: {a: {x: 1, y: 2}}\n---\n", "---\nm: {a: {y: 3, x: 1}}\n---\n").properties,
    ).toEqual([
      { field: "m", change: "changed", old: { a: { x: 1, y: 2 } }, new: { a: { y: 3, x: 1 } } },
    ]);
  });

  it("only closes front matter at a delimiter line", () => {
    // `title: foo---` is a value, and the delimiter is the next line.
    expect(diffNotes("---\ntitle: foo---\n---\nBody\n", "---\ntitle: bar---\n---\nBody\n")).toEqual(
      {
        changed: true,
        properties: [{ field: "title", change: "changed", old: "foo---", new: "bar---" }],
        blocks: [],
      },
    );
  });

  it("sees a field named like an inherited object property", () => {
    expect(diffNotes("---\na: 1\n---\n", "---\na: 1\ntoString: x\n---\n").properties).toEqual([
      { field: "toString", change: "added", values: ["x"] },
    ]);
    expect(diffNotes("---\nconstructor: x\n---\n", "---\na: 1\n---\n").properties).toEqual([
      { field: "constructor", change: "removed", values: ["x"] },
      { field: "a", change: "added", values: [1] },
    ]);
  });

  it("counts repeated list items", () => {
    // Old a a b, new a b c: one `a` went, `c` came.
    expect(diffNotes("---\nl: [a, a, b]\n---\n", "---\nl: [a, b, c]\n---\n").properties).toEqual([
      { field: "l", change: "removed", values: ["a"] },
      { field: "l", change: "added", values: ["c"] },
    ]);
    expect(diffNotes("---\nl: [a]\n---\n", "---\nl: [a, a]\n---\n").properties).toEqual([
      { field: "l", change: "added", values: ["a"] },
    ]);
    // Old a b a, new b a: the first `a` went.
    expect(diffNotes("---\nl: [a, b, a]\n---\n", "---\nl: [b, a]\n---\n").properties).toEqual([
      { field: "l", change: "removed", values: ["a"] },
    ]);
  });

  it("gives the whole lists when items changed and the rest was reordered", () => {
    expect(diffNotes("---\nl: [a, b]\n---\n", "---\nl: [b, a, c]\n---\n").properties).toEqual([
      { field: "l", change: "changed", old: ["a", "b"], new: ["b", "a", "c"] },
    ]);
  });
});

describe("notes too different to line up", () => {
  const paragraphs = (words: [string, string], n: number) =>
    Array.from({ length: n }, (_, i) => `${words[0]}${i} ${words[1]}${i}`);

  it("keeps matches it proved when 1,501 paragraphs are replaced", () => {
    // More than the 3,000 edits allowed, so the middle is not lined up. `Head.` and `Tail.` stay
    // where they are; the 1,501 + 1,501 paragraphs are removed and added, and none is a move.
    const before = ["Head.", ...paragraphs(["alpha", "beta"], 1501), "Tail."].join("\n\n");
    const after = ["Head.", ...paragraphs(["gamma", "delta"], 1501), "Tail."].join("\n\n");
    const { blocks } = diffNotes(before, after);
    expect(blocks).toHaveLength(3002);
    expect(blocks.filter((b) => b.type === "removed")).toHaveLength(1501);
    expect(blocks.filter((b) => b.type === "added")).toHaveLength(1501);
    // Paragraph k sits on line 3 + 2k, after `Head.` and a blank line, which goes with it: lines
    // 2 + 2k and 3 + 2k.
    expect(blocks[0]).toEqual({
      type: "removed",
      before: block("paragraph", "\nalpha0 beta0\n", 2, 3, "alpha0 beta0"),
    });
    expect(blocks[1500]).toEqual({
      type: "removed",
      before: block("paragraph", "\nalpha1500 beta1500\n", 3002, 3003, "alpha1500 beta1500"),
    });
    expect(blocks[1501]).toEqual({
      type: "added",
      after: block("paragraph", "\ngamma0 delta0\n", 2, 3, "gamma0 delta0"),
    });
    expect(blocks[3001]).toEqual({
      type: "added",
      after: block("paragraph", "\ngamma1500 delta1500\n", 3002, 3003, "gamma1500 delta1500"),
    });
  });

  // Timed on the reference Mac; the cloud runner (POMPOM_CLOUD=1) leaves timings to the Mac pass.
  it.skipIf(process.env.POMPOM_CLOUD === "1")(
    "diffs 4,000 replaced paragraphs in under 300 ms",
    () => {
      const before = paragraphs(["alpha", "beta"], 4000).join("\n\n");
      const after = paragraphs(["gamma", "delta"], 4000).join("\n\n");
      let best = Number.POSITIVE_INFINITY;
      let result = diffNotes(before, after);
      // Timed by the CPU this process used, not the clock: other suites running at the same time
      // make the clock's time a measure of waiting, not of the diff.
      for (let run = 0; run < 3; run++) {
        const start = process.cpuUsage();
        result = diffNotes(before, after);
        const used = process.cpuUsage(start);
        best = Math.min(best, (used.user + used.system) / 1000);
      }
      console.log(`diff of 4,000 replaced paragraphs: ${best.toFixed(1)} ms`);
      expect(result.blocks.filter((b) => b.type === "removed")).toHaveLength(4000);
      expect(result.blocks.filter((b) => b.type === "added")).toHaveLength(4000);
      expect(best).toBeLessThan(300);
    },
  );

  it("invents no moves when only half of 1,600 pairs of paragraphs are replaced", () => {
    // `Stable{i}` stays where it is; only `alpha{i}` becomes `beta{i}`. The 3,200 edits are more
    // than allowed, so the middle is not lined up, but equal paragraphs in the same order are not moves.
    const make = (first: string) =>
      Array.from({ length: 1600 }, (_, i) => `${first}${i}\n\nStable${i}`).join("\n\n");
    const { blocks } = diffNotes(make("alpha"), make("beta"));
    expect(blocks.filter((b) => b.type === "moved")).toHaveLength(0);
    expect(blocks.filter((b) => b.type === "removed")).toHaveLength(1600);
    expect(blocks.filter((b) => b.type === "added")).toHaveLength(1600);
    expect(blocks).toHaveLength(3200);
    // alpha{i} is paragraph 2i + 1 and so on line 4i + 1 (a paragraph and a blank line each).
    expect(blocks[0]).toEqual({
      type: "removed",
      before: block("paragraph", "alpha0\n", 1, 1, "alpha0"),
    });
    expect(blocks[1]).toEqual({
      type: "added",
      after: block("paragraph", "beta0\n", 1, 1, "beta0"),
    });
  });

  it("still pairs paragraphs edited in place when a long stretch is replaced", () => {
    // Every paragraph changes one word, so each is one edit in place, not removed and added.
    const before = Array.from({ length: 2000 }, (_, i) => `one two three four${i}`).join("\n\n");
    const after = Array.from({ length: 2000 }, (_, i) => `one two three five${i}`).join("\n\n");
    const { blocks } = diffNotes(before, after);
    expect(blocks).toHaveLength(2000);
    expect(blocks.every((b) => b.type === "changed")).toBe(true);
  });
});

describe("long property lists", () => {
  it("adds one value to an 8,000 item list in under 50 ms", () => {
    // Timed on the parsed maps: parsing 8,000 values with the yaml package alone takes about 50 ms.
    const list = (n: number) => Array.from({ length: n }, (_, i) => i);
    let best = Number.POSITIVE_INFINITY;
    let result = diffMaps({ tags: list(8000) }, { tags: list(8001) });
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      result = diffMaps({ tags: list(8000) }, { tags: list(8001) });
      best = Math.min(best, performance.now() - start);
    }
    console.log(`classifying an 8,000 item list: ${best.toFixed(1)} ms`);
    expect(result).toEqual([{ field: "tags", change: "added", values: [8000] }]);
    expect(best).toBeLessThan(50);
  });

  it("gives the whole lists when the work budget runs out", () => {
    // Each item is an object with a deep, shared shape, so hashing them all costs more than allowed.
    const deep = (n: number): unknown => ({ a: { b: { c: { d: n } } }, pad: Array(16).fill(n) });
    const old = Array.from({ length: 120_000 }, (_, i) => deep(i));
    const result = diffMaps({ x: old }, { x: [...old, deep(-1)] });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ field: "x", change: "changed" });
  });

  it("tells objects in a list apart, with keys in any order", () => {
    const d = diffNotes(
      "---\nx: [{a: 1, b: 2}, {c: 3}]\n---\n",
      "---\nx: [{b: 2, a: 1}, {c: 3}, {c: 4}]\n---\n",
    );
    expect(d.properties).toEqual([{ field: "x", change: "added", values: [{ c: 4 }] }]);
  });
});

describe("speed", () => {
  it("diffs two versions of a 50,000 word note in under 100 ms", () => {
    const vocabulary = ["alpha", "beta", "gamma", "delta", "kappa", "omega", "sigma", "theta"];
    const paragraph = (n: number) =>
      Array.from({ length: 50 }, (_, w) => `${vocabulary[(n * 7 + w * 3) % 8]}${n % 97}x${w}`).join(
        " ",
      );
    const paragraphs = Array.from({ length: 1000 }, (_, n) => paragraph(n));
    const edited = paragraphs.map((p, n) => (n % 50 === 0 ? p.replace("alpha", "ALPHA") : p));
    const [moved] = edited.splice(10, 1);
    edited.splice(900, 0, moved as string);
    edited.splice(500, 1);
    const before = paragraphs.join("\n\n");
    const after = edited.join("\n\n");

    let best = Number.POSITIVE_INFINITY;
    let result = diffNotes(before, after);
    // Timed by the CPU this process used, not the clock: other suites running at the same time
    // make the clock's time a measure of waiting, not of the diff.
    for (let run = 0; run < 3; run++) {
      const start = process.cpuUsage();
      result = diffNotes(before, after);
      const used = process.cpuUsage(start);
      best = Math.min(best, (used.user + used.system) / 1000);
    }
    console.log(`diff of 50,000 words: ${best.toFixed(1)} ms`);
    expect(result.blocks.filter((b) => b.type === "moved")).toHaveLength(1);
    expect(result.blocks.filter((b) => b.type === "removed")).toHaveLength(1);
    expect(best).toBeLessThan(100);
  });
});

describe("one range per block, and every byte owned", () => {
  it("never lets a list item reach into the next one", () => {
    // Line 2 opens a fence that the parser runs on to the end of the note. Item 1 is lines 1 and 2,
    // item 2 is line 3: the ranges do not meet in line 3.
    const note = "- a\n  ```\n- a";
    expect(diffNotes(note, "").blocks).toEqual([
      { type: "removed", before: block("listItem", "- a\n  ```\n", 1, 2, "a\n  ```") },
      { type: "removed", before: block("listItem", "- a", 3, 3, "a") },
    ]);
    expect(diffNotes(note, "- a\n  ```\n- b").blocks).toEqual([
      { type: "removed", before: block("listItem", "- a", 3, 3, "a") },
      { type: "added", after: block("listItem", "- b", 3, 3, "b") },
    ]);
  });

  it("sees a change of line endings alone, in paragraphs and their blank lines", () => {
    // Line 1 is `A` and its ending. Line 2 is blank and line 3 is `B`; both belong to B.
    expect(diffNotes("A\r\n\r\nB\r\n", "A\n\nB\n")).toEqual({
      changed: true,
      properties: [],
      blocks: [
        {
          type: "changed",
          before: block("paragraph", "A\r\n", 1, 1, "A"),
          after: block("paragraph", "A\n", 1, 1, "A"),
          unit: "word",
          parts: [
            { op: "equal", text: "A" },
            { op: "removed", text: "\r\n" },
            { op: "added", text: "\n" },
          ],
        },
        {
          type: "changed",
          before: block("paragraph", "\r\nB\r\n", 2, 3, "B"),
          after: block("paragraph", "\nB\n", 2, 3, "B"),
          unit: "word",
          parts: [
            { op: "removed", text: "\r\n" },
            { op: "added", text: "\n" },
            { op: "equal", text: "B" },
            { op: "removed", text: "\r\n" },
            { op: "added", text: "\n" },
          ],
        },
      ],
    });
  });

  it("sees the final line ending of a fence removed", () => {
    expect(diffNotes("```\na\n", "```\na")).toEqual({
      changed: true,
      properties: [],
      blocks: [
        {
          type: "changed",
          before: block("code", "```\na\n", 1, 2, "```\na"),
          after: block("code", "```\na", 1, 2, "```\na"),
          unit: "line",
          parts: [
            { op: "equal", text: "```\n" },
            { op: "removed", text: "a\n" },
            { op: "added", text: "a" },
          ],
        },
      ],
    });
  });

  it("sees a blank line inside a list change, and gives it to the item after it", () => {
    // Line 2 is blank, in both versions, but one space apart. It sits between `- p` and `  - c`, so
    // it belongs to the nested item, which starts on line 2 and ends on line 3.
    expect(diffNotes("- p\n \n  - c", "- p\n  \n  - c")).toEqual({
      changed: true,
      properties: [],
      blocks: [
        {
          type: "changed",
          before: block("listItem", " \n  - c", 2, 3, "c"),
          after: block("listItem", "  \n  - c", 2, 3, "c"),
          unit: "word",
          parts: [
            { op: "removed", text: " \n  " },
            { op: "added", text: "  \n  " },
            { op: "equal", text: "- c" },
          ],
        },
      ],
    });
  });

  it("gives a note of blank lines as one blank block, and compares it", () => {
    expect(noteBlocks(" \n\n")).toEqual([block("blank", " \n\n", 1, 2, "")]);
    expect(diffNotes(" \n\n", "  \n\n").blocks).toEqual([
      {
        type: "changed",
        before: block("blank", " \n\n", 1, 2, ""),
        after: block("blank", "  \n\n", 1, 2, ""),
        unit: "word",
        parts: [
          { op: "removed", text: " \n\n" },
          { op: "added", text: "  \n\n" },
        ],
      },
    ]);
  });

  it("does not take a paragraph that starts like the old internal marker for an anchor", () => {
    expect(diffNotes("\u0000anchor old", "\u0000anchor new").blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "\u0000anchor old", 1, 1, "\u0000anchor old"),
        after: block("paragraph", "\u0000anchor new", 1, 1, "\u0000anchor new"),
        unit: "word",
        parts: [
          { op: "equal", text: "\u0000anchor " },
          { op: "removed", text: "old" },
          { op: "added", text: "new" },
        ],
      },
    ]);
    // With a chunk that stays beside it, which is where the anchors are used.
    expect(diffNotes("same\n\n\u0000anchor0 a", "same\n\n\u0000anchor0 b").blocks).toEqual([
      {
        type: "changed",
        before: block("paragraph", "\n\u0000anchor0 a", 2, 3, "\u0000anchor0 a"),
        after: block("paragraph", "\n\u0000anchor0 b", 2, 3, "\u0000anchor0 b"),
        unit: "word",
        parts: [
          { op: "equal", text: "\u0000anchor0 " },
          { op: "removed", text: "a" },
          { op: "added", text: "b" },
        ],
      },
    ]);
  });
});

/** Small deterministic random numbers, so a failing note can be found again. */
function random(seed: number) {
  let state = seed >>> 0;
  return (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
}

const PIECES = [
  "A plain paragraph with words",
  "Two lines\nin one paragraph",
  "# Heading",
  "## Sub heading  ",
  "- item\n- item two",
  "- a\n  - nested\n    - deep\n  - b",
  "1. one\n2. two\n   - inner",
  "- a\n\n  paragraph in the item\n- b",
  "- [ ] task\n- [x] done",
  "- - markers on one line\n- next",
  "- a\n  ```\n- b",
  "- p\n \n  - c",
  "- list\n  1. numbered\n\n  tail",
  "```js\ncode\n\nmore code\n```",
  "```\nunclosed fence",
  "~~~\ntilde\n~~~",
  "    indented code  ",
  "> a quote\n> second line",
  "> [!note] Title\n> body",
  "> - quoted list\n>   - deeper",
  "<div>\nhtml\n</div>",
  "<!--\ncomment\n\nafter a blank\n-->",
  "<script>\nx\n\ny\n</script>",
  "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
  "---",
  "***",
  "$$\nx^2\n\n+ y\n$$",
  "[ref]: https://example.com",
  "世界模型综述 and English",
  "Cafe\u0301 with a decomposed accent",
  "   ",
  " \t ",
];
const SEPARATORS = ["\n", "\n\n", "\n\n", "\n\n\n", "\n \n", "\n  \n\n", "\n\t\n"];

interface Draft {
  pieces: string[];
  separators: string[];
  eol: string;
  finalBreak: string;
}

const draftOf = (seed: number): Draft => {
  const next = random(seed);
  const count = 1 + next(7);
  const pieces = Array.from({ length: count }, () => PIECES[next(PIECES.length)] as string);
  // A first line of `---` would open front matter.
  if ((pieces[0] as string).startsWith("---")) pieces[0] = "Intro";
  return {
    pieces,
    separators: Array.from({ length: count }, () => SEPARATORS[next(SEPARATORS.length)] as string),
    eol: ["\n", "\r\n", "\n", "\r"][next(4)] as string,
    finalBreak: ["", "\n", "\n\n"][next(3)] as string,
  };
};

const textOf = (d: Draft) => {
  let out = "";
  d.pieces.forEach((piece, i) => {
    out += piece;
    if (i + 1 < d.pieces.length) out += d.separators[i];
  });
  return (out + d.finalBreak).replace(/\n/g, d.eol);
};

describe("a property of every note", () => {
  const lineEnding = /\r\n|\r|\n/g;
  const realLines = (text: string) => {
    const n = (text.match(lineEnding) ?? []).length;
    const lastBreak = /(\r\n|\r|\n)$/.test(text);
    return text === "" ? 0 : lastBreak ? n : n + 1;
  };

  it("tiles its body: no overlap, no gap, and the texts of the blocks give the body back", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const draft = draftOf(seed);
      for (const front of ["", "---\ntitle: T\n---\n"]) {
        const head = front.replace(/\n/g, draft.eol);
        const text = head + textOf(draft);
        const blocks = noteBlocks(text);
        const frontLines = front === "" ? 0 : 3;
        const label = `seed ${seed}, front matter ${front !== ""}: ${JSON.stringify(text)}`;
        const body = text.slice(head.length);
        if (body === "") {
          expect(blocks, label).toEqual([]);
          continue;
        }
        expect(blocks.length, label).toBeGreaterThan(0);
        expect(blocks[0]?.lines.from, label).toBe(frontLines + 1);
        expect(blocks[blocks.length - 1]?.lines.to, label).toBe(realLines(text));
        blocks.forEach((b, i) => {
          expect(b.lines.to, label).toBeGreaterThanOrEqual(b.lines.from);
          const prev = blocks[i - 1];
          if (prev) expect(b.lines.from, label).toBe(prev.lines.to + 1);
        });
        expect(blocks.map((b) => b.text).join(""), label).toBe(body);
      }
    }
  });

  it("is reported as changed exactly when the bytes differ, with blocks that do not overlap", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const draft = draftOf(seed);
      const next = random(seed * 7919);
      const variants: Draft[] = [
        { ...draft, eol: draft.eol === "\n" ? "\r\n" : "\n" },
        { ...draft, finalBreak: draft.finalBreak === "" ? "\n" : "" },
        { ...draft, finalBreak: `${draft.finalBreak}\n` },
        { ...draft, pieces: [...draft.pieces].reverse() },
        { ...draft, pieces: draft.pieces.slice(1) },
        { ...draft, pieces: draft.pieces.map((p, i) => (i === 0 ? `${p} more` : p)) },
        {
          ...draft,
          separators: draft.separators.map((x, i) => (i === next(3) ? "\n\n" : x)),
        },
        draft,
      ];
      const before = textOf(draft);
      for (const variant of variants) {
        const after = textOf(variant);
        const label = `seed ${seed}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`;
        const diff = diffNotes(before, after);
        expect(diff.changed, label).toBe(before !== after);
        for (const side of ["before", "after"] as const) {
          const text = side === "before" ? before : after;
          const ranges: Array<[number, number]> = [];
          for (const c of diff.blocks) {
            const b = side in c ? (c as unknown as Record<string, DiffBlock>)[side] : undefined;
            if (!b) continue;
            ranges.push([b.lines.from, b.lines.to]);
            // The text is the source of the lines the range names.
            expect(
              pieces(text)
                .slice(b.lines.from - 1, b.lines.to)
                .join(""),
              label,
            ).toBe(b.text);
          }
          ranges.sort((x, y) => x[0] - y[0]);
          ranges.forEach(([from], i) => {
            const prev = ranges[i - 1];
            if (prev) expect(from, label).toBeGreaterThan(prev[1]);
          });
        }
      }
    }
    // 400 random cases: longer than the default limit when the whole suite shares the machine.
  }, 20000);
});

describe("work that must not run away", () => {
  it("does not throw when 130,000 pairs of paragraphs half change", () => {
    const make = (first: string) =>
      Array.from({ length: 130_000 }, (_, i) => `${first}${i}\n\nStable${i}`).join("\n\n");
    const { blocks } = diffNotes(make("alpha"), make("beta"));
    expect(blocks).toHaveLength(260_000);
    expect(blocks.filter((b) => b.type === "removed")).toHaveLength(130_000);
    expect(blocks.filter((b) => b.type === "added")).toHaveLength(130_000);
  }, 60_000);

  it("diffs 300 objects with 3,000 equal values each in under 100 ms, giving the whole lists", () => {
    // The objects differ only in the last value, so they share a hash and each one has to be
    // compared with all the others: 300 x 300 x 3,000 values, far past the budget.
    const items = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ a: [...Array(3000).fill(0), i] }));
    let best = Number.POSITIVE_INFINITY;
    let result = diffMaps({ x: items(300) }, { x: items(301) });
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      result = diffMaps({ x: items(300) }, { x: items(301) });
      best = Math.min(best, performance.now() - start);
    }
    console.log(`300 objects of 3,000 values: ${best.toFixed(1)} ms`);
    expect(result).toEqual([{ field: "x", change: "changed", old: items(300), new: items(301) }]);
    // 140 ms on the Windows PC in a whole run (20 December 2026).
    expect(best).toBeLessThan(process.platform === "win32" ? 250 : 100);
  });

  it("lines up 1,602 paragraphs edited in place by their order, and invents no move", () => {
    // Too many edits for the exact method, so the middle is lined up by order. `a b c` and
    // `a b c d` are alike (0.857 and 0.75 with the new ones); the best pairs that keep their order
    // are old 1 with new 1 (0.75) and old 2 with new 2 (0.75), 1.5 together, against old 2 with new
    // 1 (0.889) alone. Then each `four{i}` goes with `five{i}` (0.75).
    const before = [
      "a b c",
      "a b c d",
      ...Array.from({ length: 1600 }, (_, i) => `one two three four${i}`),
    ];
    const after = [
      "a b c d x",
      "a b c y",
      ...Array.from({ length: 1600 }, (_, i) => `one two three five${i}`),
    ];
    const { blocks } = diffNotes(before.join("\n\n"), after.join("\n\n"));
    expect(blocks).toHaveLength(1602);
    expect(blocks.every((b) => b.type === "changed")).toBe(true);
    expect(blocks[0]).toMatchObject({
      before: block("paragraph", "a b c\n", 1, 1, "a b c"),
      after: block("paragraph", "a b c d x\n", 1, 1, "a b c d x"),
    });
    expect(blocks[1]).toMatchObject({
      before: block("paragraph", "\na b c d\n", 2, 3, "a b c d"),
      after: block("paragraph", "\na b c y\n", 2, 3, "a b c y"),
    });
    expect(blocks[2]).toMatchObject({
      before: block("paragraph", "\none two three four0\n", 4, 5, "one two three four0"),
      after: block("paragraph", "\none two three five0\n", 4, 5, "one two three five0"),
    });
  });
});

describe("properties that are costly to compare", () => {
  it("compares loops of YAML anchors of different lengths without running out of stack", () => {
    const note = (n: number) => `---\nx: &a ${"{next: ".repeat(n)}*a${"}".repeat(n)}\n---\nbody`;
    // Both unfold to the same endless chain, so nothing changed; the point is that it returns.
    expect(() => diffNotes(note(50), note(51))).not.toThrow();
    expect(diffNotes(note(50), note(51)).properties).toEqual([]);
  });

  it("gives up on very wide mappings within its budget and reports the whole field", () => {
    const wide = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, 0]));
    const items = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ a: { b: { c: { d: i } } }, ...wide }));
    // The quickest of three, so a busy machine's pause is not taken for a slow comparison.
    let quickest = Number.POSITIVE_INFINITY;
    for (let n = 0; n < 3 && quickest >= 2000; n++) {
      const [before, after] = [{ items: items(200) }, { items: items(201) }];
      const start = performance.now();
      const changes = diffMaps(before, after);
      quickest = Math.min(quickest, performance.now() - start);
      expect(changes.map((c) => c.field)).toEqual(["items"]);
    }
    expect(quickest).toBeLessThan(2000); // bounded; about 25 ms when idle
  });
});
