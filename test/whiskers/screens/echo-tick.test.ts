// An echoed task ticked in its day showed in its topic note as an empty grey box (found by the
// user, 5 December 2026). The box was ticked; its tick was a data: picture, which the page's own
// policy refuses (img-src 'self'), so what showed was an ink box with no tick. Here the task is
// ticked in its day, as the user did, and the topic's echo must show it ticked, its tick drawn, within
// a second of coming back, with nothing refused on the way: on the page as Pompom's server serves
// it, under its own policy, and in the printout too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { editorText, type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const DAY = "Daily/2026-11-20.md";
const DAY_TEXT = "- [ ] Plan the lanes for the cloud Mac ^lanes\n";
const TOPIC = "Lanes plan.md";
const TOPIC_TEXT = "How the lanes run.\n\n![[Daily/2026-11-20#^lanes]]\n";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ notes: { [DAY]: DAY_TEXT, [TOPIC]: TOPIC_TEXT } });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

/** How many clearly different colours the box's middle is drawn in: a tick on ink makes two. */
async function coloursIn(box: Locator): Promise<number> {
  const png = PNG.sync.read(await box.screenshot());
  const seen: number[][] = [];
  const { width, height, data } = png;
  for (let y = Math.floor(height * 0.25); y < Math.ceil(height * 0.75); y++)
    for (let x = Math.floor(width * 0.25); x < Math.ceil(width * 0.75); x++) {
      const i = (y * width + x) * 4;
      const c = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
      if (!seen.some((s) => s.reduce((d, v, k) => d + Math.abs(v - (c[k] ?? 0)), 0) < 120))
        seen.push(c);
    }
  return seen.length;
}

/** Image loads the page's policy refused, as the page heard of them. */
const refused = (page: Page) =>
  page.evaluate(() => (window as unknown as { refusedLoads?: string[] }).refusedLoads ?? []);

describe("an echoed task ticked in its day shows ticked in its topic (5 December 2026)", () => {
  test("tick in the day, come back: the echo's box is ticked, its tick drawn, within 1 s", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      // The page as served, under the server's own policy: pictures from Pompom's files only.
      const served = await page.request.get(`${h.server.url}/`);
      const policy = served.headers()["content-security-policy"] ?? "";
      expect(policy).toMatch(/(^|; )img-src 'self'(;|$)/);
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { refusedLoads: string[] }).refusedLoads = seen;
        document.addEventListener("securitypolicyviolation", (e) =>
          seen.push(`${e.violatedDirective} ${e.blockedURI.slice(0, 40)}`),
        );
      });
      await page.evaluate((hash) => {
        location.hash = hash;
      }, hashOf(TOPIC));
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(TOPIC_TEXT);
      await settled(page);
      const echoBox = page.locator(".live-editor .embed-day input[type=checkbox]");
      await expect.poll(() => echoBox.count(), { timeout: 10_000 }).toBe(1);
      expect(await echoBox.isChecked()).toBe(false);

      // Into the day by the echo's own caption, as the user went.
      await page
        .locator(".live-editor .embed-day-caption a", { hasText: "Edit in that day" })
        .click();
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(DAY_TEXT);
      await settled(page);
      await page.locator(".live-editor input.cm-lp-task").first().click();
      const ticked = DAY_TEXT.replace("- [ ]", "- [x]");
      await expect.poll(() => editorText(page)).toBe(ticked);
      await expect
        .poll(() => readFileSync(join(h.vault, DAY), "utf8"), { timeout: 10_000 })
        .toBe(ticked);

      // Back to the topic: ticked there within a second, and drawn with its tick.
      await page.goBack();
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(TOPIC_TEXT);
      await expect
        .poll(() => page.locator(".live-editor .embed-day input[type=checkbox]:checked").count(), {
          timeout: 1_000,
          intervals: [50],
        })
        .toBe(1);
      await settled(page);
      await page.locator(".live-editor .embed-day input[type=checkbox]").scrollIntoViewIfNeeded();
      const echoed = page.locator(".live-editor .embed-day input[type=checkbox]");
      expect(await coloursIn(echoed)).toBeGreaterThan(1);
      // For the user's eye (POMPOM_SHOTS names a folder): the ticked echo in light and dark.
      if (process.env.POMPOM_SHOTS)
        for (const scheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.waitForTimeout(200);
          expect(await coloursIn(echoed)).toBeGreaterThan(1);
          await page.locator(".live-editor .embed-day").screenshot({
            path: join(process.env.POMPOM_SHOTS, `echo-tick-${scheme}.png`),
          });
        }

      // On paper: the print copy's ticked box is a black outline with a black tick on the white
      // page, never a tick that needs a background, which a browser leaves out of a print. In dark
      // too (by the system, and by Pompom's own choice): the theme's ink is near-white there, and
      // a print in it drew the box and tick invisible on white paper (review, 6 December 2026).
      const printed = page.locator(".print-copy .embed-day input[type=checkbox]:checked");
      const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ media: "print", colorScheme: scheme });
        await page.evaluate(
          (t) => {
            if (t) document.documentElement.dataset.theme = t;
            else delete document.documentElement.dataset.theme;
          },
          scheme === "dark" ? "dark" : theme,
        );
        await expect.poll(() => printed.count(), { timeout: 10_000 }).toBe(1);
        const paper = await printed.evaluate((b) => {
          const tick = getComputedStyle(b, "::before");
          return {
            background: getComputedStyle(b).backgroundColor,
            boxColour: getComputedStyle(b).borderTopColor,
            content: tick.content,
            tickColour: tick.borderRightColor,
            tickWidth: Number.parseFloat(tick.borderRightWidth),
          };
        });
        expect(paper.background, scheme).toBe("rgba(0, 0, 0, 0)");
        expect(paper.boxColour, scheme).toBe("rgb(0, 0, 0)");
        expect(paper.content, scheme).not.toBe("none");
        expect(paper.tickColour, scheme).toBe("rgb(0, 0, 0)");
        expect(paper.tickWidth, scheme).toBeGreaterThan(0);
        expect(await coloursIn(printed), scheme).toBeGreaterThan(1);
        if (process.env.POMPOM_SHOTS)
          await page
            .locator(".print-copy .embed-day")
            .screenshot({ path: join(process.env.POMPOM_SHOTS, `echo-tick-print-${scheme}.png`) });
      }
      await page.evaluate((t) => {
        if (t) document.documentElement.dataset.theme = t;
        else delete document.documentElement.dataset.theme;
      }, theme);
      await page.emulateMedia({ media: "screen" });
      expect(await refused(page)).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);
});
