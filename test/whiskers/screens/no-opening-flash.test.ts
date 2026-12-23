// "Opening…" never flashes when notes open one after another (29 November 2026, through
// Desk: opening several notes quickly, "Opening…" flashed at the note's top left corner). The
// page keeps the note's place (its words hidden) while it opens and shows "Opening…" only once an open has
// taken longer than the 200 ms budget for opening a note (apps/web/src/Opening.tsx). Checked
// by opening five notes in quick succession, English, Chinese and mixed, each as soon as the
// one before is in the editor, with the page's own clock: the words appear no sooner than
// 200 ms after the open began, and an open under 200 ms never shows them at all.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const NOTES: Array<[string, string]> = [
  ["Weekly review.md", "What went well this week.\n"],
  ["读书笔记.md", "第一章讲的是记忆。\n"],
  ["Gripper plan 抓手.md", "Two fingers, then three. 先试两指。\n"],
  ["Shopping.md", "- Bread\n- Tea\n"],
  ["会议 notes.md", "下周再谈 the budget.\n"],
];

describe("opening notes one after another never flashes Opening…", () => {
  test("five notes in quick succession", async () => {
    const { page, problems } = await watchedPage(h);
    for (const [path, text] of NOTES) writeFileSync(join(h.vault, path), text);
    await h.server.host.syncFiles(NOTES.map(([p]) => p));
    // Start on a note already open, as the user was.
    await openNote(h, page, "Start.md", "Where the user began.\n");
    // Every time the words "Opening…" are put on the page where they can be seen (not hidden
    // while the open is within its budget), on the page's own clock.
    await page.evaluate(() => {
      const w = window as unknown as { openingSeen: number[] };
      w.openingSeen = [];
      const PLACES = ".status, .rail-empty, .trash-note";
      const shown = (e: Element) =>
        e.textContent === "Opening…" && getComputedStyle(e).visibility !== "hidden";
      const said = (n: Node): boolean => {
        const e = n instanceof Element ? n : n.parentElement;
        if (!e) return false;
        return [e, ...e.querySelectorAll(PLACES)].some((x) => x.matches(PLACES) && shown(x));
      };
      new MutationObserver((records) => {
        for (const r of records) {
          const nodes = r.type === "childList" ? [...r.addedNodes] : [r.target];
          if (nodes.some(said)) w.openingSeen.push(performance.now());
        }
      }).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    });
    const opens: Array<{ path: string; began: number; took: number }> = [];
    for (const [path, text] of NOTES) {
      const began = await page.evaluate(
        (hash) => {
          const t = performance.now();
          location.hash = hash;
          return t;
        },
        `#/note/${encodeURIComponent(path.normalize("NFC"))}`,
      );
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(text);
      const done = await page.evaluate(() => performance.now());
      opens.push({ path, began, took: done - began });
    }
    const seen = await page.evaluate(
      () => (window as unknown as { openingSeen: number[] }).openingSeen,
    );
    for (const [i, o] of opens.entries()) {
      const end = opens[i + 1]?.began ?? Number.POSITIVE_INFINITY;
      const during = seen.filter((t) => t >= o.began && t < end);
      const why = `${o.path} opened in ${Math.round(o.took)} ms; Opening… at ${during.map((t) => Math.round(t - o.began)).join(", ")} ms`;
      // Never sooner than the budget (a little under, for the timer's own slack)...
      for (const t of during) expect(t - o.began, why).toBeGreaterThanOrEqual(190);
      // ...so an open within it never shows the words at all.
      if (o.took < 190) expect(during, why).toEqual([]);
    }
    // Not checking nothing: at least one open came in under the budget (all five run about 100 ms
    // on the Mac); a runner too slow for any is said, not failed.
    if (!opens.some((o) => o.took < 190))
      console.warn(`no open under 190 ms: ${opens.map((o) => Math.round(o.took)).join(", ")} ms`);
    expect(problems).toEqual([]);
    await page.close();
  }, 120_000);
});
