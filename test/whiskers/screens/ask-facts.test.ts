// Ask's answer, from the user's photos (by hand, 23 November 2026, through Desk): a date the model put only
// inside a citation's quotation showed as "宽带将在 [1] 续。", the date only on hover; "Searched for"
// listed the same phrase twice; and at that width the whole Ask page was wider than the window
// (header buttons, the keys line, the answer frame and the source row cut on the right).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ModelTransport } from "../../../packages/core/src/models/call.ts";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

const DATE = "2027年3月1日";
const fake: ModelTransport = {
  async send({ purpose, bytes }) {
    const text =
      purpose === "ask.searches"
        ? "宽带 续约\n宽带 续约\nbroadband renewal\nBroadband  Renewal\n宽带 到期"
        : (() => {
            const passages = JSON.parse(bytes.toString("utf8")).passages as { text: string }[];
            const n = passages.findIndex((p) => p.text.includes(DATE)) + 1 || 1;
            return `宽带将在 [${n} "${DATE}"] 自动续约。`;
          })();
    return { text, tokensIn: 100, tokensOut: 20, stop: "finished" };
  },
};

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    transport: fake,
    notes: {
      // As the user's: an agent's table note, the date in a row, with a long line of other columns.
      "续约表.md": `---\ncreated_by: claude-code\n---\n# 续约表\n\n| 项目 | 到期 | 月费 | 备注 |\n| --- | --- | --- | --- |\n| 宽带 | ${DATE} | ¥120 | 宽带合同自动续约，到期前一个月可以取消，https://example.com/a-very-long-address-without-any-spaces-at-all-to-break |\n| 宠物险 | 2027年5月9日 | ¥310 | 宠物险 |\n`,
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** Elements of the open command bar that reach past its right edge or the window's, by name. */
const overflowing = (page: import("playwright").Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".bar-panel") as HTMLElement | null;
    if (!bar) return ["no bar"];
    const edge = Math.min(bar.getBoundingClientRect().right, window.innerWidth) + 1;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1)
      out.push(`page ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    if (bar.scrollWidth > bar.clientWidth + 1)
      out.push(`bar ${bar.scrollWidth} > ${bar.clientWidth}`);
    for (const el of bar.querySelectorAll<HTMLElement>("*")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > edge && getComputedStyle(el).visibility !== "hidden")
        out.push(`${el.tagName.toLowerCase()}.${el.className} ${Math.round(r.right)} > ${edge}`);
    }
    return out.slice(0, 8);
  });

describe("Ask's answer as the user found it (23 November 2026)", () => {
  test("the date stays in the sentence, Searched for lists each phrase once, nothing past the window", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.goto(`${h.server.url}/#/`);
      await w.page.locator(".day-heading").waitFor();
      await w.page.keyboard.press("ControlOrMeta+k");
      await w.page.locator(".bar-input").waitFor();
      await w.page.keyboard.type("宽带什么时候续?");
      // The check for private passages may still be getting ready on a fresh server: ask again.
      await expect
        .poll(
          async () => {
            await w.page.keyboard.press("Shift+ControlOrMeta+Enter");
            await w.page.locator(".ask-answer, .ask-body .edit-notice").first().waitFor();
            return w.page.locator(".ask-answer").count();
          },
          { timeout: 30_000, intervals: [500, 1000, 2000] },
        )
        .toBe(1);
      await expect.poll(() => w.page.locator(".ask-answer").textContent()).toContain(DATE);
      expect(await w.page.locator(".ask-cite").count()).toBe(1);
      const searched =
        (await w.page.locator(".ask-hint", { hasText: "Searched for" }).textContent()) ?? "";
      const phrases = searched.replace(/^Searched for:\s*/, "").split(" · ");
      expect(phrases.length).toBeGreaterThan(1);
      expect(new Set(phrases.map((p) => p.toLowerCase().replace(/\s+/g, ""))).size).toBe(
        phrases.length,
      );
      for (const width of [1280, 1000, 760, 390]) {
        await w.page.setViewportSize({ width, height: 900 });
        await w.page.waitForTimeout(150);
        expect({ width, over: await overflowing(w.page) }).toEqual({ width, over: [] });
      }
      expect(w.problems.filter((p) => !/status of 409/.test(p))).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});
