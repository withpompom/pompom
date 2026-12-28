// No screen shows a code from a task's line: a repeat's id and date, a notice's bracket, the place of
// a daily note (found by the user, 17 December 2026: "🔁 every Monday · m5n6p7 · 2026-12-14" under
// Backlinks). One vault of such tasks, English and Chinese; each screen that quotes a note is opened
// and read whole, its titles and screen reader labels too, after its words are seen to be there. And
// on a day's page, a task its To do card lists is counted under Backlinks, not quoted again.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const dayIn = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const DUE = dayIn(3);
const PAST = dayIn(-3);

const NOTES = {
  "Quince House.md": "# Quince House\n\nA house.\n",
  "Quince jobs/Home.md": [
    `- [ ] Pay quince rent for [[Quince House]] [[Daily/${DUE}]] 🔁 every month on the 1st · m5n6p7 · ${DUE} (@${DUE} 09:00)`,
    `- [ ] 倒垃圾 [[Quince House]] [[Daily/${DUE}]] 🔁 每两周周四 · b3c4d5 · ${DUE}`,
    "",
    "The last line.",
    "",
  ].join("\n"),
  "Quince jobs/Paint.md": `- [ ] Paint Quince House 🔁 every Monday · k7q2xd · ${DUE}\n\nThe last line.\n`,
  "Quince jobs/Talk.md": `We talk about quince jam on [[Daily/${DUE}]].\n`,
  [`Daily/${PAST}.md`]: `- [x] Dust Quince House 🔁 every Monday · r84md5 · ${PAST}\n\nQuiet.\n`,
  [`Daily/${DUE}.md`]: "Quiet.\n",
};

/** What a person, or a screen reader, must never be given. */
const CODES = "m5n6p7|b3c4d5|k7q2xd|r84md5|\\(@\\d|Daily/\\d|· \\d{4}-\\d\\d-\\d\\d";

/** Every code on the page, where it is: words in sight, titles and labels. */
const codes = (page: Page) =>
  page.evaluate((source) => {
    const re = new RegExp(source);
    const seen = (e: Element) =>
      e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const out: string[] = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const e = n as HTMLElement;
      if (!seen(e)) continue;
      const where = `${e.tagName.toLowerCase()}.${e.getAttribute("class") ?? ""}`;
      for (const name of ["title", "aria-label", "data-tooltip"]) {
        const said = e.getAttribute(name);
        if (said && re.test(said)) out.push(`${where} ${name}: ${said}`);
      }
      const words = e.innerText ?? "";
      // The innermost element that holds it, so a code split over several spans is found too.
      if (
        re.test(words) &&
        ![...e.children].some((c) => re.test((c as HTMLElement).innerText ?? ""))
      )
        out.push(`${where}: ${words.slice(0, 200)}`);
    }
    return out;
  }, CODES);

const go = async (page: Page, hash: string) => {
  await page.evaluate((h) => {
    location.hash = h;
  }, hash);
  await settled(page);
};

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ notes: NOTES });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("no screen shows a code from a task's line (17 December 2026)", () => {
  const backlinks = (page: Page) =>
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Backlinks", exact: true }) });

  test("Backlinks and unlinked mentions", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.setViewportSize({ width: 1900, height: 1300 });
      await go(w.page, "#/note/Quince%20House.md");
      const rail = backlinks(w.page);
      await rail.getByText("Pay quince rent").waitFor();
      await rail.getByText("倒垃圾").waitFor();
      expect(await codes(w.page)).toEqual([]);
      // Looked for a moment later than the links, at the foot of the column.
      await w.page.locator(".mention-passage", { hasText: "Paint Quince House" }).waitFor();
      await w.page.locator(".mention-passage", { hasText: "Dust Quince House" }).waitFor();
      expect(await codes(w.page)).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("search, the matches inside a note, and a search for the code itself", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.keyboard.press("ControlOrMeta+k");
      await w.page.locator(".bar-input").waitFor();
      for (const [asked, words] of [
        ["quince rent", "Pay quince rent"],
        ["倒垃圾", "倒垃圾"],
        ["Dust Quince", "Dust Quince House"],
        ["m5n6p7", "Pay quince rent"],
      ] as const) {
        await w.page.locator(".bar-input").fill(asked);
        await w.page.locator(".bar-results .bar-passage", { hasText: words }).first().waitFor();
        await w.page.locator(".bar-inside", { hasText: words }).waitFor();
        // "Ask Pompom" and "Copy for another AI" repeat the words typed, a code too: not a note's.
        const typed = /^(?:button\.bar-result bar-(?:ask|copy)-row|span\.bar-(?:ask|copy)-text)\b/;
        const quoted = (await codes(w.page)).filter((c) => !typed.test(c));
        expect(quoted, asked).toEqual([]);
      }
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("a folder's page, the notes themselves, the day and Today", async () => {
    const w = await watchedPage(h);
    try {
      for (const [hash, words] of [
        ["#/folder/Quince%20jobs", "Pay quince rent"],
        ["#/note/Quince%20jobs/Home.md", "Pay quince rent"],
        [`#/day/${PAST}`, "Dust Quince House"],
        [`#/day/${DUE}`, "Pay quince rent"],
        ["#/", "To do"],
      ] as const) {
        await go(w.page, hash);
        await w.page.getByText(words).first().waitFor();
        expect(await codes(w.page), hash).toEqual([]);
      }
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("a day's page: its tasks in To do, the sentence in Backlinks, and how many are in To do", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.setViewportSize({ width: 1900, height: 1300 });
      await go(w.page, `#/day/${DUE}`);
      const rail = backlinks(w.page);
      await rail.getByText("We talk about quince jam").waitFor();
      await rail.getByText("2 more in To do", { exact: true }).waitFor();
      expect(await rail.getByText("Pay quince rent").count()).toBe(0);
      expect(await w.page.locator(".do-text", { hasText: "Pay quince rent" }).count()).toBe(1);
      expect(await w.page.locator(".do-text", { hasText: "倒垃圾" }).count()).toBe(1);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
