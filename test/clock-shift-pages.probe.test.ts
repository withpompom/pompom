// Run only by test/clock-shift.test.ts, in a Vitest started on another day (POMPOM_PROBE_OUT set):
// pages made the ways the suites make them, through the shift test/setup.ts loads, write their own
// time beside Node's. Skipped in every ordinary run.
import { appendFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect, test } from "vitest";

const out = process.env.POMPOM_PROBE_OUT;

test.skipIf(!out || !process.env.POMPOM_TEST_NOW)(
  "pages share Node's shifted clock",
  async () => {
    const browser = await chromium.launch();
    try {
      const pages = [await browser.newPage(), await (await browser.newContext()).newPage()];
      for (const page of pages) {
        // A navigation, as the suites make: each one runs the context's scripts afresh.
        await page.goto("about:blank");
        const at = await page.evaluate(() => `${new Date().toISOString()} ${Date.name}`);
        appendFileSync(out as string, `${new Date().toISOString()} ${at}\n`);
      }
    } finally {
      await browser.close();
    }
    expect(true).toBe(true);
  },
  60_000,
);
