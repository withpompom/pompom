// A table's dates say how far off they are in whole years and months, never rounded up (1 December 2026: "yes, go with years and months"), and the longer words never wrap badly: the
// date itself stays on one line, its words stay whole beside it or under it, and nothing reaches
// past the cell or the page, wide and as cards at 390 px, light and dark (Desk, 1 December 2026).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const NOTE = "Renewals.md";
const ahead = (years: number, months: number, days: number) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() + years, d.getMonth() + months, d.getDate() + days);
  return d;
};
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const zh = (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
const far = ahead(3, 7, 10);
const TEXT = [
  "# Renewals",
  "",
  "| What | Renewal date | Notes |",
  "| --- | --- | --- |",
  `| Passport | ${iso(far)} | Ten-year book, keep the old one with it |`,
  `| 护照 | ${zh(far)} | 中文写的日期 |`,
  `| Car cover | ${iso(ahead(0, 1, 15))} | Ring before the date |`,
  `| Old licence | ${iso(ahead(-1, -2, 0))} | Lapsed |`,
  "",
].join("\n");

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("table dates in years and months never wrap badly (1 December 2026)", () => {
  for (const [scheme, width] of [
    ["light", 1280],
    ["dark", 1280],
    ["light", 390],
    ["dark", 390],
  ] as const) {
    test(`${scheme}, ${width} px wide`, async () => {
      const w = await watchedPage(h);
      const { page } = w;
      try {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height: 900 });
        await openNote(h, page, NOTE, TEXT);
        await settled(page);
        await expect
          .poll(() => page.locator(".cm-lp-drawn-table td.cm-table-date").count(), {
            timeout: 10_000,
          })
          .toBe(4);
        const cells = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".cm-lp-drawn-table td.cm-table-date")].map(
            (td) => {
              const text = [...td.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
              const range = document.createRange();
              if (text) range.selectNodeContents(text);
              const tops = new Set(
                [...range.getClientRects()]
                  .filter((r) => r.width > 0)
                  .map((r) => Math.round(r.top)),
              );
              const style = getComputedStyle(td);
              const after = getComputedStyle(td, "::after");
              const line =
                Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
              const box = td.getBoundingClientRect();
              // From the date's own line down: a card's small label above it is not the date's.
              const first = [...range.getClientRects()].find((r) => r.width > 0);
              const top = first ? first.top : box.top + Number.parseFloat(style.paddingTop);
              const bottom = box.bottom - Number.parseFloat(style.paddingBottom);
              return {
                words: td.dataset.until ?? "",
                title: td.title,
                dateLines: tops.size,
                afterContent: after.content,
                afterNowrap: after.whiteSpace,
                lines: (bottom - top) / line,
                overflow: td.scrollWidth - td.clientWidth,
              };
            },
          ),
        );
        if (process.env.POMPOM_SHOTS)
          await page
            .locator(".cm-lp-drawn-table")
            .first()
            .screenshot({
              path: `${process.env.POMPOM_SHOTS}/table-years-${scheme}-${width}.png`,
            });
        const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(cells.map((c) => c.words)).toEqual([
          "in 3 years 7 months",
          "3年7个月后",
          expect.stringMatching(/^in [0-9] weeks$/),
          expect.stringMatching(/ago$/),
        ]);
        for (const c of cells) {
          expect(c.dateLines, `${c.words}: the date on one line`).toBe(1);
          expect(c.afterContent, `${c.words}: the words are drawn`).not.toBe("none");
          expect(c.afterNowrap, `${c.words}: the words stay whole`).toBe("nowrap");
          // Beside the date, or under it at most: never a third line.
          expect(c.lines, `${c.words}: at most two lines`).toBeLessThan(2.6);
          expect(c.overflow, `${c.words}: nothing past the cell`).toBeLessThanOrEqual(1);
          expect(c.title).toMatch(/^[0-9,]+ days? (away|ago)$/);
        }
        if (width >= 1280)
          for (const c of cells)
            expect(c.lines, `${c.words}: one line when wide`).toBeLessThan(1.6);
        expect(scrollW, "no sideways scroll").toBeLessThanOrEqual(width);
        expect(w.problems).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);
  }
});
