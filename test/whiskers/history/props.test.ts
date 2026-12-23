// The TCD case, as the user met it (a bug found by the user, 21 November 2026): on the note TCD, the
// alias "Trinity College Dublin" was removed through Edit properties; History listed the change as
// "deleted some text", offered Put back what this deleted, and then said "Nothing to put back".
// Here the alias is removed the same way, by the keys, and History must say it in words and bring
// it back (docs/history-props-plan.md, sections 1 to 3).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type Harness,
  openNote,
  placeCursor,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

const ALIAS = "  - Trinity College Dublin\n";
const TCD = `---\naliases:\n${ALIAS}  - TCD\n---\n# TCD\n\nOpen Day in March.\n`;

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("History puts back a removed alias (21 November 2026)", () => {
  test("removed through Edit properties: said in words, and Put back brings it back", async () => {
    const w = await watchedPage(h);
    const disk = () => readFileSync(join(h.vault, "TCD.md"), "utf8");
    try {
      await openNote(h, w.page, "TCD.md", TCD);
      // The note's menu, Edit properties: the raw lines open in place.
      await w.page.locator(".note-menu-button").first().click();
      await w.page.locator(".note-menu-list [data-row='properties']").click();
      await w.page.locator(".cm-line", { hasText: "Trinity College Dublin" }).waitFor();
      // The alias's whole line, taken out by the keys.
      await placeCursor(w.page, TCD.indexOf(ALIAS));
      await w.page.keyboard.press("Shift+ArrowDown");
      await w.page.keyboard.press("Backspace");
      await w.page.keyboard.press("Escape");
      const removed = TCD.replace(ALIAS, "");
      await expect.poll(disk, { timeout: 10_000 }).toBe(removed);
      // Where the cursor is now, in the body: the put-back must not move it.
      const body = removed.indexOf("Open Day");
      await placeCursor(w.page, body);
      // Editing now says what happened, in words.
      const history = w.page.locator("section.history");
      const row = history.locator(".history-now .burst-row");
      await expect
        .poll(() => row.first().textContent(), { timeout: 10_000 })
        .toContain("removed the alias Trinity College Dublin");
      expect(await row.first().textContent()).not.toContain("some text");
      await history
        .locator(".history-now")
        .getByRole("button", { name: "Put back what this deleted" })
        .click();
      await expect.poll(disk, { timeout: 10_000 }).toBe(TCD);
      await history
        .locator(".history-notice", { hasText: "Put back the alias Trinity College Dublin" })
        .waitFor({ timeout: 10_000 });
      // One Cmd-Z in the note takes the whole put-back out, and the cursor stays where it was.
      const head = () =>
        w.page.evaluate(
          () =>
            (
              document.querySelector(".live-editor") as HTMLElement & {
                liveView: { state: { selection: { main: { head: number } } } };
              }
            ).liveView.state.selection.main.head,
        );
      await w.page.evaluate(() =>
        (
          document.querySelector(".live-editor") as HTMLElement & { liveView: { focus(): void } }
        ).liveView.focus(),
      );
      expect(await head()).toBe(TCD.indexOf("Open Day"));
      await w.page.keyboard.press("ControlOrMeta+z");
      await expect.poll(disk, { timeout: 10_000 }).toBe(removed);
      expect(await head()).toBe(body);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 90_000);
});
