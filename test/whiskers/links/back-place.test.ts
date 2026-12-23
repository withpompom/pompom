// Back puts a note back where you were in it (rule 15: the place survives a link and Back). The
// place was read as the editor closed, when it was already out of the page and had none to read, so
// a note came back at its top, with the line you had been on far below the window (found by the
// Sweep's nothing-moves check, 9 December 2026: the caret's line at 872 px, 1,147 px after Back).
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  type Watched,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const paragraphs = (n: number) =>
  Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} of the long note.`).join("\n\n");
const BEFORE = `# From\n\n${paragraphs(16)}\n\nWords with `;
/** The link near the note's end, with room below to scroll past it. */
const note = (below: number) =>
  `${BEFORE}[[Attention]] in them.\n\n${Array.from({ length: below }, (_, i) => `Words below, ${i + 1}.`).join("\n\n")}\n`;

/** Where the link's line is in the window, and where the caret is in the text. */
const where = (page: Page) =>
  page.evaluate(() => {
    const line = [...document.querySelectorAll(".live-editor .cm-line")].find((l) =>
      l.textContent?.startsWith("Words with"),
    );
    const v = (
      document.querySelector(".live-editor") as
        | (HTMLElement & { liveView?: { state: { selection: { main: { head: number } } } } })
        | null
    )?.liveView;
    return {
      top: line ? Math.round(line.getBoundingClientRect().top) : null,
      head: v?.state.selection.main.head ?? null,
    };
  });

const at = (page: Page, name: string) =>
  page.waitForFunction((n) => decodeURIComponent(location.hash).includes(`/${n}.md`), name, {
    timeout: 10_000,
  });

const followLink = async (page: Page) => {
  await page
    .locator(".live-editor .cm-lp-wikilink", { hasText: "Attention" })
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  await at(page, "Attention");
  await settled(page);
};

/** Back on the note, its text there, and everything that puts the place back done. */
const backOn = async (page: Page, name: string, text: string) => {
  await at(page, name);
  await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(text);
  await settled(page);
};

/** The line within 2 px of where it was, and still there a moment later (nothing moves it after). */
const stillAt = async (page: Page, was: { top: number | null; head: number | null }) => {
  expect(was.top, "the link's line is drawn before leaving").not.toBeNull();
  const off = async () => Math.abs(((await where(page)).top ?? -9999) - (was.top ?? 0));
  await expect.poll(off, { timeout: 5_000 }).toBeLessThanOrEqual(2);
  await page.waitForTimeout(600);
  expect(await off()).toBeLessThanOrEqual(2);
  expect((await where(page)).head).toBe(was.head);
};

const watched = async (width: number, run: (w: Watched) => Promise<void>) => {
  const w = await watchedPage(h);
  try {
    await w.page.setViewportSize({ width, height: 900 });
    await run(w);
    expect(w.problems).toEqual([]);
  } finally {
    await w.page.close();
  }
};

for (const width of [1440, 390])
  test(
    `a link near the foot of the window, then Back: its line is where it was (${width} px wide)`,
    () =>
      watched(width, async ({ page }) => {
        const name = `Back place ${width}`;
        const text = note(1);
        await openNote(h, page, `${name}.md`, text);
        await placeCursor(page, BEFORE.length);
        const was = await where(page);
        await followLink(page);
        await page.goBack();
        await backOn(page, name, text);
        await stillAt(page, was);
      }),
    60_000,
  );

test(
  "a link followed straight after a scroll, then Back: the place scrolled to, not the one before",
  () =>
    watched(1440, async ({ page }) => {
      const name = "Back place scrolled";
      const text = note(30);
      await openNote(h, page, `${name}.md`, text);
      await placeCursor(page, BEFORE.length);
      await page.waitForTimeout(400);
      const { head } = await where(page);
      // The scroll and the click in one go, well inside the 200 ms the place waits to be read.
      const top = await page.evaluate(async () => {
        window.scrollBy(0, 300);
        await new Promise((r) => requestAnimationFrame(r));
        const link = [
          ...document.querySelectorAll<HTMLElement>(".live-editor .cm-lp-wikilink"),
        ].find((l) => l.textContent?.includes("Attention"));
        const line = link?.closest(".cm-line");
        if (!link || !line) return null;
        const box = link.getBoundingClientRect();
        const top = Math.round(line.getBoundingClientRect().top);
        const press = {
          bubbles: true,
          cancelable: true,
          clientX: box.left + 5,
          clientY: box.top + 5,
          metaKey: /Mac/.test(navigator.platform),
          ctrlKey: !/Mac/.test(navigator.platform),
        };
        for (const type of ["mousedown", "mouseup", "click"])
          link.dispatchEvent(new MouseEvent(type, press));
        return top;
      });
      await at(page, "Attention");
      await settled(page);
      await page.goBack();
      await backOn(page, name, text);
      await stillAt(page, { top, head });
    }),
  60_000,
);

const FIRST = "# First\n\nA short note.\n";
/** A short note, then a long one scrolled, so Back has another page's place to go to. */
const twoNotes = async (page: Page, name: string) => {
  await openNote(h, page, "Back place first.md", FIRST);
  await openNote(h, page, `${name}.md`, note(30));
  await placeCursor(page, BEFORE.length);
  await page.evaluate(() => window.scrollBy(0, 100));
  await page.waitForTimeout(400);
};

test(
  "Back straight after a scroll, then Forward: the place scrolled to, not the one before",
  () =>
    watched(1440, async ({ page }) => {
      const name = "Back place swipe";
      await twoNotes(page, name);
      const { head } = await where(page);
      const top = await page.evaluate(async () => {
        window.scrollBy(0, 250);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const line = [...document.querySelectorAll(".live-editor .cm-line")].find((l) =>
          l.textContent?.startsWith("Words with"),
        );
        const top = line ? Math.round(line.getBoundingClientRect().top) : null;
        history.back();
        return top;
      });
      await backOn(page, "Back place first", FIRST);
      await page.goForward();
      await backOn(page, name, note(30));
      await stillAt(page, { top, head });
    }),
  60_000,
);

test(
  "Back out of a note while its save is slow, then Forward: the place you were at in it, a paragraph written above the window's top",
  () =>
    watched(1440, async ({ page }) => {
      const name = "Back place slow";
      await twoNotes(page, name);
      await page.route("**/api/note/write", async (route) => {
        await new Promise((r) => setTimeout(r, 3000));
        await route.continue();
      });
      // Out of sight above, so the line in view stays where it is while its place in the text moves.
      const added = "Written above.\n\n";
      await page.evaluate(
        ([at, insert]) => {
          (
            document.querySelector(".live-editor") as HTMLElement & {
              liveView: { dispatch(t: unknown): void };
            }
          ).liveView.dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
        },
        ["# From\n\n".length, added] as const,
      );
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      const was = await where(page);
      // The address changes at once, and the browser scrolls to the first note's place, while this
      // note waits for its words.
      await page.evaluate(() => history.back());
      await at(page, "Back place first");
      expect(await editorText(page), "still the note left, waiting for its save").toContain(added);
      await backOn(page, "Back place first", FIRST);
      await page.goForward();
      await backOn(page, name, note(30).replace("# From\n\n", `# From\n\n${added}`));
      await stillAt(page, was);
    }),
  60_000,
);
