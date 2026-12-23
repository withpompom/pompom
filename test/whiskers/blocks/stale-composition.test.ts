// Keys never go dead after a composition the browser did not end (found by the user, 27 November
// 2026, through Desk: in a long-running window, after Enter started a nested item, Enter and Tab
// stopped working and Tab took the focus to the page's buttons, until the window was restarted).
// CodeMirror ignores every key while a composition that changed the text is open, and only the
// browser's compositionend closes one. Here a composition starts and types a letter, and its end
// never comes, as when the window loses the focus mid-way. While it still updates, a plain key
// leaves it to the input method; after a second of silence, the next Enter and Tab, which the
// browser says are no input method's, still act on the list, and the focus stays in the note.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WEBKIT } from "../../engine.ts";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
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

describe("a composition never ended", () => {
  test("Enter and Tab still act, and the focus stays in the note", async () => {
    const w = await watchedPage(h);
    const page = w.page;
    await page.goto(`${h.server.url}/#/`);
    const text = "# Plans\n\n- First\n";
    await openNote(h, page, "Stale composition.md", text);
    await placeCursor(page, text.length - 1);
    type Marked = { liveView: { marked?: boolean }; ourEnds?: number };
    // The same editor all through, and how many composition ends Pompom itself sent it (the
    // browser's own, WebKit's at a key, are its business).
    const mark = () =>
      page.evaluate(() => {
        const el = document.querySelector(".live-editor") as unknown as Marked & HTMLElement;
        el.liveView.marked = true;
        el.ourEnds = 0;
        el.addEventListener(
          "compositionend",
          (e) => {
            if (!e.isTrusted) el.ourEnds = (el.ourEnds ?? 0) + 1;
          },
          true,
        );
      });
    const ours = () =>
      page.evaluate(() => {
        const el = document.querySelector(".live-editor") as unknown as Marked;
        return { ends: el.ourEnds, same: el.liveView.marked === true };
      });
    await mark();
    await page.evaluate(() =>
      (document.querySelector(".live-editor .cm-content") as HTMLElement).dispatchEvent(
        new CompositionEvent("compositionstart"),
      ),
    );
    await page.keyboard.insertText("x");
    await expect.poll(() => editorText(page)).toBe("# Plans\n\n- Firstx\n");
    // A composition still updating is the input method's: a plain key then never ends it. Each key
    // follows a fresh update, so a slow round-trip on a loaded Mac never passes the 1 s silence.
    const update = () =>
      page.evaluate(() =>
        (document.querySelector(".live-editor .cm-content") as HTMLElement).dispatchEvent(
          new CompositionEvent("compositionupdate", { data: "x" }),
        ),
      );
    for (const key of ["Shift", "ArrowLeft", "ArrowRight", "AltGraph"]) {
      await update();
      await page.keyboard.press(key);
    }
    expect(await ours()).toEqual({ ends: 0, same: true });
    // No compositionend, and silence since: the window lost it.
    await page.waitForTimeout(1200);
    // A modifier alone, AltGr's included, is not the next key: it ends nothing.
    await page.keyboard.press("AltGraph");
    expect((await ours()).ends).toBe(0);
    // Symbol too (E's review): Playwright's keyboard has none, so Chromium's own input sends it, a
    // real key event, and the page says which key it saw. Not the OS key: Chromium names it Meta,
    // and "OS" reaches the page as no key it knows (below). WebKit has no such channel.
    const cdp = WEBKIT ? undefined : await page.context().newCDPSession(page);
    const sent = async (key: string) => {
      await page.evaluate(() =>
        addEventListener(
          "keydown",
          (e) => {
            document.documentElement.dataset.sawKey = e.key;
          },
          { capture: true, once: true },
        ),
      );
      await cdp?.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: "" });
      await cdp?.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: "" });
      return page.evaluate(() => document.documentElement.dataset.sawKey);
    };
    if (cdp) {
      expect(await sent("Symbol")).toBe("Symbol");
      expect((await ours()).ends).toBe(0);
    }
    await page.keyboard.press("Enter");
    await expect.poll(() => editorText(page)).toBe("# Plans\n\n- Firstx\n- \n");
    await page.keyboard.press("Tab");
    await expect.poll(() => editorText(page)).toBe("# Plans\n\n- Firstx\n\t- \n");
    expect((await ours()).same).toBe(true);
    const inNote = await page.evaluate(
      () => !!document.activeElement?.closest(".live-editor .cm-content"),
    );
    expect(inNote).toBe(true);
    // Should Chromium ever know "OS" as a key, it belongs with Symbol above.
    if (cdp) expect(await sent("OS")).not.toBe("OS");
    await cdp?.detach();
    expect(w.problems).toEqual([]);
    await page.close();
  }, 60_000);
});
