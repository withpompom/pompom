// A long table draws whole when its note opens: header, every row, links and emoji in its cells,
// dates drawn as dates (29 November 2026, trying alpha.31: a note of one 20-row table
// opened with no table at all; the page had been loaded before the install swapped the server under
// it, and Cmd-R brought the table back). The drawn table is checked here, wide and narrow (cards).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const NOTE = "Garden jobs.md";
const day = (years: number, i: number) => {
  const d = new Date(Date.UTC(2031 + years, i % 12, 1 + i));
  return d.toISOString().slice(0, 10);
};
const ICONS = ["🌱", "🪴", "🌻", "🍅", "🐝", "🌳"];
const rows = Array.from({ length: 20 }, (_, i) => {
  const name = i % 5 === 0 ? `[[Bed ${i}]]` : `${ICONS[i % ICONS.length]} Job ${i} - plot`;
  return `| ${name} | ${day(i % 9, i)} | ${["Sow", "Water", "Prune", "Pick"][i % 4]} | ${i % 3 ? `P${1000 + i}` : ""} |`;
});
const TEXT = [
  "---",
  "id: garden-jobs",
  "icon: 🌱",
  "---",
  "",
  "# Garden jobs",
  "",
  "| Job | When | What | Plot |",
  "| --- | --- | --- | --- |",
  ...rows,
  "",
].join("\n");

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ notes: { "Bed 0.md": "# Bed 0\n" } });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("a long table draws whole when its note opens (29 November 2026)", () => {
  for (const width of [1280, 420]) {
    test(`at ${width} px wide`, async () => {
      const w = await watchedPage(h);
      const { page } = w;
      try {
        await page.setViewportSize({ width, height: 800 });
        await openNote(h, page, NOTE, TEXT);
        await settled(page);
        // Drawn within a few seconds of opening, not at the first look: a slow machine's render can
        // land after the page settles (first seen on Windows, 1 December 2026). A table that never
        // draws, the bug, still fails here.
        await expect
          .poll(
            () => page.evaluate(() => !!document.querySelector(".cm-content .cm-lp-drawn-table")),
            { timeout: 5_000 },
          )
          .toBe(true);
        const drawn = await page.evaluate(() => {
          const t = document.querySelector(".cm-content .cm-lp-drawn-table");
          const raw = [...document.querySelectorAll(".cm-content .cm-line")].filter((l) =>
            (l.textContent ?? "").trimStart().startsWith("|"),
          ).length;
          return {
            table: !!t,
            text: t?.textContent ?? "",
            rows: t ? t.querySelectorAll("tbody tr").length : 0,
            raw,
          };
        });
        expect(drawn.table, "the table is drawn").toBe(true);
        // Seen, not only in the page: nothing fades it out for good (a-table-fixes' veil rule once
        // held every drawn block at opacity 0, 29 November 2026). A short fade-in is allowed.
        await expect
          .poll(
            async () =>
              await page.evaluate(() => {
                let o = 1;
                for (
                  let e: Element | null = document.querySelector(".cm-content .cm-lp-drawn-table");
                  e;
                  e = e.parentElement
                )
                  o *= Number(getComputedStyle(e).opacity);
                return o;
              }),
            { timeout: 3_000 },
          )
          .toBeGreaterThan(0.99);
        expect(drawn.raw, "no line of the table's Markdown shows").toBe(0);
        for (const i of [1, 11, 19]) expect(drawn.text).toContain(`Job ${i} - plot`);
        expect(drawn.text).toContain("Bed 15");
        expect(drawn.rows, "every row, as a row or a card").toBe(20);
        expect(w.problems).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);
  }
});
