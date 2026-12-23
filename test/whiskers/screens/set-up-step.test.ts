// Settings' "Open Markdown files with Pompom" row shows a way forward when what opens Markdown files
// from the system is not set up yet (by hand, 23 November 2026, from a photo of Settings on a
// Mac: "Pompom's app for Finder is not set up on this Mac yet, so it cannot be the default app.",
// and nothing more: "doesn't tell the user how to"). The server under test has no app for Finder,
// desktop entry or launcher of its own, so the row is in that state on every system.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("Settings' default app row says how to set it up (23 November 2026)", () => {
  test("not set up yet: the row names the step, and offers no button that cannot work", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.goto(`${h.server.url}/#/settings/default-app`);
      const row = w.page.locator('[data-setting-id="default-app"]');
      await expect.poll(() => row.textContent(), { timeout: 15_000 }).toMatch(/not set up|not in/);
      const text = (await row.textContent()) ?? "";
      // The one step, in this system's words. On a Mac, never the terminal (bug 3, 25 November
      // 2026): Desk's open button sets it up. Elsewhere the terminal's doctor.
      if (process.platform === "darwin") {
        expect(text).toContain("Open a file or folder on this Mac… under Opened before on Desk");
        expect(text).not.toMatch(/Terminal|pompom doctor|xcode-select/);
      } else expect(text).toMatch(/To set it up, .*pompom doctor --fix/);
      expect(await row.getByRole("button", { name: "Use Pompom" }).count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});

// Desk's "Open a file or folder on this Mac…" on a Mac whose app for Finder was never built (report from an Intel iMac, 25 November 2026: the line sent them to the terminal). The press sets
// the app up itself; under the test runner the build is a stand-in (macapp/set-up.ts).
describe.skipIf(process.platform !== "darwin")(
  "Desk's open button on a Mac with no app for Finder sets it up, never the terminal (25 November 2026)",
  () => {
    test("the press says the app is being set up, with no command to type", async () => {
      const w = await watchedPage(h);
      try {
        // The row is on Desk, a tab of the left column. The harness keeps the Note's column closed;
        // the Graph's opens by itself, so Desk is reached there.
        await w.page.goto(`${h.server.url}/#/graph`);
        await w.page.locator('[role="tab"]', { hasText: "Desk" }).click();
        const row = w.page.locator('[data-key="a:open"]');
        await row.waitFor();
        await row.click();
        const line = w.page.locator(".show-line.is-notice .show-line-name");
        await expect
          .poll(() => line.textContent(), { timeout: 15_000 })
          .toContain("Pompom is setting up its app for Finder on this Mac.");
        const words = (await line.textContent()) ?? "";
        expect(words).not.toMatch(/terminal|Terminal|pompom open|pompom doctor|xcode-select/);
        // The press's answer is a refusal (403) whose words the page shows; the browser also logs
        // that status, without the address, once for it. Nothing else may go wrong.
        const choose = w.problems.filter((p) => /status 403: .*\/api\/opened\/choose/.test(p));
        expect(choose.length).toBeGreaterThan(0);
        const logged = w.problems.filter((p) =>
          /^console: Failed to load resource: .* status of 403/.test(p),
        );
        expect(logged.length).toBeLessThanOrEqual(choose.length);
        expect(w.problems.filter((p) => !choose.includes(p) && !logged.includes(p))).toEqual([]);
      } finally {
        await w.page.close();
      }
    });
  },
);
