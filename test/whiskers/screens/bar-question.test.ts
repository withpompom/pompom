// The command bar with a question, as the user found it (by hand, 24 November 2026, through Desk): for
// "宽带什么时候续?" the bar said "No notes with these words. Cmd-Enter makes a note with this title."
// though Renewal Table has a 宽带 row; the Ask row's quote read "宽带什么时候续？ ”", a blank between
// the full-width ？ and the closing mark; "Tab matches in this note" needed a guide; and the head's
// buttons did not say which one Enter presses.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ModelTransport } from "../../../packages/core/src/models/call.ts";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

// A model is set up, so the bar offers Ask; nothing is asked here.
const fake: ModelTransport = {
  async send() {
    return { text: "", tokensIn: 0, tokensOut: 0, stop: "finished" };
  },
};

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    transport: fake,
    notes: {
      "Renewal Table.md":
        "# Renewal Table\n\n| 项目 | 续费日期 |\n| --- | --- |\n| 宽带 | 2027-04-14 |\n| 保险 | 2027-01-02 |\n\n宽带续费前一个月提醒。\n",
      "Other.md": "# Other\n\nNothing about it here.\n",
      "How to Read a Book.md": "# How to Read a Book\n\nSlowly.\n",
      "Passport.md": "# Passport\n\nThe passport is due for renewal in May.\n",
      "Duel.md": "# Duel\n\nThe passport duel at dawn.\n",
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the command bar with a question (24 November 2026)", () => {
  test("a question finds its note by words, quotes it tight, says Tab plainly, and fills the button Enter presses", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${h.server.url}/#/`);
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator(".bar-input").waitFor();
      // As the user typed it, with a Chinese input method: the full-width question mark.
      await page.keyboard.type("宽带什么时候续？");

      // 1. Found by its words: a text result, and no "No notes" line.
      await page.locator(".bar-result", { hasText: "Renewal Table" }).first().waitFor();
      expect(await page.locator(".bar-empty").count()).toBe(0);

      // 2. The quote ends tight: no space typed or drawn between ？ and ”.
      const ask = page.locator(".bar-ask-text");
      expect(
        (await ask.textContent())?.endsWith("续？”") || (await ask.textContent())?.endsWith("续?”"),
      ).toBe(true);
      const gap = await page.evaluate(() => {
        const end = document.querySelector(".bar-ask-text .quoted-end");
        if (!end) return "no mark";
        // The blank after the mark's ink, as drawn: from the ink's right to the closing mark.
        const range = document.createRange();
        const close = end.nextSibling as Text;
        range.setStart(close, 0);
        range.setEnd(close, 1);
        const closeLeft = range.getBoundingClientRect().left;
        const s = getComputedStyle(end);
        const c = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
        c.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
        const m = c.measureText(end.textContent ?? "");
        const inkRight = end.getBoundingClientRect().left + m.actualBoundingBoxRight;
        return (closeLeft - inkRight) / Number.parseFloat(s.fontSize);
      });
      // Under a quarter of the size; before, about half of it was blank.
      expect(gap).toBeTypeOf("number");
      // Never touching: the closing mark keeps clear of the ink.
      expect(gap as number).toBeGreaterThanOrEqual(0);
      expect(gap as number).toBeLessThan(0.25);

      // 4. The question puts Ask first: Enter asks, so Ask's button is the filled one.
      const head = page.locator(".bar-head");
      const buttons = () =>
        head.locator("button").evaluateAll((bs) =>
          bs.map((b) => {
            const t = b.textContent?.trim() ?? "";
            return `${t.startsWith("Ask ") ? "Ask" : t}${b.classList.contains("primary") ? " (Enter)" : ""}`;
          }),
        );
      await page.locator(".bar-results[data-ready]").waitFor();
      await page.locator(".bar-ask-row[data-first]").waitFor();
      await expect.poll(buttons).toEqual(["Ask (Enter)", "New note with this title", "Close"]);
      await page.keyboard.press("ArrowDown");
      // A note chosen: Enter opens it, so neither button is filled; the order never changes.
      await expect.poll(buttons).toEqual(["Ask", "New note with this title", "Close"]);

      // 3. Tab says what it does.
      const keys = page.locator(".bar-keys");
      await expect
        .poll(() => keys.textContent())
        .toMatch(/Tab\s*show (the one place|\d+ places) in this note/);
      expect(await keys.textContent()).not.toMatch(/matches in this note/);

      // 4. Words no note has: Enter makes the note, so New note is filled.
      await page.locator(".bar-input").fill("zqxj nowhere words");
      await page.locator(".bar-empty").waitFor();
      await expect.poll(buttons).toEqual(["Ask", "New note with this title (Enter)", "Close"]);
      // The words say what the filled button says: Enter makes the note, nothing to open.
      expect(await keys.textContent()).toMatch(/^Enter\s*new note/);
      expect(await keys.textContent()).not.toMatch(/Enter\s*open/);
      await expect
        .poll(() => page.locator(".bar-empty").textContent())
        .toMatch(/^No notes match .*\. Enter makes a note with this title\.$/);

      // 4. A question typed over them while its answers are still coming (Codex round 2): Enter
      // will ask, so New note no longer shows filled; Ask fills once they arrive.
      let release: () => void = () => {};
      const held = new Promise<void>((r) => {
        release = r;
      });
      await page.route("**/api/task/preview", async (route) => {
        await held;
        await route.continue();
      });
      await page.locator(".bar-input").fill("When is the broadband renewed?");
      await page.waitForTimeout(300); // a negative check: the fill must not show New note meanwhile
      expect(await buttons()).toEqual(["Ask", "New note with this title", "Close"]);
      // Nor do the keys: what Enter does is not yet known, never "Enter new note" while nothing
      // is chosen (Claude's review, 27 November 2026).
      expect(await keys.textContent()).not.toMatch(/^Enter\s*new note/);
      release();
      await page.locator(".bar-ask-row[data-first]").waitFor();
      await expect.poll(buttons).toEqual(["Ask (Enter)", "New note with this title", "Close"]);
      await page.unroute("**/api/task/preview");

      // A note's own title typed while the answers are held: Enter is not known yet, so neither
      // button is filled; once they come, Enter opens the note named, not Ask (Codex round 3).
      let release2: () => void = () => {};
      const held2 = new Promise<void>((r) => {
        release2 = r;
      });
      await page.route("**/api/task/preview", async (route) => {
        await held2;
        await route.continue();
      });
      await page.locator(".bar-input").fill("How to Read a Book");
      await page.waitForTimeout(300); // a negative check, as above
      expect(await buttons()).toEqual(["Ask", "New note with this title", "Close"]);
      await page.keyboard.press("Enter");
      release2();
      await page.waitForURL(/How(%20| )to(%20| )Read/);
      expect(await page.locator(".ask-tabs").count()).toBe(0);
      await page.unroute("**/api/task/preview");
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator(".bar-input").waitFor();

      // A question's last word with a space after it is finished: "due " never finds "duel".
      await page.locator(".bar-input").fill("When is my passport due ");
      await page.locator(".bar-result", { hasText: "Passport" }).first().waitFor();
      await page.locator(".bar-results[data-ready]").waitFor();
      expect(await page.locator(".bar-result", { hasText: "Duel" }).count()).toBe(0);

      // 4. A web page's address: Enter clips it, so neither button is filled.
      await page.locator(".bar-input").fill("https://example.com/page");
      await page.locator(".bar-results[data-ready]").waitFor();
      await expect.poll(buttons).toEqual(["Ask", "New note with this title", "Close"]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
