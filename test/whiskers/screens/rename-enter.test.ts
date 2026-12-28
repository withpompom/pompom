// One Enter renames a note from its title (5 December 2026, by hand: renaming took two Enters;
// the first only moved the focus to the Rename button, while the question "Rename this note to …?
// Links to it will be updated." was already on screen as he typed, so the hidden step read as a
// bug). Decided 5 December 2026: one Enter renames,
// as Rename does, and Escape cancels. Checked: one Enter renames and updates the links in another
// note, the focus comes back to the title at its end; Enter while an input method composes, as
// Chrome and Safari report it, renames nothing; a Chinese name typed through an input method is
// renamed by one Enter after it; Escape puts the name back; Enter with the name unchanged does
// nothing; and Undo the rename takes the rename and its link updates back in one step.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";
import { withoutRacedRenders } from "../shared/raced-render.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes: { "Linking.md": "# Linking\n\nSee [[Seedlings]] and [[Sprouts]] and [[发芽]].\n" },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const disk = (p: string) => readFileSync(join(h.vault, p), "utf8");
const exists = (p: string) => existsSync(join(h.vault, p));

/** The title's state: its value, whether it holds the focus, and where its caret is. */
const titleState = (page: Page) =>
  page.evaluate(() => {
    const f = document.querySelector(".note-title-field") as HTMLTextAreaElement | null;
    return {
      value: f?.value ?? null,
      focused: !!f && document.activeElement === f,
      caret: f ? [f.selectionStart, f.selectionEnd] : null,
    };
  });

/** Types at the end of the title, with the focus in it. */
async function typeAtEnd(page: Page, text: string) {
  await page.getByLabel("Title").click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** Enter as an input method's keydown while composing: Chrome's isComposing, Safari's keyCode 229. */
const composingEnter = (page: Page, how: "isComposing" | "229") =>
  page.evaluate((how) => {
    const f = document.querySelector(".note-title-field") as HTMLTextAreaElement;
    const e = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      isComposing: how === "isComposing",
    });
    if (how === "229") Object.defineProperty(e, "keyCode", { value: 229 });
    f.dispatchEvent(e);
  }, how);

describe("renaming a note from its title takes one Enter", () => {
  test("one Enter renames, updates the links, and gives the focus back to the title", async () => {
    const { page, problems } = await watchedPage(h);
    await openNote(h, page, "Seedlings.md", "Small plants.\n");
    await typeAtEnd(page, " in spring");
    await page
      .locator(".rename-confirm", { hasText: "Rename this note to “Seedlings in spring”?" })
      .waitFor();
    await page.keyboard.press("Enter");
    await expect.poll(() => exists("Seedlings in spring.md"), { timeout: 10_000 }).toBe(true);
    expect(exists("Seedlings.md")).toBe(false);
    expect(disk("Linking.md")).toContain("[[Seedlings in spring]]");
    await expect.poll(() => page.url()).toContain("Seedlings%20in%20spring.md");
    await settled(page);
    // The focus is back in the title, at the new name's end, and the question has gone.
    await expect
      .poll(() => titleState(page))
      .toEqual({ value: "Seedlings in spring", focused: true, caret: [19, 19] });
    expect(await page.locator(".rename-confirm").count()).toBe(0);
    await page.getByText("Renamed, and updated 1 link.").waitFor();
    // Enter again with the name as it is: nothing more happens.
    await page.keyboard.press("Enter");
    await new Promise((r) => setTimeout(r, 400));
    expect(exists("Seedlings in spring.md")).toBe(true);
    expect((await titleState(page)).value).toBe("Seedlings in spring");
    // Undo the rename takes the rename and its link back in one step.
    await page.getByRole("button", { name: "Undo the rename" }).click();
    await expect.poll(() => exists("Seedlings.md"), { timeout: 10_000 }).toBe(true);
    expect(exists("Seedlings in spring.md")).toBe(false);
    expect(disk("Linking.md")).toContain("[[Seedlings]]");
    // A render of a name just left can race the rename.
    expect(withoutRacedRenders(problems, ["Seedlings.md", "Seedlings in spring.md"])).toEqual([]);
    await page.close();
  });

  test("Enter while an input method composes renames nothing; a Chinese name takes one Enter after", async () => {
    const { page, problems } = await watchedPage(h);
    await openNote(h, page, "发芽.md", "小苗。\n");
    await page.getByLabel("Title").click();
    await page.keyboard.press("End");
    const cdp = await page.context().newCDPSession(page);
    for (const p of ["c", "ch", "chu", "chun"])
      await cdp.send("Input.imeSetComposition", {
        text: p,
        selectionStart: p.length,
        selectionEnd: p.length,
      });
    // The input method's own Enter, as each browser reports it, while the pinyin is composing.
    await composingEnter(page, "isComposing");
    await composingEnter(page, "229");
    await cdp.send("Input.insertText", { text: "春天" });
    await cdp.detach();
    await new Promise((r) => setTimeout(r, 400));
    expect(exists("发芽.md")).toBe(true);
    expect((await titleState(page)).value).toBe("发芽春天");
    await page.locator(".rename-confirm", { hasText: "Rename this note to “发芽春天”?" }).waitFor();
    await page.keyboard.press("Enter");
    await expect.poll(() => exists("发芽春天.md"), { timeout: 10_000 }).toBe(true);
    expect(disk("Linking.md")).toContain("[[发芽春天]]");
    await expect.poll(() => titleState(page)).toMatchObject({ value: "发芽春天", focused: true });
    // A render of the name just left can race the rename (the cloud Mac, 20 December 2026).
    expect(withoutRacedRenders(problems, ["发芽.md"])).toEqual([]);
    await page.close();
  });

  // A slow rename (many links in a large vault): the user goes into the note's text while it runs and
  // writes on. The title gives the focus back only when nothing else has it, so the words go into
  // the note and the title keeps its new name (rule 15; review of a-rename-enter, 6 December 2026).
  test("a slow rename leaves the focus in the note's text if the user went there meanwhile", async () => {
    const { page, problems } = await watchedPage(h);
    await page.route("**/api/note/rename", async (r) => {
      await new Promise((ok) => setTimeout(ok, 3_000));
      await r.continue();
    });
    const rows = Array.from({ length: 80 }, (_, i) => `Row ${i} of young trees.`).join("\n\n");
    await openNote(h, page, "Saplings.md", `${rows}\n`);
    await typeAtEnd(page, " in rows");
    await page.locator(".rename-confirm").waitFor();
    await page.keyboard.press("Enter");
    // Into the text while the rename is still being answered.
    await page.locator(".live-editor .cm-content").click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    const down = () => page.evaluate(() => window.scrollY);
    await expect.poll(down).toBeGreaterThan(500);
    // Where the note's last words stand in the window, not how far the page is scrolled: the
    // question above the note closes with the rename, so the page is that much shorter and the
    // scroll with it, while the words stay where they are.
    const words = () =>
      page.evaluate(() => {
        const v = (
          document.querySelector(".live-editor") as unknown as {
            liveView: {
              coordsAtPos(at: number): { top: number } | null;
              state: { doc: { length: number } };
            };
          }
        ).liveView;
        return v.coordsAtPos(v.state.doc.length)?.top ?? Number.NaN;
      });
    // Once the jump to the end has come to rest.
    await page.waitForTimeout(500);
    let place = await words();
    await expect
      .poll(async () => {
        const before = place;
        place = await words();
        return Math.abs(place - before);
      })
      .toBeLessThan(1);
    expect(exists("Saplings.md")).toBe(true);
    await expect.poll(() => exists("Saplings in rows.md"), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => page.url()).toContain("Saplings%20in%20rows.md");
    await settled(page);
    await page.waitForTimeout(300);
    // The page stays where it was read, never back at the top for the new name.
    const after = await words();
    expect(await down()).toBeGreaterThan(500);
    expect(Math.abs(after - place), `the last words at ${place}, then ${after}`).toBeLessThan(24);
    await page.keyboard.type("Planted in March.");
    await expect.poll(() => editorText(page)).toContain("Planted in March.");
    expect(await titleState(page)).toMatchObject({ value: "Saplings in rows", focused: false });
    expect(await page.locator(".rename-confirm").count()).toBe(0);
    await expect
      .poll(() => disk("Saplings in rows.md"), { timeout: 10_000 })
      .toContain("Planted in March.");
    await page.unroute("**/api/note/rename");
    expect(problems).toEqual([]);
    await page.close();
  });

  test("Escape puts the name back and renames nothing", async () => {
    const { page, problems } = await watchedPage(h);
    await openNote(h, page, "Sprouts.md", "Green.\n");
    await typeAtEnd(page, " soon");
    await page.locator(".rename-confirm").waitFor();
    await page.keyboard.press("Escape");
    expect((await titleState(page)).value).toBe("Sprouts");
    expect(await page.locator(".rename-confirm").count()).toBe(0);
    await new Promise((r) => setTimeout(r, 400));
    expect(exists("Sprouts.md")).toBe(true);
    expect(exists("Sprouts soon.md")).toBe(false);
    expect(disk("Linking.md")).toContain("[[Sprouts]]");
    expect(problems).toEqual([]);
    await page.close();
  });
});
