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
const NOTE = `Top\n\n${WORDS.map((w) => `- ${w}`).join("\n")}\n\nA [site](https://example.com/a) and [named] here\n\nAt [https://example.com/c] too\n\n[named]: https://example.com/b\n`;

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
    expect.arrayContaining(["site", "named", "https://example.com/c"]),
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
