// Words right under a note's properties can be changed in a file with Windows line ends (Gemini's
// review, 14 December 2026). The properties' end was counted in the file's letters, two for each
// line end, and the editor counts one: the first letters under the properties were taken for
// properties and no key changed them. The file keeps its line ends. Rule 15.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

const PROPS = "---\nid: 1\na: 2\nb: 3\n---\n";
const NOTE = `${PROPS}Words.\n\nAfter.\n`;
const windows = (text: string) => text.replaceAll("\n", "\r\n");

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

test("a letter right under the properties is deleted and one typed, and the file keeps its line ends", async () => {
  const w = await watchedPage(h);
  const path = "Windows line ends.md";
  try {
    // Another note first, so the one below is opened without a reload.
    await openNote(h, w.page, "Before it.md", "Before.\n");
    writeFileSync(join(h.vault, path), windows(NOTE));
    await h.server.host.syncFiles([path]);
    await w.page.evaluate(
      (hash) => {
        location.hash = hash;
      },
      `#/note/${encodeURIComponent(path)}`,
    );
    // The editor joins its lines with one letter, however the file writes them.
    await expect.poll(() => editorText(w.page), { timeout: 10_000 }).toBe(NOTE);
    await placeCursor(w.page, NOTE.indexOf("Words.") + 2);
    await w.page.keyboard.press("Backspace");
    const deleted = NOTE.replace("Words.", "Wrds.");
    await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(deleted);
    await w.page.keyboard.type("a");
    const typed = NOTE.replace("Words.", "Wards.");
    await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(typed);
    await expect
      .poll(() => readFileSync(join(h.vault, path), "utf8"), { timeout: 15_000 })
      .toBe(windows(typed));
    expect(w.problems).toEqual([]);
  } finally {
    await w.page.close();
  }
}, 60_000);
