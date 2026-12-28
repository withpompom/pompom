// Words typed beside a picture go in, every letter (found by the user, 17 December 2026: an empty
// line opened above a picture, Chinese typed there, and Latin letters were left on the note). With
// a picture selected the first letter of the pinyin stayed; at the start of a row of pictures every
// letter did; with the first picture of a row selected nothing typed went in at all, in Chinese or
// in English. And a note changed on disk in two places while a word is composed took the picture
// off the screen and the cursor away from the word.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

const P = "![[beside.png]]";
let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    prepare: (vault) => {
      const png = new PNG({ width: 320, height: 160 });
      png.data.fill(200);
      mkdirSync(join(vault, "Attachments"), { recursive: true });
      writeFileSync(join(vault, "Attachments", "beside.png"), PNG.sync.write(png));
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const pictures = (page: Page) => page.locator(".live-editor .cm-lp-picture img");

/** One letter as an input method sends it: its key (229), then the letters so far. */
async function letter(cdp: CDPSession, so: string) {
  const key = so.at(-1) as string;
  const code = `Key${key.toUpperCase()}`;
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    windowsVirtualKeyCode: 229,
    key,
    code,
  });
  await cdp.send("Input.imeSetComposition", {
    text: so,
    selectionStart: so.length,
    selectionEnd: so.length,
  });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code });
}

async function compose(page: Page, pinyin: string, word: string) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 1; i <= pinyin.length; i++) {
    await letter(cdp, pinyin.slice(0, i));
    await page.waitForTimeout(40);
  }
  await cdp.send("Input.insertText", { text: word });
  await cdp.detach();
  await settled(page);
}

/** An empty line opened above the note's first picture, then a click just above the picture. */
async function lineAboveThenClick(page: Page) {
  await pictures(page).first().click();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await settled(page);
  const box = await pictures(page).first().boundingBox();
  if (!box) throw new Error("no picture");
  await page.mouse.click(box.x + 60, box.y - 14);
}

const ONE = `${P}\n\nWords below.\n`;
const ROW = `${P} ${P}\n\nWords below.\n`;
const CASES: Array<[string, string, (page: Page) => Promise<void>, RegExp]> = [
  ["a picture selected", ONE, (p) => pictures(p).first().click(), /\]\]\n\nX\n\nWords below\.\n$/],
  [
    "the first picture of a row selected",
    ROW,
    (p) => pictures(p).first().click(),
    /\]\] !\[\[beside\.png\]\]\n\nX\n\nWords below\.\n$/,
  ],
  [
    "the last picture of a row selected",
    ROW,
    (p) => pictures(p).nth(1).click(),
    /\]\] !\[\[beside\.png\]\]\n+X\n+Words below\.\n$/,
  ],
  ["a line opened above a row, then a click above it", ROW, lineAboveThenClick, /^\n*X\n+!\[\[/],
];

describe("words typed beside a picture", () => {
  for (const [i, [name, text, go, want]] of CASES.entries())
    test(name, async () => {
      const { page, problems } = await watchedPage(h);
      const shape = (words: string) => new RegExp(want.source.replace("X", words));
      const count = text.split(P).length - 1;

      await openNote(h, page, `Chinese ${i}.md`, text);
      await expect.poll(() => pictures(page).count()).toBe(count);
      await go(page);
      await settled(page);
      await compose(page, "nihao", "你好");
      await compose(page, "shijie", "世界");
      expect(await editorText(page)).toMatch(shape("你好世界"));
      expect(await pictures(page).count()).toBe(count);

      await openNote(h, page, `English ${i}.md`, text);
      await expect.poll(() => pictures(page).count()).toBe(count);
      await go(page);
      await settled(page);
      await page.keyboard.type("hi there", { delay: 20 });
      await settled(page);
      expect(await editorText(page)).toMatch(shape("hi there"));
      // One Cmd-Z takes the words and the room made for them.
      await page.keyboard.press("ControlOrMeta+z");
      await settled(page);
      expect((await editorText(page))?.trimStart()).toBe(text);
      expect(problems).toEqual([]);
      await page.close();
    }, 60_000);

  test("a word given up leaves the note as it was", async () => {
    const { page } = await watchedPage(h);
    for (const [i, text] of [ONE, ROW].entries()) {
      await openNote(h, page, `Given up ${i}.md`, text);
      await expect.poll(() => pictures(page).count()).toBe(text.split(P).length - 1);
      await pictures(page).first().click();
      const cdp = await page.context().newCDPSession(page);
      await letter(cdp, "n");
      await letter(cdp, "ni");
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      await cdp.detach();
      await expect.poll(() => editorText(page)).toBe(text);
    }
    await page.close();
  }, 60_000);
});

test("the note changed on disk in two places while a word is composed: the picture stays, the word goes in", async () => {
  const { page, problems } = await watchedPage(h);
  await openNote(h, page, "On disk.md", `\n${P}\n`);
  await expect.poll(() => pictures(page).count()).toBe(1);
  await pictures(page).first().click();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await settled(page);
  const cdp = await page.context().newCDPSession(page);
  await letter(cdp, "n");
  await letter(cdp, "ni");
  // A half-typed word holds a save for ten seconds at most (composeWait.ts): the letters so far are
  // saved then, and the file changes elsewhere while the word is still composed.
  const file = join(h.vault, "On disk.md");
  await expect.poll(() => readFileSync(file, "utf8"), { timeout: 20_000 }).toContain("ni\n");
  const now = `---\nid: abc123\n---\n\n${readFileSync(file, "utf8")}\nMore.\n`;
  writeFileSync(file, now);
  await h.server.host.syncFiles(["On disk.md"]);
  await expect.poll(() => editorText(page)).toBe(now);
  expect(await pictures(page).count()).toBe(1);
  await letter(cdp, "nih");
  await letter(cdp, "niha");
  await cdp.send("Input.insertText", { text: "你好" });
  await cdp.detach();
  await settled(page);
  expect(await editorText(page)).toBe(now.replace("ni\n", "你好\n"));
  expect(await pictures(page).count()).toBe(1);
  expect(problems).toEqual([]);
  await page.close();
}, 60_000);
