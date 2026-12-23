// The living margin's marks say they can be clicked (docs/margin-grows-plan.md, section 1; the user found
// the change marks only by chance, 24 November 2026). Under a resting pointer a mark lifts and,
// after 0.3 s, Pompom's own hint shows its facts one per line and what a click does, to the left of
// the mark, never over the words; it stays while the pointer moves onto it, Escape and leaving close
// it (a find bar or menu that is open takes the same Escape), typing hides it, a keyboard focus shows
// it, and the mark's name is its facts and "Open the story" with no native title. Rule 12: the
// margin is found without a guide.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type Harness,
  openNote,
  placeCursor,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

const NOTE = "Daily/2020-01-01.md";
const TEXT = "# Past day\n\n- [ ] 08:00 Call the bank\n\nA second paragraph of words.\n";
const FACT = /^Reminder at 08:00 on Wed 1 Jan 2020: its time has passed/;

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    prepare: (vault) => mkdirSync(join(vault, "Daily"), { recursive: true }),
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const hint = (page: Page) => page.locator(".margin-hint");
const shown = (page: Page) => hint(page).evaluate((e) => !(e as HTMLElement).hidden);

async function opened(page: Page): Promise<Locator> {
  await openNote(h, page, NOTE, TEXT);
  const mark = page.locator(".live-editor .margin-reminder");
  await expect.poll(() => mark.count(), { timeout: 10_000 }).toBe(1);
  return mark;
}

async function hover(page: Page, mark: Locator) {
  const b = await mark.boundingBox();
  if (!b) throw new Error("the mark is not drawn");
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
}

/** The hint's box, the mark's, the words' column and the window's width. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const r = (s: string) => {
      const b = document.querySelector(s)?.getBoundingClientRect();
      return b ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null;
    };
    return {
      hint: r(".margin-hint"),
      mark: r(".live-editor .margin-mark"),
      words: r(".live-editor .cm-content"),
      width: window.innerWidth,
      height: window.innerHeight,
      side: (document.querySelector(".margin-hint") as HTMLElement | null)?.dataset.side,
    };
  });

const LOOK_KEY = "pompom.margin.firstLook";
type Looks = {
  looks: { animations: string[]; left: number }[];
  /** The first drawing again after the look began: whether its mark was still in the look. */
  redrawn?: { looking: boolean; delay: number };
};
/**
 * Records each first look the page starts, and where the first mark was when it started. With
 * `nudge`, the note's foot grows the moment the look starts, so the margin draws again during it,
 * and that drawing is recorded.
 */
const watchLooks = (page: Page, nudge = false) =>
  page.evaluate((nudge) => {
    const w = window as unknown as Looks & { lookMark?: Element };
    w.looks = [];
    new MutationObserver(() => {
      if (w.lookMark) {
        const now = document.querySelector(".live-editor .margin-mark") as HTMLElement | null;
        if (!w.redrawn && now && now !== w.lookMark)
          w.redrawn = {
            looking: now.classList.contains("is-first-look"),
            delay: Number.parseFloat(getComputedStyle(now).animationDelay),
          };
        return;
      }
      const mark = document.querySelector(
        ".live-editor .margin-mark.is-first-look",
      ) as HTMLElement | null;
      if (!mark) return;
      w.lookMark = mark;
      w.looks.push({
        animations: [mark, ...mark.children].flatMap((e) =>
          e.getAnimations().map((a) => (a as CSSAnimation).animationName),
        ),
        left: mark.getBoundingClientRect().left,
      });
      if (nudge) {
        const style = document.createElement("style");
        style.textContent = ".live-editor .cm-content { padding-bottom: 97px; }";
        document.head.append(style);
      }
    }).observe(document.body, { subtree: true, childList: true });
  }, nudge);
const looksOf = (page: Page) => page.evaluate(() => (window as unknown as Looks).looks);

describe("the margin's marks say they can be clicked (margin-grows-plan section 1)", () => {
  test("a resting pointer shows the facts and the action, beside the mark and never over the words", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      // Wide enough for the page's margin to hold the hint.
      await page.setViewportSize({ width: 1728, height: 900 });
      const mark = await opened(page);
      // Its name is the facts and the action; no native title, so nothing is said twice.
      expect(await mark.getAttribute("title")).toBeNull();
      expect(await mark.getAttribute("aria-label")).toMatch(FACT);
      expect(await mark.getAttribute("aria-label")).toMatch(/\. Open the story$/);
      await hover(page, mark);
      // Not at once: only after the pointer rests.
      await page.waitForTimeout(80);
      expect(await shown(page)).toBe(false);
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
      const lines = await hint(page).locator("p").allTextContents();
      expect(lines[0]).toMatch(FACT);
      expect(lines.at(-1)).toBe("Click to see the story");
      expect(await hint(page).getAttribute("aria-hidden")).toBe("true");
      // To the left of the mark, inside the window, clear of the words.
      const b = await boxes(page);
      expect(b.hint && b.mark && b.words).toBeTruthy();
      if (!b.hint || !b.mark || !b.words) return;
      // Left where the page leaves it room (HINT_LEFT_ROOM_PX), else above the mark's block; the
      // widths test checks that both places are used.
      const all = `the boxes: ${JSON.stringify(b)}`;
      expect(b.hint.left, all).toBeGreaterThanOrEqual(0);
      if (b.side === "left") {
        expect(b.hint.right, all).toBeLessThanOrEqual(b.mark.left);
        expect(b.hint.right, all).toBeLessThanOrEqual(b.words.left);
      } else {
        expect(b.side, all).toBe("above");
        expect(b.hint.bottom, all).toBeLessThanOrEqual(b.mark.top);
      }
      // The marks drawn again under a resting pointer (the note's foot grows, so the margin measures
      // again): the hint stays, on the new mark of the same block.
      const first = await mark.elementHandle();
      await page.addStyleTag({ content: ".live-editor .cm-content { padding-bottom: 97px; }" });
      await expect.poll(() => first?.evaluate((e) => e.isConnected), { timeout: 3000 }).toBe(false);
      await page.waitForTimeout(200);
      expect(await shown(page)).toBe(true);
      // The lift: the mark grows under the pointer.
      expect(await mark.evaluate((e) => getComputedStyle(e).transform)).not.toBe("none");
      // Onto the hint: it stays (WCAG 1.4.13).
      const hb = await hint(page).boundingBox();
      if (!hb) throw new Error("no hint box");
      await page.mouse.move(hb.x + hb.width - 4, hb.y + 6, { steps: 4 });
      await page.waitForTimeout(400);
      expect(await shown(page)).toBe(true);
      // Away onto the words: gone.
      // A place in the words clear of the hint, wherever it sits (above the mark, it is over the
      // lines before it).
      await page.mouse.move(b.words.right - 40, b.words.bottom - 10, { steps: 4 });
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(false);
      // Escape closes it without moving the pointer.
      await hover(page, mark);
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
      await page.keyboard.press("Escape");
      expect(await shown(page)).toBe(false);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("a pointer that comes to rest just as the marks are drawn again still gets the hint", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1728, height: 900 });
      const mark = await opened(page);
      const first = await mark.elementHandle();
      await hover(page, mark);
      // Drawn again inside the hint's wait (as a minute's tick or a save's facts would draw it).
      await page.addStyleTag({ content: ".live-editor .cm-content { padding-bottom: 131px; }" });
      await expect.poll(() => first?.evaluate((e) => e.isConnected), { timeout: 3000 }).toBe(false);
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
      expect((await hint(page).locator("p").allTextContents())[0]).toMatch(FACT);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("typing hides the hint; a keyboard focus shows it, and Enter opens the story", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1400, height: 900 });
      const mark = await opened(page);
      await hover(page, mark);
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
      await placeCursor(page, TEXT.length - 1);
      await page.keyboard.type("x");
      await expect.poll(() => shown(page), { timeout: 1000 }).toBe(false);
      // The pointer away, the marks back after the pause.
      await page.mouse.move(5, 5);
      await expect
        .poll(() => page.locator(".margin-layer.is-typing").count(), { timeout: 5000 })
        .toBe(0);
      // A focus the keyboard gave: the same facts, and how to open the story from the keys.
      await page.keyboard.press("Shift");
      await page.locator(".live-editor .margin-reminder").focus();
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
      expect(await hint(page).locator("p").last().textContent()).toBe(
        "Press Enter to see the story",
      );
      await page.keyboard.press("Enter");
      await page.locator(".margin-card").waitFor();
      expect(await shown(page)).toBe(false);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("Escape goes to what it closes: the find bar, a menu and a word's ghost close with the first press; in the text the hint's Escape leaves the note as it is", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const writing = () =>
      page.evaluate(
        () =>
          document.querySelector(".live-editor .cm-content")?.getAttribute("contenteditable") ===
          "true",
      );
    /** The pointer off and back on the mark, the typing pause over: the hint shows. */
    const hinted = async (mark: Locator) => {
      await page.mouse.move(5, 5);
      await expect
        .poll(() => page.locator(".margin-layer.is-typing").count(), { timeout: 5000 })
        .toBe(0);
      await hover(page, mark);
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
    };
    try {
      // Words in the vault for the word completion's ghost.
      const words = [0, 1, 2].map((i) => `Hint words ${i}.md`);
      for (const f of words) writeFileSync(join(h.vault, f), "Philosophy and philosophy again.\n");
      await h.server.host.syncFiles(words);
      await page.setViewportSize({ width: 1728, height: 900 });
      const mark = await opened(page);
      // In the note's text with nothing else open: the hint closes, and the note is not put at rest.
      await placeCursor(page, TEXT.length - 1);
      expect(await writing()).toBe(true);
      await hinted(mark);
      await page.keyboard.press("Escape");
      expect(await shown(page)).toBe(false);
      expect(await writing()).toBe(true);
      // The next Escape is the note's own: at rest.
      await page.keyboard.press("Escape");
      await expect.poll(writing, { timeout: 2000 }).toBe(false);
      // The find bar's field has the focus: one Escape closes the bar, and the hint with it.
      await placeCursor(page, TEXT.length - 1);
      await page.keyboard.press("ControlOrMeta+f");
      const field = page.locator(".find-bar input").first();
      await field.waitFor();
      await hinted(mark);
      expect(await field.evaluate((e) => e === document.activeElement)).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => page.locator(".find-bar").count(), { timeout: 2000 }).toBe(0);
      expect(await shown(page)).toBe(false);
      // A menu open in the text (the [[ menu; the tag and property menus are the same kind): one
      // Escape closes it, the hint too, and the note stays as it was, still being written.
      // A letter after the brackets: a bare [[ offers nothing (editor.ts, linkCompletion).
      await placeCursor(page, TEXT.length - 1);
      await page.keyboard.type(" [[Hint");
      const menu = page.locator(".cm-tooltip-autocomplete");
      await menu.waitFor({ timeout: 5000 });
      await hinted(mark);
      expect(await menu.count()).toBe(1);
      await page.keyboard.press("Escape");
      await expect.poll(() => menu.count(), { timeout: 2000 }).toBe(0);
      expect(await shown(page)).toBe(false);
      expect(await writing()).toBe(true);
      // The blue rest of a word (word completion, on by default): one Escape hides it and the hint,
      // and the note is still being written. Out of the link first ([[Hint]] closed itself).
      // On a line of its own, as the editing suite's ghost check types it.
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Some philo");
      const ghost = page.locator(".live-editor .cm-ghost");
      await expect.poll(() => ghost.count(), { timeout: 5000 }).toBe(1);
      await hinted(mark);
      expect(await ghost.count()).toBe(1);
      await page.keyboard.press("Escape");
      await expect.poll(() => ghost.count(), { timeout: 2000 }).toBe(0);
      expect(await shown(page)).toBe(false);
      expect(await writing()).toBe(true);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("at every width the hint is inside the window and never over the block it tells of; a phone shows none", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      const mark = await opened(page);
      const sides = new Set<string>();
      for (const width of [2000, 1728, 1512, 1400, 1000, 820, 700]) {
        await page.setViewportSize({ width, height: 900 });
        await page.mouse.move(5, 5);
        await page.waitForTimeout(300);
        await hover(page, mark);
        // Every width wider than a phone has a hint.
        await expect
          .poll(() => shown(page), { timeout: 3000, message: `a hint at ${width}` })
          .toBe(true);
        const b = await boxes(page);
        if (!b.hint || !b.words || !b.mark) throw new Error("no boxes");
        sides.add(String(b.side));
        expect(b.hint.left, `left edge at ${width}`).toBeGreaterThanOrEqual(0);
        expect(b.hint.right, `right edge at ${width}`).toBeLessThanOrEqual(b.width);
        expect(b.hint.top, `top edge at ${width}`).toBeGreaterThanOrEqual(0);
        expect(b.hint.bottom, `bottom edge at ${width}`).toBeLessThanOrEqual(b.height);
        if (b.side === "left") {
          expect(b.hint.right, `clear of the words at ${width}`).toBeLessThanOrEqual(b.mark.left);
        } else {
          // Above the block it tells of, never over its line.
          expect(b.hint.bottom, `above the mark at ${width}`).toBeLessThanOrEqual(b.mark.top);
        }
      }
      // Both places are used across the widths.
      expect([...sides].sort()).toEqual(["above", "left"]);
      await page.setViewportSize({ width: 400, height: 800 });
      await page.mouse.move(5, 5);
      await page.waitForTimeout(300);
      await expect.poll(() => mark.isVisible(), { timeout: 4000 }).toBe(true);
      await hover(page, mark);
      await page.waitForTimeout(700);
      // A phone never shows it, whatever the pointer does.
      expect(await hint(page).evaluate((e) => getComputedStyle(e).display)).toBe("none");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("with Reduce Motion the lift is the colour only", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const mark = await opened(page);
      const ground = () => mark.evaluate((e) => getComputedStyle(e).backgroundColor);
      const before = await ground();
      await hover(page, mark);
      await expect.poll(() => shown(page), { timeout: 2000 }).toBe(true);
      expect(await mark.evaluate((e) => getComputedStyle(e).transform)).toBe("none");
      expect(await mark.evaluate((e) => getComputedStyle(e).boxShadow)).toBe("none");
      // The colour still changes: the ground under the mark comes in.
      expect(await ground()).not.toBe(before);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
  test("the first look: once per browser the marks fade in from the left, the mark itself never moving; none with Reduce Motion (card 4)", async () => {
    const first = await watchedPage(h);
    try {
      await first.page.evaluate((k) => localStorage.removeItem(k), LOOK_KEY);
      await watchLooks(first.page, true);
      const mark = await opened(first.page);
      await expect.poll(() => looksOf(first.page), { timeout: 5_000 }).toHaveLength(1);
      const [look] = await looksOf(first.page);
      expect(look?.animations).toContain("margin-first-look");
      expect(look?.animations).toContain("margin-first-look-in");
      // Drawn again during the look (the page's room changes as it starts), the marks carry on
      // where it is, never from the start: the mark is still in the look, with a delay already run
      // into.
      await expect
        .poll(() => first.page.evaluate(() => (window as unknown as Looks).redrawn), {
          timeout: 3000,
        })
        .toBeTruthy();
      const redrawn = await first.page.evaluate(() => (window as unknown as Looks).redrawn);
      expect(redrawn?.looking).toBe(true);
      expect(redrawn?.delay).toBeLessThan(0);
      // Remembered, and the mark is where it sat: only its drawing moved.
      expect(await first.page.evaluate((k) => localStorage.getItem(k), LOOK_KEY)).not.toBeNull();
      expect(Math.abs(((await mark.boundingBox())?.x ?? 0) - (look?.left ?? 0))).toBeLessThan(2);
      expect(first.problems).toEqual([]);
    } finally {
      await first.page.close();
    }
    // Once only: the next note, or the next visit, draws the marks straight away.
    const again = await watchedPage(h);
    try {
      await watchLooks(again.page);
      await opened(again.page);
      await again.page.waitForTimeout(800);
      expect(await looksOf(again.page)).toEqual([]);
    } finally {
      await again.page.close();
    }
    // Reduce Motion: no first look, and none is used up.
    const still = await watchedPage(h);
    try {
      await still.page.emulateMedia({ reducedMotion: "reduce" });
      await still.page.evaluate((k) => localStorage.removeItem(k), LOOK_KEY);
      await watchLooks(still.page);
      await opened(still.page);
      await still.page.waitForTimeout(800);
      expect(await looksOf(still.page)).toEqual([]);
      expect(await still.page.evaluate((k) => localStorage.getItem(k), LOOK_KEY)).toBeNull();
    } finally {
      await still.page.close();
    }
  }, 90_000);
  test("the first look never plays on marks already drawn: one out of the window, scrolled to and drawn again, has none (card 4)", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1280, height: 700 });
      await page.evaluate((k) => localStorage.removeItem(k), LOOK_KEY);
      await watchLooks(page);
      const words = Array.from({ length: 70 }, (_, i) => `Paragraph ${i + 1} of the day.`);
      await openNote(
        h,
        page,
        "Daily/2020-01-02.md",
        // The reminder in the middle: a daily note opens at the end of its words (LiveEditor.tsx),
        // so the mark is out of the window whether drawn before that scroll or after it.
        `# A long past day\n\n${words.slice(0, 35).join("\n\n")}\n\n- [ ] 08:00 Call the bank\n\n${words.slice(35).join("\n\n")}\n`,
      );
      const mark = page.locator(".live-editor .margin-reminder");
      await expect.poll(() => mark.count(), { timeout: 10_000 }).toBe(1);
      await expect
        .poll(
          () =>
            mark.evaluate((e) => {
              const r = e.getBoundingClientRect();
              return r.bottom < 0 || r.top > window.innerHeight;
            }),
          { timeout: 5000 },
        )
        .toBe(true);
      await page.waitForTimeout(400);
      // Scrolled into sight, then drawn again (the note's foot grows, as a minute's tick or a save's
      // facts would draw it): the mark the user is reading beside does not fade out and back.
      await mark.scrollIntoViewIfNeeded();
      const before = await mark.elementHandle();
      await page.addStyleTag({ content: ".live-editor .cm-content { padding-bottom: 97px; }" });
      await expect
        .poll(() => before?.evaluate((e) => e.isConnected), { timeout: 3000 })
        .toBe(false);
      await page.waitForTimeout(300);
      expect(await looksOf(page)).toEqual([]);
      expect(await mark.evaluate((e) => e.classList.contains("is-first-look"))).toBe(false);
      // Not used up: the next note shows it.
      expect(await page.evaluate((k) => localStorage.getItem(k), LOOK_KEY)).toBeNull();
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
