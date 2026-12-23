// A whole block selected copies with its marker (found by the user, 25 November 2026, through
// Desk: a selection dragged from the note's first heading down through the next copied
// "Project ..." without its "# ", the heading's marks drawn but never selected). Decided
// (docs/decisions.md): a selection that holds a block's words whole, and more, holds its
// marker too, so the copy keeps it; Copy as plain text keeps none, as before.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

interface View {
  state: {
    selection: { main: { from: number; to: number } };
    doc: { line(n: number): { from: number; to: number } };
  };
  coordsAtPos(p: number): { left: number; top: number; bottom: number } | null;
  contentDOM: HTMLElement;
}

/** Drags with the mouse from just left of line `a`'s start to the end of line `b`. */
async function drag(page: Page, a: number, b: number) {
  const box = await page.evaluate(
    ([a, b]) => {
      const v = (document.querySelector(".live-editor") as unknown as { liveView: View }).liveView;
      const start = v.coordsAtPos(v.state.doc.line(a).from);
      const end = v.coordsAtPos(v.state.doc.line(b).to);
      const left = v.contentDOM.getBoundingClientRect().left;
      if (!start || !end) return null;
      return {
        x0: left + 2,
        y0: (start.top + start.bottom) / 2,
        x1: end.left,
        y1: (end.top + end.bottom) / 2,
      };
    },
    [a, b],
  );
  if (!box) throw new Error("no coordinates");
  await page.mouse.move(box.x0, box.y0);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++)
    await page.mouse.move(
      box.x0 + ((box.x1 - box.x0) * i) / 8,
      box.y0 + ((box.y1 - box.y0) * i) / 8,
    );
  await page.mouse.up();
  await settled(page);
}

/** What a Copy put on the clipboard as plain text, read from the copy event itself. */
async function copied(page: Page): Promise<string> {
  return page.evaluate(() => {
    let text = "";
    const keep = (e: ClipboardEvent) => {
      text = e.clipboardData?.getData("text/plain") ?? "";
    };
    window.addEventListener("copy", keep);
    document.execCommand("copy");
    window.removeEventListener("copy", keep);
    return text;
  });
}

const selection = (page: Page) =>
  page.evaluate(() => {
    const v = (document.querySelector(".live-editor") as unknown as { liveView: View }).liveView;
    return { from: v.state.selection.main.from, to: v.state.selection.main.to };
  });

const NOTES: Array<[string, string, string]> = [
  [
    "a title heading",
    "Project.md",
    "# Project\n\n## Checks & Rules\n\n同类问题：先不下结论。Codex is reading.\n",
  ],
  ["another first heading", "Raichu.md", "# Not the title\n\n## Checks\n\nWords follow.\n"],
  ["a list", "Items.md", "- first item\n- second\n\nWords follow.\n\nAnd more.\n"],
  ["a quote", "Quoted.md", "> a quote\n> more\n\nWords follow.\n\nAnd more.\n"],
];

describe("a dragged selection copies a block's marker", () => {
  for (const [name, path, text] of NOTES)
    test(name, async () => {
      const { page, problems } = await watchedPage(h);
      await openNote(h, page, path, text);
      await drag(page, 1, 5);
      const sel = await selection(page);
      const clip = await copied(page);
      expect(sel.from).toBe(0);
      expect(clip.startsWith(text.split("\n")[0] ?? "")).toBe(true);
      expect(problems).toEqual([]);
      await page.close();
    }, 60_000);
});
