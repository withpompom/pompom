// The Graph's left column, as the user found it (29 November 2026, through Desk):
// - "we can just drop the Contents tab": the Graph's column is Desk, Files and View; a Contents
//   remembered there from before reads as View;
// - its own tab is named View, since the top bar already says Graph;
// - a sideways scroll bar showed at the column's bottom (about 260 px wide, dark): a save point at
//   today's end of the slider reached past the column; nothing in View may scroll sideways, at any
//   width the column takes, and its three tabs fit at the narrowest.
// Light and dark.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [200, 260, 340, 480];

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes: {
      "Robots/Arm.md": "# Arm\n\nSee [[Gripper]] and [[Sensor]].\n",
      "Robots/Gripper.md": "# Gripper\n\nPart of the [[Arm]].\n",
      "Robots/Sensor.md": "# Sensor\n\nOn the [[Gripper]].\n",
      "Garden/Beans.md": "# Beans\n\nNext to the [[Peas]].\n",
      "Garden/Peas.md": "# Peas\n\nAfter the [[Beans]].\n",
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const api = (page: Page, command: string, input: Record<string, unknown>) =>
  page.evaluate(
    async ([cmd, body]) => {
      const r = await fetch(`/api/${cmd}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify(body),
      });
      return r.status;
    },
    [command.split(" ").join("/"), input] as const,
  );

/** The Graph drawn with the column open at this width. */
async function graphAt(page: Page, width: number) {
  await page.evaluate((w) => {
    localStorage.setItem("pompom.left.width", String(w));
    localStorage.setItem("pompom.left.graph.open", "1");
  }, width);
  await page.goto(`${h.server.url}/#/graph`);
  await page.reload();
  await page.locator(".left-col .left-tabs").waitFor();
  await settled(page);
}

describe("the Graph's column: Desk, Files and View; nothing scrolls sideways", () => {
  for (const scheme of SCHEMES)
    test(scheme, async () => {
      const { page, problems } = await watchedPage(h);
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({ colorScheme: scheme });
        // A save point today puts its diamond at the slider's right end.
        expect(await api(page, "savepoint create", { name: `Today ${scheme}` })).toBe(200);
        for (const width of WIDTHS) {
          await graphAt(page, width);
          const tabs = page.locator(".left-tabs [role=tab]");
          expect(await tabs.allTextContents(), `${width}`).toEqual(["Desk", "Files", "View"]);
          await page.locator("#left-tab-map").click();
          await page.locator(".left-map .graph-slider-marks .graph-savepoint").first().waitFor();
          const fit = await page.evaluate(() => {
            const map = document.querySelector(".left-map") as HTMLElement;
            const col = document.querySelector(".left-col") as HTMLElement;
            const edge = (
              document.querySelector(".left-resize") as HTMLElement
            ).getBoundingClientRect();
            const all = [...document.querySelectorAll<HTMLElement>(".left-tabs [role=tab]")];
            return {
              col: Math.round(col.getBoundingClientRect().width),
              sideways: map.scrollWidth - map.clientWidth,
              clear: (all.at(-1) as HTMLElement).getBoundingClientRect().right <= edge.left,
              whole: all.every((t) => t.scrollWidth <= t.clientWidth),
            };
          });
          expect(fit.col, `${width}`).toBe(width);
          expect(fit.sideways, `${width}: sideways`).toBeLessThanOrEqual(0);
          expect(fit.clear, `${width}: last tab clear of the edge`).toBe(true);
          expect(fit.whole, `${width}: each tab's word whole`).toBe(true);
        }
        // A Contents remembered on the Graph from before reads as View.
        await page.evaluate(() => localStorage.setItem("pompom.left.graph.tab", "contents"));
        await page.goto(`${h.server.url}/#/graph`);
        await page.reload();
        await page.locator(".left-col .left-tabs").waitFor();
        expect(await page.locator("#left-tab-map").getAttribute("aria-selected")).toBe("true");
        expect(await page.locator("#left-tab-contents").count()).toBe(0);
        // Cmd-' on the Graph changes nothing: the column stays on its tab, open.
        await page.locator("#left-tab-files").click();
        await page.keyboard.press("ControlOrMeta+'");
        expect(await page.locator("#left-tab-files").getAttribute("aria-selected")).toBe("true");
        expect(await page.locator(".left-col .left-tabs").isVisible()).toBe(true);
        // The command bar offers no "Show contents" there, and still offers "Show files".
        await page.keyboard.press("ControlOrMeta+k");
        await page.locator(".bar-input").waitFor();
        await page.locator(".bar-input").fill("show cont");
        await settled(page);
        expect(await page.locator(".bar-do-row", { hasText: "Show contents" }).count()).toBe(0);
        await page.locator(".bar-input").fill("show fi");
        await page.locator(".bar-do-row", { hasText: "Show files" }).waitFor();
        await page.keyboard.press("Escape");
        expect(problems).toEqual([]);
      } finally {
        await page.close();
      }
    });
});
