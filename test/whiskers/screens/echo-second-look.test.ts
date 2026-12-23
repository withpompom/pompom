// A second look at the day (found by the user, 24 November 2026, through Desk): the user echoed one
// paragraph, wrote two more naming notes, looked again and read "Nothing to echo yet", as if the
// look had seen nothing. The look did read them: one named its note by a two-word name, which finds
// a home only beside a link (the sure bench, 21 November 2026). The card now says what it saw: a
// paragraph already echoing, and that a short name needs a link. The user's words replaced by test text.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes: {
      "Glazebook.md": "---\nid: g1\n---\n\n# Glazebook\n\nThe glazes I mix.\n",
      "Kiln firing log.md": "---\nid: k1\n---\n\nEach firing of the kiln.\n",
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Today's card, looked at afresh. */
async function look(page: Page) {
  await page.goto(`${h.server.url}/#/`);
  // A hash change keeps the card's last state: load the page afresh, as the second look did.
  await page.reload();
  const card = page.locator(".filing-card:has(#filing-heading)");
  await card.getByRole("button", { name: "Suggest echoes" }).click();
  // The look is done when the card offers something or says nothing came.
  await expect
    .poll(
      async () =>
        (await card.locator(".filing-summary").count()) +
        (await card.getByText(/^Nothing (new )?to echo/).count()),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
  return card;
}

/** Echoes every paragraph the card offers, and waits for it to say so. */
async function echoAll(card: ReturnType<Page["locator"]>) {
  await card.locator(".filing-offer .filing-button").click();
  // 30 s: on a busy Windows run the echo's writes took past 10 s (batch E, 8 December 2026),
  // while 134 runs before passed; the words checked are the same.
  await expect
    .poll(() => card.locator(".filing-lead[role=status]").textContent(), { timeout: 30_000 })
    .toContain("now echo");
}

describe("a second look sees what was added since, and the empty card says what it saw (24 November 2026)", () => {
  test("look, echo, add paragraphs, look again: the new one found; then the empty card is honest", async () => {
    const dayPath = `Daily/${today()}.md`;
    const dayFile = join(h.vault, dayPath);
    mkdirSync(join(h.vault, "Daily"), { recursive: true });
    writeFileSync(
      dayFile,
      "Mixed the new celadon from [[Glazebook]] and the celadon came out clear.\n",
    );
    await h.server.host.syncFiles([dayPath]);
    const w = await watchedPage(h);
    try {
      await echoAll(await look(w.page));
      // Two more paragraphs after the first look: a three-word name, and a one-word name.
      writeFileSync(
        dayFile,
        `${readFileSync(dayFile, "utf8")}\nKiln firing log: cone 6 reached in nine hours, the glaze ran a little.\n\nGlazebook tidy-up tonight, the old recipes first.\n`,
      );
      await h.server.host.syncFiles([dayPath]);
      const second = await look(w.page);
      expect(await second.locator(".filing-summary").textContent()).toContain("1 paragraph");
      await echoAll(second);
      // The one found is the paragraph added after the first look.
      await expect
        .poll(() => readFileSync(join(h.vault, "Kiln firing log.md"), "utf8"), { timeout: 10_000 })
        .toContain("## Echoes from your daily notes");
      // Nothing new now: the card says two already echo, and that a short name needs a link.
      const third = await look(w.page);
      await expect
        .poll(() => third.locator(".filing-lead").first().textContent(), { timeout: 10_000 })
        .toBe("Nothing new to echo.");
      const words = await third.textContent();
      expect(words).toContain("2 paragraphs already echo in their notes.");
      expect(words).toContain("A short name like Glazebook needs a link: [[Glazebook]].");
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
      if (existsSync(dayFile)) writeFileSync(dayFile, "");
    }
  }, 120_000);
});
