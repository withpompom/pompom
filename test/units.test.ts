// What a block move carries, read two ways (docs/block-move-plan.md, rule 5): the browser's reader
// on the editor's syntax tree and core's on its parser must give, for every note of a corpus, the
// very lines written out here for each unit. Both can be wrong together only if the corpus is.
import { describe, expect, it } from "vitest";
import { readBlocks, allUnits as webUnits } from "../apps/web/src/blocks.ts";
import { allUnits as coreUnits } from "../packages/core/src/markdown/units.ts";

/** A note, and its units as "kind first-last", in order of their first line. */
const CORPUS: Array<{ name: string; text: string; units: string[] }> = [
  {
    name: "paragraphs, a properties block and a heading's section",
    text: "---\nid: x\n---\n\nIntro.\n\n# Title\nText under it.\n\nMore.\n",
    units: ["block 5-5", "section 7-10", "block 8-8", "block 10-10"],
  },
  {
    name: "tight and loose lists, nested with tabs and spaces, with a lazy line",
    text: "- a\n  lazy\n\t- b\n\t- c\n- d\n\n- e\n\n  e2\n\nAfter.\n",
    units: ["item 1-4", "item 3-3", "item 4-4", "item 5-5", "item 7-9", "block 11-11"],
  },
  {
    name: "numbered lists, from 1 and from 4, and 9 beside 10",
    text: "1. one\n2. two\n\n4) four\n5) five\n\n9. nine\n10. ten\n",
    units: ["item 1-1", "item 2-2", "item 4-4", "item 5-5", "item 7-7", "item 8-8"],
  },
  {
    name: "tasks with sub-tasks",
    text: "- [ ] task\n  - [ ] sub\n- [x] done\n",
    units: ["item 1-2", "item 2-2", "item 3-3"],
  },
  {
    name: "headings of every level, a skipped level, and Setext",
    text: "# A\n\n### C\n\nc\n\n## B\n\nTop\n===\n\nNext\n---\n",
    units: [
      "section 1-7",
      "section 3-5",
      "block 5-5",
      "section 7-7",
      "section 9-13",
      "section 12-13",
    ],
  },
  {
    name: "a heading in a list, quotes and callouts, code with # and -",
    text: "- # not a section\n\n> quote\n> more\n\n> [!note] callout\n> - in it\n\n```\n# code\n- code\n```\n\n    indented code\n",
    units: ["item 1-1", "block 3-4", "block 6-7", "block 9-12", "block 14-14"],
  },
  {
    name: "a table with its block id on a line of its own",
    text: "| x |\n|---|\n| y |\n\n^tab\n\nAfter.\n",
    units: ["block 1-5", "block 7-7"],
  },
  {
    name: "Windows line endings, no final line break, Chinese",
    text: "抓取失败。\r\n\r\n- 原因\r\n\t- 桌面太滑\r\n\r\n## 小结\r\n换了垫子",
    units: ["block 1-1", "item 3-4", "item 4-4", "section 6-7", "block 7-7"],
  },
];

/** The browser's units as lines: its own text is the note's with one character per line break. */
function fromWeb(text: string): string[] {
  const t = text.replace(/\r\n/g, "\n");
  const lineOf = (pos: number) => t.slice(0, pos).split("\n").length;
  const blocks = readBlocks(t);
  const out = new Set<string>();
  for (const u of webUnits(t, blocks)) {
    out.add(`${u.kind} ${lineOf(u.from)}-${lineOf(u.to)}`);
    // A heading's section and the blocks in it: the blocks are units of their own too.
  }
  for (const b of blocks)
    if (!b.list && !b.level) out.add(`block ${lineOf(b.from)}-${lineOf(b.to)}`);
  return [...out].sort(byFirst);
}

function fromCore(text: string): string[] {
  const out = new Set<string>();
  for (const u of coreUnits(text)) out.add(`${u.kind} ${u.first}-${u.last}`);
  return [...out].sort(byFirst);
}

const byFirst = (a: string, b: string) => {
  const n = (s: string) => s.split(" ")[1]?.split("-").map(Number) as [number, number];
  const [a1, a2] = n(a);
  const [b1, b2] = n(b);
  return a1 - b1 || b2 - a2 || a.localeCompare(b);
};

describe("units, read by the browser and by core", () => {
  for (const c of CORPUS) {
    it(`${c.name}: core`, () => {
      expect(fromCore(c.text)).toEqual([...c.units].sort(byFirst));
    });
    it(`${c.name}: the browser`, () => {
      expect(fromWeb(c.text)).toEqual([...c.units].sort(byFirst));
    });
  }
});
