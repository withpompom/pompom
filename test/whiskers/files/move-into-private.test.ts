// Moving a note into Private (found by the user, 23 November 2026, through Desk): the first Move
// did not move; a second button, "Move, and make it private", did. A move into Private now moves at
// once and says so, with Undo; a move out of Private still asks first, as it could let the words out.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";
import { withoutRacedRenders } from "../shared/raced-render.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("making something private never asks; a move out of Private still does (23 November 2026)", () => {
  test("Move into Private: moved, said, Undo offered, nothing asked; out again: asked first", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Passports.md", "# Passports\n\nWhere they are kept.\n");
      await w.page.getByRole("button", { name: "Move", exact: true }).click();
      await w.page.locator(".folder-input").fill("Private");
      await w.page
        .getByRole("option", { name: /^Private/ })
        .first()
        .click();
      await expect
        .poll(() => existsSync(join(h.vault, "Private/Passports.md")), { timeout: 10_000 })
        .toBe(true);
      await settled(w.page);
      expect(await w.page.getByRole("button", { name: /make it private/i }).count()).toBe(0);
      await expect
        .poll(() => w.page.locator(".draft-notice .draft-message").first().textContent())
        .toBe("Moved to Private. This note is now kept out of Ask Pompom and notifications.");
      await w.page.getByRole("button", { name: "Undo the move" }).waitFor();
      // Nothing was asked, so not even a 409.
      expect(w.problems).toEqual([]);

      // Out of Private: asked first, nothing moved before the answer.
      await w.page.getByRole("button", { name: "Move", exact: true }).click();
      await w.page.locator(".folder-input").fill("Shelf");
      await w.page.keyboard.press("Enter");
      await expect
        .poll(() => w.page.locator(".move-question-text").first().textContent())
        .toMatch(/^Moved out of Private, this note will no longer be private/);
      expect(existsSync(join(h.vault, "Private/Passports.md"))).toBe(true);
      // The only problem is the question itself, a 409 until answered.
      expect(w.problems.filter((p) => !/status (of )?409/.test(p))).toEqual([]);
      expect(w.problems.some((p) => /^status 409: .*\/api\/note\/move$/.test(p))).toBe(true);

      // Answered: out of Private. Its Undo takes it back in at once and says so, asking nothing
      // (23 November 2026, "a, one rule everywhere").
      await w.page.locator(".move-question .rename-yes").click();
      await expect
        .poll(() => existsSync(join(h.vault, "Shelf/Passports.md")), { timeout: 10_000 })
        .toBe(true);
      await settled(w.page);
      const asked = w.problems.length;
      await w.page.getByRole("button", { name: "Undo the move" }).click();
      await expect
        .poll(() => existsSync(join(h.vault, "Private/Passports.md")), { timeout: 10_000 })
        .toBe(true);
      expect(existsSync(join(h.vault, "Shelf/Passports.md"))).toBe(false);
      await expect
        .poll(() => w.page.locator(".edit-notice").first().textContent())
        .toBe("Undone. It is private again: kept out of Ask Pompom and notifications.");
      expect(await w.page.getByRole("button", { name: /^Undo, and make it/ }).count()).toBe(0);
      // Going back, a render of the place it leaves can race the move (the Windows PC, 20 December 2026).
      expect(withoutRacedRenders(w.problems.slice(asked), ["Shelf/Passports.md"])).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 90_000);

  test("Moving a passage into a private note: moved at once, the words said to be private now", async () => {
    const w = await watchedPage(h);
    try {
      mkdirSync(join(h.vault, "Private"), { recursive: true });
      writeFileSync(join(h.vault, "Private/Journal.md"), "# Journal\n");
      await h.server.host.syncFiles(["Private/Journal.md"]);
      await openNote(
        h,
        w.page,
        "Errands.md",
        "# Errands\n\nThe safe's code is in the blue box.\n\nBuy milk.\n",
      );
      await w.page.locator(".cm-line", { hasText: "blue box" }).click();
      await w.page.keyboard.press("Alt+Shift+KeyM");
      const panel = w.page.locator(".block-move-panel");
      await w.page.locator("#move-block-to").fill("Journal");
      await panel.locator(".folder-row", { hasText: "Journal" }).first().waitFor();
      await w.page.keyboard.press("Enter");
      await panel.getByRole("button", { name: "Move" }).click();
      await expect
        .poll(() => readFileSync(join(h.vault, "Private/Journal.md"), "utf8"), { timeout: 10_000 })
        .toContain("The safe's code is in the blue box.");
      await expect
        .poll(() => w.page.locator(".block-moved .draft-message").textContent())
        .toContain("These words are now kept out of Ask Pompom and notifications.");
      expect(await panel.getByRole("alert").count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("Putting a note back into Private: put back at once, said to be private there", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Loose ends.md", "# Loose ends\n\nNothing secret yet.\n");
      // The screens put a note back where it was; another place is the command's own (`--to`),
      // asked here through the browser's shell, as the screens ask.
      const run = (command: string, input: Record<string, unknown>) =>
        w.page.evaluate(
          async ([command, input]) => {
            const res = await fetch(`/api/${(command as string).split(" ").join("/")}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
              },
              body: JSON.stringify(input),
            });
            return { status: res.status, body: await res.json() };
          },
          [command, input] as const,
        );
      const t = await run("note trash", { note: "Loose ends.md" });
      expect(t.status).toBe(200);
      const r = await run("trash restore", { id: t.body.id, to: "Private" });
      expect(r.status).toBe(200);
      expect(r.body.madePrivate).toBe(1);
      expect(existsSync(join(h.vault, "Private/Loose ends.md"))).toBe(true);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
