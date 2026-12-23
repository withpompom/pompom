// A picture opens large as itself (2 December 2026, by hand on their Today: clicking a captured
// picture opened the capture before it). A day holds several captures in a row, each its line, a
// blank line and its picture, the way Save to today writes them (packages/core/src/capture/keep.ts).
// Each picture's double-click (at rest, where its first press already opens it) and corner button
// (while writing) opens that picture, among all the note's pictures in order: the ones there when the
// note opened, one that came while it was open (a capture saved to the open day) and one put in by
// hand before the note's links know it.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const NAMES = ["19.38", "20.05", "20.21", "20.40", "20.55"].map((t) => `Screenshot 2 Dec ${t}.png`);
// Small, so all of them stay drawn in the editor's view (a long note draws only what is near the view).
const SOURCES = ["Small.png", "Small.png", "Small.png", "Small.png", "Small.png"];
const capture = (i: number) =>
  `${["19:39", "20:06", "20:22", "20:41", "20:56"][i]} · ${NAMES[i]?.replace(/\.png$/, "")}\n\n![[${NAMES[i]}]]\n`;
const DAY = "Some words of the day.\n\n";
const NOTE = "Captures today.md";

describe("a picture opens large as itself (2 December 2026)", () => {
  test("each capture's picture in a day opens as itself, by a double-click and its corner button, one saved while the note is open and one put in by hand too", async () => {
    const keep = (i: number) =>
      copyFileSync(join(h.vault, SOURCES[i] as string), join(h.vault, NAMES[i] as string));
    for (const i of [0, 1, 2]) keep(i);
    await h.server.host.syncFiles(NAMES.slice(0, 3));
    const w = await watchedPage(h);
    const { page } = w;
    /** The last viewer's "n of m", to check the picture opened among all the note's pictures. */
    let place = "";
    /** Opens picture i large by a double-click (or its corner button), reads the viewer's name, closes it. */
    const opened = async (i: number, by: "double-click" | "button") => {
      const img = page.locator(".live-editor .cm-lp-picture img").nth(i);
      await img.scrollIntoViewIfNeeded();
      if (by === "double-click") await img.dblclick();
      else {
        await page.locator(".live-editor .cm-lp-picture").nth(i).hover();
        await page.locator(".live-editor .cm-lp-picture .cm-lp-expand").nth(i).click();
      }
      const name = page.locator(".viewer .viewer-name");
      await name.waitFor({ timeout: 5_000 });
      const shown = (await name.textContent())?.trim();
      place = ((await page.locator(".viewer .viewer-count").textContent()) ?? "").trim();
      await page.keyboard.press("Escape");
      await page.locator(".viewer").waitFor({ state: "detached", timeout: 5_000 });
      await settled(page);
      return shown;
    };
    try {
      const three = `${DAY}${capture(0)}\n${capture(1)}\n${capture(2)}`;
      await openNote(h, page, NOTE, three);
      await expect
        .poll(() => page.locator(".live-editor .cm-lp-picture img").count(), { timeout: 10_000 })
        .toBe(3);
      for (let i = 0; i < 3; i++)
        expect(await opened(i, "double-click"), `double-click, picture ${i + 1}`).toBe(NAMES[i]);
      // While writing: its corner button too.
      await placeCursor(page, 0);
      for (let i = 0; i < 3; i++)
        expect(await opened(i, "button"), `corner button, picture ${i + 1}`).toBe(NAMES[i]);

      // Two captures saved to the day while it is open: written from outside, as Save to today does.
      keep(3);
      keep(4);
      const withFive = `${three}\n${capture(3)}\n${capture(4)}`;
      writeFileSync(join(h.vault, NOTE), withFive);
      await h.server.host.syncFiles([NAMES[3] as string, NAMES[4] as string, NOTE]);
      await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(withFive);
      await settled(page);
      await expect
        .poll(() => page.locator(".live-editor .cm-lp-picture img").count(), { timeout: 10_000 })
        .toBe(5);
      // The capture saved while the note was open opens as itself at once; among all five once
      // the note's links have come back (loadLinks after the outside change, which settled() does
      // not wait for), so the count is polled, the name checked every time.
      // The names are judged after the poll: a poll tries again on a failed expect inside it.
      const names = new Set<string | undefined>();
      await expect
        .poll(
          async () => {
            names.add(await opened(3, "double-click"));
            return place;
          },
          { message: "among all five, the other new one too", timeout: 10_000 },
        )
        .toMatch(/^4 of 5\+?$/);
      expect([...names], "the capture saved while the note was open").toEqual([NAMES[3]]);
      expect(await opened(2, "double-click"), "the one before it").toBe(NAMES[2]);
      expect(readFileSync(join(h.vault, NOTE), "utf8")).toBe(withFive);
      // A picture put in by hand (typed or pasted), before the note's links know it.
      await page.evaluate((at) => {
        const v = (
          document.querySelector(".live-editor") as unknown as {
            liveView: { dispatch(t: unknown): void; focus(): void };
          }
        ).liveView;
        v.focus();
        v.dispatch({
          changes: { from: at, insert: "\n![[Small.png]]\n" },
          userEvent: "input.paste",
        });
      }, withFive.length);
      await expect
        .poll(() => page.locator(".live-editor .cm-lp-picture img").count(), { timeout: 10_000 })
        .toBe(6);
      await settled(page);
      expect(await opened(5, "double-click"), "a picture put in by hand").toBe("Small.png");
      expect(place, "among all six").toMatch(/^6 of 6\+?$/);
      expect(await opened(4, "double-click"), "the capture before it").toBe(NAMES[4]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);
});
