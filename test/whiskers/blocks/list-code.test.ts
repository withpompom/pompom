// Keys beside code, a table or a footnote in a list, with the real keys (Desk's review of lists, 19
// December 2026): each turned words into code, or moved a block out of its item and the rest of the
// note with it. listCode.test.ts has every shape; this has the keys the browser sends, the caret
// where the drawn indents leave it, and what is drawn.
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
const HELD = "- How about:\n\n  ```\n  code line\n  more\n  ```\n\n  - first one\n- after it\n";
const TABLE = "- a\n\n  | x | y |\n  | - | - |\n  | 1 | 2 |\n- bravo\n";

// Each case: its name, the note, the words the caret goes before, the key, the note after, and how
// many blocks of code are drawn then.
const CASES: Array<[string, string, string, string, string, number]> = [
  [
    "Tab before a paragraph's words",
    "Intro words\n\nEnd\n",
    "Intro",
    "Tab",
    "Intro words\n\nEnd\n",
    0,
  ],
  [
    "Tab before a fence",
    "```\ncode\n```\n\npara\n",
    "```\ncode",
    "Tab",
    "```\ncode\n```\n\npara\n",
    1,
  ],
  ["Backspace before the code's first line", HELD, "code line", "Backspace", HELD, 1],
  [
    "Backspace on the empty line of an empty block",
    "- a\n  ```\n  \n  ```\n- b\n",
    "\n  ```\n- b",
    "Backspace",
    "- a\n  ```\n  ```\n- b\n",
    // Still a block, but with nothing to copy it has no Copy to count.
    0,
  ],
  ["Backspace before the closing fence", HELD, "```\n\n", "Backspace", HELD, 1],
  ["Shift-Tab on the closing fence", HELD, "```\n\n", "Shift+Tab", HELD, 1],
  ["Shift-Tab on the item that holds it", HELD, "How", "Shift+Tab", HELD, 1],
  [
    "Enter before a footnote's words",
    "a[^1].\n\n[^1]: Note first\n\n    second para\n",
    "Note",
    "Enter",
    "a[^1].\n\n[^1]: \n    Note first\n\n    second para\n",
    // The second paragraph, drawn as code before the key too: the editor's parser knows no footnotes.
    1,
  ],
  [
    "Enter before the words of 9, with items under it",
    "8. a\n9. nine\n   - kid\n10. ten\n",
    "nine",
    "Enter",
    "8. a\n9. \n10. nine\n    - kid\n11. ten\n",
    0,
  ],
  [
    "Backspace before an item's words under a table",
    TABLE,
    "bravo",
    "Backspace",
    "- a\n\n  | x | y |\n  | - | - |\n  | 1 | 2 |\n\n  bravo\n",
    0,
  ],
];

describe("keys beside code, a table or a footnote in a list (19 December 2026)", () => {
  test("no words become code, and nothing leaves its item", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const failures: string[] = [];
    let n = 0;
    for (const [name, text, before, key, want, code] of CASES) {
      await openNote(h, page, `List code ${++n}.md`, text);
      await placeCursor(page, text.indexOf(before));
      await page.keyboard.press(key);
      await settled(page);
      const now = await editorText(page);
      if (now !== want) failures.push(`${name}: ${JSON.stringify(now)}`);
      const drawn = await page.locator(".live-editor .cm-lp-code-copy").count();
      if (drawn !== code) failures.push(`${name}: ${drawn} blocks of code drawn, not ${code}`);
      if (now === text) continue;
      await page.keyboard.press(MAC ? "Meta+z" : "Control+z");
      const back = await editorText(page);
      if (back !== text) failures.push(`${name}, undone: ${JSON.stringify(back)}`);
    }
    expect([...failures, ...w.problems]).toEqual([]);
    await page.close();
  }, 120_000);
});
