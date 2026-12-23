// "Echoed in the last 7 days" in Today's Echoes card: the user opened its list and could not fold it again
// (by hand, 23 November 2026). Hand-checks plan 3c, kind 3, first case: what opens closes again by
// the same control and by the keyboard, and the choice is remembered for this viewer.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the Echoes card's last 7 days fold both ways (23 November 2026)", () => {
  test("the label folds and opens the list, by click and by keyboard, remembered", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      const now = Date.now();
      const filed = [24, 23, 22, 21, 20, 19, 18].map((change, i) => ({
        change,
        at: now - 3_600_000 * (i + 1),
        days: ["Daily/x.md"],
        notes: ["Robot arm.md"],
        paragraphs: 1,
        first: `Echoed words ${change}`,
        private: false,
      }));
      await page.route(/\/api\/file\/list/, (route) =>
        route.fulfill({ json: { waiting: [], changed: 0, filed } }),
      );
      await page.goto(`${h.server.url}/#/`);
      await page.reload();
      await settled(page, 30_000);
      const card = page.locator(".filing-card:has(#filing-heading)");
      const fold = card.getByRole("button", { name: "Echoed in the last 7 days · 7 passages" });
      const rows = card.locator(".filing-foot-list li");
      await expect.poll(() => fold.getAttribute("aria-expanded"), { timeout: 15_000 }).toBe("true");
      await expect.poll(() => rows.count()).toBe(5);

      // Show 2 more opens; Show fewer closes again.
      await card.getByRole("button", { name: "Show 2 more" }).click();
      await expect.poll(() => rows.count()).toBe(7);
      await card.getByRole("button", { name: "Show fewer" }).click();
      await expect.poll(() => rows.count()).toBe(5);

      // The label folds it, its chevron turning.
      await fold.click();
      await expect.poll(() => fold.getAttribute("aria-expanded")).toBe("false");
      expect(await rows.count()).toBe(0);
      expect(await fold.locator("svg").getAttribute("class")).not.toBe("open");

      // Remembered for this viewer.
      await page.reload();
      await settled(page, 30_000);
      await expect
        .poll(() => fold.getAttribute("aria-expanded"), { timeout: 15_000 })
        .toBe("false");

      // And opened again from the keyboard.
      await fold.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => fold.getAttribute("aria-expanded")).toBe("true");
      await expect.poll(() => rows.count()).toBe(5);
      await fold.focus();
      await page.keyboard.press("Space");
      await expect.poll(() => fold.getAttribute("aria-expanded")).toBe("false");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
