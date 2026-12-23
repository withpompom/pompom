// A $ inside inline code is code, never the start of maths: an escape later in the line is hidden
// as any other is, so `62\%` reads "62%" (dot's outside review, relayed on 9 December 2026:
// found-by dot 2026-12-09 product inline-code-dollar-escape). Each line on its own: the review's
// own line, and one with a later $ that could close a formula opened inside the code.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type Harness,
  openNote,
  placeCursor,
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

const LINES = {
  review: "Type `$` then 62\\% in prose.",
  later: "Type `$x` then 62\\% and pay 5$ later.",
};
const NOTE = `# Code and dollars\n\n${LINES.review}\n\n${LINES.later}\n`;

const shown = (page: Page, starts: string) =>
  page.evaluate((starts) => {
    const line = [...document.querySelectorAll(".live-editor .cm-line")].find((l) =>
      (l.textContent ?? "").includes(starts),
    ) as HTMLElement | undefined;
    return line?.innerText ?? null;
  }, starts);

describe("a $ in inline code starts no maths", () => {
  test("at rest and while writing on another line, 62\\% reads 62%", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await openNote(h, page, "Code dollars.md", NOTE);
      for (const state of ["at rest", "writing"]) {
        if (state === "writing") await placeCursor(page, 2);
        await expect
          .poll(() => shown(page, "in prose"), { timeout: 5000, message: `review, ${state}` })
          .toContain("62%");
        expect(await shown(page, "in prose"), `review, ${state}`).not.toContain("\\");
        await expect
          .poll(() => shown(page, "pay 5"), { timeout: 5000, message: `later, ${state}` })
          .toContain("62%");
        expect(await shown(page, "pay 5"), `later, ${state}`).not.toContain("62\\");
      }
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
