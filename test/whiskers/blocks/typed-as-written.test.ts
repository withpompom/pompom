// Two kinds of fault the user found by hand, each checked over its whole kind (the rule after a bug
// found by hand, docs/hand-checks-plan.md).
// 1. What is typed is what the note holds. A link typed by hand lost its address: `[words](` was
//    closed and drawn as finished, and the address landed after it (20 December 2026). Here every
//    mark a hand types is typed key by key, in every kind of line, with words after it.
// 2. No menu opens over words already written. A reminder's date changed in its bracket opened the @
//    menu, and Enter took its row, so the reminder was lost (15 December 2026). Here a letter is
//    taken back and typed again beside every sign that opens a menu, where the sign is not one.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** Kinds of line: what stands before the caret, and what stands after it. */
const LINES: Array<[string, string, string]> = [
  ["a paragraph's end", "Words ", ""],
  ["a paragraph's middle", "Words ", " and more words"],
  ["a list item", "- Words ", ""],
  ["a numbered item", "1. Words ", ""],
  ["a task", "- [ ] Words ", ""],
  ["a quotation", "> Words ", ""],
  ["a heading", "## Words ", ""],
  ["Chinese words", "中文 ", " 后面的字"],
];

const TYPED = [
  "[Docs](https://example.com/docs)",
  "[Docs](https://example.com/a_(b))",
  "<https://example.com/docs>",
  "https://example.com/a_b_c",
  "**bold**",
  "*italic*",
  "_italic_",
  "***both***",
  "~~struck~~",
  "==lit==",
  "`code`",
  "`a[0](b)`",
  "$a+b$",
  "[^1]",
  "(in brackets)",
  '"in quotes"',
  "{braces}",
  "[a note to self]",
  "snake_case_name",
  "2 * 3 * 4",
  "a\\*b",
];

describe("what is typed by hand is what the note holds", () => {
  test.each(LINES)(
    "in %s",
    async (name, before, after) => {
      const { page, problems } = await watchedPage(h);
      const failures: string[] = [];
      const top = "First line.\n\n";
      const foot = "\n\nLast line.\n";
      let n = 0;
      for (const typed of TYPED) {
        const path = `Typed ${name.replace(/[^a-z]+/g, " ")} ${++n}.md`;
        await openNote(h, page, path, `${top}${before}${after}${foot}`);
        await placeCursor(page, top.length + before.length);
        await page.keyboard.type(`${typed} then`, { delay: 10 });
        await settled(page);
        const now = await editorText(page);
        if (now !== `${top}${before}${typed} then${after}${foot}`)
          failures.push(`${typed}: ${JSON.stringify(now?.slice(top.length, -foot.length))}`);
      }
      expect([...failures, ...problems]).toEqual([]);
      await page.close();
    },
    180_000,
  );
});

/** The line, and the words the caret is put at the end of. */
const SIGNS: Array<[string, string, string]> = [
  ["a reminder's date", "- [ ] Renew it (@2030-01-25 09:00)", "(@2030-01-25"],
  ["a reminder's year", "- [ ] Renew it (@2030-01-25 09:00)", "(@2030"],
  ["a reminder's hour", "- [ ] Renew it (@2030-01-25 09:00)", "09:00"],
  ["a mail address", "Write to ada@example.com today", "ada@example"],
  ["an address's path", "See https://example.com/docs/page today", "/docs/pa"],
  ["an address's part", "See https://example.com/docs#part today", "#part"],
  ["two words with a stroke", "Tea and/or coffee", "and/or"],
  ["a time", "Tea at 09:30 today", "09:30"],
  ["a sign in code", "Run `@name /path #part :smile` today", "@name"],
  ["a stroke in code", "Run `@name /path #part :smile` today", "/path"],
  ["a hash in code", "Run `@name /path #part :smile` today", "#part"],
  ["a colon in code", "Run `@name /path #part :smile` today", ":smile"],
];

/** The menus a sign opens while writing. */
const menus = (page: Page) => page.locator(".cm-tooltip-autocomplete, .block-menu").count();

test("no menu opens over a letter changed in words already written, and Enter there takes no row", async () => {
  const { page, problems } = await watchedPage(h);
  const failures: string[] = [];
  const top = "First line.\n\n";
  let n = 0;
  for (const [name, line, upTo] of SIGNS) {
    const text = `${top}${line}\n\nLast line.\n`;
    await openNote(h, page, `Sign ${++n}.md`, text);
    const at = top.length + line.indexOf(upTo) + upTo.length;
    await placeCursor(page, at);
    await page.keyboard.press("Backspace");
    await page.keyboard.type(upTo.slice(-1));
    // Longer than a menu takes to ask and show.
    await page.waitForTimeout(700);
    if (await menus(page)) failures.push(`${name}: a menu opened`);
    if ((await editorText(page)) !== text) failures.push(`${name}: the words changed`);
    await page.keyboard.press("Enter");
    await settled(page);
    const now = (await editorText(page)) ?? "";
    // Enter may end the line or cut it, as the line's kind asks; the words themselves all stay.
    const words = (s: string) => s.replace(/^- \[ \] ?$/gm, "").replace(/\s+/g, "");
    if (words(now) !== words(text)) failures.push(`${name}: after Enter ${JSON.stringify(now)}`);
  }
  expect([...failures, ...problems]).toEqual([]);
  await page.close();
}, 120_000);
