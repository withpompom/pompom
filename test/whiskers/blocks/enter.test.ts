// Every Enter shows (found by the user, 23 November 2026, through Desk: a second Enter after a
// heading seemed to do nothing, and Enter at the end of a paragraph before a list added a blank line
// with the gap unchanged; Desk: an empty item after a paragraph was drawn tight, and the first key
// jumped). While writing, each Enter visibly moves the caret down, the first key typed on the new
// line never moves it, an input method composing there neither; once the cursor goes above them the
// empty lines fold back into the usual gap, and one moved away below them keeps its place on screen.
import { mkdirSync, writeFileSync } from "node:fs";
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
}, 180_000);
afterAll(async () => {
  await h?.close();
});

interface View {
  state: {
    selection: { main: { head: number } };
    doc: {
      lineAt(p: number): { number: number; from: number };
      line(n: number): { from: number; text: string };
      lines: number;
    };
  };
  coordsAtPos(p: number): { top: number } | null;
  contentDOM: HTMLElement;
}

/** The caret's top and the top of the next line with words, in the editor's own coordinates. */
const where = (page: Page) =>
  page.evaluate(() => {
    const v = (document.querySelector(".live-editor") as unknown as { liveView: View }).liveView;
    const base = v.contentDOM.getBoundingClientRect().top;
    const head = v.state.selection.main.head;
    const ln = v.state.doc.lineAt(head);
    let next: number | null = null;
    for (let n = ln.number + 1; n <= v.state.doc.lines; n++) {
      const l = v.state.doc.line(n);
      if (l.text.trim()) {
        next = (v.coordsAtPos(l.from)?.top ?? 0) - base;
        break;
      }
    }
    return {
      caret: (v.coordsAtPos(head)?.top ?? 0) - base,
      next,
      screen: v.coordsAtPos(head)?.top,
    };
  });

/** The caret's line as drawn: its top and height, the caret's top, and the next line's top, rounded. */
const lineLook = (page: Page) =>
  page.evaluate(() => {
    const v = (document.querySelector(".live-editor") as unknown as { liveView: View }).liveView;
    const base = v.contentDOM.getBoundingClientRect().top;
    const head = v.state.selection.main.head;
    const sel = window.getSelection();
    const node = sel?.focusNode;
    const el = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
    const r = el?.getBoundingClientRect();
    const next = el?.nextElementSibling?.getBoundingClientRect();
    const round = (x: number | undefined) => (x === undefined ? null : Math.round(x - base));
    return {
      caret: round(v.coordsAtPos(head)?.top),
      line: round(r?.top),
      height: r ? Math.round(r.height) : null,
      next: round(next?.top),
    };
  });

/** Chinese as an input method writes it: the pinyin composing, then the characters chosen. */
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

const pause = (page: Page) => page.waitForTimeout(150);

interface Painted {
  t: number;
  caret: number | null;
  table: number | null;
}

/**
 * The caret's line and the table where each frame paints them: a ResizeObserver made now runs after
 * Pompom's own in each frame, after layout and just before the paint, so it sees what is shown; a
 * tick resized each frame makes it run every frame (as the props line's check, test/browser.test.ts).
 */
async function watchPainted(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { painted: Painted[]; paintedOn: boolean };
    w.painted = [];
    w.paintedOn = true;
    const tick = document.createElement("div");
    tick.style.cssText =
      "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0";
    document.body.append(tick);
    const t0 = performance.now();
    const ro = new ResizeObserver(() => {
      const sel = window.getSelection()?.focusNode;
      const line = (sel instanceof Element ? sel : sel?.parentElement)?.closest(".cm-line");
      const table =
        document.querySelector(".cm-content .cm-lp-drawn-table") ??
        [...document.querySelectorAll(".cm-content > *")].find((e) =>
          e.textContent?.includes("| a |"),
        );
      if (w.painted.length < 3000)
        w.painted.push({
          t: Math.round(performance.now() - t0),
          caret: line ? Math.round(line.getBoundingClientRect().top * 10) / 10 : null,
          table: table ? Math.round(table.getBoundingClientRect().top * 10) / 10 : null,
        });
    });
    ro.observe(tick);
    let wide = false;
    const frame = () => {
      if (!w.paintedOn) {
        ro.disconnect();
        tick.remove();
        return;
      }
      wide = !wide;
      tick.style.width = wide ? "2px" : "1px";
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

async function stopPainted(page: Page): Promise<Painted[]> {
  return page.evaluate(() => {
    const w = window as unknown as { painted: Painted[]; paintedOn: boolean };
    w.paintedOn = false;
    return w.painted;
  });
}
let notes = 0;

// Each pair of blocks: the note, and the line whose end the caret starts at.
const PAIRS: Array<[string, string, number]> = [
  ["a heading ending the note", "# Broadband\n", 1],
  ["a heading before words", "# Broadband\n\nSome words.\n", 1],
  ["a paragraph straight before a list", "Some words with [[Link]].\n- item one\n- item two\n", 1],
  ["a paragraph before a list", "Some words.\n\n- item one\n- item two\n", 1],
  ["a heading straight before a list", "# Head\n- one\n- two\n", 1],
  ["a paragraph before a quote", "Words.\n\n> quoted\n", 1],
  ["a paragraph before code", "Words.\n\n```\ncode\n```\n", 1],
  ["a paragraph before a table", "Words.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n", 1],
  ["a paragraph ending the note", "Words.\n", 1],
];

describe("every Enter shows, and the first key never moves the line (23 November 2026)", () => {
  test.each(PAIRS)(
    "%s: each Enter moves the caret down; a letter, an item's marks and Chinese typed there stay put",
    async (_name, text, line) => {
      const w = await watchedPage(h);
      try {
        // "once": one Enter, then a letter (under a paragraph, its next line).
        for (const first of ["once", "letter", "item", "chinese"] as const) {
          await openNote(h, w.page, `Enter ${++notes}.md`, text);
          await placeCursor(w.page, text.split("\n").slice(0, line).join("\n").length);
          let was = await where(w.page);
          for (let i = 0; i < (first === "once" ? 1 : 3); i++) {
            await w.page.keyboard.press("Enter");
            await pause(w.page);
            const now = await where(w.page);
            expect(now.caret - was.caret, `Enter ${i + 1} (${first})`).toBeGreaterThanOrEqual(12);
            // What follows moves down with it: the Enter made room.
            if (was.next !== null && now.next !== null)
              expect(
                now.next - was.next,
                `what follows, Enter ${i + 1} (${first})`,
              ).toBeGreaterThanOrEqual(12);
            was = now;
          }
          // The first key is judged from the page at rest after the Enters: on a slow machine the
          // note's render can land after the pause, and a table below then moves up by itself
          // (on main too; the late-render test below, Windows 24 November 2026). The caret never does.
          await settled(w.page);
          const rested = await where(w.page);
          expect(rested.caret, `the caret, settled after the Enters (${first})`).toBeCloseTo(
            was.caret,
            0,
          );
          was = rested;
          const keys =
            first === "letter" || first === "once"
              ? async () => w.page.keyboard.type("x")
              : first === "item"
                ? async () => {
                    await w.page.keyboard.type("-");
                    await pause(w.page);
                    expect((await where(w.page)).caret, "the dash").toBeCloseTo(was.caret, 0);
                    await w.page.keyboard.type(" ");
                    await pause(w.page);
                    expect((await where(w.page)).caret, "its space").toBeCloseTo(was.caret, 0);
                    await w.page.keyboard.type("x");
                  }
                : async () => compose(w.page, "ni", "你");
          await keys();
          await pause(w.page);
          await settled(w.page);
          const after = await where(w.page);
          expect(after.caret, `the first key (${first})`).toBeCloseTo(was.caret, 0);
          // An item typed straight above a list's first item joins that list, whose items sit
          // closer: what follows comes up to it, as Markdown reads it. Nothing else moves.
          const joins = first === "item" && /^- /m.test(text);
          if (was.next !== null && after.next !== null && joins)
            expect(after.next, `what follows (${first})`).toBeLessThanOrEqual(was.next + 0.5);
          else if (was.next !== null && after.next !== null)
            expect(after.next, `what follows (${first})`).toBeCloseTo(was.next, 0);
        }
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    },
    120_000,
  );

  // The report, 25 November 2026 (through Desk): on a new line made by Enter, the second "-" of a
  // "---" moved the line down a bit. Only the third, making a rule, may move it (the line moves
  // only when its kind changes); "-" and "--" are typed where the line was.
  test.each<[string, string, number, number, boolean?]>([
    ["Enter once under a paragraph", "# Heading\n\nSome words of a paragraph.\n", 37, 1],
    ["Enter twice under a paragraph", "# Heading\n\nSome words of a paragraph.\n", 37, 2],
    ["Enter once under a heading ending the note", "# Heading\n", 9, 1],
    ["Enter twice under a heading ending the note", "# Heading\n", 9, 2],
    ["Enter twice mid-note, words below", "Words above.\n\nWords below.\n", 12, 2],
    ["Enter once mid-note, words below", "Words above.\n\nWords below.\n", 12, 1],
    ["an empty note", "", 0, 0],
    // The shape (Today, 25 November 2026): a task whose words are a link, a blank line, the line
    // written on, a blank line and a rule below. After a list, "-" alone is the list's next item
    // to Markdown, but "--" leaves the list: both are drawn where words typed there would sit.
    [
      "after a task, a rule below",
      "- [ ] [[Re-entry Visa]]\n\n\n\n---\n\n# Project\n\nWords.\n",
      25,
      0,
      true,
    ],
    // By Enter, after a list with a blank line between, the made line is drawn with a blank line's
    // room (15 November 2026, between two tasks) and opens at the first key as a clicked one
    // does; whether it should hold from the first key too is a-kind-change's sweep (Claude review).
    [
      "after a task by Enter, a rule below",
      "- [ ] [[Re-entry Visa]]\n\n\n---\n\n# Project\n",
      24,
      1,
      true,
    ],
    // Between two items, with blank lines round: "--" would end the list, so the dash is a line on
    // its way there too, and the item below stays put from the second dash (Claude review).
    ["between two items", "- a\n\n\n\n- b\n", 5, 0, true],
  ])(
    "%s, the first two dashes of a rule move nothing",
    async (_name, text, at, enters, clicked = false) => {
      const w = await watchedPage(h);
      try {
        await openNote(h, w.page, `Dashes ${++notes}.md`, text);
        await settled(w.page);
        await placeCursor(w.page, at);
        for (let i = 0; i < enters; i++) await w.page.keyboard.press("Enter");
        await pause(w.page);
        await settled(w.page);
        let made = await lineLook(w.page);
        const opens = clicked;
        for (const dashes of ["-", "--"]) {
          await w.page.keyboard.type("-");
          await pause(w.page);
          await settled(w.page);
          const now = await lineLook(w.page);
          // On a blank line the cursor was put on, after a list, the line opens at the first dash as it
          // does for a first letter (15 November 2026, option a); from the second, nothing moves.
          if (dashes === "--" || !opens) expect(now, `"${dashes}"`).toEqual(made);
          made = now;
        }
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    },
    60_000,
  );

  // The try, 25 November 2026 (through Desk): a heading, a paragraph, Enter once at its end and
  // "- ": the empty bullet sat close under the paragraph, at its next line's place, and the first
  // letter moved it down ~30 px to the list's room. An item's marks with their space make an item to
  // come, drawn where the item with words will sit; the same for "1. " and "- [ ] ".
  test.each([
    ["a bullet", "- "],
    ["a starred bullet", "* "],
    ["a number", "1. "],
    // Markdown starts no list from 2 under a paragraph: it stays the paragraph's line throughout.
    ["a number other than 1", "2. "],
    ["a task", "- [ ] "],
  ])(
    "%s started straight under a paragraph keeps its place when its first letter is typed",
    async (_name, marks) => {
      const w = await watchedPage(h);
      try {
        const text = "# Heading\n\nSome words of a paragraph.\n";
        await openNote(h, w.page, `Item under words ${++notes}.md`, text);
        await settled(w.page);
        await placeCursor(w.page, text.length - 1);
        await w.page.keyboard.press("Enter");
        await w.page.keyboard.type(marks);
        await pause(w.page);
        await settled(w.page);
        const empty = await where(w.page);
        await w.page.keyboard.type("x");
        await pause(w.page);
        await settled(w.page);
        const typed = await where(w.page);
        expect(typed.caret, `the first letter after "${marks}"`).toBeCloseTo(empty.caret, 0);
        // The commonest correction, the first letter taken back and typed again, moves nothing
        // either: by Backspace, and by Cmd-Z (Claude review).
        const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
        for (const back of ["Backspace", undo]) {
          await w.page.keyboard.press(back);
          await pause(w.page);
          await settled(w.page);
          expect((await where(w.page)).caret, `${back}, back to "${marks}"`).toBeCloseTo(
            typed.caret,
            0,
          );
          await w.page.keyboard.type("x");
          await pause(w.page);
          await settled(w.page);
          expect((await where(w.page)).caret, `${back}, then x`).toBeCloseTo(typed.caret, 0);
        }
        // And where it sits is the list's place: the same note at rest, opened afresh.
        // A paragraph after it, so the note at rest differs from the one written: with the same
        // text, openNote saw the old editor's words and went on while the new one was mounting
        // (Linux, 25 November 2026: liveView gone at placeCursor).
        await openNote(h, w.page, `Item rest ${notes}.md`, `${text}${marks}x\n\nEnd.\n`);
        await settled(w.page);
        await placeCursor(w.page, text.length + marks.length + 1);
        await pause(w.page);
        expect((await where(w.page)).caret, "at rest").toBeCloseTo(typed.caret, 0);
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    },
    60_000,
  );

  // Found on Windows, 24 November 2026: the note's render landing late (a slow machine) seemed to
  // move a table below the line written on up by 6 px, a while after the Enter. It was the measure:
  // coordsAtPos on a block not yet measured answers from CodeMirror's height map, an estimate no
  // frame shows (Stream A, 2 December 2026: in every painted frame from the Enter to settled the
  // caret's line and the table stood still, 6 runs of about 90 frames, while coordsAtPos read 90 then
  // 84; with the table shifted 6 px as the render lands, the painted check fails). So it is judged by
  // what is painted, as the props line's check is (test/browser.test.ts, watchPainted).
  test("a late render of the note moves nothing below an Enter (a table, held 700 ms)", async () => {
    const w = await watchedPage(h);
    try {
      await w.page.route("**/api/render", async (r) => {
        await new Promise((ok) => setTimeout(ok, 700));
        await r.continue();
      });
      const text = "Words.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
      await openNote(h, w.page, "Late render.md", text);
      await settled(w.page);
      await placeCursor(w.page, "Words.".length);
      await w.page.keyboard.press("Enter");
      await pause(w.page);
      const early = await where(w.page);
      await watchPainted(w.page);
      await settled(w.page);
      // A few frames past settled, so a move painted just after it is seen too.
      await w.page.waitForTimeout(300);
      const late = await where(w.page);
      // Judged by what is painted (rule 15), not by coordsAtPos: before a block is measured
      // CodeMirror answers from its height map's estimate, which no frame shows (Stream A,
      // 2 December 2026: "what follows 90 -> 84" on about 145 runs).
      const frames = await stopPainted(w.page);
      const moved = (k: "caret" | "table") => {
        const seen = frames.map((f) => f[k]).filter((x): x is number => x !== null);
        return seen.length ? Math.max(...seen) - Math.min(...seen) : 0;
      };
      const said = `where ${JSON.stringify({ early, late })}; frames ${JSON.stringify(frames.slice(0, 40))}`;
      expect(frames.length, said).toBeGreaterThanOrEqual(12);
      expect(
        frames.every((f) => f.table !== null),
        `the table is drawn in every frame: ${said}`,
      ).toBe(true);
      expect(moved("caret"), `the caret's line on screen: ${said}`).toBeLessThan(2);
      expect(moved("table"), `the table on screen: ${said}`).toBeLessThan(2);
    } finally {
      await w.page.close();
    }
  });

  test("gone above them, the empty lines fold back into the room the note has at rest", async () => {
    const w = await watchedPage(h);
    try {
      const text = "# Broadband\n\nSome words.\n";
      const made = "# Broadband\n\n\n\nSome words.\n";
      // At rest: the note with the two empty lines in it, opened afresh.
      await openNote(h, w.page, "Rest.md", made);
      await placeCursor(w.page, 0);
      const rest = await where(w.page);
      await openNote(h, w.page, "Fold.md", text);
      await placeCursor(w.page, 0);
      const before = await where(w.page);
      await placeCursor(w.page, "# Broadband".length);
      await w.page.keyboard.press("Enter");
      await w.page.keyboard.press("Enter");
      await pause(w.page);
      expect((await where(w.page)).next).toBeGreaterThan((before.next ?? 0) + 40);
      // Up twice, onto the heading: the two empty lines are below the caret now, and fold.
      await w.page.keyboard.press("ArrowUp");
      await w.page.keyboard.press("ArrowUp");
      await pause(w.page);
      await settled(w.page);
      const back = await where(w.page);
      expect(back.caret).toBeCloseTo(rest.caret, 0);
      expect(back.next).toBeCloseTo(rest.next ?? 0, 0);
      // The file keeps both lines; the drawing is the note's at rest.
      expect(await editorText(w.page)).toBe(made);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("gone below them, the caret's line keeps its place on screen: the lines above wait", async () => {
    const w = await watchedPage(h);
    try {
      const text = "# Broadband\n\nSome words.\n\nMore words.\n";
      await openNote(h, w.page, "Wait.md", text);
      await placeCursor(w.page, "# Broadband".length);
      await w.page.keyboard.press("Enter");
      await w.page.keyboard.press("Enter");
      await pause(w.page);
      const before = await w.page.evaluate(() => {
        const v = (document.querySelector(".live-editor") as unknown as { liveView: View })
          .liveView;
        const n = v.state.doc.lines - 1;
        return v.coordsAtPos(v.state.doc.line(n).from)?.top ?? 0;
      });
      // A click on the last words: they stay where they were on screen.
      await w.page.locator(".cm-line", { hasText: "More words." }).click();
      await pause(w.page);
      await settled(w.page);
      expect((await where(w.page)).screen).toBeCloseTo(before, 0);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("writing on for a page, each gap folds back once out of view, and the caret stays put as it does", async () => {
    const w = await watchedPage(h);
    try {
      const paras = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of the page.`);
      // At rest: the same text with one blank line between, opened afresh.
      await openNote(h, w.page, "Page rest.md", `${paras.join("\n\n")}\n`);
      const gapOf = (a: string, b: string) =>
        w.page.evaluate(
          ([a, b]) => {
            const v = (
              document.querySelector(".live-editor") as unknown as {
                liveView: View & { lineBlockAt(p: number): { top: number; bottom: number } };
              }
            ).liveView;
            const text = (v.state.doc as unknown as { toString(): string }).toString();
            const ea = v.lineBlockAt(text.indexOf(a as string));
            const eb = v.lineBlockAt(text.indexOf(b as string));
            return eb.top - ea.bottom;
          },
          [a, b],
        );
      const rest = await gapOf(paras[1] as string, paras[2] as string);
      await openNote(h, w.page, "Page.md", `${paras[0]}\n`);
      await placeCursor(w.page, (paras[0] as string).length);
      for (const p of paras.slice(1)) {
        await w.page.keyboard.press("Enter");
        await w.page.keyboard.press("Enter");
        await w.page.keyboard.type(p);
      }
      await pause(w.page);
      await settled(w.page);
      const was = (await where(w.page)).screen;
      await w.page.waitForTimeout(400);
      // Written early and long out of view: drawn as at rest.
      expect(await gapOf(paras[1] as string, paras[2] as string)).toBeCloseTo(rest, 0);
      expect(await gapOf(paras[5] as string, paras[6] as string)).toBeCloseTo(rest, 0);
      // The place being written did not move while the gaps above folded.
      expect((await where(w.page)).screen).toBeCloseTo(was ?? 0, 0);
      expect(await editorText(w.page)).toBe(`${paras.join("\n\n")}\n`);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 90_000);

  /**
   * A note of words with a long tail below, and eight paragraphs written into it as a writer does
   * (Enter twice, then the words), so each written paragraph has a made line above it. Where each
   * written line is, on screen and in the editor, and which of them has a made line's room above it
   * still unfolded and is in sight: the one a scroll or an Enter will fold.
   */
  async function writtenWithMade(page: Page) {
    const tail = Array.from({ length: 60 }, (_, i) => `Tail ${i + 1} of the note.`).join("\n\n");
    const start = "Start of the note.";
    await openNote(h, page, `Fold ${++notes}.md`, `${start}\n\n${tail}\n`);
    await placeCursor(page, start.length);
    const texts = [start];
    for (let i = 1; i <= 8; i++) {
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type(`Written ${i}.`);
      texts.push(`Written ${i}.`);
    }
    await pause(page);
    await settled(page);
    return { texts, ...(await madeAt(page, texts)) };
  }
  /** The first written line in sight drawn taller than the least: with a made line's room above it. */
  async function madeAt(page: Page, texts: string[]) {
    const rows = await page.evaluate((texts) => {
      const v = (
        document.querySelector(".live-editor") as unknown as {
          liveView: View & { lineBlockAt(p: number): { top: number; bottom: number } };
        }
      ).liveView;
      const doc = (v.state.doc as unknown as { toString(): string }).toString();
      return texts.map((t) => {
        const at = doc.indexOf(t);
        const b = v.lineBlockAt(at);
        return { top: b.top, bottom: b.bottom, screen: v.coordsAtPos(at)?.top ?? 0 };
      });
    }, texts);
    // A made line's room is drawn in the block of the line with words below it.
    const gaps = rows.map((r) => Math.round((r.bottom - r.top) * 10) / 10);
    const least = Math.min(...gaps);
    // Not the first, nor the last: the made line straight above the caret's line waits by it.
    const k = gaps.findIndex(
      (g, i) => i > 0 && i < texts.length - 1 && g > least + 10 && (rows[i]?.screen ?? -1) >= 0,
    );
    return { rows, gaps, k };
  }
  const caretLine = (page: Page) =>
    page.evaluate(() => {
      const sel = window.getSelection()?.focusNode;
      const line = (sel instanceof Element ? sel : sel?.parentElement)?.closest(".cm-line");
      return {
        top: line?.getBoundingClientRect().top ?? Number.NaN,
        height: line?.getBoundingClientRect().height ?? Number.NaN,
      };
    });

  test("a made line folding above the window moves the caret's line in no frame, not even one (the hour of typing, 5 December 2026)", async () => {
    // The fold of a made line gone above the window put the place back a frame later: one frame
    // drawn with the text 18 px higher, then a second scroll on top of the editor's own anchoring
    // (Stream C's diagnosis and trace of the hour of typing). Each frame is read here.
    const w = await watchedPage(h);
    try {
      const made = await writtenWithMade(w.page);
      const said0 = `gaps ${JSON.stringify(made.gaps)}; rows ${JSON.stringify(made.rows)}`;
      expect(made.k, `a written line in sight with a made line above it: ${said0}`).toBeGreaterThan(
        0,
      );
      const target = made.texts[made.k] as string;
      await watchPainted(w.page);
      await w.page.waitForTimeout(150);
      // Scrolled at once so that line starts 4 px above the window's top: its made line folds, and
      // nothing but this scroll should move the caret's line.
      const moved = await w.page.evaluate((target) => {
        const v = (document.querySelector(".live-editor") as unknown as { liveView: View })
          .liveView;
        const doc = (v.state.doc as unknown as { toString(): string }).toString();
        const top = v.coordsAtPos(doc.indexOf(target))?.top ?? 0;
        const sel = window.getSelection()?.focusNode;
        const line = (sel instanceof Element ? sel : sel?.parentElement)?.closest(".cm-line");
        const caretWas = line?.getBoundingClientRect().top ?? 0;
        const y = window.scrollY;
        window.scrollBy({ top: top + 4, behavior: "instant" });
        const ww = window as unknown as { painted: unknown[] };
        return {
          at: ww.painted.length,
          expected: caretWas - (window.scrollY - y),
          by: window.scrollY - y,
        };
      }, target);
      await w.page.waitForTimeout(600);
      const frames = await stopPainted(w.page);
      const after = frames.slice(moved.at);
      const now = await madeAt(w.page, made.texts);
      const said = `${said0}; folded at ${made.k}, gaps then ${JSON.stringify(now.gaps)}; scrolled ${JSON.stringify(moved)}; frames after ${JSON.stringify(after.slice(0, 30))}`;
      expect(moved.by, `the window scrolled: ${said}`).toBeGreaterThan(4);
      // The made line did fold (else this proves nothing).
      expect(now.gaps[made.k], `the made line folded: ${said}`).toBeLessThan(
        (made.gaps[made.k] as number) - 10,
      );
      expect(after.length, said).toBeGreaterThanOrEqual(12);
      const off = after.map((f) => Math.abs((f.caret ?? Number.NaN) - moved.expected));
      expect(
        off.every((d) => d < 1),
        `the caret's line where the scroll put it, in every frame: ${said}`,
      ).toBe(true);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 90_000);

  test("a made line folding at an Enter at the window's foot: the caret's line moving once, to the new line, and the next letter moving nothing (the hour of typing, 5 December 2026)", async () => {
    // The hour of typing's Enter pairs (Stream C's trace, 5 December 2026): when a made line's fold
    // came with an Enter, its place was read before the editor scrolled the new line into view, and
    // putting it back scrolled the page 72 px up, the new line out of sight, until the next letter
    // scrolled it 90 px back. The scroll and the Enter are given in one task here, so the fold is
    // the Enter's own.
    const w = await watchedPage(h);
    try {
      const made = await writtenWithMade(w.page);
      const said0 = `gaps ${JSON.stringify(made.gaps)}; rows ${JSON.stringify(made.rows)}`;
      expect(made.k, `a written line in sight with a made line above it: ${said0}`).toBeGreaterThan(
        0,
      );
      const target = made.texts[made.k] as string;
      const above = made.texts[made.texts.length - 1] as string;
      // The window made just tall enough that, with that line 4 px above its top, the caret's line
      // sits at its foot and the line an Enter makes falls below it.
      const caret = await caretLine(w.page);
      const lineTop = (made.rows[made.k] as { screen: number }).screen;
      const height = Math.round(caret.top - lineTop - 4 + caret.height + 8);
      await w.page.setViewportSize({ width: 1440, height });
      await pause(w.page);
      await settled(w.page);
      await watchPainted(w.page);
      await w.page.waitForTimeout(150);
      const before = (await editorText(w.page)) ?? "";
      const step = await w.page.evaluate(
        ([target, above]) => {
          const v = (document.querySelector(".live-editor") as unknown as { liveView: View })
            .liveView;
          const doc = (v.state.doc as unknown as { toString(): string }).toString();
          const top = v.coordsAtPos(doc.indexOf(target as string))?.top ?? 0;
          const ww = window as unknown as { painted: unknown[]; refAt: () => number | null };
          const line = [...document.querySelectorAll(".cm-line")].find(
            (l) => l.textContent === above,
          );
          const refWas = line?.getBoundingClientRect().top ?? Number.NaN;
          const y = window.scrollY;
          window.scrollBy({ top: top + 4, behavior: "instant" });
          const by = window.scrollY - y;
          const at = ww.painted.length;
          v.contentDOM.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              bubbles: true,
              cancelable: true,
            }),
          );
          return { at, by, refWas: refWas - by, ih: window.innerHeight };
        },
        [target, above],
      );
      await w.page.waitForTimeout(400);
      const mid = await w.page.evaluate(
        () => (window as unknown as { painted: unknown[] }).painted.length,
      );
      await w.page.keyboard.type("x");
      await w.page.waitForTimeout(400);
      const frames = await stopPainted(w.page);
      const text = (await editorText(w.page)) ?? "";
      const now = await madeAt(w.page, made.texts);
      const enter = frames.slice(step.at, mid);
      const letter = frames.slice(mid);
      const said = `${said0}; window ${height}; step ${JSON.stringify(step)}; gaps then ${JSON.stringify(now.gaps)}; at the Enter ${JSON.stringify(enter.slice(0, 20))}; at the letter ${JSON.stringify(letter.slice(0, 12))}`;
      expect(step.by, `the window scrolled: ${said}`).toBeGreaterThan(4);
      expect(text.length, `the Enter and the letter were written: ${said}`).toBe(before.length + 2);
      expect(now.gaps[made.k], `the made line folded: ${said}`).toBeLessThan(
        (made.gaps[made.k] as number) - 10,
      );
      expect(enter.length, said).toBeGreaterThanOrEqual(8);
      // At the Enter, the caret's line goes to the new line once and stays there; the next letter
      // moves it in no frame. Without the fix the Enter's frames put the page back above the new
      // line, and the letter scrolled it down to it (58 px here; 90 in the hour).
      const run = frames.slice(Math.max(0, step.at - 1), mid).map((f) => f.caret ?? Number.NaN);
      const moves = run.slice(1).filter((t, i) => Math.abs(t - (run[i] as number)) > 1).length;
      expect(
        moves,
        `the caret's line moved at most once at the Enter: ${said}`,
      ).toBeLessThanOrEqual(1);
      const rest = run[run.length - 1] as number;
      expect(
        letter.every((f) => Math.abs((f.caret ?? Number.NaN) - rest) < 1),
        `the letter moved nothing, in any frame: ${said}`,
      ).toBe(true);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.setViewportSize({ width: 1440, height: 900 });
      await w.page.close();
    }
  }, 90_000);

  test("Enter while writing on in Today, to the window's foot: the text above moves in one frame at most, only up, and the next letter moves nothing (the hour of typing, 5 December 2026)", async () => {
    // The hour of typing (Stream C's trace, 5 December 2026): at the window's foot, the second Enter
    // of a new paragraph scrolled the page 72 px up, the new line out of sight below, and the next
    // letter scrolled it 90 px back. Each frame is read here, and every scroll with what asked for it.
    const w = await watchedPage(h);
    try {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const daily = `Daily/${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.md`;
      mkdirSync(join(h.vault, "Daily"), { recursive: true });
      writeFileSync(join(h.vault, daily), "# Today\n\nA first line from the morning.\n");
      await h.server.host.syncFiles([daily]);
      await w.page.evaluate(() => {
        location.hash = "#/";
      });
      await expect
        .poll(() => editorText(w.page), { timeout: 15_000 })
        .toContain("A first line from the morning.");
      await settled(w.page, 30_000);
      await w.page.evaluate(() => {
        const v = (
          document.querySelector(".live-editor") as unknown as {
            liveView: {
              state: { doc: { length: number } };
              dispatch(t: unknown): void;
              focus(): void;
            };
          }
        ).liveView;
        v.focus();
        v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true });
      });
      await w.page.keyboard.press("Enter");
      await w.page.keyboard.press("Enter");
      await settled(w.page);
      // Each frame: the key it follows, the caret's line, the line above being watched, the scroll.
      await w.page.evaluate(() => {
        type F = { k: string; caret: number | null; ref: number | null; y: number; ih: number };
        const ww = window as unknown as {
          frames: F[];
          scrolls: Array<{ k: string; y: number; what: string; stack: string }>;
          k: string;
          ref: string;
          framesOn: boolean;
        };
        ww.frames = [];
        ww.scrolls = [];
        ww.k = "start";
        ww.ref = "A first line from the morning.";
        ww.framesOn = true;
        const log = (what: string) =>
          ww.scrolls.length < 400 &&
          ww.scrolls.push({
            k: ww.k,
            y: window.scrollY,
            what,
            stack: (new Error().stack ?? "").split("\n").slice(2, 8).join(" | "),
          });
        for (const name of ["scrollBy", "scrollTo", "scroll"] as const) {
          const own = window[name].bind(window) as (...a: unknown[]) => void;
          (window as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
            log(`window.${name} ${JSON.stringify(a)}`);
            own(...a);
          };
        }
        const sid = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element, ...a: unknown[]) {
          log(`scrollIntoView ${this.className}`);
          return (sid as (...x: unknown[]) => void).apply(this, a);
        };
        const st = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
        if (st?.set) {
          const set = st.set;
          Object.defineProperty(Element.prototype, "scrollTop", {
            ...st,
            set(this: Element, v: number) {
              if (this === document.scrollingElement || this === document.body)
                log(`scrollTop= ${v}`);
              set.call(this, v);
            },
          });
        }
        window.addEventListener("scroll", () => log("(scroll event)"), { passive: true });
        const tick = document.createElement("div");
        tick.style.cssText =
          "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0";
        document.body.append(tick);
        const lineTop = (el: Element | null | undefined) =>
          el ? Math.round(el.getBoundingClientRect().top * 10) / 10 : null;
        const ro = new ResizeObserver(() => {
          const sel = window.getSelection()?.focusNode;
          const caret = (sel instanceof Element ? sel : sel?.parentElement)?.closest(".cm-line");
          const ref = [...document.querySelectorAll(".live-editor .cm-line")].find(
            (l) => l.textContent === ww.ref,
          );
          if (ww.frames.length < 20000)
            ww.frames.push({
              k: ww.k,
              caret: lineTop(caret),
              ref: lineTop(ref),
              y: window.scrollY,
              ih: window.innerHeight,
            });
        });
        ro.observe(tick);
        let wide = false;
        const frame = () => {
          if (!ww.framesOn) {
            ro.disconnect();
            tick.remove();
            return;
          }
          wide = !wide;
          tick.style.width = wide ? "2px" : "1px";
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      const mark = (k: string, ref?: string) =>
        w.page.evaluate(
          ([k, ref]) => {
            const ww = window as unknown as { k: string; ref: string };
            ww.k = k as string;
            if (ref) ww.ref = ref;
          },
          [k, ref ?? ""],
        );
      const judged: string[] = [];
      let prev = "A first line from the morning.";
      for (let i = 1; i <= 24; i++) {
        const text = `Para ${i} is a short line.`;
        await mark(`L${i}`);
        await w.page.keyboard.type(text.slice(0, 1));
        judged.push(`L${i}`);
        await w.page.waitForTimeout(150);
        await mark(`R${i}`, text);
        await w.page.keyboard.type(text.slice(1));
        await w.page.waitForTimeout(150);
        if (i === 24) break;
        await mark(`E${i}a`);
        await w.page.keyboard.press("Enter");
        judged.push(`E${i}a`);
        await w.page.waitForTimeout(150);
        await mark(`E${i}b`);
        await w.page.keyboard.press("Enter");
        judged.push(`E${i}b`);
        await w.page.waitForTimeout(150);
        prev = text;
      }
      await w.page.waitForTimeout(200);
      const { frames, scrolls } = await w.page.evaluate(() => {
        const ww = window as unknown as {
          frames: Array<{
            k: string;
            caret: number | null;
            ref: number | null;
            y: number;
            ih: number;
          }>;
          scrolls: Array<{ k: string; y: number; what: string; stack: string }>;
          framesOn: boolean;
        };
        ww.framesOn = false;
        return { frames: ww.frames, scrolls: ww.scrolls };
      });
      const bad: string[] = [];
      for (const k of judged) {
        const at = frames.findIndex((f) => f.k === k);
        if (at < 0) continue;
        // From the last frame before the key to the last of its own.
        const end = frames.findIndex((f, j) => j > at && f.k !== k);
        const run = frames.slice(Math.max(0, at - 1), end < 0 ? frames.length : end);
        const steps: number[] = [];
        for (let j = 1; j < run.length; j++) {
          const a = run[j - 1]?.ref;
          const b = run[j]?.ref;
          if (a != null && b != null && Math.abs(b - a) > 1) steps.push(b - a);
        }
        const last = run[run.length - 1];
        const shown = last?.caret != null && last.caret + 20 <= last.ih;
        const letter = k.startsWith("L");
        if ((letter && steps.length) || steps.length > 1 || steps.some((s) => s > 0) || !shown)
          bad.push(
            `${k}: the line above moved ${JSON.stringify(steps)}, caret at rest ${last?.caret} of ${last?.ih}; frames ${JSON.stringify(run.slice(0, 12))}; scrolls ${JSON.stringify(scrolls.filter((s) => s.k === k))}`,
          );
      }
      if (bad.length) console.log(`Enter in Today, per frame:\n${bad.slice(0, 6).join("\n")}`);
      expect(prev.length).toBeGreaterThan(0);
      expect(
        frames.some((f) => f.caret !== null && f.caret > f.ih * 0.6),
        "the caret came down to the window's foot",
      ).toBe(true);
      expect(bad, bad.slice(0, 3).join("\n")).toEqual([]);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 180_000);

  // A rule typed as the note's first line jumped on Enter: flush against the top, it was drawn
  // 16 px above the middle of its dashes' line, where after a paragraph it is drawn in that line's
  // place (2 December 2026, by hand: "if '---' is the first text of a note, the line jumps
  // after Enter"). Wherever it is typed, the rule and the new line land the same way.
  test("a rule typed as the note's first line lands on Enter as one typed after words does", async () => {
    const w = await watchedPage(h);
    /** Types `---` where the note ends, presses Enter: the rule and the caret's line, from the dashes' line top. */
    const typeRule = async (path: string, text: string) => {
      await openNote(h, w.page, path, text);
      await placeCursor(w.page, text.length);
      await w.page.keyboard.type("---", { delay: 60 });
      await settled(w.page);
      const dashes = await w.page.evaluate(() => {
        const sel = window.getSelection();
        const node = sel?.focusNode;
        const el = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
        return el ? el.getBoundingClientRect().top : null;
      });
      await w.page.keyboard.press("Enter");
      await settled(w.page);
      await w.page.waitForTimeout(200);
      const after = await w.page.evaluate(() => {
        const hrs = document.querySelectorAll(".live-editor .cm-lp-hr");
        const hr = hrs[hrs.length - 1];
        const sel = window.getSelection();
        const node = sel?.focusNode;
        const el = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
        return {
          rule: hr ? hr.getBoundingClientRect().top : null,
          line: el ? el.getBoundingClientRect().top : null,
        };
      });
      expect(dashes, path).not.toBeNull();
      expect(after.rule, `${path}: drawn as a rule`).not.toBeNull();
      expect(after.line, `${path}: the caret's line`).not.toBeNull();
      return {
        rule: Math.round((after.rule as number) - (dashes as number)),
        line: Math.round((after.line as number) - (dashes as number)),
      };
    };
    try {
      const first = await typeRule("Rule first.md", "");
      const afterWords = await typeRule("Rule after words.md", "Some words.\n\n");
      expect(first.rule, "the rule, from its dashes' line, as after words").toBe(afterWords.rule);
      expect(first.line, "the new line, from the dashes' line, as after words").toBe(
        afterWords.line,
      );
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  // The same room when the note opens on a rule, and under properties: the rule and the words below
  // hold still as the cursor comes onto the rule and leaves it (18 November 2026), and under a
  // note's properties the rule adds what it adds at the top, no more (Desk, 2 December 2026).
  test("a rule that opens a note, or follows its properties, holds still and adds only its own room", async () => {
    const w = await watchedPage(h);
    /** The rule's top and the words' line top, from the editor's content top. */
    const tops = () =>
      w.page.evaluate(() => {
        const content = document.querySelector(".live-editor .cm-content") as HTMLElement;
        const base = content.getBoundingClientRect().top;
        const rule = content.querySelector(".cm-lp-hr, .cm-line.cm-lp-hr-held");
        const words = [...content.querySelectorAll(".cm-line")].find((l) =>
          (l.textContent ?? "").startsWith("Words below"),
        );
        const top = (e: Element | null | undefined) =>
          e ? Math.round(e.getBoundingClientRect().top - base) : null;
        return { rule: top(rule), words: top(words) };
      });
    try {
      const props = "---\ntags: [a]\n---\n";
      const plain = "Words below.\n";
      await openNote(h, w.page, "Opens plain.md", plain);
      const plainWords = (await tops()).words as number;
      await openNote(h, w.page, "Opens on a rule.md", `---\n${plain}`);
      await placeCursor(w.page, 0);
      const opened = await tops();
      expect(opened.rule, "drawn").not.toBeNull();
      await w.page.keyboard.press("ArrowDown");
      await settled(w.page);
      expect(await tops(), "the cursor gone below: nothing moves").toEqual(opened);
      await w.page.keyboard.press("ArrowUp");
      await settled(w.page);
      expect(await tops(), "the cursor back on the rule: nothing moves").toEqual(opened);
      await openNote(h, w.page, "Props plain.md", props + plain);
      const propsWords = (await tops()).words as number;
      await openNote(h, w.page, "Props rule.md", `${props}---\n${plain}`);
      const propsRule = await tops();
      expect(
        (propsRule.words as number) - propsWords,
        "the rule adds the same room under properties",
      ).toBe((opened.words as number) - plainWords);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});
