// Every control in a note's header says what it does where you look (found by the user,
// 30 November 2026, through Desk: "this icon is not very obvious for moving the note to a
// different folder", a bare chevron after the folder path). The instance: Move is a small folder
// and the word "Move", in the path's grey, light and dark, at 1,280 and 390 px, and still opens
// the folder box. The whole kind (the rule after a bug found by hand, docs/hand-checks-plan.md):
// every button in a note's header, on a note and on Today, has visible words, or is one of the few
// whose picture is its meaning and is listed below with why; a new bare-icon control fails here
// until it gets a word or a reason.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
  mkdirSync(join(h.vault, "Trips"), { recursive: true });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/**
 * Header controls with a picture and no word, each by its accessible name, and why the picture is
 * enough. Kept short: a control lands here only with a reason a reader would accept.
 */
const PICTURE_IS_ENOUGH: Record<string, string> = {
  // The header's right-hand row as the user chose it (14 November 2026, header option A): find, pin,
  // menu, each a picture every app uses for it, with its words in the tip and the screen reader's.
  "Find in this note": "a magnifier, as everywhere for find; Cmd-F in its tip",
  "Pin to Desk": "a pin, as everywhere for keeping a thing at hand; its words in the tip",
  "The note's menu": "three dots, as everywhere for more; opens a menu of words",
  // In the margin where block handles sit, faint, so nothing moves (docs/emoji-plan.md, section 6).
  "Add icon": "a faint smiley in the margin, which opens the emoji picker; its words in the tip",
  // Today's day heading: a calendar's own arrows and its page (Today, Phase 1).
  "The day before": "a left arrow beside the date, as every calendar has; [ in its tip",
  "The day after": "a right arrow beside the date, as every calendar has; ] in its tip",
  "Choose a day": "a calendar beside the date, opening the month; its words in the tip",
};

/** Every button in the note's header area (its top line and heading), with what it shows. */
const headerButtons = (page: Page) =>
  page.evaluate(() => {
    const roots = [
      ...document.querySelectorAll(
        ".note-card .note-topline, .note-card .note-heading, .day-heading",
      ),
    ];
    const seen = new Set<Element>();
    const out: Array<{ name: string; words: string; shown: boolean }> = [];
    for (const root of roots)
      for (const b of root.querySelectorAll(
        "button, [role='button'], a[aria-label], a.icon-button",
      )) {
        if (seen.has(b)) continue;
        seen.add(b);
        const el = b as HTMLElement;
        const r = el.getBoundingClientRect();
        const shown =
          r.width > 0 &&
          r.height > 0 &&
          getComputedStyle(el).visibility !== "hidden" &&
          !el.closest("[inert]");
        if (!shown) continue;
        // Visible words: the text drawn inside, not the hidden or screen-reader-only parts.
        let words = "";
        const walk = (n: Node) => {
          if (n.nodeType === Node.TEXT_NODE) words += n.textContent ?? "";
          else if (n instanceof HTMLElement) {
            const s = getComputedStyle(n);
            if (s.display === "none" || s.visibility === "hidden") return;
            const rr = n.getBoundingClientRect();
            if (rr.width <= 1 && rr.height <= 1) return;
            for (const c of n.childNodes) walk(c);
          }
        };
        walk(el);
        out.push({
          name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "",
          words: words.trim(),
          shown,
        });
      }
    return out;
  });

describe('a note\'s header says what each control does (30 November 2026: "this icon is not very obvious")', () => {
  for (const scheme of ["light", "dark"] as const)
    for (const width of [1280, 390])
      test(`Move is a folder and the word, in the path's grey, and opens the folder box (${scheme}, ${width} px)`, async () => {
        const { page, problems } = await watchedPage(h);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: scheme });
        await openNote(h, page, "Trips/Re-entry Visa.md", "Some words.\n");
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        const move = page.locator(".note-topline .folder-move");
        await move.waitFor();
        const look = await move.evaluate((b) => {
          const s = getComputedStyle(b);
          const crumb = document
            .querySelector(".note-topline .folder-tool")
            ?.querySelector("a, span, button:not(.folder-move)");
          const r = b.getBoundingClientRect();
          return {
            words: (b.querySelector(".folder-move-word")?.textContent ?? "").trim(),
            icon: !!b.querySelector("svg.icon"),
            color: s.color,
            crumbColor: crumb ? getComputedStyle(crumb).color : null,
            right: r.right,
            pageWidth: document.documentElement.clientWidth,
            oneLine: r.height < 28,
          };
        });
        expect(look.words).toBe("Move");
        expect(look.icon).toBe(true);
        expect(look.oneLine, "on one line").toBe(true);
        expect(look.right, "inside the page").toBeLessThanOrEqual(look.pageWidth);
        // Still the same control: its name, its tip, and the box it opens.
        expect(await move.getAttribute("aria-label")).toBe("Move");
        expect(await move.getAttribute("title")).toBe("Move this note to another folder");
        await move.click();
        await page.locator(".folder-confirm").waitFor();
        expect(await move.getAttribute("aria-expanded")).toBe("true");
        expect(problems).toEqual([]);
        await page.close();
      }, 60_000);

  test("at 390 px a long path gives way to Move: no folder runs into it, and Move keeps its word", async () => {
    const { page, problems } = await watchedPage(h);
    await page.setViewportSize({ width: 390, height: 900 });
    const deep =
      "Projects of the year/Travel and paperwork/Visas and residence permits/Ireland 2026";
    mkdirSync(join(h.vault, deep), { recursive: true });
    await openNote(h, page, `${deep}/Re-entry Visa.md`, "Some words.\n");
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const m = await page.evaluate(() => {
      const move = document.querySelector(".note-topline .folder-move") as HTMLElement;
      const mr = move.getBoundingClientRect();
      const crumbs = document.querySelector(".note-topline .crumbs") as HTMLElement;
      const cr = crumbs.getBoundingClientRect();
      const shown = [...crumbs.children]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width > 0);
      // Into Move, or cut off by the path's own edge rather than shortened to an ellipsis.
      const overlaps = shown.filter(
        (r) => (r.right > mr.left + 0.5 && r.left < mr.right - 0.5) || r.right > cr.right + 0.5,
      ).length;
      const tools = document.querySelector(".note-topline .note-tools")?.getBoundingClientRect();
      return {
        overlaps,
        crumbsRight: cr.right,
        here: (crumbs.lastElementChild as HTMLElement | null)?.textContent ?? "",
        moveLeft: mr.left,
        moveRight: mr.right,
        toolsLeft: tools?.left ?? null,
        word: (move.querySelector(".folder-move-word") as HTMLElement).offsetWidth,
        page: document.documentElement.clientWidth,
      };
    });
    expect(m.overlaps, JSON.stringify(m)).toBe(0);
    expect(m.crumbsRight, JSON.stringify(m)).toBeLessThanOrEqual(m.moveLeft + 0.5);
    expect(m.word, "the word shows").toBeGreaterThan(0);
    expect(m.here, "the note's own folder still says where it is").toBe("Ireland 2026");
    expect(m.moveRight, JSON.stringify(m)).toBeLessThanOrEqual(m.page);
    if (m.toolsLeft !== null)
      expect(m.moveRight, JSON.stringify(m)).toBeLessThanOrEqual(m.toolsLeft);
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);

  test("every control in a note's header, on a note and on Today, shows words or is listed with why its picture is enough", async () => {
    const { page, problems } = await watchedPage(h);
    await page.setViewportSize({ width: 1280, height: 900 });
    const bare: string[] = [];
    const all: string[] = [];
    for (const open of [
      () => openNote(h, page, "Trips/Header words.md", "Some words.\n"),
      async () => {
        await page.evaluate(() => {
          location.hash = "#/today";
        });
        await page.locator(".note-card").first().waitFor();
      },
    ]) {
      await open();
      await settled(page);
      const found = await headerButtons(page);
      expect(found.length, `controls found on screen ${all.length ? 2 : 1}`).toBeGreaterThan(0);
      for (const b of found) {
        all.push(`${b.name} [${b.words}]`);
        if (!b.words && !(b.name in PICTURE_IS_ENOUGH)) bare.push(b.name);
      }
    }
    expect(all.length, `the header's controls: ${all.join("; ")}`).toBeGreaterThan(0);
    expect(bare, `bare pictures in a note's header (all: ${all.join("; ")})`).toEqual([]);
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);
});
