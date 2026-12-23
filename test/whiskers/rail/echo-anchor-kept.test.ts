// An echo's anchor, written into the day while it is open, is never lost to the editor, and no word
// typed after it is lost either (28 November 2026, through Desk: after two echoes from today's
// note, two "Edited" saves wrote the note back without their anchors, one of them without the two
// lines just typed). Three ways it may have happened, each tried: typing on, Cmd-Z, and the note
// open in two pages.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

const DAY = "Daily/2026-11-20.md";
const TEXT = "# Friday\n\n- The filed bullet links [[Shed]]\n- Another bullet\n";
const ANCHORED = TEXT.replace("[[Shed]]\n", "[[Shed]] ^f-abcd\n");
const MOD = process.platform === "darwin" ? "Meta" : "Control";
// Redo as editing.test.ts presses it: on Linux and Windows, Control+Shift+Z with the capital.
const REDO = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+Z";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ notes: { "Shed.md": "# Shed\n\nThe shed.\n" } });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const disk = () => readFileSync(join(h.vault, DAY), "utf8");

/** The anchor written from outside, as filing does, and taken in by every open page. */
async function anchorFromOutside(pages: Page[]) {
  writeFileSync(join(h.vault, DAY), ANCHORED);
  await h.server.host.syncFiles([DAY]);
  for (const p of pages) await expect.poll(() => editorText(p), { timeout: 10_000 }).toBe(ANCHORED);
}

/** Saved: the editor's text is on disk. */
async function saved(page: Page) {
  await expect
    .poll(async () => disk() === (await editorText(page)), { timeout: 15_000 })
    .toBe(true);
}

/** Two lines typed after the filed bullet, as the user did. */
async function typeTwoLines(page: Page) {
  await placeCursor(page, TEXT.indexOf("[[Shed]]") + "[[Shed]]".length);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("first new words");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second new words");
}

describe("an echo's anchor and the words typed after it are kept (28 November 2026)", () => {
  test("typing on after the anchor arrives", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await openNote(h, page, DAY, TEXT);
      await placeCursor(page, 3);
      await anchorFromOutside([page]);
      await typeTwoLines(page);
      await saved(page);
      const now = disk();
      expect(now).toContain("[[Shed]] ^f-abcd\n");
      expect(now).toContain("first new words");
      expect(now).toContain("second new words");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);

  test("Cmd-Z after typing takes back the typing, never the anchor", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await openNote(h, page, DAY, TEXT);
      // Typing before the anchor comes, then after it, then undo, again and again.
      await placeCursor(page, TEXT.indexOf("Another bullet") + "Another bullet".length);
      await page.keyboard.type(" before");
      await settled(page);
      await saved(page);
      writeFileSync(join(h.vault, DAY), disk().replace("[[Shed]]\n", "[[Shed]] ^f-abcd\n"));
      await h.server.host.syncFiles([DAY]);
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toContain("^f-abcd");
      await typeTwoLines(page);
      await saved(page);
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press(`${MOD}+z`);
        await saved(page);
        expect(disk(), `after Cmd-Z ${i + 1}`).toContain("[[Shed]] ^f-abcd\n");
      }
      // And Cmd-Shift-Z brings the typing back, the anchor still there.
      for (let i = 0; i < 6; i++) await page.keyboard.press(REDO);
      await saved(page);
      expect(disk()).toContain("[[Shed]] ^f-abcd\n");
      expect(disk()).toContain("second new words");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("the note open in two pages, typed in one", async () => {
    const a = await watchedPage(h);
    const b = await watchedPage(h);
    try {
      await openNote(h, a.page, DAY, TEXT);
      await b.page.goto(`${h.server.url}/#/note/Daily/2026-11-20.md`);
      await expect.poll(() => editorText(b.page), { timeout: 15_000 }).toBe(TEXT);
      await settled(b.page);
      await anchorFromOutside([a.page, b.page]);
      await typeTwoLines(a.page);
      await saved(a.page);
      // The other page takes the typing in and writes nothing of its own over it.
      await expect
        .poll(() => editorText(b.page), { timeout: 15_000 })
        .toContain("second new words");
      await settled(b.page);
      const now = disk();
      expect(now).toContain("[[Shed]] ^f-abcd\n");
      expect(now).toContain("first new words");
      expect(now).toContain("second new words");
      expect(a.problems).toEqual([]);
      expect(b.problems).toEqual([]);
    } finally {
      await a.page.close();
      await b.page.close();
    }
  }, 120_000);
});
