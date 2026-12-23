// The open find bar never covers the note's first line (Desk, from Stream A's pictures of the
// installed find bar, 23 November 2026: the title "Paint for the hallway" half hidden behind the bar
// at 1,280 px, and the same at 390 px; the user: "yes"). The bar is fixed under the page's top bar; while
// it is open the note moves down as far as the bar reaches into it, and going from match to match
// scrolls the page only to bring a match out of sight into view below the bar. Before, every match
// was centred, which scrolled the title behind the bar though the match was already in sight.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const NOTE = [
  "# Paint for the hallway",
  "",
  "The colour card from the shop has three greys. The warmest colour reads best at night; the colour by the door is too cold.",
  "",
  "Ask about a colour match for the skirting, and whether the colour holds in a north light. 走廊的颜色要暖一点。",
  "",
  "Keep the old tin: its colour name is on the lid.",
  "",
].join("\n");

/** What the bar hides, where the page is, and which matches are in sight below the bar. */
const look = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".find-bar")?.getBoundingClientRect();
    const title = document.querySelector(".note-title")?.getBoundingClientRect();
    const line = document.querySelector(".live-editor .cm-line")?.getBoundingClientRect();
    if (!bar || !title || !line) return null;
    // The height of each line hidden behind the bar.
    const behind = (r: DOMRect) =>
      Math.round(Math.max(0, Math.min(bar.bottom, r.bottom) - Math.max(bar.top, r.top)));
    const hits = [...document.querySelectorAll(".cm-find-hit")].map((h) => {
      const r = h.getBoundingClientRect();
      return r.top >= bar.bottom + 8 && r.bottom <= window.innerHeight - 8;
    });
    const current = [...document.querySelectorAll(".cm-find-hit")].findIndex((h) =>
      h.classList.contains("cm-find-current"),
    );
    const cur = document.querySelector(".cm-find-current")?.getBoundingClientRect();
    return {
      // The current match on the page, and the room for it in the window below the bar.
      hitTop: cur ? cur.top + window.scrollY : -1,
      hitBottom: cur ? cur.bottom + window.scrollY : -1,
      roomTop: bar.bottom + 8,
      roomBottom: window.innerHeight - 8,
      title: behind(title),
      line: behind(line),
      scrolled: Math.round(window.scrollY),
      hits,
      current,
    };
  });

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the open find bar never covers the note's first line (23 November 2026)", () => {
  // The window of the pictures (1,280 by 520) and a phone's: in both the note is taller than the
  // room below the bar, so the last matches need the page to scroll, and only those may.
  for (const [width, height] of [
    [1280, 520],
    [390, 844],
  ] as const)
    test(`at ${width} px, with Replace open, from match to match`, async () => {
      const w = await watchedPage(h);
      try {
        await w.page.setViewportSize({ width, height });
        await openNote(h, w.page, `Find cover ${width}.md`, NOTE);
        // The note read from its top: the focus in its first line, the page not scrolled.
        await w.page.locator(".live-editor .cm-line").first().click();
        await w.page.evaluate(() => window.scrollTo(0, 0));
        await w.page.keyboard.press("ControlOrMeta+Alt+f");
        const query = w.page.locator(".find-bar .find-query");
        await query.waitFor();
        await w.page.locator(".find-bar .find-with").waitFor();
        // Two frames: the room is made as the bar takes its size.
        await w.page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
        );
        const wrong: string[] = [];
        let before = await look(w.page);
        if (!before) throw new Error("no bar, title or first line");
        if (before.title || before.line)
          wrong.push(`open: over the title ${before.title}px, the first line ${before.line}px`);
        await query.fill("colour");
        await settled(w.page);
        for (let i = 0; i < 6; i++) {
          await w.page.waitForTimeout(150);
          const now = await look(w.page);
          if (!now) throw new Error("the bar went");
          expect(now.hits.length).toBe(6);
          // The current match is in sight below the bar.
          if (!now.hits[now.current]) wrong.push(`match ${i + 1}: not in sight`);
          // The page moved only for a match that was out of sight where the page was.
          const wasInSight =
            now.hitTop - before.scrolled >= now.roomTop &&
            now.hitBottom - before.scrolled <= now.roomBottom;
          if (now.scrolled !== before.scrolled && wasInSight)
            wrong.push(
              `match ${i + 1}: scrolled ${before.scrolled} to ${now.scrolled}px though in sight`,
            );
          // Unscrolled, nothing of the first line is behind the bar.
          if (now.scrolled === 0 && (now.title || now.line))
            wrong.push(
              `match ${i + 1}: over the title ${now.title}px, the first line ${now.line}px`,
            );
          before = now;
          await query.press("Enter");
        }
        expect(wrong).toEqual([]);
        // Closed, the room goes.
        await w.page.keyboard.press("Escape");
        await expect.poll(() => w.page.locator(".find-room").count()).toBe(0);
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    }, 60_000);

  test("at 390 px the words keep their place: the bar opened and closed scrolled, Replace hidden at the top", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.setViewportSize({ width: 390, height: 844 });
      await openNote(h, w.page, "Find cover still.md", NOTE);
      await w.page.locator(".live-editor .cm-line").first().click();
      const lineTop = () =>
        w.page.evaluate(
          () =>
            document.querySelectorAll(".live-editor .cm-line")[2]?.getBoundingClientRect().top ?? 0,
        );
      const moved: string[] = [];
      // Scrolled into the note: opening and closing the bar leaves the words where they are.
      await w.page.evaluate(() => window.scrollTo(0, 120));
      let at = await lineTop();
      await w.page.keyboard.press("ControlOrMeta+Alt+f");
      await w.page.locator(".find-bar .find-with").waitFor();
      await w.page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      if (Math.abs((await lineTop()) - at) > 1)
        moved.push(`opened scrolled: ${at} to ${await lineTop()}`);
      at = await lineTop();
      await w.page.keyboard.press("Escape");
      await expect.poll(() => w.page.locator(".find-bar").count()).toBe(0);
      if (Math.abs((await lineTop()) - at) > 1)
        moved.push(`closed scrolled: ${at} to ${await lineTop()}`);
      // At the top with Replace open, the bar growing shorter (Replace hidden) moves nothing.
      await w.page.evaluate(() => window.scrollTo(0, 0));
      await w.page.keyboard.press("ControlOrMeta+Alt+f");
      await w.page.locator(".find-bar .find-with").waitFor();
      await w.page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      at = await lineTop();
      await w.page.locator(".find-bar .find-show-replace").click();
      await w.page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      if (Math.abs((await lineTop()) - at) > 1)
        moved.push(`Replace hidden: ${at} to ${await lineTop()}`);
      expect(moved).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("scrolled into the note, no line shows half cut between the top bar and the bar", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.setViewportSize({ width: 1280, height: 520 });
      await openNote(h, w.page, "Find cover scrolled.md", NOTE);
      await w.page.locator(".live-editor .cm-line").first().click();
      // The title half under the top bar, as a page read a little way down is.
      const seen: string[] = [];
      for (const by of [40, 60, 90]) {
        await w.page.evaluate((y) => window.scrollTo(0, y), by);
        await w.page.keyboard.press("ControlOrMeta+f");
        await w.page.locator(".find-bar").waitFor();
        await w.page.waitForTimeout(150);
        const shown = await w.page.evaluate(() => {
          const bar = document.querySelector(".find-bar")?.getBoundingClientRect();
          const top = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
          if (!bar) return ["no bar"];
          const out: string[] = [];
          for (let y = Math.ceil(top) + 1; y < bar.top; y += 2)
            for (let x = bar.left + 24; x < bar.right - 24; x += 40) {
              const e = document.elementFromPoint(x, y);
              if (e?.closest(".note-title, .cm-content, .note-meta")) out.push(`${x},${y}`);
            }
          return out;
        });
        if (shown.length)
          seen.push(`scrolled ${by}px: the note shows at ${shown.slice(0, 3).join(" ")}`);
        await w.page.keyboard.press("Escape");
        await expect.poll(() => w.page.locator(".find-bar").count()).toBe(0);
      }
      expect(seen).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
