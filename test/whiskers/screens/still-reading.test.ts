// "Pompom is still reading your notes (n of m). Some may not show yet." (12 December 2026):
// under the Files list, under the bar's results and where it finds nothing, and beside a search
// page's count, so a note the index has not read yet never just looks lost. It comes only after a
// reading has gone on a moment, goes by itself when it ends, and moves no row. How far the server
// says it has read is routed here; that it says so is packages/server/src/save-wait.test.ts.
import { mkdirSync } from "node:fs";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fetchedJson, fulfilled } from "../../shared/route-guard.ts";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const shots = process.env.READING_SHOTS;
let h: Harness;
beforeAll(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const LINE = "Pompom is still reading your notes (1,200 of 10,000). Some may not show yet.";

/** The page with Files open, and what /api/status says of the reading in the test's hands. */
async function opened(reading: { indexing: boolean }) {
  const w = await watchedPage(h);
  const { page } = w;
  await page.route("**/api/status", async (route) => {
    const got = await fetchedJson(route);
    if (!got) return;
    await fulfilled(route, {
      json: { ...got.json, indexing: reading.indexing, done: 1200, total: 10_000 },
    });
  });
  // After the harness's own script, which closes the column at every load.
  await page.addInitScript(() => {
    localStorage.setItem("pompom.left.open", "1");
    localStorage.setItem("pompom.left.tab", "files");
  });
  return w;
}

/** The page again, and a row of its list there: the search page has no Files column to wait for. */
const load = async (page: Page, row = ".files-row") => {
  await page.reload();
  await page.waitForFunction(() => "pompomSettled" in window);
  await settled(page, 30_000);
  await page.locator(row).first().waitFor();
};

/** Where each row sits, to say that none moved. */
const places = (rows: Locator) =>
  rows.evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top * 2) / 2));

describe("a list from an index still being read says so", () => {
  for (const theme of ["light", "dark"] as const)
    test(`Files, the bar's results and its nothing found, and the search page (${theme})`, async () => {
      const reading = { indexing: true };
      const w = await opened(reading);
      const { page } = w;
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      const shot = async (name: string) => {
        if (shots) await page.screenshot({ path: `${shots}/${name}-${theme}.png` });
      };
      await load(page);
      const files = page.locator(".files-reading");
      const rows = page.locator(".files-row");
      const before = await places(rows);
      await files.waitFor({ timeout: 10_000 });
      expect(await files.textContent()).toBe(LINE);
      // The list is a line shorter, so its last rows may not be drawn: those that are have not moved.
      const after = await places(rows);
      expect(after.length).toBeGreaterThan(3);
      expect(after).toEqual(before.slice(0, after.length));
      await shot("files");

      // The bar: under what it found, and where it found nothing, at once.
      await page.keyboard.press("ControlOrMeta+k");
      const field = page.locator(".bar-input");
      await field.fill("world");
      await page.locator(".bar-results[data-ready]").waitFor();
      const bar = page.locator(".bar-reading");
      expect(await bar.textContent()).toBe(LINE);
      const found = page.locator(".bar-results .bar-result");
      expect(await found.count()).toBeGreaterThan(0);
      await shot("found");
      await field.fill("zqxnothinghere");
      await page.locator(".bar-empty").waitFor();
      expect(await bar.isVisible()).toBe(true);
      await shot("nothing");

      // The reading ends: the line goes by itself, and no row of the results moves.
      await field.fill("world");
      await found.first().waitFor();
      await page.locator(".bar-results[data-ready]").waitFor();
      const at = await places(found);
      reading.indexing = false;
      await bar.waitFor({ state: "detached", timeout: 10_000 });
      expect(await files.count()).toBe(0);
      expect(await places(found)).toEqual(at);
      await page.keyboard.press("Escape");

      // The search page says it on the count's own line.
      reading.indexing = true;
      await page.evaluate(() => {
        location.hash = "#/search?q=world";
      });
      await load(page, ".search-page > .backlink");
      const hits = page.locator(".search-page > .backlink");
      const hitsAt = await places(hits);
      const meta = page.locator(".search-page > .meta .still-reading");
      await meta.waitFor({ timeout: 10_000 });
      expect(await meta.textContent()).toBe(` · ${LINE}`);
      expect(await places(hits)).toEqual(hitsAt);
      await shot("search-page");
      expect(w.problems).toEqual([]);
      await page.close();
    }, 90_000);

  test("a reading of a second or so says nothing", async () => {
    const reading = { indexing: true };
    const w = await opened(reading);
    const { page } = w;
    await page.addInitScript(() => {
      const seen = { lines: 0 };
      (window as unknown as { readingSeen: typeof seen }).readingSeen = seen;
      new MutationObserver(() => {
        if (document.querySelector(".still-reading")) seen.lines++;
      }).observe(document, { childList: true, subtree: true });
    });
    let asked = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/status")) asked++;
    });
    const first = page.waitForRequest("**/api/status");
    const loading = load(page);
    await first;
    setTimeout(() => {
      reading.indexing = false;
    }, 1000);
    await loading;
    await page.waitForTimeout(4000);
    expect(
      await page.evaluate(
        () => (window as unknown as { readingSeen: { lines: number } }).readingSeen.lines,
      ),
    ).toBe(0);
    // Nor is the server asked again and again once it is over.
    const then = asked;
    await page.waitForTimeout(3000);
    expect(asked - then).toBeLessThanOrEqual(2);
    expect(w.problems).toEqual([]);
    await page.close();
  }, 60_000);
});
