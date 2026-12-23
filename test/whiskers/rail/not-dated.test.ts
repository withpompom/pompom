// Every open task has a place in To do (28 November 2026, through Desk: "a for both"). Files'
// open-task counts were the only pointer to undated tasks in ordinary notes, so To do gained a folded
// "Not dated" group first, and then Files lost its counts and its "changed in the last 24 hours" dot.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const SHED = "# Shed\n\n- [ ] Buy the hinges\n- [x] Measure the door\n- [ ] Fit the lock\n";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes: {
      "Projects/Shed.md": SHED,
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("Not dated in To do; no counts or dots in Files (28 November 2026)", () => {
  test("an undated task in a project note shows under Not dated, and its Files row has no count or dot", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.goto(`${h.server.url}/#/`);
      await settled(page, 30_000);
      const card = page.locator(".do-card");
      const fold = card.locator(".do-undated-fold");
      await fold.waitFor({ timeout: 15_000 });
      // The harness's vault has undated tasks of its own: the count is named, and counts them all.
      expect(await fold.textContent()).toMatch(/^Not dated · \d+ tasks$/);
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      expect(await card.getByText("Buy the hinges").count()).toBe(0);
      await fold.click();
      const list = card.getByRole("list", { name: "Not dated" });
      await list.getByText("Buy the hinges").waitFor();
      const words = await list.locator(".do-text").allTextContents();
      expect(words.filter((t) => /hinges|lock|door/.test(t))).toEqual([
        "Buy the hinges",
        "Fit the lock",
      ]);
      // One line a task (28 November 2026: 68 rows, each three lines tall): a row is its words'
      // height and its padding, no empty line kept for the moves; on hover they show, the row the
      // same height, nothing moved.
      const hinges = list.locator(".do-task", { hasText: "Buy the hinges" });
      const tall = () =>
        hinges.evaluate((li) => {
          // One line: the taller of the words and the checkbox, the row's padding, a few pixels.
          const h = (sel: string) => li.querySelector(sel)?.getBoundingClientRect().height ?? 0;
          const pad = getComputedStyle(li);
          const line =
            Math.max(h(".do-text"), h("input")) +
            Number.parseFloat(pad.paddingTop) +
            Number.parseFloat(pad.paddingBottom);
          return { row: li.getBoundingClientRect().height, line };
        });
      await page.mouse.move(0, 0);
      const rest = await tall();
      expect(rest.row, JSON.stringify(rest)).toBeLessThanOrEqual(rest.line + 8);
      await hinges.hover();
      const tomorrow = hinges.getByRole("button", { name: /^(Tomorrow|Next day)$/ });
      await expect
        .poll(() => tomorrow.evaluate((b) => getComputedStyle(b.parentElement as Element).opacity))
        .toBe("1");
      expect((await tall()).row).toBe(rest.row);
      // Files: the note open, its row and its folder's carry no open-task count and no dot. The
      // left column open on Files, as a viewer who chose it (after the harness's own script, which
      // closes it).
      await page.addInitScript(() => {
        localStorage.setItem("pompom.left.tab", "files");
        localStorage.setItem("pompom.left.desk-first", "1");
        localStorage.setItem("pompom.left.open", "1");
      });
      await page.reload();
      await settled(page, 30_000);
      await openNote(h, page, "Projects/Shed.md", SHED);
      const files = page.locator(".left-col");
      await files.locator(".files-row", { hasText: "Shed" }).first().waitFor({ timeout: 10_000 });
      const signs = files.locator(
        ".files-dot, .files-meta.tasks, [aria-label$='open tasks'], [aria-label$='open task']",
      );
      expect(await signs.count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);
});
