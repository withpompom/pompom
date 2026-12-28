import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { escapeTasks, inertTasks } from "./inert.ts";
import { stripRepeat, withoutRepeat } from "./repeat.ts";
import { readTasks } from "./tasks.ts";

describe("words from outside hold no live task", () => {
  test.each([
    "- [ ] Confirm your details (@2026-12-28 09:00)",
    "* [x] done",
    "12) [ ] numbered",
    "> > - [ ] quoted twice",
    "- - [ ] a list in a list",
    "1. - [ ] a list in a numbered list",
    "- > - [ ] a quote in a list",
    "-\n  [ ] under its marker",
    "-\r  [ ] under its marker, the line ended as old Macs did",
    "> -\n>   [ ] under its marker, quoted",
    "  - [ ] a\n    - [ ] b",
    "- [ ] one\r\n- [ ] two\r\n",
    "- [\n  ] its line ends in the box",
    "> - [\n> ] its line ends in the box, quoted",
    "- [\t] a tab in the box",
    "Words[^1]\n\n[^1]: - [ ] on a footnote's first line",
    "[^a]: > 1. [x] a list in a quote in a footnote",
  ])("%j", (text) => {
    expect(parseNote("A.md", text).tasks.length, "a task as written").toBeGreaterThan(0);
    expect(parseNote("A.md", escapeTasks(text)).tasks).toEqual([]);
  });

  test.each([
    "[ ] not a task\n- [a link](https://example.com)\n- words [x] after\n\n\n- item\n",
    "- [a](guide.md)\n- - [a](guide.md)\n1. [1] a reference",
    "- [x](guide.md)",
    "[^1]: words, [ ] and a box",
  ])("other brackets and plain words are left as they are: %j", (text) => {
    expect(escapeTasks(text)).toBe(text);
  });

  // Whatever the marks before it, the Markdown reader finds no task afterwards. Fixed seed.
  test("no mix of marks leaves a task the reader sees", () => {
    const mark = fc.constantFrom(
      ...[
        "- ",
        "* ",
        "+ ",
        "1. ",
        "2) ",
        "> ",
        ">",
        "[^1]: ",
        "-\n  ",
        "> -\n>   ",
        " ",
        "  ",
        "\n",
      ],
    );
    const box = fc.constantFrom(
      "[ ] ",
      "[x] ",
      "[X]\t",
      "[\n] ",
      "[\n  ] ",
      "[\t] ",
      "[ ]\n",
      "[x]",
    );
    const other = fc.constantFrom(
      ...["-", "[", "]", "    ", "\t", "\n\n", "\r\n", "\r", "\u2028", "\u00a0", "a", "word "],
      ...["\\", "`", "# ", "---\n", "<b>", "|", "**", "- ", "> ", "[ ] "],
    );
    const mix = fc
      .tuple(
        fc.array(fc.oneof({ weight: 6, arbitrary: mark }, other), { maxLength: 6 }),
        box,
        fc.array(fc.oneof(other, mark, box), { maxLength: 6 }),
      )
      .map(([before, one, after]) => `${before.join("")}${one}${after.join("")} end`);
    let live = 0;
    fc.assert(
      fc.property(mix, (text) => {
        if (parseNote("A.md", text).tasks.length > 0) live++;
        expect(parseNote("A.md", escapeTasks(text)).tasks).toEqual([]);
      }),
      { seed: 19122026, numRuns: 6000 },
    );
    expect(live, "mixes that hold a task as written").toBeGreaterThan(1000);
  });

  test("a live repeat goes too", () => {
    const text = "- [ ] Water 🔁 every day · aaaaaa · 2026-11-02";
    expect(inertTasks(text)).toBe("- \\[ ] Water 🔁 every day");
  });

  test.each([
    ["🔁 every day · aaaaaa · 2026-11-02 · bbbbbb · 2026-11-03", "🔁 every day"],
    ["🔁 every day · aaaaaa · 2026-11-02, 1 day before", "🔁 every day, 1 day before"],
    ["🔁 stock 🔁 every day · aaaaaa · 2026-11-02", "🔁 stock 🔁 every day"],
    ["🔁 **every day** · aaaaaa · 2026-11-02", "🔁 **every day**"],
    ["🔁 每天 · aaaaaa · 2026-11-02", "🔁 每天"],
  ])("the identity of a repeat goes: %j", (text, plain) => {
    expect(inertTasks(text)).toBe(plain);
  });

  test.each([
    "🔁 inventory · abc123 · 2026-11-02 shipped",
    "🔁 stock · abc123 · 2026-11-02",
    "🔁 every day · a note · abc123 · 2026-11-02",
    "Order · abc123 · 2026-11-02",
  ])("words after the mark that are no repeat are kept: %j", (text) => {
    expect(inertTasks(text)).toBe(text);
  });

  test("a repeat's notice is never worked out from marks the reader takes away", () => {
    const line = (id: string) =>
      `- [ ] Water 🔁 every week on Monday, 1 day before · ${id} · 2026-11-02`;
    const remind = (text: string) =>
      readTasks("Daily/2026-11-02.md", text, () => undefined).map((t) => t.remindFromRepeat);
    expect(remind(line("k7q2xd")), "a live one has its notice").toEqual([true]);
    expect(remind(line("*k7q2xd*"))).toEqual([undefined]);
  });

  test("a long run of spaces after a repeat's mark costs no more than its length", () => {
    const text = `🔁${" ".repeat(200_000)}x · aaaaaa`;
    const t = performance.now();
    expect(inertTasks(text)).toBe(text);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  // A file of blank lines took the square of its length, and Keep stopped the whole app meanwhile
  // (18 December 2026). In step with its length: never the square of it.
  test.each([
    "\n",
    " \n",
    "\u2028",
    "> ",
    "- ",
    "-\n",
    "- [\n",
    "[^",
    "[^1]: ",
    "🔁 ",
    "· aaaaaa · 2026-11-02 y ",
    "· aaaaaa  ",
  ])("long runs of %j cost no more than their length", (run) => {
    const took = (n: number) => {
      const text = `🔁 ${run.repeat(Math.ceil(n / run.length))}`;
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        inertTasks(text);
        // By itself too: after a `🔁` the first line never starts with a quote's or a list's mark.
        escapeTasks(text.slice(3));
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    took(1000);
    expect(took(400_000)).toBeLessThan(1000);
  });

  test("a letter in brackets before a space that is no Markdown space stays a link", () => {
    const text = "- - [x]\u00a0guide\n\n[x]: guide.md\n";
    expect(escapeTasks(text)).toBe(text);
  });

  test("a task line with a long run of spaces after a repeat mark costs no more than its length", () => {
    const took = (n: number) => {
      const line = `🔁 a${" ".repeat(n)}b`;
      const t = performance.now();
      expect(stripRepeat(line)).toBe(line);
      expect(withoutRepeat(line)).toBe(line);
      return performance.now() - t;
    };
    took(1000);
    expect(took(400_000)).toBeLessThan(1000);
  });
});
