// A note's title is drawn whole (25 November 2026, through Desk: the clipping "《智能简史》1：
// 争斗的起源 - 得到APP", two lines, the tops of the first line's Chinese cut off under the folder
// row). The title is a textarea with overflow hidden, 38px / 1.1: Chinese, whose ink rises above
// Newsreader's ascent, overran the line's room and the field cut it. Checked for English, Chinese
// and mixed titles, one line and two, light and dark: the ink of the first line's characters
// starts inside the field, and below the folder row.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const TITLES: Array<[string, string]> = [
  ["English, one line", "Notes on the weekly review"],
  ["Chinese, one line", "智能简史的笔记"],
  ["mixed, two lines", "《智能简史》1：争斗的起源 - 得到APP 的一些摘录和想法"],
  ["Chinese, two lines", "《智能简史》一：争斗的起源，以及我们大脑的五大突破和它们的来历"],
  // No ":" in a title here: on Windows it names a stream of the file, not the file (26 November
  // 2026, the Windows run).
  [
    "English, two lines",
    "A Brief History of Intelligence - Evolution, AI, and the Five Breakthroughs",
  ],
];

describe("a note's title is drawn whole, never cut at its top", () => {
  for (const scheme of ["light", "dark"] as const)
    for (const [name, title] of TITLES)
      test(`${name}, ${scheme}`, async () => {
        const { page, problems } = await watchedPage(h);
        await page.emulateMedia({ colorScheme: scheme });
        await openNote(h, page, `${title}.md`, "Some words.\n");
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        const m = await page.evaluate(() => {
          const f = document.querySelector(".note-title-field") as HTMLTextAreaElement | null;
          if (!f) return null;
          const s = getComputedStyle(f);
          const c = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
          c.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
          const r = f.getBoundingClientRect();
          const lh = Number.parseFloat(s.lineHeight);
          const top = r.top + Number.parseFloat(s.paddingTop);
          // The first line's baseline: the line's room split evenly about the first font's box.
          const first = c.measureText("x");
          const box = first.fontBoundingBoxAscent + first.fontBoundingBoxDescent;
          const baseline = top + (lh - box) / 2 + first.fontBoundingBoxAscent;
          let ascent = 0;
          for (const ch of f.value.slice(0, 40))
            ascent = Math.max(ascent, c.measureText(ch).actualBoundingBoxAscent);
          const row = document.querySelector(".note-topline")?.getBoundingClientRect();
          return {
            lines: Math.round(f.scrollHeight / lh),
            inkTop: baseline - ascent,
            clipTop: r.top,
            rowBottom: row ? row.bottom : null,
            scrolled: f.scrollTop,
            fits: f.scrollHeight <= f.clientHeight,
          };
        });
        expect(m).not.toBeNull();
        if (!m) return;
        expect(m.lines).toBe(/two/.test(name) ? 2 : 1);
        expect(m.scrolled).toBe(0);
        expect(m.fits).toBe(true);
        expect(m.inkTop, "the ink starts inside the field").toBeGreaterThanOrEqual(m.clipTop);
        if (m.rowBottom !== null)
          expect(m.inkTop, "and below the folder row").toBeGreaterThanOrEqual(m.rowBottom);
        expect(problems).toEqual([]);
        await page.close();
      }, 60_000);
});
