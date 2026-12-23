// A place to write above whatever starts a note's words (2 December 2026, by hand: a note whose
// words were only its Echoes section gave no caret above it; the user's 20 October rule, a click above the
// first line puts the cursor before whatever it holds). The whole kind (docs/hand-checks-plan.md):
// for each block that can start the words under the note's properties (the Echoes section, a
// divider, a table, a picture, code, a callout, an embed), a click in the room above it shows the
// cursor above it, and what is typed there becomes a paragraph of its own before it, the block
// untouched. For the Echoes heading, a click in the room it draws above its words does the same.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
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

const PROPS = "---\ntags: [first]\n---\n";
const ECHOES = "---\ndays_section: Echoes from your daily notes\n---\n";
const SECTION =
  "## Echoes from your daily notes\n\n### Wednesday, 2 December 2026\n\n![[Daily/2026-09-28]]\n";
// Each case: its name, the note's properties, its words, and where the click goes: above the first
// block (-6 px from its top) or inside it (px from its top, for the Echoes heading's room).
const CASES: Array<[string, string, string, number]> = [
  ["Echoes alone (the user's)", ECHOES, SECTION, -6],
  ["Echoes alone, a click in its room", ECHOES, SECTION, 20],
  ["Echoes after a blank line", ECHOES, `\n${SECTION}`, -6],
  ["a divider", PROPS, "***\n\nAfter.\n", -6],
  ["a table", PROPS, "| A | B |\n| --- | --- |\n| 1 | 2 |\n", -6],
  ["a picture", PROPS, "![[Tall.png]]\n", -6],
  ["code", PROPS, "```js\nconst a = 1;\n```\n", -6],
  ["a callout", PROPS, "> [!note] A callout\n> Words.\n", -6],
  ["an embed", PROPS, "![[Attention]]\n", -6],
];

/** Where the editor's caret is, for a failure's message. */
const caretAt = (page: Parameters<typeof editorText>[0]) =>
  page.evaluate(
    () =>
      (
        document.querySelector(".live-editor") as
          | (HTMLElement & { liveView?: { state: { selection: { main: { head: number } } } } })
          | null
      )?.liveView?.state.selection.main.head ?? null,
  );

describe("a place to write above what starts a note's words (2 December 2026)", () => {
  test("every kind of first block: a click above it, then typing, writes a paragraph before it", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const failures: string[] = [];
    try {
      let n = 0;
      for (const [name, props, words, dy] of CASES) {
        const text = props + words;
        await openNote(h, page, `First block ${++n}.md`, text);
        const box = await page.evaluate(() => {
          const first = [
            ...document.querySelectorAll<HTMLElement>(".live-editor .cm-content > *"),
          ].find(
            (e) => e.getBoundingClientRect().height > 0 && !e.classList.contains("cm-lp-props"),
          );
          const r = first?.getBoundingClientRect();
          return r ? { x: r.left + 40, y: r.top } : null;
        });
        if (!box) {
          failures.push(`${name}: nothing drawn`);
          continue;
        }
        await page.mouse.click(box.x, box.y + dy);
        await settled(page);
        const gap = await page.locator(".live-editor .cm-lp-gap-on").count();
        await page.keyboard.type("Zq");
        await settled(page);
        // The paragraph goes before the block's source; a blank line before it stays where it was.
        const at = props.length + (words.length - words.trimStart().length);
        const want = `${text.slice(0, at)}Zq\n\n${text.slice(at)}`;
        const got = await editorText(page);
        if (!gap) failures.push(`${name}: no cursor above it`);
        if (got !== want)
          failures.push(
            `${name}: wrote ${JSON.stringify(got.slice(props.length - 4, at + 24))} (the whole note: ${JSON.stringify(got)}, the caret at ${await caretAt(page)}, the gap at ${at})`,
          );
        // One Cmd-Z takes the paragraph away and puts the cursor above back, so what is typed next
        // still goes before the block, never into its marks.
        // (A line only: the drawn blocks take their own course after an undo.)
        if (/Echoes|divider/.test(name)) {
          await page.keyboard.press("ControlOrMeta+z");
          await settled(page);
          await page.keyboard.type("Y");
          await settled(page);
          const again = await editorText(page);
          if (again !== `${text.slice(0, at)}Y\n\n${text.slice(at)}`)
            failures.push(
              `${name}: after Cmd-Z wrote ${JSON.stringify(again.slice(props.length - 4, at + 24))}`,
            );
        }
      }
      // A divider or the Echoes heading further down: a click above it is as it was, no cursor above.
      for (const [name, props, words] of [
        ["a divider after words", PROPS, "Words.\n\n***\n\nAfter.\n"],
        ["Echoes after words", ECHOES, `Words.\n\n${SECTION}`],
      ]) {
        await openNote(h, page, `First block ${++n}.md`, props + words);
        const box = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>(
            ".live-editor hr.cm-lp-hr, .live-editor .cm-days-heading",
          );
          const r = el?.getBoundingClientRect();
          return r ? { x: r.left + 40, y: r.top } : null;
        });
        if (!box) {
          failures.push(`${name}: nothing drawn`);
          continue;
        }
        await page.mouse.click(box.x, box.y - 6);
        await settled(page);
        if (await page.locator(".live-editor .cm-lp-gap-on").count())
          failures.push(`${name}: a cursor above it`);
      }
      // Enter at the cursor above a `---` divider, then typing: a paragraph with a blank line before
      // the divider, never a heading underlined by it (review of a-echoes-top, 4 December 2026).
      for (const [name, props] of [
        ["Enter above a --- divider", PROPS],
        ["Enter above a --- divider, no properties", ""],
      ]) {
        const text = `${props}---\n\nAfter.\n`;
        await openNote(h, page, `First block ${++n}.md`, text);
        const box = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>(".live-editor hr.cm-lp-hr");
          const r = el?.getBoundingClientRect();
          return r ? { x: r.left + 40, y: r.top } : null;
        });
        if (!box) {
          failures.push(`${name}: nothing drawn`);
          continue;
        }
        await page.mouse.click(box.x, box.y - 6);
        await settled(page);
        if (!(await page.locator(".live-editor .cm-lp-gap-on").count()))
          failures.push(`${name}: no cursor above it`);
        await page.keyboard.press("Enter");
        await page.keyboard.type("Zq");
        await settled(page);
        const got = await editorText(page);
        if (got !== `${props}Zq\n\n---\n\nAfter.\n`)
          failures.push(`${name}: wrote ${JSON.stringify(got.slice(props.length))}`);
        if (!(await page.locator(".live-editor hr.cm-lp-hr, .live-editor .cm-lp-hr").count()))
          failures.push(`${name}: the divider is gone`);
      }
      expect(failures).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);
});
