// Settings' Updates row reads as it is now (by hand on the 2019 Air, 23 November 2026: the row
// said "0.1.0-alpha.29 is out; Pompom installs it at its first daily check after about 20 hours
// from now" while the Air ran alpha.29, installed by hand; "make it more clear and intuitive").
// The server under test is not an install of Pompom's own, so it has no update record: the row's
// answer is the one `update status` gives for the Air's own record, worked out by core's own
// updateLine, and the check is that the row shows that one line and nothing older. The words for
// every state are checked in packages/core/src/update/update-line.test.ts.
// WHISKERS_SHOTS=<folder> keeps the row in light and dark, for the user.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { updateLine } from "../../../packages/core/src/update/updater.ts";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const CHECKED = Date.UTC(2026, 10, 22, 14, 0);
// The Air's record: written by alpha.28's check, read by alpha.29 after the install by hand.
const AIR = {
  serials: {},
  accepted: {},
  rejected: [],
  lastCheck: CHECKED,
  said: "0.1.0-alpha.29 is out; Pompom installs it at its first daily check after about 20 hours from now.",
  spread: { version: "0.1.0-alpha.29", at: CHECKED + 20 * 60 * 60 * 1000 },
};

describe("Settings' Updates row (23 November 2026)", () => {
  test("after an install by hand: up to date, in one line, never the older news", async () => {
    const said = updateLine(AIR, "0.1.0-alpha.29", CHECKED + 60 * 60 * 1000);
    expect(said).toBe("Up to date: 0.1.0-alpha.29.");
    const w = await watchedPage(h);
    try {
      await w.page.route("**/api/update/status", (route) =>
        route.fulfill({
          json: {
            updates: true,
            own: true,
            version: "0.1.0-alpha.29",
            host: "github.com",
            said,
            checked: CHECKED,
            calls: [],
          },
        }),
      );
      await w.page.goto(`${h.server.url}/#/settings/keep-updated`);
      const row = w.page.locator('[data-setting-id="keep-updated"] [role="status"]');
      await expect.poll(() => row.textContent(), { timeout: 15_000 }).toMatch(/^Up to date/);
      expect(await row.textContent()).toMatch(
        /^Up to date: 0\.1\.0-alpha\.29\. Checked \d{1,2} Nov(, | at )\d{2}:\d{2}\.$/,
      );
      // The row's own line is behind its "i" (24 November 2026: "how about removing the first
      // line"): not on screen, still the switch's description, and first in the "i".
      const item = w.page.locator('[data-setting-id="keep-updated"]');
      const promise = "Checks once a day for a new version. Nothing else is sent.";
      // Kept for screen readers in a one-pixel box: nothing of it shows.
      const box = await item.locator(".settings-item-line").boundingBox();
      expect(box === null || (box.width <= 1 && box.height <= 1)).toBe(true);
      expect(await item.getByRole("switch").getAttribute("aria-describedby")).toBe(
        "setting-keep-updated-line",
      );
      const where = item.locator(".settings-where");
      expect(await where.isVisible()).toBe(false);
      const shots = process.env.WHISKERS_SHOTS;
      const shoot = async (name: string) => {
        if (!shots) return;
        for (const scheme of ["light", "dark"] as const) {
          await w.page.emulateMedia({ colorScheme: scheme });
          await item.screenshot({ path: join(shots, `updates-row-${name}${scheme}.png`) });
        }
      };
      await shoot("");
      await item.getByRole("button", { name: "Where Keep Pompom up to date is kept" }).click();
      await expect.poll(() => where.isVisible()).toBe(true);
      expect((await where.textContent())?.startsWith(promise)).toBe(true);
      await shoot("i-open-");
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});
