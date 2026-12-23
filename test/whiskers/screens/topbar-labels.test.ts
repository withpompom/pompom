// The top bar's labels cannot be selected (29 November 2026, through Desk: "Today" and
// "Graph" in the top bar could be selected as text, like words on a page). They are controls:
// a double or triple click on a label, or a drag across the bar either way, selects nothing
// there. Light and dark.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the top bar's labels select nothing", () => {
  for (const scheme of ["light", "dark"] as const)
    test(scheme, async () => {
      const { page, problems } = await watchedPage(h);
      await page.emulateMedia({ colorScheme: scheme });
      await settled(page);
      const box = async (sel: string) => {
        const b = await page.locator(sel).first().boundingBox();
        expect(b, sel).not.toBeNull();
        return b as { x: number; y: number; width: number; height: number };
      };
      const selected = () => page.evaluate(() => window.getSelection()?.toString() ?? "");
      const clear = () => page.evaluate(() => window.getSelection()?.removeAllRanges());

      for (const label of ["Today", "Graph"]) {
        await clear();
        await page.locator(".topbar nav a", { hasText: label }).dblclick();
        await settled(page);
        expect(await selected(), `double click on ${label}`).not.toContain(label);
      }

      await page.evaluate(() => {
        location.hash = "#/";
      });
      await settled(page);
      await clear();
      // A drag that starts on the bar itself, not on a link (a drag from a link drags the link),
      // from its left edge across the name and both labels, and back the other way from the gap
      // after Graph.
      const bar = await box(".topbar");
      const nav = await box(".topbar nav");
      const y = bar.y + bar.height / 2;
      for (const [a, b] of [
        [bar.x + 4, nav.x + nav.width + 6],
        [nav.x + nav.width + 6, bar.x + 4],
      ] as const) {
        await clear();
        // Each end is on the bar itself, never on a link or the name.
        for (const x of [a, b])
          expect(
            await page.evaluate(
              ([px, py]) =>
                !!document.elementFromPoint(px, py)?.closest(".topbar a, .topbar .brand"),
              [x, y],
            ),
            `the drag's end at ${Math.round(x)} is on the bar, not a label`,
          ).toBe(false);
        await page.mouse.move(a, y);
        await page.mouse.down();
        await page.mouse.move(b, y, { steps: 10 });
        await page.mouse.up();
        const dragged = await selected();
        for (const word of ["Pompom", "Today", "Graph"])
          expect(dragged, `a drag across the bar selects ${word}`).not.toContain(word);
      }
      // And a triple click on a label, which selects a whole line of text where text can be selected.
      await clear();
      await page.locator(".topbar nav a", { hasText: "Graph" }).click({ clickCount: 3 });
      expect(await selected(), "triple click on Graph").not.toContain("Graph");
      expect(problems).toEqual([]);
      await page.close();
    }, 60_000);
});
