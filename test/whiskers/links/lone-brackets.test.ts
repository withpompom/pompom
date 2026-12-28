// Words in square brackets that are no link (Desk, 19 December 2026): a command with
// `[scriptblock]::Create(...)` written in a list item was drawn without its brackets. Only an
// address, or a name the note defines, makes a link. linkNode.test.ts has every shape; this has what
// the editor draws, and the brackets coming back as a definition goes.
import { afterAll, beforeAll, expect, test } from "vitest";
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

const WORDS = [
  "& ([scriptblock]::Create(x))",
  "array[0] and map[key]",
  "Use [x] here",
  "见 [注一] 处",
];
const NOTE = `Top\n\n${WORDS.map((w) => `- ${w}`).join("\n")}\n\nA [site](https://example.com/a) and [named] here\n\nAt [https://example.com/c] too\n\n见 https://example.com/d，后面\n\n[named]: https://example.com/b\n`;

test("brackets that make no link are drawn as typed", async () => {
  const w = await watchedPage(h);
  const { page } = w;
  await openNote(h, page, "Brackets.md", NOTE);
  await placeCursor(page, 0);
  await settled(page);
  // As seen: what the editor hides is not in innerText.
  const seen = () => page.locator(".live-editor .cm-content").innerText();
  for (const words of WORDS) expect(await seen()).toContain(words);
  expect(await seen()).toContain("A site and named here");
  expect(await page.locator(".live-editor .cm-lp-link").allInnerTexts()).toEqual(
    expect.arrayContaining([
      "site",
      "named",
      "https://example.com/c",
      // It ends at the Chinese comma (core's markdown/address-end.ts).
      "https://example.com/d",
    ]),
  );
  // An address in brackets is a link of its own, and the brackets are words to every key.
  expect(await seen()).toContain("At [https://example.com/c] too");
  await placeCursor(page, NOTE.indexOf("] too") + 1);
  await page.keyboard.press("Backspace");
  await settled(page);
  expect(await editorText(page)).toBe(NOTE.replace("/c] too", "/c too"));
  await page.keyboard.type("]");
  // The name it defines grows an x: `[named]` is words again.
  const at = NOTE.indexOf("]: https://example.com/b");
  await placeCursor(page, at);
  await page.keyboard.type("x");
  await placeCursor(page, 0);
  await settled(page);
  expect(await seen()).toContain("[named] here");
  expect(w.problems).toEqual([]);
  await page.close();
}, 120_000);

test("an address in brackets that are no link opens with a click, as it looks (19 December 2026)", async () => {
  const w = await watchedPage(h);
  const { page } = w;
  await openNote(
    h,
    page,
    "Bracket address.md",
    "Top\n\nAt [https://example.com/c] too\n\n见 [www.example.net] 处\n",
  );
  await settled(page);
  // Nothing leaves this computer: the address is noted, not opened.
  await page.evaluate(() => {
    const opened: string[] = [];
    Object.assign(window, { opened });
    window.open = (url) => {
      opened.push(String(url));
      return null;
    };
  });
  const opened = () =>
    page.evaluate(() => (window as unknown as { opened: string[] }).opened.slice());
  const link = (words: string) => page.locator(".live-editor .cm-lp-link", { hasText: words });
  await link("https://example.com/c").click();
  await expect.poll(opened).toEqual(["https://example.com/c"]);
  await link("www.example.net").click();
  await expect.poll(async () => (await opened()).length).toBe(2);
  expect((await opened())[1]).toMatch(/^https?:\/\/www\.example\.net\/?$/);
  expect(w.problems).toEqual([]);
  await page.close();
}, 120_000);
