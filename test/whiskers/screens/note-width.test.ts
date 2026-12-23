// The note's measure is 80ch wherever it fits (25 November 2026, through Desk: "80ch
// everywhere it fits", and on a laptop the side rail folds so the text really reaches it). At a
// big screen the rail sits beside a note at the full measure; at a laptop's width the rail folds to
// its strip rather than squeeze the text; only a window too narrow for 80ch makes the text narrower,
// and never below 580 px.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const NOTE = `${"A long paragraph of English words that runs well past one line of the measure, so its line is as wide as the measure lets it be. ".repeat(4)}\n\n${"一段很长的中文，写到超过一行，这样它的行就和版心一样宽。".repeat(6)}\n`;

const measure = (page: import("playwright").Page) =>
  page.evaluate(() => {
    const content = document.querySelector(".live-editor .cm-content") as HTMLElement | null;
    if (!content) return null;
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;width:80ch";
    content.appendChild(probe);
    const ch80 = probe.getBoundingClientRect().width;
    probe.remove();
    const lines = [...content.querySelectorAll(".cm-line")].map(
      (l) => l.getBoundingClientRect().width,
    );
    return {
      ch80,
      line: Math.max(...lines),
      fold: document.querySelector<HTMLElement>(".note-layout")?.dataset.fold ?? "",
    };
  });

describe("the note's measure is 80ch wherever it fits", () => {
  for (const [width, expectFold] of [
    [2560, ""],
    [1600, ""],
    [1440, ""],
    [1280, "strip"],
    [1000, "strip"],
  ] as const)
    test(`at ${width} px wide`, async () => {
      const { page, problems } = await watchedPage(h);
      await page.setViewportSize({ width, height: 900 });
      await openNote(h, page, `Width ${width}.md`, NOTE);
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      const m = await measure(page);
      expect(m).not.toBeNull();
      if (!m) return;
      // 80ch of the note's 18 px type is about Rail.tsx's TEXT_MEASURE (816 px on a Mac, 800 on the
      // Linux runner's fonts); the measure itself is held at 815.75 px so every system draws the same.
      expect(m.ch80).toBeGreaterThan(780);
      expect(m.ch80).toBeLessThan(840);
      expect(m.fold).toBe(expectFold);
      if (width >= 1280) expect(m.line, "the full measure").toBeCloseTo(816, 0);
      else {
        expect(m.line).toBeLessThan(816);
        expect(m.line).toBeGreaterThanOrEqual(580);
      }
      // With the rail beside, the text still has its full measure.
      if (m.fold === "") expect(m.line).toBeCloseTo(816, 0);
      expect(problems).toEqual([]);
      await page.close();
    }, 60_000);
});
