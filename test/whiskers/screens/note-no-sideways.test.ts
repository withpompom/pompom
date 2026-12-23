// A note never scrolls sideways (a bug found by the user, 28 November 2026, through Desk, with a
// picture): a note with a wide three-column table near its end, lists with inline code and long
// names showed a horizontal scrollbar at the foot of the page card, the width of the text column:
// the editor's scroller was a few pixels wider than its box. Checked at desktop and phone widths,
// light and dark, with the table drawn and with the cursor in it.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const LONG = "averyveryverylongunbrokenidentifierthatkeepsgoingwithoutanyspaceatall";
const NOTE = [
  "# Wide things",
  "",
  "Some ordinary words before the lists, long enough to wrap across the whole column of the note.",
  "",
  "- Run `pnpm exec vitest run test/whiskers/screens/note-no-sideways.test.ts --reporter=dot`",
  "- A name like Kowalczykowski-Abernathy or Wiśniewska-Brzęczyszczykiewicz in the middle",
  `- An unbroken one: ${LONG}`,
  "  - nested with `inline.code.that.has.no.spaces.anywhere.in.it.at.all()`",
  "",
  `A bare link: https://example.com/a/very/long/path/that/never/breaks/${LONG}?q=1&r=2`,
  "",
  "中文和 English 混排的一段文字，看看它在窄屏上是否会把页面撑宽。",
  "",
  "| What | Where | Why |",
  "| --- | --- | --- |",
  `| A cell with quite a few words in it so the column wants room | \`${LONG}\` | Because the third column also has a long explanation that wraps |`,
  "| Short | Shorter | Short too |",
  `| ${LONG} | More words in the middle column than fit | End |`,
  "",
  "After the table.",
  "",
].join("\n");

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("a note never scrolls sideways (28 November 2026)", () => {
  for (const [width, height] of [
    [1280, 900],
    [390, 844],
  ] as const) {
    for (const scheme of ["light", "dark"] as const) {
      test(`at ${width} px, ${scheme}`, async () => {
        const w = await watchedPage(h);
        try {
          await w.page.setViewportSize({ width, height });
          await w.page.emulateMedia({ colorScheme: scheme });
          await openNote(h, w.page, "Wide things.md", NOTE);
          await w.page.locator(".live-editor table").first().waitFor({ timeout: 10_000 });
          await settled(w.page);
          const over = () =>
            w.page.evaluate(() => {
              const out: string[] = [];
              for (const el of document.querySelectorAll<HTMLElement>(
                ".live-editor .cm-scroller, .note-layout, main, body",
              )) {
                const extra = el.scrollWidth - el.clientWidth;
                if (extra > 0) out.push(`${el.className || el.tagName}: ${extra}px`);
              }
              const box = document
                .querySelector(".live-editor .cm-scroller")
                ?.getBoundingClientRect();
              if (box && out.length)
                for (const e of document.querySelectorAll<HTMLElement>(
                  ".live-editor .cm-scroller *",
                )) {
                  const r = e.getBoundingClientRect();
                  if (r.width && r.right > box.right + 0.5)
                    out.push(
                      `past: ${e.tagName}.${e.className} ${Math.round(r.right - box.right)}`,
                    );
                }
              return out;
            });
          expect(await over()).toEqual([]);
          // The cursor in the table's last row: the table shown as it is edited still fits.
          await w.page.locator(".live-editor table td").last().click();
          await settled(w.page);
          expect(await over()).toEqual([]);
          expect(w.problems).toEqual([]);
        } finally {
          await w.page.close();
        }
      }, 90_000);
    }
  }
});
