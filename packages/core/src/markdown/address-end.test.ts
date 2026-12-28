import { readFileSync } from "node:fs";
import type { Nodes } from "mdast";
import { describe, expect, it } from "vitest";
import { ADDRESS_ENDS } from "./address-end.ts";
import { parseNote } from "./parse.ts";
import { parseTreeUncached } from "./tree.ts";

const a = "https://example.com/c";
/** The addresses of a text's links, in order. */
function addresses(text: string): string[] {
  const out: string[] = [];
  const walk = (node: Nodes) => {
    if (node.type === "link") out.push(node.url);
    if ("children" in node) for (const child of node.children) walk(child as Nodes);
  };
  walk(parseTreeUncached(text));
  return out;
}

describe("where a bare address ends", () => {
  it("at Chinese punctuation, in brackets that are no link too", () => {
    for (const end of ADDRESS_ENDS)
      for (const text of [
        `见 ${a}${end}后面`,
        `[${a}${end}后面]`,
        `见 ${a}${end}`,
        `${end}${a}${end}${a}`,
      ])
        expect(addresses(text), text).toEqual(
          text
            .split(a)
            .slice(1)
            .map(() => a),
        );
  });
  it("at no other character but those that ended it before", () => {
    const others = Array.from({ length: 0xd800 - 0x80 }, (_, i) => String.fromCharCode(i + 0x80))
      .concat(Array.from({ length: 0x10000 - 0xf900 }, (_, i) => String.fromCharCode(i + 0xf900)))
      .filter((c) => /[\p{P}\p{S}]/u.test(c) && !ADDRESS_ENDS.includes(c));
    const read = addresses(others.map((c) => `${a}${c}x`).join("\n\n"));
    expect(read).toEqual(others.map((c) => `${a}${c}x`));
    expect(addresses("https://zh.wikipedia.org/wiki/北京")).toEqual([
      "https://zh.wikipedia.org/wiki/北京",
    ]);
  });
  it("without the punctuation before that end, as at a space", () => {
    for (const before of [".", ")", "!", "]", "&amp;", ".)"])
      expect(addresses(`(${a}${before}，后`), before).toEqual(addresses(`(${a}${before} 后`));
    expect(addresses(`${a}_(b)，后`)).toEqual([`${a}_(b)`]);
    expect(addresses("www.example.com，后")).toEqual(["http://www.example.com"]);
    expect(addresses("https://example.com:8080?q=1。后")).toEqual(["https://example.com:8080?q=1"]);
  });
  it("and what follows is read: a link, a tag, bold words", () => {
    const note = parseNote("A.md", `见 ${a}，[[Note]]。${a}（#work）\n`);
    expect(note.links.map((l) => l.target)).toContain("Note");
    expect(note.tags).toContain("work");
    expect(JSON.stringify(parseTreeUncached(`${a}，**重点**`))).toContain('"strong"');
    expect(addresses(`**${a}，**后`)).toEqual([a]);
  });
  it("an address given as one keeps them", () => {
    expect(addresses(`<${a}，d> [x](${a}，d)`)).toEqual([`${a}，d`, `${a}，d`]);
  });
  it("by the same characters in each patched parser", () => {
    const root = new URL("../../../../patches/", import.meta.url);
    for (const [file, times] of [
      ["micromark-extension-gfm-autolink-literal@2.1.0.patch", 2],
      ["mdast-util-gfm-autolink-literal@2.0.1.patch", 1],
      ["@lezer__markdown@1.7.2.patch", 2],
    ] as const)
      expect(readFileSync(new URL(file, root), "utf8").split(ADDRESS_ENDS).length - 1, file).toBe(
        times,
      );
  });
});
