// A list item with items under it, with the real keys (the user, 19 December 2026). Its marker taken
// away left them four columns in with no item to hold them, which is code: a second Backspace on its
// words, and Cmd- or Alt-Backspace before them. And Enter in its words made a new item beside it
// that took them all; the words after the caret become the first of them instead. And Enter before
// the first item's words, its list straight under a paragraph, left a bare dash above.
// listKeys.test.ts has every shape; this has the keys the browser sends and what is drawn.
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

const MARK = ".live-editor .cm-lp-listmark";
const MAC = process.platform === "darwin";
const LOOSE = "- prev\n\n- How about:\n\n    - Alpha\n\n    - Bravo\n";
const PLAIN = "- How about:\n\n    - Alpha\n\n    - Bravo\n";

// Each case: its name, the note, the words the caret goes before, the keys, and the note after.
const CASES: Array<[string, string, string, string[], string]> = [
  [
    "Backspace twice, after another item",
    LOOSE,
    "How",
    ["Backspace", "Backspace"],
    "- prev\n\nHow about:\n\n  - Alpha\n\n  - Bravo\n",
  ],
  // To the line's start on a Mac only; a word back everywhere.
  ...(MAC
    ? [
        [
          "Cmd-Backspace before the words",
          PLAIN,
          "How",
          ["Meta+Backspace"],
          "How about:\n\n  - Alpha\n\n  - Bravo\n",
        ] as [string, string, string, string[], string],
      ]
    : []),
  [
    "a word back before the words",
    PLAIN,
    "How",
    [MAC ? "Alt+Backspace" : "Control+Backspace"],
    "How about:\n\n  - Alpha\n\n  - Bravo\n",
  ],
  [
    "Enter in the middle of the words",
    "- How about:\n    - Alpha\n    - Bravo\n- next\n",
    "about",
    ["Enter"],
    "- How\n    - about:\n    - Alpha\n    - Bravo\n- next\n",
  ],
  [
    "Enter before the first item's words, straight under a paragraph",
    "Words above\n- How about:\n- next\n",
    "How",
    ["Enter"],
    "Words above\n\n- \n- How about:\n- next\n",
  ],
];

describe("an item with items under it, its marker taken or its words split (19 December 2026)", () => {
  test("the items under it stay items, never code", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const failures: string[] = [];
    let n = 0;
    for (const [name, text, before, keys, want] of CASES) {
      await openNote(h, page, `Parent ${++n}.md`, text);
      await placeCursor(page, text.indexOf(before));
      for (const key of keys) await page.keyboard.press(key);
      await settled(page);
      const now = await editorText(page);
      if (now !== want) failures.push(`${name}: ${JSON.stringify(now)}`);
      const code = await page.locator(".live-editor .cm-lp-code-copy").count();
      if (code) failures.push(`${name}: ${code} blocks drawn as code`);
      // Every line that begins with a marker in the note is drawn with one.
      const marks = (want.match(/^ *- /gm) ?? []).length;
      const drawn = await page.locator(MARK).count();
      if (drawn !== marks) failures.push(`${name}: ${drawn} bullets drawn for ${marks} items`);
      await page.keyboard.press(MAC ? "Meta+z" : "Control+z");
      for (let k = 1; k < keys.length; k++) await page.keyboard.press(MAC ? "Meta+z" : "Control+z");
      const back = await editorText(page);
      if (back !== text) failures.push(`${name}, undone: ${JSON.stringify(back)}`);
    }
    expect([...failures, ...w.problems]).toEqual([]);
    await page.close();
  }, 120_000);
});
