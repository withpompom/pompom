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
