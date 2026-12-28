// Backspace never puts a task's words into an empty task above (the user found it by hand, 28 November
// 2026, through Desk: Backspace at the start of a task's words, two empty tasks above it, and the
// words seemed to join the empty task above). One press takes the box, the next the bullet: the
// words leave the list as a paragraph, never a plain line of an empty item, and one Cmd-Z takes
// back each press. Invented words, shaped like the user's note: a task with a line of its own under it.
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

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const TOP = "# Day\n\n- [ ] Renew the passport\n- [ ] \n- [ ] \n";
const NOTE = `${TOP}- [ ] Restated the plan before lunch.\n  A tip on the line under it.\n\nAfter.\n`;

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("Backspace at a task's words start, empty tasks above (28 November 2026)", () => {
  test("box, then bullet: the words become a paragraph, never the empty task's; one Cmd-Z each", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Backspace empty.md", NOTE);
      await placeCursor(w.page, NOTE.indexOf("Restated"));
      const steps = [
        `${TOP}- Restated the plan before lunch.\n  A tip on the line under it.\n\nAfter.\n`,
        `${TOP}\nRestated the plan before lunch.\nA tip on the line under it.\n\nAfter.\n`,
      ];
      for (const want of steps) {
        await w.page.keyboard.press("Backspace");
        await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(want);
      }
      // Drawn as a paragraph: no box beside the words.
      await settled(w.page);
      const boxed = await w.page.evaluate(() =>
        [...document.querySelectorAll(".live-editor .cm-line")].some(
          (l) =>
            (l.textContent ?? "").includes("Restated") &&
            !!l.querySelector("input[type=checkbox], .cm-lp-task, [role=checkbox]"),
        ),
      );
      expect(boxed).toBe(false);
      // One Cmd-Z takes back each press.
      for (const want of [steps[0], NOTE]) {
        await w.page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(want);
      }
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});

// The bullet's Backspace beside empty items (Gemini's review and Desk, 14 December 2026): it left the
// other items as they were drawn or did nothing at all. The key is never dead, no item is lost or
// turned into a heading, and one Cmd-Z takes back each press, a blank line put in with it.
describe("Backspace in a list with an empty item beside the words (14 December 2026)", () => {
  const END = "\n\nAfter.\n";
  const LADDERS: Array<[string, string, string, string[]]> = [
    [
      "first under an empty item, another after it: the words take the empty one's place, then go on",
      `- Plan\n- \n  - Alpha\n    - Child\n  - Bravo${END}`,
      "Alpha",
      [
        `- Plan\n- Alpha\n  - Child\n  - Bravo${END}`,
        `- Plan\n  Alpha\n  - Child\n  - Bravo${END}`,
        `- PlanAlpha\n  - Child\n  - Bravo${END}`,
      ],
    ],
    [
      "above an empty item: a blank line keeps the words from being a heading",
      `- Words\n- \n- Next${END}`,
      "Words",
      [`Words\n\n- \n- Next${END}`],
    ],
  ];
  for (const [i, [name, note, words, steps]] of LADDERS.entries())
    test(name, async () => {
      const w = await watchedPage(h);
      try {
        await openNote(h, w.page, `Backspace beside empty ${i}.md`, note);
        await placeCursor(w.page, note.indexOf(words));
        for (const want of steps) {
          await w.page.keyboard.press("Backspace");
          await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(want);
          await settled(w.page);
          const heading = await w.page.evaluate(
            () => !!document.querySelector(".live-editor .cm-lp-h"),
          );
          expect(heading).toBe(false);
        }
        for (const want of [...steps.slice(0, -1).reverse(), note]) {
          await w.page.keyboard.press(`${MOD}+z`);
          await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(want);
        }
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    }, 60_000);

  test("Delete from the empty item, and selecting the words, get out of it too", async () => {
    const w = await watchedPage(h);
    const note = LADDERS[0]?.[1] as string;
    try {
      await openNote(h, w.page, "Delete beside empty.md", note);
      await placeCursor(w.page, "- Plan\n- ".length);
      await w.page.keyboard.press("Delete");
      const joined = `- Plan\n- Alpha\n  - Child\n  - Bravo${END}`;
      await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(joined);
      await w.page.keyboard.press(`${MOD}+z`);
      await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(note);
      await placeCursor(w.page, note.indexOf("Alpha"));
      for (let k = 0; k < "Alpha".length; k++) await w.page.keyboard.press("Shift+ArrowRight");
      await w.page.keyboard.press("Backspace");
      await expect
        .poll(() => editorText(w.page), { timeout: 5_000 })
        .toBe(note.replace("Alpha", ""));
      await w.page.keyboard.press(`${MOD}+z`);
      await expect.poll(() => editorText(w.page), { timeout: 5_000 }).toBe(note);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
