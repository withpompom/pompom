// A note's icon never moves its name (9 December 2026: in Daily a day with an icon had its
// name pushed aside, as only rows at the folder's own depth kept a place for one).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

// Two days of one month long past, never today's.
const PLAIN = "Daily/2025-03-04.md";
const ICON = "Daily/2025-03-05.md";
const TOP = "Garden.md";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes: {
      [PLAIN]: "A plain day.\n",
      [ICON]: "---\nicon: 🎉\n---\n\nA day with an icon.\n",
      [TOP]: "---\nicon: 🌱\n---\n\nBeans by the wall.\n",
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("names in Files start at one place, with an icon or without (9 December 2026)", () => {
  test("two days of one month in Daily, one with an icon", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      // Each page opens with the column shut (the harness).
      await page.locator(".left-toggle").click();
      await page.getByRole("tab", { name: "Files", exact: true }).click();
      const row = (id: string) => page.locator(`.files-row[data-id="${id}"]`);
      const day = (path: string) => page.locator(`.files-row[data-path="${path}"]`);
      // Opened by its chevron, each only while shut, so nothing else is chosen.
      for (const [id, inside] of [
        ["f:Daily", row("v:Daily/2025")],
        ["v:Daily/2025", row("v:Daily/2025-03")],
        ["v:Daily/2025-03", day(ICON)],
      ] as const) {
        await row(id).waitFor({ timeout: 15_000 });
        if ((await inside.count()) === 0) await row(id).locator(".files-chev").click();
        await inside.waitFor({ timeout: 10_000 });
      }
      await expect.poll(() => day(ICON).locator(".row-icon").textContent()).toBe("🎉");
      const x = async (path: string) => (await day(path).locator(".files-name").boundingBox())?.x;
      const plain = await x(PLAIN);
      expect(plain).toBeGreaterThan(0);
      expect(await x(ICON)).toBe(plain);
      // The open note's mark moves its name no more than an icon does.
      await day(PLAIN).click();
      await expect.poll(() => day(PLAIN).getAttribute("class")).toContain("cur");
      expect(await x(PLAIN)).toBe(plain);
      // At the top level the mark, 3 px at the row's left edge, never touches the icon (Stream C saw
      // it do so in a picture, 14 December 2026).
      await day(TOP).click();
      await expect.poll(() => day(TOP).getAttribute("class")).toContain("cur");
      const edge = (await day(TOP).boundingBox())?.x ?? Number.NaN;
      const icon = (await day(TOP).locator(".row-icon").boundingBox())?.x ?? Number.NaN;
      expect(icon - edge).toBeGreaterThanOrEqual(5);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
