// A link to a daily note opens its day, as Today shows it, wherever the link is drawn (a bug found by the
// user, 21 November 2026: an echo's dated footer opened the day on the Note screen, titled
// "2026-11-21", with no day arrows). Each way in a topic note is clicked as a person would: the
// echo's date and its Edit in, a plain link, a link to a heading and one to a block.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, startHarness, watchedPage } from "../shared/harness.ts";

const DAY = "Daily/2026-03-04.md";
const TOPIC = [
  "A topic note, its first line.",
  "",
  "Plain: [[2026-03-04|the plain day link]].",
  "",
  "Heading: [[2026-03-04#Morning|the heading day link]].",
  "",
  "Block: [[2026-03-04#^f-tour01|the block day link]].",
  "",
  "## Echoes from your daily notes",
  "",
  "![[Daily/2026-03-04#^f-tour01]]",
  "",
].join("\n");

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
  mkdirSync(join(h.vault, "Daily"), { recursive: true });
  writeFileSync(
    join(h.vault, DAY),
    "## Morning\n\nBooked the campus tour at three. ^f-tour01\n\n## Evening\n\nRead.\n",
  );
  await h.server.host.syncFiles([DAY]);
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("a link to a daily note opens its day (21 November 2026)", () => {
  const ways: [string, string, string | null][] = [
    ["the echo's Edit in", ".embed-day-caption a.embed-day-open", "^f-tour01"],
    ["a plain link", "text=the plain day link", null],
    ["a link to a heading", "text=the heading day link", "Morning"],
    ["a link to a block", "text=the block day link", "^f-tour01"],
  ];
  for (const [name, at, place] of ways)
    test(`${name}: the day, as Today shows it, at the place named`, async () => {
      const w = await watchedPage(h);
      try {
        await openNote(h, w.page, "Daily links topic.md", TOPIC);
        const link = w.page.locator(".live-editor").locator(at).first();
        await link.waitFor({ timeout: 10_000 });
        // The address itself is the day's, so a new tab or a copied link goes there too.
        const href = await link.getAttribute("href");
        if (href) expect(href, "the link's address").toMatch(/^#\/day\/2026-03-04(\?|$)/);
        await link.click();
        await expect.poll(() => w.page.url(), { timeout: 10_000 }).toMatch(/#\/day\/2026-03-04/);
        const query = new URL(w.page.url().replace("#", "")).searchParams;
        expect(query.get("at")).toBe(place);
        // Today's own heading and day arrows, never the Note screen's file name.
        await expect
          .poll(() => w.page.locator(".day-title .note-title").textContent(), { timeout: 10_000 })
          .toContain("4 March");
        expect(await w.page.getByRole("link", { name: "The day before" }).count()).toBe(1);
        expect(w.problems.filter((p) => !/status of 40[49]/.test(p))).toEqual([]);
      } finally {
        await w.page.close();
      }
    });
});

// With no words of its own such a link reads as its day, and is a link all the same: underlined, and
// opened by a click and by Tab and Enter (22 December 2026: it was drawn as plain words).
describe("a link that reads as its day is a link", () => {
  const UNWRITTEN = "2033-02-03";
  const ways: [string, string, string, string][] = [
    ["by its date", "[[2026-03-04]]", "Wed 4 Mar", "2026-03-04"],
    ["to a heading", "[[2026-03-04#Morning]]", "Wed 4 Mar", "2026-03-04"],
    ["by its place in Daily, not written yet", `[[Daily/${UNWRITTEN}]]`, "Thu 3 Feb", UNWRITTEN],
  ];
  for (const [k, [name, written, words, day]] of ways.entries())
    test(`${name}: underlined, opened by a click, and by Tab and Enter`, async () => {
      const w = await watchedPage(h);
      try {
        await openNote(h, w.page, `Day link ${k}.md`, `First line.\n\nSee ${written} next.\n`);
        const said = w.page.locator(".live-editor .cm-line").filter({ hasText: words });
        const link = said.locator(".cm-lp-wikilink").first();
        await link.waitFor({ timeout: 10_000 });
        expect(await link.textContent()).toContain(words);
        expect(await link.evaluate((e) => getComputedStyle(e).textDecorationLine)).toBe(
          "underline",
        );
        await link.click();
        const there = new RegExp(`#/day/${day}`);
        await expect.poll(() => w.page.url(), { timeout: 10_000 }).toMatch(there);
        await w.page.goBack();
        await link.waitFor({ timeout: 10_000 });
        // At rest Tab steps through the links; in the text it is the text's own.
        if (await w.page.evaluate(() => document.activeElement?.classList.contains("cm-content")))
          await w.page.keyboard.press("Escape");
        const on = () =>
          w.page.evaluate(() => document.activeElement?.getAttribute("data-lp-target") ?? "");
        for (let i = 0; i < 60 && !(await on()).includes(day); i++)
          await w.page.keyboard.press("Tab");
        expect(await on()).toContain(day);
        await w.page.keyboard.press("Enter");
        await expect.poll(() => w.page.url(), { timeout: 10_000 }).toMatch(there);
      } finally {
        await w.page.close();
      }
    });
});
