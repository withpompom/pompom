// In a note that ends at its properties, a word an input method cancelled and the next one begun
// before the page has tidied up after the first (a whole run on the Windows PC, 20 December 2026:
// "你ni", the letters left beside the word). The tidying is a timer, held back here so that it falls
// between the second word's key and its letters, as on a busy computer.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ notes: { "Other.md": "Words.\n" } });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("an input method's next word, where a note ends at its properties", () => {
  test.each([
    ["Next word.md", "\n"],
    ["Next word, Windows line ends.md", "\r\n"],
  ])(
    "%s",
    async (path, sep) => {
      const file = join(h.vault, path);
      const first = ["---", "id: 1menextw0rd2k2zz", "---"].join(sep);
      const bytes = () => readFileSync(file, "utf8");
      const { page, problems } = await watchedPage(h);
      writeFileSync(file, first);
      await h.server.host.syncFiles([path]);
      await page.evaluate(
        (hash) => {
          location.hash = hash;
        },
        `#/note/${encodeURIComponent(path)}`,
      );
      const title = page.getByLabel("Title");
      await expect
        .poll(() => title.inputValue(), { timeout: 30_000 })
        .toBe(path.replace(/\.md$/, ""));
      const line = page.locator(".live-editor .cm-line");
      await expect.poll(() => line.count(), { timeout: 10_000 }).toBe(1);
      // The note's own lines: the properties are drawn as one, with or without the line made ahead.
      const lines = () =>
        page.evaluate(() => {
          const el = document.querySelector(".live-editor .cm-content") as unknown as {
            cmTile: { view: { state: { doc: { lines: number } } } };
          };
          return el.cmTile.view.state.doc.lines;
        });
      expect(await lines()).toBe(3);
      await line.click();
      await expect
        .poll(() =>
          page.evaluate(() => !!document.activeElement?.closest(".live-editor .cm-content")),
        )
        .toBe(true);
      await page.evaluate(() => {
        const real = window.setTimeout.bind(window);
        const late = (f: () => void, ms = 0) => real(f, ms || 60);
        (window as unknown as { setTimeout: typeof late }).setTimeout = late;
      });

      const cdp = await page.context().newCDPSession(page);
      const key = { key: "Process", code: "KeyN", windowsVirtualKeyCode: 229 };
      const compose = async (text: string, keyFirst = 0) => {
        const at = text.length;
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
        if (keyFirst) await new Promise((r) => setTimeout(r, keyFirst));
        await cdp.send("Input.imeSetComposition", { text, selectionStart: at, selectionEnd: at });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
      };
      await compose("ni");
      await compose("");
      await compose("ni", 120);
      await cdp.send("Input.insertText", { text: "你" });
      await expect.poll(bytes, { timeout: 10_000 }).toBe(`${first}${sep}你`);

      // One undo takes the word and its line break; a word only cancelled leaves nothing behind.
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(bytes, { timeout: 10_000 }).toBe(first);
      await compose("ni");
      await compose("");
      await expect.poll(lines, { timeout: 10_000 }).toBe(3);
      await page.keyboard.type("Hi");
      await expect.poll(bytes, { timeout: 10_000 }).toBe(`${first}${sep}Hi`);

      // The focus gone between the method's key and its keyup: the line made for it goes too.
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(bytes, { timeout: 10_000 }).toBe(first);
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      await expect.poll(lines, { timeout: 10_000 }).toBe(4);
      await title.focus();
      await expect.poll(lines, { timeout: 10_000 }).toBe(3);
      // Leaving the note's words saves them, the line too if it is still there: the next save puts it right.
      await expect.poll(bytes, { timeout: 10_000 }).toBe(first);
      expect(problems).toEqual([]);
      await page.close();
    },
    60_000,
  );
});
