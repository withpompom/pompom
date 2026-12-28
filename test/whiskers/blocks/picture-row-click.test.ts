// A click on any picture of a row selects it, and the cursor never goes elsewhere (found 17 December
// 2026: with words above the row, a click on any picture but the last put the cursor at the note's
// start, out of sight in a long note; Delete then took the note's first letter, and what was typed
// went in there). The whole kind: the first, a middle and the last picture; the row near and far from
// the note's start, starting it, in a list; Delete, Backspace and typing; and the arrow keys.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { PNG } from "pngjs";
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

const WIKI = "![[one.png]]";
// Markdown's own form in the middle: the two are read in two passes, so their order is tested too.
const ROW = [WIKI, "![Middle](Attachments/two.png)", "![[three.png]]"];
const FAR = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} of the words above.`).join("\n\n");
const NOTES: Array<[string, string, string]> = [
  ["near", "First line.\n\n", "\n\nEnd.\n"],
  ["far", `First line.\n\n${FAR}\n\n`, "\n\nEnd.\n"],
  ["in a list", "First line.\n\n- ", "\n- End.\n"],
  ["starting the note", "", "\n\nEnd.\n"],
  ["ending the note", "First line.\n\n", ""],
];

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    prepare: (vault) => {
      const png = new PNG({ width: 320, height: 160 });
      png.data.fill(200);
      mkdirSync(join(vault, "Attachments"), { recursive: true });
      for (const name of ["one", "two", "three"])
        writeFileSync(join(vault, "Attachments", `${name}.png`), PNG.sync.write(png));
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const pictures = (page: Page) => page.locator(".live-editor .cm-lp-picture-row .cm-lp-picture img");
const head = (page: Page) =>
  page.evaluate(
    () =>
      (
        document.querySelector(".live-editor") as unknown as {
          liveView: { state: { selection: { main: { head: number } } } };
        }
      ).liveView.state.selection.main.head,
  );

/** The note opened afresh, the cursor in its last words, the row drawn and in view. */
async function opened(page: Page, path: string, text: string) {
  await openNote(h, page, path, text);
  await placeCursor(page, text.length - 2);
  await expect.poll(() => pictures(page).count()).toBe(ROW.length);
  await pictures(page).first().scrollIntoViewIfNeeded();
  await settled(page);
}

/** The place just after the nth picture's source. */
const pastPicture = (above: string, nth: number) =>
  above.length + ROW.slice(0, nth + 1).join(" ").length;

/**
 * Where a letter may go in once a picture's delete is redone: where the picture was, or across the one
 * blank beside it where the browser, not Pompom, was seen to put it (17 December 2026; the row far
 * down a note is read as the near one). No word or picture changes its order, and nothing joins or
 * leaves a list. A letter typed beside another letter has no such choice: "yx" for "xy" is a fault.
 */
function besideDeleted(text: string, at: number, nth: number, inList: boolean) {
  const places = [at];
  // The first picture: past the space that stood after it, in both browsers; in a list, in place.
  if (nth === 0 && !inList) places.push(at + 1);
  // The last picture: on the blank line below; with none, before the space before it. Chrome at once,
  // WebKit where the delete was saved before it was undone, as here.
  if (nth === 2) places.push(text.startsWith("\n\n", at) ? at + 1 : at - 1);
  return places;
}

describe("a click on a picture of a row", () => {
  for (const [name, above0, below0] of NOTES)
    test(`${name}: the picture clicked is selected, and the key acts there`, async () => {
      const { page, problems } = await watchedPage(h);
      for (const nth of [0, 1, 2])
        for (const key of ["Delete", "Backspace", "x"]) {
          const said = `${name}, picture ${nth + 1}, ${key}`;
          // Each note's words its own, so it is known to be open.
          const above = above0.replace("First line", `First line of ${said}`);
          const below = below0.replace("End", `End of ${said}`);
          const text = `${above}${ROW.join(" ")}${below}`;
          const path = `Row ${said}.md`;
          await opened(page, path, text);
          await pictures(page).nth(nth).click();
          await settled(page);
          // What the browser does with the selection comes a moment after the click.
          await page.waitForTimeout(150);
          expect(await head(page), said).toBe(pastPicture(above, nth));
          expect(
            await pictures(page).evaluateAll((all) => all.map((i) => !!i.closest(".is-selected"))),
            said,
          ).toEqual([0, 1, 2].map((i) => i === nth));
          await page.keyboard.press(key);
          await settled(page);
          // A picture deleted leaves its place. A letter goes after the row, past a blank line, as
          // after a picture alone and as an input method's word does; in a list, just after the picture.
          const letter = name === "in a list" ? "x" : "\n\nx";
          const past = pastPicture(above, key === "x" && name !== "in a list" ? 2 : nth);
          const from = key === "x" ? past : past - (ROW[nth] as string).length;
          const want = `${text.slice(0, from)}${key === "x" ? letter : ""}${text.slice(past)}`;
          expect(await editorText(page), said).toBe(want);
          await expect.poll(() => readFileSync(join(h.vault, path), "utf8")).toBe(want);
          await page.keyboard.press("ControlOrMeta+z");
          await settled(page);
          expect(await editorText(page), said).toBe(text);
          // Redone, the next letter lands at the change.
          await page.keyboard.press("ControlOrMeta+Shift+z");
          await settled(page);
          const at = key === "x" ? from + letter.length : from;
          await page.keyboard.press("y");
          await settled(page);
          const places = key === "x" ? [at] : besideDeleted(want, at, nth, name === "in a list");
          const now = (await editorText(page)) ?? "";
          // Soft, with the words round the place: each case says where its letter went.
          expect
            .soft(
              places.some((i) => now === `${want.slice(0, i)}y${want.slice(i)}`),
              `${said}: redone, then y: ${JSON.stringify(now.slice(Math.max(0, at - 14), at + 14))}`,
            )
            .toBe(true);
        }
      expect(problems).toEqual([]);
      await page.close();
    }, 120_000);
});

test("the arrow keys pass a row of pictures step by step, never to the note's start", async () => {
  const { page, problems } = await watchedPage(h);
  const above = "First line.\n\nSecond line.\n\n";
  const row = ROW.join(" ");
  const end = above.length + row.length;
  /** The key pressed until the cursor has left the row, each place noted. */
  const walk = async (key: "ArrowLeft" | "ArrowRight") => {
    const places = [await head(page)];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(key);
      await settled(page);
      await page.waitForTimeout(100);
      const at = await head(page);
      places.push(at);
      if (key === "ArrowLeft" ? at < above.length : at > end) break;
    }
    return places;
  };
  const steps = (places: number[]) => places.slice(1).map((p, i) => p - (places[i] as number));
  const longest = Math.max(...ROW.map((p) => p.length)) + 1;

  await opened(page, "Row Left.md", `${above}${row}\n\nEnd left.\n`);
  await placeCursor(page, end + 1);
  const left = await walk("ArrowLeft");
  expect(
    steps(left).every((d) => d < 0 && d >= -longest),
    `Left: ${left}`,
  ).toBe(true);
  expect(left.at(-1), `Left: ${left}`).toBe(above.length - 1);

  await opened(page, "Row Right.md", `${above}${row}\n\nEnd right.\n`);
  await placeCursor(page, above.length - 1);
  const right = await walk("ArrowRight");
  expect(
    steps(right).every((d) => d > 0 && d <= longest),
    `Right: ${right}`,
  ).toBe(true);
  expect(right.at(-1), `Right: ${right}`).toBe(end + 1);

  // From each picture clicked: beside it, and what is typed goes in there.
  for (const nth of [0, 1, 2])
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      const said = `picture ${nth + 1}, ${key}`;
      const text = `${above}${row}\n\nEnd ${said}.\n`;
      await opened(page, `Row ${said}.md`, text);
      await pictures(page).nth(nth).click();
      await settled(page);
      await page.waitForTimeout(150);
      await page.keyboard.press(key);
      await settled(page);
      await page.waitForTimeout(100);
      const at = await head(page);
      const past = pastPicture(above, nth);
      expect(at, said).toBeGreaterThanOrEqual(past - longest);
      expect(at, said).toBeLessThanOrEqual(past + longest);
      await page.keyboard.press("x");
      await settled(page);
      // The letter is in the text, once, beside the picture, and nothing else changed.
      const typed = (await editorText(page)) ?? "";
      let place = 0;
      while (place < text.length && typed[place] === text[place]) place++;
      // Left from the first is the cursor above the row: a paragraph of its own there. The row's two
      // ways of writing a picture hid it (17 December 2026), and the letter joined the row.
      if (nth === 0 && key === "ArrowLeft") {
        expect(typed, said).toBe(`${above}x\n\n${text.slice(above.length)}`);
        continue;
      }
      expect(typed, said).toBe(`${text.slice(0, place)}x${text.slice(place)}`);
      // At an edge of a picture on the arrow's side, no further than the next one; Right from the
      // last picture may reach the line below.
      const edges = [0, 1, 2].flatMap((i) => {
        const to = pastPicture(above, i);
        return [to - (ROW[i] as string).length, to];
      });
      if (key === "ArrowRight" && nth === 2) edges.push(end + 1);
      expect(
        edges.filter((e) =>
          key === "ArrowLeft" ? e <= past && e >= past - longest : e >= past && e <= past + longest,
        ),
        said,
      ).toContain(place);
    }
  expect(problems).toEqual([]);
  await page.close();
}, 120_000);

test("a picture's title that looks like a picture: all three stay side by side in the row", async () => {
  const { page, problems } = await watchedPage(h);
  const text =
    'Words\n\n![A](Attachments/one.png "Example ![[draft|") ![[two.png]] ![[three.png]]\n\nEnd.\n';
  await opened(page, "Row title.md", text);
  const boxes = await pictures(page).evaluateAll((all) =>
    all.map((i) => i.getBoundingClientRect().toJSON() as DOMRect),
  );
  for (const [i, box] of boxes.entries()) {
    expect(box.width).toBeGreaterThan(20);
    if (i > 0) {
      expect(Math.abs(box.top - (boxes[0] as DOMRect).top)).toBeLessThan(2);
      expect(box.left).toBeGreaterThanOrEqual((boxes[i - 1] as DOMRect).right);
    }
  }
  expect(problems).toEqual([]);
  await page.close();
}, 60_000);

test("a single picture is selected as before, the cursor just after it", async () => {
  const { page, problems } = await watchedPage(h);
  const above = "First line.\n\n";
  await openNote(h, page, "One picture.md", `${above}${WIKI}\n\nEnd.\n`);
  await placeCursor(page, 3);
  await page.locator(".live-editor .cm-lp-picture img").click();
  await settled(page);
  await page.waitForTimeout(150);
  expect(await head(page)).toBe(above.length + WIKI.length);
  expect(await page.locator(".cm-lp-picture.is-selected").count()).toBe(1);
  await page.keyboard.press("Delete");
  await settled(page);
  expect((await editorText(page))?.startsWith(above)).toBe(true);
  expect(await editorText(page)).not.toContain("one.png");
  expect(problems).toEqual([]);
  await page.close();
}, 60_000);

describe("the last picture above a table, selected by a click (found in review, 17 December 2026)", () => {
  const TABLE = "| Colour | Mood |\n| --- | --- |\n| Red | Calm |";
  // Delete selected the table under the picture, and a second Delete took the table.
  for (const key of ["Delete", "Alt+Delete", "Meta+Delete"])
    test(`${key} takes the picture, and the table stays`, async (t) => {
      // Option and Cmd with Delete are a Mac's keys.
      if (key !== "Delete" && process.platform !== "darwin") t.skip();
      const { page, problems } = await watchedPage(h);
      const above = `First line of ${key}.\n\n`;
      const kept = ROW.slice(0, 2).join(" ");
      const below = `\n\n${TABLE}\n\nEnd of ${key}.\n`;
      await opened(page, `Row above a table ${key}.md`, `${above}${ROW.join(" ")}${below}`);
      await pictures(page).nth(2).click();
      await settled(page);
      await page.waitForTimeout(150);
      await page.keyboard.press(key);
      await settled(page);
      expect(await editorText(page)).toBe(`${above}${kept} ${below}`);
      await page.keyboard.press("ControlOrMeta+z");
      await settled(page);
      expect(await editorText(page)).toBe(`${above}${ROW.join(" ")}${below}`);
      expect(problems).toEqual([]);
      await page.close();
    }, 60_000);
});

test.skipIf(process.platform !== "darwin")(
  "Option-Delete and Cmd-Delete take the picture selected at the note's end, and before a link",
  async () => {
    const { page, problems } = await watchedPage(h);
    for (const key of ["Alt+Delete", "Meta+Delete"])
      for (const [where, below] of [
        ["end", ""],
        ["link", "[Tea](https://example.com)"],
      ] as const) {
        const said = `${key} ${where}`;
        const above = `First line of ${said}.\n\n`;
        const text = `${above}${WIKI}${below}`;
        await openNote(h, page, `Picture ${said}.md`, text);
        await placeCursor(page, 3);
        const drawn = page.locator(".live-editor .cm-lp-picture img");
        await expect.poll(() => drawn.count(), said).toBe(1);
        await drawn.click();
        await settled(page);
        await page.waitForTimeout(150);
        await page.keyboard.press(key);
        await settled(page);
        expect(await editorText(page), said).toBe(`${above}${below}`);
      }
    expect(problems).toEqual([]);
    await page.close();
  },
  60_000,
);

test("Show the source on a row's first picture: what is typed goes in there, never above the row", async () => {
  const { page, problems } = await watchedPage(h);
  const above = "First line of the source.\n\n";
  const row = "![[one.png]] ![[two.png]] ![[three.png]]";
  const below = "\n\nEnd of the source.\n";
  await opened(page, "Row source.md", `${above}${row}${below}`);
  // From the cursor above the row, the hardest: the source starts where it stands.
  await pictures(page).first().click();
  await settled(page);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => page.locator(".live-editor .cm-lp-gap-on").count()).toBe(1);
  await pictures(page).first().hover();
  await page.locator(".live-editor .cm-lp-picture-source").first().click();
  await settled(page);
  // The editor's own caret shows there again.
  expect(await page.locator(".live-editor .cm-lp-gap-on").count()).toBe(0);
  await page.keyboard.press("x");
  await settled(page);
  expect(await editorText(page)).toBe(`${above}x${row}${below}`);
  expect(problems).toEqual([]);
  await page.close();
}, 60_000);
