// Copied list lines pasted where a line or an item is still empty (Desk's review of lists, 19
// December 2026, A3): they kept the indent they were copied with, so they became code, or two
// markers on one line. listPaste.test.ts has every shape; this has the paste as the browser sends
// it, what is drawn, and one undo.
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

const MAC = process.platform === "darwin";
// Each case: its name, the note (the caret at `|`), the lines as copied, and the note after.
const CASES: Array<[string, string, string, string]> = [
  [
    "on an empty line",
    "- top\n\nPara words\n\n|\n\nEnd\n",
    "    - low\n      - lowest",
    "- top\n\nPara words\n\n- low\n  - lowest\n\nEnd\n",
  ],
  [
    "one line on an empty line",
    "Para words\n\n|\n\nEnd\n",
    "    - low",
    "Para words\n\n- low\n\nEnd\n",
  ],
  [
    "indented with tabs, no table of cells",
    "Para words\n\n|\n\nEnd\n",
    "\t- low\n\t- beside",
    "Para words\n\n- low\n- beside\n\nEnd\n",
  ],
  ["numbers on an empty bullet", "- |\n\nEnd\n", "1. a\n2. b", "1. a\n2. b\n\nEnd\n"],
  [
    "on an empty item",
    "- a\n- |\n\nEnd\n",
    "  - first one\r\n  - second one",
    "- a\n- first one\n- second one\n\nEnd\n",
  ],
  [
    "a ticked task on an empty task",
    "- [ ] |\n\nEnd\n",
    "  - [x] done\n  - [ ] open",
    "- [x] done\n- [ ] open\n\nEnd\n",
  ],
  ["words, as copied", "Para|\n\nEnd\n", " one\n two", "Para one\n two\n\nEnd\n"],
];

describe("pasting copied list lines (19 December 2026)", () => {
  test("they take the level of the place they land, never code, and one undo takes them out", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const failures: string[] = [];
    let n = 0;
    for (const [name, marked, copied, want] of CASES) {
      const text = marked.replace("|", "");
      await openNote(h, page, `List paste ${++n}.md`, text);
      await placeCursor(page, marked.indexOf("|"));
      await page.evaluate((t) => {
        const data = new DataTransfer();
        data.setData("text/plain", t);
        document
          .querySelector(".live-editor .cm-content")
          ?.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
          );
      }, copied);
      await settled(page);
      const now = await editorText(page);
      if (now !== want) failures.push(`${name}: ${JSON.stringify(now)}`);
      const code = await page.locator(".live-editor .cm-lp-code-copy").count();
      if (code) failures.push(`${name}: drawn as code`);
      await page.keyboard.press(MAC ? "Meta+z" : "Control+z");
      const back = await editorText(page);
      if (back !== text) failures.push(`${name}, undone: ${JSON.stringify(back)}`);
    }
    expect([...failures, ...w.problems]).toEqual([]);
    await page.close();
  }, 120_000);
});
