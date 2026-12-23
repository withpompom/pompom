// The first frame is drawn in Pompom's own fonts (27 November 2026, through Desk: "When [I]
// open [the] web app, the text in [the] note and some other interface starts as a bigger font
// size, then become[s] small within a second"). The page drew before Newsreader and IBM Plex Sans
// had loaded: the words were set in the next font of each stack (PingFang SC's wide Latin for the
// note), the note's 80ch measure was counted in it (842 px against 816), and all of it jumped as the
// fonts swapped in. Here the fonts are held back 300 ms, as a cold open's are: the first frame
// must already show the settled sizes.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const sizes = (page: import("playwright").Page) =>
  page.evaluate(() => {
    const box = (sel: string) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? `${Math.round(r.width)}x${Math.round(r.height)}` : "none";
    };
    return {
      newsreader: document.fonts.check('400 18px "Newsreader"', "Aa0"),
      plex: document.fonts.check('400 14px "IBM Plex Sans"', "Aa0"),
      line: box(".live-editor .cm-line:not(.cm-lp-blank)"),
      bar: box(".command-bar"),
      crumbs: box(".crumbs"),
    };
  });

describe("fonts first", () => {
  test("a cold open draws its first frame at the settled sizes", async () => {
    const w = await watchedPage(h);
    const page = w.page;
    await page.route(/\.woff2?(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 300));
      await route.continue();
    });
    await page.goto(`${h.server.url}/#/note/World%20models.md`);
    await page.waitForSelector(".live-editor .cm-line:not(.cm-lp-blank)", { state: "attached" });
    const first = await sizes(page);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const after = await sizes(page);
    // The page's first words on screen came after the two fonts most of them use had arrived.
    const order = await page.evaluate(() => {
      const paint = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1;
      const fonts = performance
        .getEntriesByType("resource")
        .filter((e) =>
          /(newsreader|ibm-plex-sans)-latin-400-normal-[^/]*\.woff2$/.test(e.name),
        ) as PerformanceResourceTiming[];
      return { paint, fonts: fonts.length, arrived: Math.max(...fonts.map((e) => e.responseEnd)) };
    });
    expect(order.fonts).toBe(2);
    expect(order.paint, "first words on screen after the fonts arrived").toBeGreaterThanOrEqual(
      order.arrived,
    );
    expect(first.newsreader && first.plex, "fonts loaded before the note").toBe(true);
    expect(first).toEqual(after);
    expect(w.problems).toEqual([]);
    await page.close();
  }, 60_000);
});
