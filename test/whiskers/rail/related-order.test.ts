// The Note rail's order (11 December 2026): Backlinks, Related, Around this note, Unlinked
// mentions, History last. Related fills late and changes by itself, so nothing under it may move
// while someone uses it: the pointer or the focus there keeps Related's height. The list's answers
// are stood in for here, so their times are the check's own.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readFeatures } from "../../../packages/core/src/features.ts";
import { editorText, type Harness, startHarness, watchedPage } from "../shared/harness.ts";

const NOTE = "# Gripper\n\nSoft fingers hold an egg.\n";
const ORDER = ["Backlinks", "Related", "Around this note", "Unlinked mentions", "History"];

let h: Harness;
let off: Harness;
beforeAll(async () => {
  const notes = {
    "Gripper.md": NOTE,
    "Second.md": NOTE.replace("Gripper", "Second"),
    "Linker.md": "# Linker\n\nSee [[Gripper]] and [[Second]].\n",
    "Daily/2026-10-08.md": "A day's words.\n",
  };
  h = await startHarness({
    notes,
    server: { features: { ...readFeatures({}), "related-notes": true } },
  });
  off = await startHarness({
    // A vault of its own: a second copy of one is refused its captures.
    notes: { ...notes, "pompom.yaml": "version: 1\nid: s4mp1e5a7rt2z0k3\n" },
    server: { features: { ...readFeatures({}), "related-notes": false } },
  });
}, 240_000);
afterAll(async () => {
  await h?.close();
  await off?.close();
});

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    path: `Close ${i + 1}.md`,
    title: i === 1 ? "强化学习与抓手" : `Close ${i + 1}`,
    ...(i === 2 ? { icon: "🚀" } : {}),
    line: 3,
    preview: `A passage close to this note, number ${i + 1}. `.repeat(1 + (i % 3) * 4),
  }));
const READY = {
  model: "here",
  got: 0,
  size: 135_000_000,
  elsewhere: false,
  reading: false,
  read: 40,
  total: 40,
  stopped: false,
  notes: 40,
};

/** Related's answers, as the check sets them: how many rows, held back until when, and its status. */
async function answers(page: Page, first: { n: number; until?: Promise<void>; status?: object }) {
  const now = { n: first.n, status: { ...READY, ...first.status } };
  await page.route("**/api/related", async (route) => {
    const { n } = now;
    await first.until;
    await route.fulfill({ json: { state: "ready", related: rows(n) } }).catch(() => {});
  });
  await page.route("**/api/related/status", (route) => route.fulfill({ json: now.status }));
  return now;
}

async function open(page: Page, path: string) {
  await page.evaluate((p) => {
    location.hash = `#/note/${p.split("/").map(encodeURIComponent).join("/")}`;
  }, path);
  await expect.poll(() => editorText(page), { timeout: 10_000 }).not.toBeNull();
  await page
    .locator(".rail-title", { hasText: /^History$/ })
    .waitFor({ state: "visible", timeout: 10_000 });
}

const history = (page: Page) => page.locator(".rail-title", { hasText: /^History$/ });
const topOf = async (page: Page, title: string) =>
  (await page.locator(".rail .rail-title", { hasText: new RegExp(`^${title}$`) }).boundingBox())
    ?.y ?? Number.NaN;
/** The room between the card above Related's place and the one below it. */
const gapOf = (page: Page) =>
  page.evaluate(() => {
    const room = document.querySelector(".related-room") as HTMLElement;
    const up = room.previousElementSibling as HTMLElement;
    const down = room.nextElementSibling as HTMLElement;
    return down.getBoundingClientRect().top - up.getBoundingClientRect().bottom;
  });
const shownRows = (page: Page) => page.locator(".related-notes .backlink.related:visible").count();
/** The cards under Related are drawn and no longer changing of themselves (Around, mentions, History). */
async function steady(page: Page) {
  // Shown at all: until Related is known, or its wait is over, they are there but not seen.
  await page.locator(".rail-below:not([data-waits])").waitFor({ timeout: 10_000 });
  let last = Number.NaN;
  await expect
    .poll(
      async () => {
        const y = await topOf(page, "History");
        const same = y === last;
        last = y;
        return same;
      },
      { timeout: 10_000, interval: 400 },
    )
    .toBe(true);
}

describe("the Note rail's order, and its stillness (11 December 2026)", () => {
  test("Backlinks, Related, Around this note, Unlinked mentions, and History last", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.setViewportSize({ width: 1700, height: 1400 });
      await answers(w.page, { n: 5 });
      await open(w.page, "Gripper.md");
      await expect.poll(() => shownRows(w.page), { timeout: 10_000 }).toBe(3);
      const titles = async () =>
        (await w.page.locator(".rail .rail-title").allTextContents()).filter((t) =>
          ORDER.includes(t.trim()),
        );
      await expect.poll(titles, { timeout: 10_000 }).toEqual(ORDER);
      // Three at first; "2 more" opens the rest in place, keeps the focus and moves nothing above.
      const related = await topOf(w.page, "Related");
      const around = await topOf(w.page, "Around this note");
      await w.page.locator(".related-notes").getByRole("button", { name: "2 more" }).click();
      await expect.poll(() => shownRows(w.page)).toBe(5);
      expect(await topOf(w.page, "Related")).toBe(related);
      expect(await topOf(w.page, "Around this note")).toBeGreaterThan(around);
      expect(
        await w.page.evaluate(
          () => document.activeElement?.querySelector(".backlink-title")?.textContent,
        ),
      ).toBe("Close 4");
      // Every row takes the same room, however long its passage.
      const heights = await w.page
        .locator(".related-notes .backlink.related")
        .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      expect(new Set(heights).size, heights.join(", ")).toBe(1);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });

  test("2 more pressed from the keyboard while the pointer rests on a card under it: the rest is seen whole", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1600 });
      await answers(page, { n: 5 });
      await open(page, "Gripper.md");
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(3);
      await steady(page);
      await history(page).hover();
      const room = page.locator(".related-room");
      await expect.poll(() => room.getAttribute("style")).toContain("height");
      await page.locator(".related-more").focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => shownRows(page)).toBe(5);
      const bottom = async (l: ReturnType<Page["locator"]>) => {
        const b = await l.boundingBox();
        return b ? b.y + b.height : Number.NaN;
      };
      const last = await bottom(page.locator(".related-notes .backlink.related").last());
      expect(await bottom(room)).toBeGreaterThanOrEqual(last - 1);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("three notes or fewer: no button", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.setViewportSize({ width: 1700, height: 1400 });
      await answers(w.page, { n: 3 });
      await open(w.page, "Gripper.md");
      await expect.poll(() => shownRows(w.page), { timeout: 10_000 }).toBe(3);
      expect(await w.page.locator(".related-more").count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });

  for (const held of ["pointer", "focus"] as const)
    test(`a list that comes late moves nothing under it while the ${held} is there; its empty room goes once it leaves`, async () => {
      const w = await watchedPage(h);
      const { page } = w;
      try {
        await page.setViewportSize({ width: 1700, height: 1600 });
        let answer = () => {};
        const until = new Promise<void>((r) => {
          answer = r;
        });
        await answers(page, { n: 2, until });
        await open(page, "Second.md");
        // Once the cards are drawn: one drawn again would take the focus with it.
        await steady(page);
        const title = page.locator(".rail-below .rail-title[tabindex]");
        if (held === "pointer") await history(page).hover();
        else await title.focus();
        const before = await topOf(page, "History");
        expect(await shownRows(page)).toBe(0);
        answer();
        await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(2);
        if (held === "focus")
          expect(await title.evaluate((e) => e === document.activeElement)).toBe(true);
        expect(await topOf(page, "History")).toBeCloseTo(before, 0);
        if (held === "pointer") await page.mouse.move(400, 500);
        else await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await expect.poll(() => topOf(page, "History")).toBeLessThan(before - 100);
        expect(w.problems).toEqual([]);
      } finally {
        await page.close();
      }
    });

  test("a longer list found by reading on waits while the pointer is on a card under it, and comes once it leaves", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1600 });
      const now = await answers(page, { n: 2, status: { reading: true, read: 20 } });
      await open(page, "Gripper.md");
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(2);
      await steady(page);
      await history(page).hover();
      const before = await topOf(page, "History");
      now.n = 5;
      now.status = { ...READY };
      // Longer than two of its looks, 2 s apart.
      await page.waitForTimeout(4500);
      expect(await shownRows(page)).toBe(2);
      expect(await topOf(page, "History")).toBeCloseTo(before, 0);
      await page.mouse.move(400, 500);
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(3);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("a second note opened while the vault is read: its late list lets nothing go at the next look", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1600 });
      let answer = () => {};
      const until = new Promise<void>((r) => {
        answer = r;
      });
      // The tallest it comes: three rows, "2 more" and how far the reading is.
      await answers(page, { n: 5, until, status: { reading: true, read: 20 } });
      await open(page, "Gripper.md");
      await page.waitForTimeout(500);
      await open(page, "Second.md");
      await expect
        .poll(() => editorText(page), { timeout: 10_000 })
        .toBe(NOTE.replace("Gripper", "Second"));
      await history(page).hover();
      await steady(page);
      const before = await topOf(page, "History");
      answer();
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(3);
      // Past its next look, 2 s on.
      await page.waitForTimeout(2500);
      expect(await topOf(page, "History")).toBeCloseTo(before, 0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("a button in a card under it that goes as it is pressed holds nothing: the next list still comes", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1600 });
      const now = await answers(page, { n: 2, status: { reading: true, read: 20 } });
      await open(page, "Gripper.md");
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(2);
      // As History's Cancel does: it has the focus, and goes with it.
      await page.evaluate(() => {
        const b = document.createElement("button");
        document.querySelector(".rail-below")?.append(b);
        b.focus();
        b.remove();
      });
      now.n = 5;
      now.status = { ...READY };
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(3);
      expect(
        await page.locator(".related-room").evaluate((e) => (e as HTMLElement).style.minHeight),
      ).toBe("");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("the same with nothing being read: the room held for a late list goes with the button", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1600 });
      let answer = () => {};
      const until = new Promise<void>((r) => {
        answer = r;
      });
      await answers(page, { n: 1, until });
      await open(page, "Second.md");
      await steady(page);
      await page.evaluate(() => {
        const b = document.createElement("button");
        b.id = "goes";
        document.querySelector(".rail-below")?.append(b);
        b.focus();
      });
      answer();
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(1);
      const before = await topOf(page, "History");
      await page.waitForTimeout(300);
      expect(await topOf(page, "History")).toBeCloseTo(before, 0);
      await page.evaluate(() => document.getElementById("goes")?.remove());
      await expect.poll(() => topOf(page, "History")).toBeLessThan(before - 100);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("a day's note opened, or Not now pressed, while the pointer is on a card under it: no empty room is left", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1600 });
      await page.evaluate(() => localStorage.removeItem("pompom.related.not-now"));
      const now = await answers(page, { n: 5 });
      await open(page, "Gripper.md");
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(3);
      await steady(page);
      const least = () =>
        page.locator(".related-room").evaluate((e) => (e as HTMLElement).style.minHeight);
      await history(page).hover();
      await expect.poll(least).not.toBe("");
      await open(page, "Daily/2026-10-08.md");
      await expect.poll(() => page.locator(".related-notes").count()).toBe(0);
      await expect.poll(() => gapOf(page)).toBeCloseTo(28, 0);
      now.status = { ...READY, model: "missing" };
      await open(page, "Gripper.md");
      const offer = page.locator(".related-notes").getByRole("button", { name: "Not now" });
      await offer.waitFor({ timeout: 10_000 });
      await steady(page);
      await history(page).hover();
      await expect.poll(least).not.toBe("");
      await offer.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => page.locator(".related-notes").count()).toBe(0);
      await expect.poll(() => gapOf(page)).toBeCloseTo(28, 0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.evaluate(() => localStorage.removeItem("pompom.related.not-now"));
      await page.close();
    }
  });

  test("in the drawer, three notes and 2 more", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1100, height: 900 });
      await answers(page, { n: 5 });
      await page.evaluate(() => {
        location.hash = "#/note/Gripper.md";
      });
      // Today, open before it, has a strip of its own.
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(NOTE);
      await page.locator(".related-room").waitFor({ state: "attached" });
      await page.locator(".rail-strip").click();
      await expect.poll(() => shownRows(page), { timeout: 10_000 }).toBe(3);
      await page.locator(".related-notes").getByRole("button", { name: "2 more" }).click();
      await expect.poll(() => shownRows(page)).toBe(5);
      expect(await page.locator(".related-more").count()).toBe(0);
      // The focus went on to the fourth note, not lost with the button.
      expect(
        await page.evaluate(
          () => document.activeElement?.querySelector(".backlink-title")?.textContent,
        ),
      ).toBe("Close 4");
      // The drawer is shorter than its cards: the pointer on one of them squeezes nothing above it.
      await history(page).scrollIntoViewIfNeeded();
      await steady(page);
      const room = () =>
        page.locator(".related-room").evaluate((e) => Math.round(e.getBoundingClientRect().height));
      const [top, tall] = [await topOf(page, "History"), await room()];
      await history(page).hover();
      await page.waitForTimeout(300);
      expect(await page.locator(".related-room").getAttribute("style")).toContain("height");
      expect(await room()).toBe(tall);
      expect(await topOf(page, "History")).toBeCloseTo(top, 0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("without its file, the offer stands there; Not now takes it away and nothing above it moves", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.setViewportSize({ width: 1700, height: 1200 });
      await page.evaluate(() => localStorage.removeItem("pompom.related.not-now"));
      await answers(page, { n: 0, status: { model: "missing" } });
      await open(page, "Gripper.md");
      const offer = page.locator(".related-notes").getByRole("button", { name: "Not now" });
      await offer.waitFor({ timeout: 10_000 });
      const above = await topOf(page, "Backlinks");
      await offer.click();
      await expect.poll(() => page.locator(".related-notes").count()).toBe(0);
      expect(await topOf(page, "Backlinks")).toBe(above);
      expect(await gapOf(page)).toBeCloseTo(28, 0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.evaluate(() => localStorage.removeItem("pompom.related.not-now"));
      await page.close();
    }
  });

  test("with Related off, and on a day's note, there is no card and no gap where it would be", async () => {
    for (const [server, path] of [
      [off, "Gripper.md"],
      [h, "Daily/2026-10-08.md"],
    ] as const) {
      const w = await watchedPage(server);
      const { page } = w;
      try {
        await page.setViewportSize({ width: 1700, height: 1200 });
        if (server === h) await answers(page, { n: 5 });
        await open(page, path);
        expect(await page.locator(".related-notes").count(), path).toBe(0);
        expect(await gapOf(page), path).toBeCloseTo(28, 0);
        expect(w.problems, path).toEqual([]);
      } finally {
        await page.close();
      }
    }
  });
});
