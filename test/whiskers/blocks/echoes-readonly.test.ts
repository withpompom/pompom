// The Echoes section at the end of a note is one read-only piece (29 November 2026, after a
// screenshot where Show the source covered an echo's link and the cursor sat in the section's
// heading with its ## showing). What is written at it, by typing, Enter, Chinese composed or a
// deletion, goes above it or nowhere; an echo has no source to show and its menu no row that would
// change it; words another editor put after it stay where they are and can be written in.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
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
  writeFileSync(join(h.vault, "Echo source.md"), "Passage one. ^e1\n\nPassage two. ^e2\n");
  await h.server.host.syncFiles(["Echo source.md"]);
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const DOC_END = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
const PROPS = "---\ndays_section: Echoes from your daily notes\n---\n\n";
const OWN = "The soft gripper project.";
// This month's, so its days are not folded.
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const now = new Date();
const day = `${WEEKDAYS[now.getDay()]}, ${now.getDate()} ${now.toLocaleString("en-GB", { month: "long" })} ${now.getFullYear()}`;
const SECTION = `## Echoes from your daily notes\n\n### ${day}\n\n![[Echo source#^e1]]\n\n![[Echo source#^e2]]\n`;
const NOTE = `${PROPS}${OWN}\n\n${SECTION}`;
const echo = (page: Page) =>
  page.locator(".live-editor .cm-lp-drawn", { hasText: "Passage two." }).first();

async function compose(page: Page, pinyin: string, chosen: string) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 1; i <= pinyin.length; i++)
    await cdp.send("Input.imeSetComposition", {
      text: pinyin.slice(0, i),
      selectionStart: i,
      selectionEnd: i,
    });
  await cdp.send("Input.insertText", { text: chosen });
  await cdp.detach();
}

describe("the Echoes section is read-only and stays last (29 November 2026)", () => {
  test("what is written at it goes above it, an echo has no source, and words after it stay", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const failures: string[] = [];
    let n = 0;
    /** A fresh note, one thing done in it, and what the note must then hold. */
    const check = async (
      name: string,
      act: () => Promise<unknown>,
      want: string,
      text = NOTE,
    ): Promise<void> => {
      await openNote(h, page, `Echoes read ${++n}.md`, text);
      await page.locator(".live-editor .cm-lp-drawn", { hasText: "Passage" }).first().waitFor();
      await act();
      await settled(page);
      const got = await editorText(page);
      if (got !== want)
        failures.push(`${name}: wrote ${JSON.stringify(got?.slice(PROPS.length) ?? null)}`);
    };
    const own = (words: string) => `${PROPS}${words}\n\n${SECTION}`;
    const toEnd = async () => {
      await placeCursor(page, PROPS.length);
      await page.keyboard.press(DOC_END);
    };
    try {
      await check(
        "typing at the note's end",
        async () => {
          await toEnd();
          await page.keyboard.type("Zq");
        },
        own(`${OWN}Zq`),
      );
      await check(
        "Enter, then typing, at the note's end",
        async () => {
          await toEnd();
          await page.keyboard.press("Enter");
          await page.keyboard.press("Enter");
          await page.keyboard.type("Zq");
        },
        own(`${OWN}\n\nZq`),
      );
      await check(
        "a click on the section's heading, then typing",
        async () => {
          const heading = page.locator(".live-editor .cm-days-heading").first();
          await heading.click();
          await settled(page);
          const shown = await heading.innerText();
          if (shown !== "Echoes") failures.push(`its heading shows ${JSON.stringify(shown)}`);
          await page.keyboard.type("Zq");
        },
        own(`${OWN}Zq`),
      );
      await check(
        "a click on an echo, then typing",
        async () => {
          await echo(page).click();
          await settled(page);
          await page.keyboard.type("Zq");
        },
        own(`${OWN}\n\nZq`),
      );
      await check(
        "a click on an echo, then Enter and Delete",
        async () => {
          await echo(page).click();
          await settled(page);
          await page.keyboard.press("Enter");
          await settled(page);
          if (await page.locator(".live-editor .cm-line", { hasText: "Echo source#^e2" }).count())
            failures.push("Enter on an echo showed its source");
          await page.keyboard.press("Delete");
          await page.keyboard.press("Backspace");
        },
        NOTE,
      );
      // Chromium's own way to compose; WebKit has none.
      if (page.context().browser()?.browserType().name() === "chromium")
        await check(
          "Chinese composed on a chosen echo",
          async () => {
            await echo(page).click();
            await settled(page);
            // An input method's first key comes as keydown "Process" (keyCode 229) before the
            // composition, in Chrome and Safari alike: the section's guard moves the caret above on
            // it, before the browser places the word (stayKeys.ts, composeAfter).
            await page.evaluate(() => {
              document
                .querySelector(".live-editor .cm-content")
                ?.dispatchEvent(
                  new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true }),
                );
            });
            await compose(page, "nihao", "你好");
          },
          own(`${OWN}\n\n你好`),
        );
      // Left from an echo leaves the section; Backspace there is in your own words (Codex's review).
      await check(
        "Left from an echo, then Backspace",
        async () => {
          await echo(page).click();
          await settled(page);
          await page.keyboard.press("ArrowLeft");
          await settled(page);
          await page.keyboard.press("Backspace");
        },
        own(OWN.slice(0, -1)),
      );
      await check(
        "Alt-Shift-M on an echo",
        async () => {
          await echo(page).click();
          await settled(page);
          await page.keyboard.press("Alt+Shift+M");
          await settled(page);
          if (await page.getByText("Echoes stay in this note").count()) return;
          failures.push("Alt-Shift-M on an echo does not say it stays");
        },
        NOTE,
      );
      await check(
        "an input method begun with your words and an echo selected, then cancelled",
        async () => {
          await page.evaluate((from) => {
            const v = (
              document.querySelector(".live-editor") as HTMLElement & {
                liveView: {
                  state: { doc: { length: number } };
                  focus(): void;
                  dispatch(t: unknown): void;
                };
              }
            ).liveView;
            v.focus();
            v.dispatch({ selection: { anchor: from, head: v.state.doc.length } });
          }, PROPS.length);
          await settled(page);
          await page.evaluate(() => {
            document
              .querySelector(".live-editor .cm-content")
              ?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true }),
              );
          });
          await settled(page);
          const got = await editorText(page);
          if (got !== NOTE) failures.push("the first key of an input method took words away");
        },
        NOTE,
      );
      await check(
        "words of yours after it",
        async () => {
          const line = page.locator(".live-editor .cm-line", { hasText: "Written elsewhere." });
          const at = await line.boundingBox();
          const last = await echo(page).boundingBox();
          if (!at || !last || at.y < last.y) failures.push("words after it are not shown below it");
          await line.click();
          await page.keyboard.press("End");
          await page.keyboard.type("Zq");
        },
        `${NOTE}\nWritten elsewhere.Zq\n`,
        `${NOTE}\nWritten elsewhere.\n`,
      );

      // An echo: no Show the source, and a menu of only what leaves it as it is.
      await openNote(h, page, `Echoes read ${++n}.md`, NOTE.replace(OWN, "![[Echo source#^e1]]"));
      await echo(page).waitFor();
      await echo(page).hover();
      await settled(page);
      const sources = await page.evaluate(() =>
        [...document.querySelectorAll(".live-editor .cm-lp-drawn")].map(
          (e) =>
            `${e.textContent?.slice(0, 12)}:${e.querySelectorAll(".cm-lp-drawn-source").length}`,
        ),
      );
      // The embed among the note's own words keeps its button; the two echoes have none.
      if (sources.map((s) => s.slice(-1)).join("") !== "100")
        failures.push(`Show the source: ${JSON.stringify(sources)}`);
      await echo(page).click();
      await settled(page);
      await page.keyboard.press("ControlOrMeta+/");
      const menu = page.locator(".block-menu");
      await menu.waitFor();
      const rows = await menu.innerText();
      for (const row of ["Turn into", "Duplicate", "Move up", "Delete", "Show the source"])
        if (rows.includes(row)) failures.push(`an echo's menu offers ${row}`);
      if (!rows.includes("Copy link")) failures.push("an echo's menu has no Copy link");
      await page.keyboard.press("Escape");

      expect(failures).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);
});
