import { describe, expect, it } from "vitest";
import { addressPlaces } from "./address-places.ts";
import { parseTreeUncached } from "./tree.ts";

/** The note's addresses that had no place, each as `text` has it there, and where. */
const placed = (text: string) =>
  [...addressPlaces(parseTreeUncached(text), text).values()].map((p) => [
    text.slice(p.from, p.to),
    p.from,
  ]);

describe("where an address in brackets that are no link stands", () => {
  const a = "https://example.com/c";
  it("in a paragraph, an item, a quote, a table and a callout's title and words", () => {
    for (const text of [
      `At [${a}] too`,
      `- [ open **b** and ${a} 见`,
      `> Said [${a}]`,
      `> > [${a}]`,
      `| a |\n| - |\n| [${a}] |`,
      `> [!note] See [${a}]`,
      `> [!note]\n> See [${a}]`,
      `> [!note] Title\n> Words\n>\n> And [${a}]`,
      `😀 [${a}]`,
    ])
      expect(placed(text), text).toEqual([[a, text.indexOf(a)]]);
  });
  it("is not given to the same words before it that are no link", () => {
    for (const text of [`[ x${a} then ${a}`, `[ \\* x${a} then ${a}`, `[ \`${a}\` then ${a}`])
      expect(placed(text), text).toEqual([[a, text.lastIndexOf(a)]]);
  });
  it("each of several has its own; one written otherwise than it reads has none", () => {
    expect(placed(`[${a}] [${a}]`).map((p) => p[1])).toEqual([1, a.length + 4]);
    expect(placed(`[${a}?x&amp;y]\n\n[${a}]`)).toEqual([[a, a.length + 13]]);
    expect(placed(`${a} and <${a}>`)).toEqual([]);
  });
  it("takes a time in step with the note's length", () => {
    // Each was the length squared: a paragraph of nothing else, and an address never found.
    for (const text of [`[ ${"www.a.b ".repeat(40_000)}`, "[www.a.b?x&amp;y]\n\n".repeat(20_000)]) {
      const tree = parseTreeUncached(text);
      const t = performance.now();
      addressPlaces(tree, text);
      expect(performance.now() - t).toBeLessThan(1_000);
    }
  }, 60_000);
});
