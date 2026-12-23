// A note whose file name has two spaces together, or spaces at an end, opens with no Rename offer
// (Desk, 26 November 2026, on the user's clipping "Deepseek R1可能找到了超越人类的办法  TL;DR.md": the
// clipper wrote a space for the title's "|" beside the spaces around it, and Pompom offered to
// rename the note the moment it opened, before anything was typed). The title keeps the
// spaces inside a name as they are, so only a name you changed is offered (renameTarget).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("a name with spaces together (26 November 2026)", () => {
  test("opens with no Rename offer, English and Chinese; a name typed anew is still offered", async () => {
    const w = await watchedPage(h);
    try {
      for (const name of ["Two  spaces here", "超越人类的办法  TL;DR"]) {
        await openNote(h, w.page, `${name}.md`, "One line.\n");
        const field = w.page.locator(".note-title-field");
        await expect.poll(() => field.inputValue(), { timeout: 5000 }).toBe(name);
        // Long enough for a render after the open to have drawn an offer.
        await w.page.waitForTimeout(500);
        expect(await w.page.locator(".rename-confirm").count()).toBe(0);
      }
      // A real change is still offered, the spaces inside the name kept.
      const field = w.page.locator(".note-title-field");
      await field.click();
      await w.page.keyboard.press("End");
      await w.page.keyboard.type(" 2");
      await expect
        .poll(() => w.page.locator(".rename-confirm span").textContent())
        .toBe("Rename this note to “超越人类的办法  TL;DR 2”? Links to it will be updated.");
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});
