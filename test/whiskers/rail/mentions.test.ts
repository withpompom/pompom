// Unlinked mentions, as the user met them by hand (23 November 2026, a screenshot of a note's rail): a
// mention inside a table shown as the whole table flattened with its pipes, two "Dentist" cards
// alike that open different notes, and no Link on a mention. Hand-checks plan 3c, kinds 1, 2 and 5,
// first cases. The user's notes are replaced by invented ones of the same shape.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const ROW_NOTE = [
  "# Dentist",
  "",
  "## Visits",
  "",
  "| Who | When | Where |",
  "| --- | --- | --- |",
  "| Elena | Tue 1 Dec | Old Town |",
  "| Sam | Fri 4 Dec | High Street |",
  "",
].join("\n");
const WORDS_NOTE = "# Dentist\n\nElena asked for a check before the holidays.\n";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    prepare: (vault) => {
      mkdirSync(join(vault, "Health"), { recursive: true });
      mkdirSync(join(vault, "Family"), { recursive: true });
      writeFileSync(join(vault, "Health/Dentist.md"), ROW_NOTE);
      writeFileSync(join(vault, "Family/Dentist.md"), WORDS_NOTE);
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("Unlinked mentions in the rail (23 November 2026)", () => {
  test("no pipes, no two cards alike, and Link on every passage, undone by one Cmd-Z", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Elena.md", "# Elena\n\nNotes about Elena.\n");
      const section = w.page.locator("section:has(> h2.rail-title:text-is('Unlinked mentions'))");
      const cards = section.locator(".backlink.mention");
      await expect.poll(() => cards.count(), { timeout: 15_000 }).toBe(2);

      // Kind 1: no raw Markdown in Pompom's own text.
      for (const text of await cards.allTextContents()) {
        expect(text).not.toMatch(/\||\[\[|\*\*/);
      }
      // The row reads as a row: where it is, and its cells by their columns' names.
      const row = section.locator(".backlink-row");
      await expect
        .poll(() => row.locator(".backlink-row-in").textContent())
        .toBe("A row in Visits");
      expect(await row.locator(".backlink-pair-label").allTextContents()).toEqual([
        "Who",
        "When",
        "Where",
      ]);

      // Kind 2: two cards with the same title differ by something shown (their folders).
      const shown = await cards.evaluateAll((els) =>
        els.map((e) =>
          [...e.querySelectorAll(".backlink-title, .backlink-where")]
            .map((x) => x.textContent)
            .join(" "),
        ),
      );
      expect(new Set(shown).size).toBe(shown.length);

      // Kind 5: every passage offers Link.
      const passages = section.locator(".mention-passage");
      await expect.poll(() => passages.count()).toBe(2);
      for (let i = 0; i < 2; i++)
        expect(
          await passages
            .nth(i)
            .getByRole("button", { name: /^Link this mention/ })
            .count(),
        ).toBe(1);

      // Link the paragraph's mention: the user's own words, in place, then one Cmd-Z takes it back.
      const words = cards.filter({ hasText: "Family" });
      // A frame that comes before React draws the Undo, as on a loaded Linux runner (26 November
      // 2026: the focus never reached Undo there): each frame runs as a microtask
      // until the Undo has the focus, so a focus asked for from a frame finds no Undo yet.
      await w.page.evaluate(() => {
        const own = window.requestAnimationFrame;
        (window as unknown as { ownFrame: typeof own }).ownFrame = own;
        window.requestAnimationFrame = (cb) => {
          queueMicrotask(() => cb(performance.now()));
          return 0;
        };
      });
      await words.getByRole("button", { name: /^Link this mention/ }).click();
      const file = join(h.vault, "Family/Dentist.md");
      await expect
        .poll(() => readFileSync(file, "utf8"), { timeout: 10_000 })
        .toBe("# Dentist\n\n[[Elena]] asked for a check before the holidays.\n");
      // What was linked, in words, never the link's brackets.
      await expect
        .poll(() => section.locator(".mention-linked").textContent(), { timeout: 10_000 })
        .toBe("Linked “Elena” in Dentist. Undo");
      const undo = section.locator(".mention-linked").getByRole("button", { name: "Undo" });
      await expect
        .poll(() => undo.evaluate((b) => b === document.activeElement), { timeout: 10_000 })
        .toBe(true);
      await w.page.evaluate(() => {
        window.requestAnimationFrame = (
          window as unknown as { ownFrame: typeof requestAnimationFrame }
        ).ownFrame;
      });
      await w.page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => readFileSync(file, "utf8"), { timeout: 10_000 }).toBe(WORDS_NOTE);
      await settled(w.page);
      await expect.poll(() => cards.count(), { timeout: 15_000 }).toBe(2);
      expect(w.problems).toEqual([]);
    } finally {
      // Cut short, it left the mention linked, and the next test waited for a card that never came.
      writeFileSync(join(h.vault, "Family/Dentist.md"), WORDS_NOTE);
      await h.server.host.syncFiles(["Family/Dentist.md"]);
      await w.page.close();
    }
  });

  // OpenAI's review of main, 12 December 2026 (note page, finding 8): each way an answer moves the
  // focus, held while someone goes on to write. Before the fix the next space pressed a button.
  for (const way of ["a refused Link", "Link", "Undo"] as const)
    test(`the answer to ${way} leaves the focus, and the keys, with someone writing`, async () => {
      const w = await watchedPage(h);
      let release = () => {};
      try {
        await openNote(h, w.page, "Elena.md", "# Elena\n\nNotes about Elena.\n");
        const section = w.page.locator("section:has(> h2.rail-title:text-is('Unlinked mentions'))");
        const words = section.locator(".backlink.mention").filter({ hasText: "Family" });
        const link = words.getByRole("button", { name: /^Link this mention/ });
        const linked = section.locator(".mention-linked");
        const undo = linked.getByRole("button", { name: "Undo" });
        const file = join(h.vault, "Family/Dentist.md");
        if (way === "Undo") {
          await link.click();
          await undo.waitFor();
        }
        const url = way === "Undo" ? "**/api/change/undo" : "**/api/link/mention";
        const held = new Promise<void>((r) => {
          release = r;
        });
        await w.page.route(url, async (r) => {
          await held;
          if (way === "a refused Link")
            await r.fulfill({
              status: 409,
              json: { error: { code: "conflict", message: "The note changed." } },
            });
          else await r.continue();
        });
        const asked = w.page.waitForRequest(url);
        await (way === "Undo" ? undo : link).click();
        await asked;
        await w.page.locator(".live-editor .cm-line", { hasText: "Notes about" }).click();
        await w.page.keyboard.press("End");
        await w.page.keyboard.type(" one");
        release();
        if (way === "Undo") await linked.waitFor({ state: "detached" });
        else if (way === "Link") await linked.waitFor();
        else await section.getByRole("alert").waitFor();
        await settled(w.page);
        expect(
          await w.page.evaluate(
            () => !!document.activeElement?.closest(".live-editor .cm-content"),
          ),
        ).toBe(true);
        await w.page.keyboard.type(" two");
        await expect
          .poll(() => readFileSync(join(h.vault, "Elena.md"), "utf8"), { timeout: 10_000 })
          .toContain("Notes about Elena. one two");
        if (way === "Link") expect(readFileSync(file, "utf8")).toContain("[[Elena]]");
        else expect(readFileSync(file, "utf8")).toBe(WORDS_NOTE);
      } finally {
        release();
        writeFileSync(join(h.vault, "Family/Dentist.md"), WORDS_NOTE);
        await h.server.host.syncFiles(["Family/Dentist.md"]);
        await w.page.close();
      }
    });

  test("a table row with long cells stays inside its card, in a mention and in a backlink (11 December 2026)", async () => {
    const long = "a long remark that goes on well past the edge of any card in the rail, ".repeat(
      3,
    );
    const table = (name: string) =>
      `# Crew\n\n| Who | Remark | Place |\n| --- | --- | --- |\n| ${name} | ${long.trim()} | ${"unbroken".repeat(12)} |\n`;
    writeFileSync(join(h.vault, "Family/Crew words.md"), table("Marta"));
    writeFileSync(join(h.vault, "Family/Crew linked.md"), table("[[Marta]]"));
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Marta.md", "# Marta\n\nNotes about Marta.\n");
      const mention = w.page.locator(".backlink.mention .backlink-row");
      const backlink = w.page.locator(".backlink:not(.mention) .backlink-row");
      await expect.poll(() => mention.count(), { timeout: 15_000 }).toBe(1);
      await expect.poll(() => backlink.count(), { timeout: 15_000 }).toBe(1);
      const spills = await w.page.locator(".backlink:has(.backlink-row)").evaluateAll((cards) =>
        cards.flatMap((card) => {
          const edge = card.getBoundingClientRect().right;
          return [...card.querySelectorAll<HTMLElement>("*")]
            .filter((e) => e.getBoundingClientRect().right > edge + 0.5)
            .map((e) => `${e.className}: ${e.textContent?.slice(0, 30)}`);
        }),
      );
      expect(spills).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});
