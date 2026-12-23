// Every button drawn as an icon alone in the note says its words in the page's own tip (a bug found by the
// user, 22 November 2026: "the tooltip of the icons do not show when hover cursor on it",
// the find bar's Aa, ab, .*, arrows and Close; the switches with letters on their face are held by
// the editing test "every find bar button says its words…"). The browser's `title` is not drawn for buttons in the
// editor, so each such button carries `data-tooltip` (apps/web/src/tooltip.ts). The note holds the
// kinds of block that draw buttons of their own: a nested list (its fold arrow), code (Copy), a
// table (its tools), a picture (its toolbar); the line's handle and + show on hover; the find bar is
// opened with its second line.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const NOTE = [
  "# Tips everywhere",
  "",
  "A paragraph to rest the pointer on.",
  "",
  "- An item",
  "  - Its child",
  "",
  "```js",
  "const tip = true;",
  "```",
  "",
  "| Name | Size |",
  "| - | - |",
  "| One | 1 |",
  "| Two | 2 |",
  "",
  "![[Tip icons.png|200]]",
  "",
  "End.",
  "",
].join("\n");

/** The visible buttons in the note and the find bar whose face has no words, and no tip. */
const untipped = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const b of document.querySelectorAll<HTMLElement>(
      ".live-editor button, .live-editor [role=button], .find-bar button",
    )) {
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(b).visibility === "hidden") continue;
      // A face with letters or digits says itself; an icon, a mark or an arrow does not.
      if (/[\p{L}\p{N}]/u.test(b.innerText ?? "")) continue;
      if (b.closest("[data-tooltip]")) continue;
      out.push(`${b.className || b.tagName} "${b.getAttribute("aria-label") ?? ""}"`);
    }
    return out;
  });

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
  writeFileSync(join(h.vault, "Tip icons.png"), PNG);
  await h.server.host.syncFiles(["Tip icons.png"]);
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("a button drawn as an icon alone says its words (22 November 2026)", () => {
  test("in the note, on hover, and in the find bar with its second line", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Tip icons note.md", NOTE);
      await settled(w.page);
      const seen = new Set<string>();
      const look = async () => {
        for (const s of await untipped(w.page)) seen.add(s);
      };
      await look();
      // Each block's own buttons show as the pointer rests on it.
      for (const at of [
        "text=A paragraph to rest the pointer on.",
        "text=An item",
        ".cm-lp-drawn-table",
        "text=const tip",
        ".cm-lp-picture",
      ]) {
        const el = w.page.locator(".live-editor").locator(at).first();
        if (!(await el.count())) continue;
        await el.hover();
        await w.page.waitForTimeout(250);
        await look();
      }
      await w.page.keyboard.press("ControlOrMeta+Alt+f");
      await w.page.locator(".find-bar .find-with").waitFor();
      await w.page.keyboard.type("tip");
      await look();
      expect([...seen], "buttons drawn as an icon alone, with no tip").toEqual([]);
      // And the tip is drawn: the find bar's Close, after its rest.
      await w.page.locator(".find-bar button[aria-label='Close']").hover();
      await expect
        .poll(() => w.page.locator(".pompom-tooltip:not([hidden])").textContent(), {
          timeout: 2000,
        })
        .toBe("Close (Escape)");
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
