// A list item with items under it, its words deleted, leaves no phantom room (the user found it by hand,
// 3 December 2026: under a task, a nested bullet with three items under it; with its words gone,
// a tall empty gap stood above the three items, a guide ran down beside them under nothing, and
// another gap below them before the next item). One Backspace past the words took the marker and
// left an empty plain line of the task, a blank line that made Markdown read the whole list as
// loose (docs/list-writing-plan.md, section 3.4: on an empty item the whole line goes).
// The whole kind: for a bullet, a numbered item and a task, each the first item of a nested list
// with items under it, typed away key by key with Backspace: with the words gone, the item is one
// line high, its marker (a task's box) still drawn, its items straight under it; one more
// Backspace (two for a task: the box, then the marker) takes the line, and the items sit straight
// under the parent, the next item straight under them, no blank line left in the file. Rule 15.
import type { BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

// Each case: its name, the note, and how many Backspaces past the words take the item's line.
const CASES: Array<[string, string, number]> = [
  [
    "a bullet under a task (the user's)",
    "- [ ] Task words\n  - Pages\n    - Alpha\n    - Bravo\n    - Charlie\n- Still worth doing\n",
    1,
  ],
  [
    "a bullet under a bullet, a sibling after",
    "- Task words\n  - Pages\n    - Alpha\n    - Bravo\n    - Charlie\n  - Still worth doing\n",
    1,
  ],
  [
    "a numbered item under a number",
    "1. Task words\n   1. Pages\n      - Alpha\n      - Bravo\n      - Charlie\n   2. Still worth doing\n",
    1,
  ],
  [
    "a task under a task",
    "- [ ] Task words\n  - [ ] Pages\n    - Alpha\n    - Bravo\n    - Charlie\n- Still worth doing\n",
    2,
  ],
];

const MARKER = ".cm-lp-hangmark:not(.cm-lp-lead), .cm-lp-bullet, .cm-lp-task, .cm-lp-listmark";

/** Tops of the words' first letters, in page pixels, and the caret's line: its height and marker. */
const measure = (page: Page) =>
  page.evaluate((marker) => {
    const root = document.querySelector(".live-editor .cm-content");
    const top = (words: string): number | null => {
      if (!root) return null;
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        const at = (t.textContent ?? "").indexOf(words);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(t, at);
        range.setEnd(t, at + 1);
        return range.getBoundingClientRect().top;
      }
      return null;
    };
    const v = (
      document.querySelector(".live-editor") as unknown as {
        liveView: {
          state: { selection: { main: { head: number } } };
          domAtPos(p: number): { node: Node };
        };
      }
    ).liveView;
    let line: Node | null = v.domAtPos(v.state.selection.main.head).node;
    while (line && !(line instanceof HTMLElement && line.classList.contains("cm-line")))
      line = line.parentNode;
    const el = line as HTMLElement | null;
    const marks = [...(el?.querySelectorAll<HTMLElement>(marker) ?? [])].filter((m) => {
      const r = m.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) return false;
      // A marker drawn by its ::before shows only with a glyph in it.
      if (m.matches(".cm-lp-listmark")) {
        const s = getComputedStyle(m, "::before");
        return !!s.content && s.content !== "none" && /[•◦▪\d]/.test(m.dataset.label ?? "");
      }
      return true;
    });
    return {
      task: top("Task words"),
      alpha: top("Alpha"),
      bravo: top("Bravo"),
      charlie: top("Charlie"),
      still: top("Still worth"),
      caretLine: el ? el.getBoundingClientRect().height : null,
      marked: marks.length > 0,
    };
  }, MARKER);

describe("a list item emptied above its own items leaves no phantom room (3 December 2026)", () => {
  test("bullet, numbered and task parents, typed away with Backspace", async () => {
    const context: BrowserContext = await h.browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(`error: ${e.message}`));
    try {
      await page.goto(h.server.signInUrl());
      await page.waitForFunction(() => "pompomSettled" in window, null, { timeout: 60_000 });
      await settled(page, 30_000);
      const failures: string[] = [];
      let n = 0;
      for (const [name, text, past] of CASES) {
        await openNote(h, page, `Empty parent ${++n}.md`, text);
        await page.evaluate(() => document.fonts.ready);
        await placeCursor(page, text.indexOf("Pages") + "Pages".length);
        for (let i = 0; i < "Pages".length; i++) await page.keyboard.press("Backspace");
        await settled(page);
        const near = (a: number | null, b: number | null, want: number) =>
          a !== null && b !== null && Math.abs(b - a - want) <= 4;
        // With its words gone: one line high, its marker drawn, its items straight under it.
        const e = await measure(page);
        const say = (stage: string, got: unknown) =>
          `empty parent · ${name} · ${stage}: ${JSON.stringify(got)}`;
        const step = e.alpha !== null && e.bravo !== null ? e.bravo - e.alpha : null;
        if (!step || step <= 0) failures.push(say("emptied", e) + ": items not found");
        else {
          if (!e.marked) failures.push(`${say("emptied", e)}: no marker drawn on the empty item`);
          if (e.caretLine === null || Math.abs(e.caretLine - step) > 4)
            failures.push(`${say("emptied", e)}: the empty item is not one line high`);
          if (!near(e.task, e.alpha, 2 * step))
            failures.push(`${say("emptied", e)}: room above the items is not one empty line`);
          if (!near(e.charlie, e.still, step))
            failures.push(`${say("emptied", e)}: room below the items`);
        }
        // One Backspace more (a task's box first): the line goes, nothing left in its place.
        for (let i = 0; i < past; i++) await page.keyboard.press("Backspace");
        await settled(page);
        const r = await measure(page);
        const now = (await editorText(page)) ?? "";
        if (/\n[ \t>]*\n/.test(now))
          failures.push(
            `${say("removed", r)}: a blank line left in the file ${JSON.stringify(now)}`,
          );
        if (!step) continue;
        if (!near(r.task, r.alpha, step))
          failures.push(`${say("removed", r)}: room between the parent and the items`);
        if (!near(r.charlie, r.still, step))
          failures.push(`${say("removed", r)}: room below the items`);
      }
      expect(failures).toEqual([]);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  }, 180_000);
});
