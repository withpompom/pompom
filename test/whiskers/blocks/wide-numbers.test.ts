// A list's wide numbers (the user, 19 December 2026): 18. to 23. lost part of their first figure on
// the left. A number grows to the left from its words, past the text column's edge, and the editor's
// scroller cut what stood outside it. Each number is measured against every box that clips, up to
// and with the card. Rule 14.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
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

const list = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${from + i}. item ${from + i}`).join("\n");
const CASES: Array<[string, string]> = [
  ["8 to 11", list(8, 11)],
  ["18 to 23", list(18, 23)],
  ["98 to 101", list(98, 101)],
  ["998 to 1001", list(998, 1001)],
  ["quoted", list(18, 21).replace(/^/gm, "> ")],
];
/** Items under a wide number, two levels of them: each level has its own text edge. */
const NESTED = "17. item\n18. item\n    1. item\n    2. item\n        101. item\n19. item";

/** The numbers cut on the left, the words' left edges, and how far the editor scrolls sideways. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const cut: string[] = [];
    const marks = [...document.querySelectorAll<HTMLElement>(".live-editor .cm-lp-listmark")];
    for (const mark of marks) {
      // The number is drawn by ::before, its right edge at its mark's.
      const left =
        mark.getBoundingClientRect().right - parseFloat(getComputedStyle(mark, "::before").width);
      if (!Number.isFinite(left)) cut.push(`${mark.dataset.label}: not measured`);
      for (let n = mark.parentElement; n; n = n.parentElement) {
        const over = n.getBoundingClientRect().left - left;
        if (getComputedStyle(n).overflowX !== "visible" && over > 0.5)
          cut.push(`${mark.dataset.label} cut by ${over.toFixed(1)} px at ${n.className}`);
        if (n.classList.contains("note-card")) break;
      }
    }
    const words = [...document.querySelectorAll(".live-editor .cm-line.cm-lp-li")].map((line) => {
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        const at = t.textContent?.indexOf("item") ?? -1;
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(t, at);
        range.setEnd(t, at + 1);
        return Math.round(range.getBoundingClientRect().left);
      }
      return -1;
    });
    const s = document.querySelector<HTMLElement>(".live-editor .cm-scroller");
    const column = document.querySelector(".live-editor .cm-content");
    // Where the note's plain words start: the editor's own box, which the scroller's room never moves.
    const editor = document.querySelector(".live-editor .cm-editor")?.getBoundingClientRect().left;
    const shifted = (column?.getBoundingClientRect().left ?? -1) - (editor ?? 0);
    return {
      shifted,
      marks: marks.length,
      cut,
      words,
      sideways: s ? s.scrollWidth - s.clientWidth : -1,
    };
  });

describe("a list's wide numbers (19 December 2026)", () => {
  test.each([1280, 390])(
    "are seen whole at %i px",
    async (width) => {
      const w = await watchedPage(h);
      const { page } = w;
      await page.setViewportSize({ width, height: 900 });
      const failures: string[] = [];
      for (const [name, text] of CASES) {
        const note = `Intro\n\n${text}\n\nEnd\n`;
        await openNote(h, page, `Wide ${width} ${name}.md`, note);
        for (const place of ["Intro", "item"]) {
          await placeCursor(page, note.indexOf(place));
          await settled(page);
          const m = await measure(page);
          const at = `${name}, caret at ${place}`;
          if (m.marks !== text.split("\n").length) failures.push(`${at}: ${m.marks} numbers drawn`);
          failures.push(...m.cut.map((c) => `${at}: ${c}`));
          // One text edge for every item, whatever its number's width.
          if (new Set(m.words).size !== 1 || m.words[0] === -1)
            failures.push(`${at}: words start at ${m.words.join(", ")}`);
          // And the words are not moved by the room made for the numbers.
          if (Math.abs(m.shifted) > 0.5) failures.push(`${at}: the words moved ${m.shifted} px`);
          if (m.sideways > 1) failures.push(`${at}: scrolls sideways by ${m.sideways} px`);
        }
      }
      await openNote(h, page, `Wide ${width} nested.md`, `Intro\n\n${NESTED}\n\nEnd\n`);
      await settled(page);
      const m = await measure(page);
      if (m.marks !== 6) failures.push(`nested: ${m.marks} numbers drawn`);
      failures.push(...m.cut.map((c) => `nested: ${c}`));
      expect([...failures, ...w.problems]).toEqual([]);
      await page.close();
    },
    120_000,
  );

  test("a tap just left of a line still puts the caret on it, at rest and while writing", async () => {
    const phone = await h.browser.newContext({
      viewport: { width: 390, height: 800 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await phone.newPage();
    await page.goto(h.server.signInUrl());
    const note = "First words\n\nSecond words\n\nThird words\n";
    await openNote(h, page, "Wide tap.md", note);
    const tapLeftOf = async (words: string) => {
      const box = await page.locator(".live-editor .cm-line", { hasText: words }).boundingBox();
      if (!box) throw new Error(`no line: ${words}`);
      await page.touchscreen.tap(box.x - 12, box.y + box.height / 2);
    };
    const line = () =>
      page.evaluate(() => {
        const v = (
          document.querySelector(".live-editor") as HTMLElement & {
            liveView: {
              hasFocus: boolean;
              state: {
                selection: { main: { head: number } };
                doc: { lineAt(n: number): { text: string } };
              };
            };
          }
        ).liveView;
        return v.hasFocus ? v.state.doc.lineAt(v.state.selection.main.head).text : "at rest";
      });
    expect(await line()).toBe("at rest");
    await tapLeftOf("Second words");
    await expect.poll(line, { timeout: 5000 }).toBe("Second words");
    await tapLeftOf("Third words");
    await expect.poll(line, { timeout: 5000 }).toBe("Third words");
    await phone.close();
  }, 60_000);
});
