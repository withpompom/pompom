// The top bar's counts as soft pills (29 November 2026, through Desk: "a soft count pill"):
// Captures' count sits after the word in a small rounded pill on a quiet tint; hidden at zero; the
// right number; and 9 becoming 10 moves nothing in the bar (tabular figures, room for two). The
// bell's count is the same pill (CountPill.tsx). Light and dark.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** A capture sent as the terminal would, through the page's own session. */
const submit = (page: Page, text: string) =>
  page.evaluate(async (text) => {
    const r = await fetch("/api/capture/submit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
      },
      body: JSON.stringify({ kind: "text", text }),
    });
    if (!r.ok) throw new Error(`submit ${r.status}`);
  }, text);

const pill = (page: Page) => page.locator(".cap-button .count-pill");
const shown = async (page: Page) =>
  (await pill(page).count()) ? Number((await pill(page).textContent())?.trim()) : 0;

/** Where each of the bar's right-hand controls sits, and the pill's own box. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const end = document.querySelector(".topbar-end") as HTMLElement;
    const pill = document.querySelector(".cap-button .count-pill") as HTMLElement | null;
    return {
      controls: [...end.children].map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.left * 2) / 2, Math.round(r.right * 2) / 2];
      }),
      pill: pill ? pill.getBoundingClientRect().width : 0,
    };
  });

describe("the top bar's count is a soft pill", () => {
  test("hidden at zero, the right number, and 9 to 10 moves nothing; light and dark", async () => {
    const { page, problems } = await watchedPage(h);
    await page.emulateMedia({ colorScheme: "light" });
    await settled(page);
    await page.locator(".cap-button").waitFor();
    expect(await shown(page), "a new vault has nothing waiting").toBe(0);
    expect(await pill(page).count(), "no pill at zero").toBe(0);

    for (let i = 1; i <= 9; i++) await submit(page, `Count pill words ${i}`);
    await expect.poll(() => shown(page), { timeout: 10_000 }).toBe(9);
    expect(await page.locator(".cap-button").getAttribute("aria-label")).toBe(
      "Captures, 9 waiting",
    );
    // Let the arrival fade end before measuring.
    await page.waitForTimeout(600);
    const nine = await layout(page);

    await submit(page, "Count pill words 10");
    await expect.poll(() => shown(page), { timeout: 10_000 }).toBe(10);
    await page.waitForTimeout(600);
    const ten = await layout(page);
    expect(ten.pill, "the pill keeps its width from 9 to 10").toBeCloseTo(nine.pill, 1);
    expect(ten.controls, "nothing in the bar moves from 9 to 10").toEqual(nine.controls);
    expect(await pill(page).getAttribute("class"), "a count that went up fades in").toContain(
      "is-new",
    );

    // A count the page loads with was not an arrival: no fade (Claude review, 30 November 2026).
    await page.reload();
    await settled(page);
    await expect.poll(() => shown(page), { timeout: 10_000 }).toBe(10);
    expect(
      await pill(page).getAttribute("class"),
      "the first count, loaded, does not fade",
    ).not.toContain("is-new");

    const look = (p: Page) =>
      pill(p).evaluate((e) => {
        const s = getComputedStyle(e);
        return {
          bg: s.backgroundColor,
          radius: Number.parseFloat(s.borderTopLeftRadius),
          size: Number.parseFloat(s.fontSize),
          word: Number.parseFloat(
            getComputedStyle(e.closest(".cap-button") as HTMLElement).fontSize,
          ),
          numeric: s.fontVariantNumeric,
        };
      });
    const light = await look(page);
    expect(light.bg, "a quiet tint, not clear").not.toBe("rgba(0, 0, 0, 0)");
    expect(light.radius, "rounded").toBeGreaterThanOrEqual(8);
    expect(light.size, "a little smaller than the word").toBeLessThan(light.word);
    expect(light.numeric).toContain("tabular-nums");

    await page.emulateMedia({ colorScheme: "dark" });
    await settled(page);
    const dark = await look(page);
    expect(dark.bg, "its own tint at night").not.toBe(light.bg);
    expect(dark.bg).not.toBe("rgba(0, 0, 0, 0)");
    expect(problems).toEqual([]);
    await page.close();
  }, 90_000);
});
