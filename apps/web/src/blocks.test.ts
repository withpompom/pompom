import { describe, expect, it } from "vitest";
import {
  type Block,
  copyOfUnit,
  deleteUnit,
  edgeRun,
  type Moved,
  moveBlocks,
  placesOf,
  readBlocks,
  readsTheSame,
  readsTheSameAround,
  runOf,
  runOfUnit,
  stepRun,
  unitAt,
} from "./blocks.ts";

/** The places of the blocks in a text whose blocks are separated by blank lines, after a heading. */
function places(text: string, blocks: string[]): Array<{ from: number; to: number }> {
  let at = 0;
  return blocks.map((b) => {
    const s = text.indexOf(b, at);
    at = s + b.length;
    return { from: s, to: at };
  });
}
const moveBlock = (
  text: string,
  r: Array<{ from: number; to: number }>,
  from: number,
  to: number,
) => moveBlocks(text, r as Block[], from, from, to)?.text ?? null;

/** Press the key on the place where `marker` is in the text: what the note becomes, or null. */
function step(text: string, marker: string, by: -1 | 1, selectTo?: string): string | null {
  const blocks = readBlocks(text);
  const from = text.indexOf(marker);
  const to = selectTo ? text.indexOf(selectTo) + selectTo.length : from;
  const run = runOf(text, blocks, from, to);
  if (!run) return null;
  return stepRun(text, blocks, run, by)?.text ?? null;
}

describe("moving top-level blocks", () => {
  const text = "---\nid: x\n---\n\n# Title\nFirst para.\n\n- one\n- two\n\nLast para.\n";
  const blocks = ["# Title", "First para.", "- one\n- two", "Last para."];
  const r = places(text, blocks);

  it("moves a block up, keeping properties, the end, and blank lines between new neighbours", () => {
    expect(moveBlock(text, r, 3, 1)).toBe(
      "---\nid: x\n---\n\n# Title\n\nLast para.\n\nFirst para.\n\n- one\n- two\n",
    );
  });
  it("moves a block to the end", () => {
    expect(moveBlock(text, r, 1, 4)).toBe(
      "---\nid: x\n---\n\n# Title\n\n- one\n- two\n\nLast para.\n\nFirst para.\n",
    );
  });
  it("keeps the space of blocks that stay side by side", () => {
    expect(moveBlock(text, r, 2, 0)).toBe(
      "---\nid: x\n---\n\n- one\n- two\n\n# Title\nFirst para.\n\nLast para.\n",
    );
  });
  it("changes nothing for a move to where the block already is", () => {
    expect(moveBlock(text, r, 1, 1)).toBeNull();
    expect(moveBlock(text, r, 1, 2)).toBeNull();
  });
  it("refuses when something that is not a block sits between blocks", () => {
    const t = "One.\n\n<div>raw</div>\n\nTwo.\n";
    expect(moveBlock(t, places(t, ["One.", "Two."]), 1, 0)).toBeNull();
  });
  it("keeps Windows line endings", () => {
    const t = "One.\r\n\r\nTwo.\r\n";
    expect(moveBlock(t, places(t, ["One.", "Two."]), 1, 0)).toBe("Two.\r\n\r\nOne.\r\n");
  });
});

describe("reading units", () => {
  const text =
    "---\nid: x\n---\n\nIntro.\n\n- a\n  lazy\n\t- b\n\t- c\n- d\n\n| x |\n|---|\n| y |\n\n^tab\n\n# H\n\nText.\n";
  const blocks = readBlocks(text);
  it("reads blocks after the properties, a lone block id joining the block before it", () => {
    expect(blocks.map((b) => text.slice(b.from, b.to))).toEqual([
      "Intro.",
      "- a\n  lazy\n\t- b\n\t- c\n- d",
      "| x |\n|---|\n| y |\n\n^tab",
      "# H",
      "Text.",
    ]);
  });
  it("reads the same blocks after a byte order mark, so nothing moved to the top goes before the properties", () => {
    const marked = `\uFEFF${text}`;
    expect(readBlocks(marked).map((b) => marked.slice(b.from, b.to))).toEqual(
      blocks.map((b) => text.slice(b.from, b.to)),
    );
  });
  it("finds the innermost item, a heading's section, and plain blocks", () => {
    const u = (s: string) => {
      const x = unitAt(text, blocks, text.indexOf(s));
      return x ? `${x.kind}:${x.label}:${text.slice(x.from, x.to)}` : "none";
    };
    expect(u("lazy")).toBe("item:List item:- a\n  lazy\n\t- b\n\t- c");
    expect(u("- c")).toBe("item:List item:\t- c");
    expect(u("# H")).toBe("section:Section:# H\n\nText.");
    expect(u("| y")).toBe("block:Table:| x |\n|---|\n| y |\n\n^tab");
    expect(u("id: x")).toBe("none");
  });
});

describe("moving list items", () => {
  it("moves an item with its sub-items past its sibling, and straight back", () => {
    const t = "- a\n\t- a1\n- b\n- c\n";
    const up = step(t, "- b", -1);
    expect(up).toBe("- b\n- a\n\t- a1\n- c\n");
    expect(step(up as string, "- b", 1)).toBe(t);
  });
  it("moves a task with its sub-tasks", () => {
    const t = "- [ ] one\n- [ ] two\n  - [ ] two-a\n";
    expect(step(t, "- [ ] two", -1)).toBe("- [ ] two\n  - [ ] two-a\n- [ ] one\n");
  });
  it("moves a nested item among its siblings, and not past the edge of its list", () => {
    const t = "- p\n\t- x\n\t- y\n- q\n";
    expect(step(t, "\t- y", -1)).toBe("- p\n\t- y\n\t- x\n- q\n");
    expect(step(t, "\t- x", -1)).toBeNull();
    expect(step(t, "\t- y", 1)).toBeNull();
  });
  it("keeps each gap where it is: loose stays loose, tight stays tight", () => {
    const t = "- a\n- b\n\n- c\n";
    expect(step(t, "- c", -1)).toBe("- a\n- c\n\n- b\n");
  });
  it("keeps the numbers in place in a numbered list of one shape, from wherever it starts", () => {
    expect(step("1. a\n2. b\n3. c\n", "3. c", -1)).toBe("1. a\n2. c\n3. b\n");
    expect(step("4) a\n5) b\n", "5) b", -1)).toBe("4) b\n5) a\n");
  });
  it("keeps each item's own number when the shapes differ", () => {
    const t = Array.from({ length: 10 }, (_, i) => `${i + 1}. n${i + 1}`).join("\n");
    expect(step(t, "10. n10", -1)).toBe(t.replace("9. n9\n10. n10", "10. n10\n9. n9"));
    expect(step("1. a\n2.  b\n", "2.  b", -1)).toBe("2.  b\n1. a\n");
  });
  it("a top-level item at the edge of its list leaves it, past the block before", () => {
    const t = "Before.\n\n- a\n- b\n\nAfter.\n";
    expect(step(t, "- a", -1)).toBe("- a\n\nBefore.\n\n- b\n\nAfter.\n");
    expect(step(t, "- b", 1)).toBe("Before.\n\n- a\n\nAfter.\n\n- b\n");
    // At the top of the note there is nowhere to go.
    expect(step("- a\n- b\n", "- a", -1)).toBeNull();
  });
  it("a selection across all of a list's items moves the list", () => {
    const t = "Before.\n\n- a\n- b\n\nAfter.\n";
    expect(step(t, "- a", -1, "- b")).toBe("- a\n- b\n\nBefore.\n\nAfter.\n");
  });
  it("a selection across two items moves both, and one from an item into its sub-item moves the item", () => {
    const t = "- a\n- b\n- c\n\t- c1\n";
    expect(step(t, "- b", -1, "- c")).toBe("- b\n- c\n\t- c1\n- a\n");
    expect(step(t, "- c", -1, "c1")).toBe("- a\n- c\n\t- c1\n- b\n");
  });
});

describe("moving sections", () => {
  const t = "Opening.\n\n# A\n\n## B\nb\n\n## C\nc\n\n# D\n\nd\n\n## E\ne\n";
  it("swaps a section with the part before or after it, sub-sections and all", () => {
    expect(step(t, "## C", -1)).toBe(
      "Opening.\n\n# A\n\n## C\nc\n\n## B\nb\n\n# D\n\nd\n\n## E\ne\n",
    );
    expect(step(t, "## C", 1)).toBe(
      "Opening.\n\n# A\n\n## B\nb\n\n# D\n\nd\n\n## C\nc\n\n## E\ne\n",
    );
    expect(step(t, "# D", -1)).toBe(
      "Opening.\n\n# D\n\nd\n\n## E\ne\n\n# A\n\n## B\nb\n\n## C\nc\n",
    );
  });
  it("never moves above the opening text, or past the end", () => {
    expect(step(t, "# A", -1)).toBeNull();
    expect(step(t, "# D", 1)).toBeNull();
  });
  it("the places to drop are the starts of the parts and the end", () => {
    const blocks = readBlocks(t);
    const run = runOf(t, blocks, t.indexOf("## C"), t.indexOf("## C"));
    if (!run) throw new Error("no run");
    expect(
      placesOf(blocks, run).map((i) => (blocks[i] ? t.slice(blocks[i].from, blocks[i].to) : "end")),
    ).toEqual(["# A", "## B", "## C", "# D", "## E", "end"]);
  });
  it("a selection from a heading into its text moves blocks, not the section", () => {
    expect(step(t, "## B", -1, "b\n")).toBe(
      "Opening.\n\n## B\nb\n\n# A\n\n## C\nc\n\n# D\n\nd\n\n## E\ne\n",
    );
  });
  it("a Setext heading is a heading", () => {
    const s = "Top\n===\n\nx\n\nNext\n===\n\ny\n";
    expect(step(s, "Next", -1)).toBe("Next\n===\n\ny\n\nTop\n===\n\nx\n");
  });
});

describe("to the top or bottom, and delete", () => {
  it("moves to the edges among siblings", () => {
    const t = "- a\n- b\n- c\n";
    const blocks = readBlocks(t);
    const u = unitAt(t, blocks, t.indexOf("- c"));
    if (!u) throw new Error("no unit");
    expect(edgeRun(t, blocks, runOfUnit(u), "top")?.text).toBe("- c\n- a\n- b\n");
    expect(edgeRun(t, blocks, runOfUnit(u), "bottom")).toBeNull();
  });
  it("deletes a unit with one set of the blank lines around it", () => {
    const t = "A.\n\nB.\n\nC.\n";
    const del = (s: string, m: string) => {
      const bs = readBlocks(s);
      const u = unitAt(s, bs, s.indexOf(m));
      if (!u) throw new Error("no unit");
      return deleteUnit(s, u).text;
    };
    expect(del(t, "B.")).toBe("A.\n\nC.\n");
    expect(del(t, "C.")).toBe("A.\n\nB.\n");
    expect(del(t, "A.")).toBe("B.\n\nC.\n");
    expect(del("- a\n- b\n- c\n", "- b")).toBe("- a\n- c\n");
    expect(del("---\nid: x\n---\n\nA.\n\nB.\n", "A.")).toBe("---\nid: x\n---\n\nB.\n");
    expect(del("# H\nText.\n\n# I\n", "# H")).toBe("# I\n");
  });
});

describe("rule 6: what reads differently does not move", () => {
  it("accepts a plain move", () => {
    const a = "A.\n\n> q\n\nB.\n";
    const r = moveBlocks(a, readBlocks(a), 2, 2, 0) as Moved;
    expect(readsTheSame(a, r.text, "blocks")).toBe(true);
  });
  it("refuses quotes that would run together", () => {
    expect(readsTheSame("> a\n\nB.\n\n> c\n", "> a\n> c\n\nB.\n", "blocks")).toBe(false);
  });
  it("refuses a lifted item that would join a neighbouring list", () => {
    expect(readsTheSame("- x\n\nP.\n\n- a\n- b\n", "- x\n\n- a\n\nP.\n\n- b\n", "items", 1)).toBe(
      false,
    );
  });
});

describe("every move and its way back, on a corpus", () => {
  const corpus = [
    "Intro.\n\n- a\n  lazy\n\t- b\n\t- c\n- d\n\n1. one\n2. two\n3. three\n\n> [!note] hi\n> - q\n\n```\n# no\n- no\n```\n\n| x |\n|---|\n| y |\n\nEnd.\n",
    "# One\r\nText.\r\n\r\n## Two\r\nMore.\r\n\r\n# Three\r\n- [ ] task\r\n  - [ ] sub\r\n- [x] done\r\n".replace(
      /\r\n/g,
      "\n",
    ),
    "抓取失败。\n\n- 原因\n\t- 桌面太滑\n- 换垫子\n\nTitle\n===\n\nNo final break",
  ];
  for (const [n, text] of corpus.entries())
    it(`note ${n + 1}: a move by the keys and the opposite move give back the same lines`, () => {
      const blocks = readBlocks(text);
      for (let pos = 0; pos < text.length; pos++) {
        const run = runOf(text, blocks, pos, pos);
        if (!run) continue;
        for (const by of [-1, 1] as const) {
          const r = stepRun(text, blocks, run, by);
          if (!r) continue;
          const lines = (s: string) =>
            s
              .split("\n")
              .filter((l) => l.trim())
              .map((l) => l.replace(/^(\s*)\d+\./, "$1#."))
              .sort();
          expect(lines(r.text), `${pos} ${by}`).toEqual(lines(text));
          // Reading only around the change gives the same answer as reading it all.
          for (const kind of ["blocks", "items"] as const)
            for (const n of [0, 1])
              expect(readsTheSameAround(text, r.text, blocks, kind, n)).toBe(
                readsTheSame(text, r.text, kind, n),
              );
          // The moved text is where the move says.
          expect(r.text.slice(r.from, r.to).length).toBeGreaterThan(0);
        }
      }
    });
});

describe("a move past an empty item (13 October 2026)", () => {
  it("a space dropped from the end of a line still reads the same", () => {
    const before = "Para.\n\n- one\n- \n";
    const after = "- one\n-\n\nPara.\n";
    expect(readsTheSame(before, after, "blocks")).toBe(true);
  });
});

describe("pictures on lines of their own (1 November 2026)", () => {
  it("are a block each when no blank line is between them, and move one at a time", () => {
    const text = "Words.\n\n![[A.png]]\n![b](B.png)\n\nLast.\n";
    const blocks = readBlocks(text);
    expect(blocks.map((b) => text.slice(b.from, b.to))).toEqual([
      "Words.",
      "![[A.png]]",
      "![b](B.png)",
      "Last.",
    ]);
    expect(unitAt(text, blocks, text.indexOf("![b]"))?.label).toBe("Picture");
    // The second picture up, before the first: each keeps a line of its own.
    expect(step(text, "![b]", -1)).toBe("Words.\n\n![b](B.png)\n\n![[A.png]]\n\nLast.\n");
  });
  it("keep a block id after them with the last, as core does", () => {
    const text = "![[A.png]]\n![[B.png]]\n\n^abc\n";
    expect(readBlocks(text).map((b) => text.slice(b.from, b.to))).toEqual([
      "![[A.png]]",
      "![[B.png]]\n\n^abc",
    ]);
  });
  it("leave a paragraph with words in it, and one picture line, as one block", () => {
    for (const text of ["![[A.png]]\nwords after\n", "![[A.png]] ![[B.png]]\n"]) {
      expect(readBlocks(text).length).toBe(1);
    }
  });
});

describe("copyOfUnit", () => {
  it("leaves out the indent a nested item shares, so it does not paste as code (10 November 2026)", () => {
    const text = "- LEAP\n\n    - [The components](https://example.com/a)\n      - under it\n";
    const blocks = readBlocks(text);
    const u = unitAt(text, blocks, text.indexOf("[The")) as { from: number; to: number };
    expect(copyOfUnit(text.slice(u.from, u.to))).toBe(
      "- [The components](https://example.com/a)\n  - under it",
    );
  });
  it("keeps a blank line inside the unit, and text with no shared indent as it is", () => {
    expect(copyOfUnit("\t- a\n\n\t  more")).toBe("- a\n\n  more");
    expect(copyOfUnit("A paragraph.\n  still it")).toBe("A paragraph.\n  still it");
    expect(copyOfUnit("  - a\n - b")).toBe(" - a\n- b");
  });
});
