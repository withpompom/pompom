// The smart table's private suggestion (two bugs found by the user, 23 November 2026, through Desk,
// with pictures): its question sat in the table's own line, so with the table as the note's last
// block it stood right above the empty writing line, inside the note ("find a better place for that
// prompt"); and after Move it asked again, "Move, and make it private" with Cancel ("these buttons
// are shown. they are not relevant"). The question is about the whole note: it shows with the
// note's notices under the title's line, never among the words, and Move from it moves at once.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

// The table the note's last block, as in the user's picture.
const PAPERS =
  "# Papers\n\nWhat to renew this year.\n\n| Name | Nr. | Expires |\n| --- | --- | --- |\n| Passport | EX1234 | 2029-04-18 |\n| Insurance | AB2345 | 2027-02-01 |\n| Tax | CD3456 | 2028-01-01 |\n";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the private suggestion is the note's notice, and its Move asks nothing more (23 November 2026)", () => {
  test("under the title's line, never in the note's words", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Renewals.md", PAPERS);
      await w.page.locator(".private-offer").waitFor({ timeout: 10_000 });
      const where = await w.page.evaluate(() => {
        const offer = document.querySelector(".private-offer") as HTMLElement;
        const meta = document.querySelector(".note-meta")?.getBoundingClientRect();
        const words = document.querySelector(".live-editor .cm-content")?.getBoundingClientRect();
        const o = offer.getBoundingClientRect();
        return {
          inWords: !!offer.closest(".live-editor"),
          linesInWords: document.querySelectorAll(".live-editor .cm-table-private-line").length,
          belowMeta: !!meta && o.top >= meta.bottom - 1,
          aboveWords: !!words && o.bottom <= words.top + 1,
          text: offer.querySelector(".draft-message")?.textContent,
        };
      });
      expect(where).toEqual({
        inWords: false,
        linesInWords: 0,
        belowMeta: true,
        aboveWords: true,
        text: "A table here holds document numbers. Move this note to Private?",
      });
      // Another note opened: the offer stays with its own note.
      await openNote(h, w.page, "Plain.md", "# Plain\n\nNothing to hide here.\n");
      expect(await w.page.locator(".private-offer").count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("Move moves into Private at once and says so, with Undo; no second question", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Renewals two.md", PAPERS);
      await w.page.locator(".private-offer").waitFor({ timeout: 10_000 });
      await w.page.getByRole("button", { name: "Move this note to Private" }).click();
      await expect
        .poll(() => existsSync(join(h.vault, "Private/Renewals two.md")), { timeout: 10_000 })
        .toBe(true);
      await settled(w.page);
      expect(await w.page.getByRole("button", { name: /make it private/i }).count()).toBe(0);
      await expect
        .poll(() => w.page.locator(".draft-notice .draft-message").first().textContent(), {
          timeout: 10_000,
        })
        .toBe("Moved to Private. This note is now kept out of Ask Pompom and notifications.");
      await w.page.getByRole("button", { name: "Undo the move" }).waitFor();
      expect(await w.page.locator(".private-offer").count()).toBe(0);
      // A move into Private asks nothing, so not even a 409 (23 November 2026).
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
