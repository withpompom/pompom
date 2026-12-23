import type { Event, Token } from "micromark-util-types";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { describe, expect, test } from "vitest";
import { cellValue } from "../tables/cells.ts";
import { bracketOpen } from "./open-brackets.ts";
import { remarkObsidian } from "./remark-obsidian.ts";
import { parseTreeUncached } from "./tree.ts";

/** As tree.ts reads a note, without the remembering. */
const plain = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: false })
  .use(remarkObsidian);
const asBefore = (text: string) => plain.runSync(plain.parse(text), text);

describe("a bracket never closed", () => {
  const WORDS = "plain words, as a page has them ";
  // Without the remembering each takes from tens of seconds to many minutes.
  test.each([
    ["before ordinary words", `a [ ${WORDS.repeat(6000)}`],
    ["before Chinese and English words", `a [ ${"中文 and English，混合 ".repeat(10000)}`],
    ["a link's, before bars", `[[a${"|b".repeat(50000)}`],
    ["a picture's", `![a ${WORDS.repeat(6000)}`],
  ])("%s costs no more than its length", (_name, text) => {
    const start = performance.now();
    parseTreeUncached(text);
    expect(performance.now() - start).toBeLessThan(8000);
  });

  // These were slow before too; the remembering must not make them slower (Claude's review).
  test.each([
    ["words joined by low lines, with no bracket", "foo_bar_".repeat(2500)],
    ["brackets in brackets", `${"[".repeat(1500)}${" a]".repeat(1500)}`],
  ])("%s cost no more than they did", (_name, text) => {
    const took = (read: () => unknown) =>
      Math.min(
        ...[1, 2, 3].map(() => {
          const start = performance.now();
          read();
          return performance.now() - start;
        }),
      );
    expect(took(() => parseTreeUncached(text))).toBeLessThan(2.5 * took(() => asBefore(text)) + 50);
  });

  test("a search past brackets closed since reads each event about once", () => {
    const token = (type: string) => ({ type }) as unknown as Token;
    const n = 400;
    const events: Event[] = [];
    let read = 0;
    const counted = new Proxy(events, {
      get(list, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) read++;
        return Reflect.get(list, key, list);
      },
    });
    const add = (t: Token) => events.push(["enter", t, {}] as unknown as Event);
    const opens = Array.from({ length: n }, () => token("labelLink"));
    for (const t of opens) add(t);
    const found = new WeakMap();
    for (const t of [...opens].reverse()) {
      add(token("data"));
      expect(bracketOpen(counted, found)).toBe(true);
      t._balanced = true;
    }
    add(token("data"));
    expect(bracketOpen(counted, found)).toBe(false);
    // Without the jump: about n * n / 2, 80,000.
    expect(read).toBeLessThan(12 * n);
  });

  test("a table's cell is read as quickly", () => {
    const text = `a [ ${WORDS.repeat(6000)}`;
    const start = performance.now();
    expect(cellValue(text)).toBe(text.trimEnd());
    expect(performance.now() - start).toBeLessThan(8000);
  });

  test.each([
    "[a www.x.com b@c.de](u) www.x.com",
    "[a www.x.com http://x.com b",
    "[a [b www.x.com] www.y.com](u) www.z.com [q](r) a@b.co",
    "[a [b www.x.com](u) www.y.com [c www.q.com",
    "![a [b](c) www.x.com](d) www.y.com [",
    "[x] www.a.com [y www.b.com ] www.c.com",
    "[[[a www.x.com] www.y.com] b@c.de] www.z.com [q www.p.com",
    "a_www.x.com_b@c.de_[_www.y.com_b@c.de",
    "[[a|http://x.com]] http://y.com [z me@x.com",
    "[a\n\nwww.x.com me@x.com",
    "> [a www.x.com\n> b@c.de\n\n- [ ] www.y.com [z\n- http://z.com]",
    "| [a www.x.com | b@c.de ] |\n| --- | --- |\n| www.y.com [ | http://z.com |",
    "[^1 www.x.com] a[^1] www.y.com\n\n[^1]: [ www.z.com",
  ])("the tree stays as it was: %s", (text) => {
    expect(parseTreeUncached(text)).toEqual(asBefore(text));
  });

  test("the tree stays as it was for thousands of made-up lines", () => {
    const parts = [
      "[",
      "]",
      "![",
      "](u)",
      "[[",
      "]]",
      "|",
      " www.x.com ",
      "http://y.com",
      "a@b.co",
    ];
    parts.push(
      " word ",
      "*",
      "**",
      "`",
      "\\[",
      "\n",
      "\n\n",
      "> ",
      "- ",
      "[^1]",
      "<b>",
      "中文",
      "~~",
    );
    let seed = 20261212;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return Math.floor((seed / 2147483648) * n);
    };
    const texts = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: 3 + next(14) }, () => parts[next(parts.length)]).join("");
      texts.add(text);
      expect([text, parseTreeUncached(text)]).toEqual([text, asBefore(text)]);
    }
    // The numbers never come round again: nearly every line is another one.
    expect(texts.size).toBeGreaterThan(2800);
  });
});
