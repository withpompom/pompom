// The first key on a new empty block never moves its line (found by the user, 30 November 2026,
// through Desk: "the line jumps up". In a bullet list, Enter after "Document" made an empty item
// drawn lower than an item with words; the first letter typed there moved the line up). The whole
// kind (the rule after a bug found by hand, docs/hand-checks-plan.md): for every block Enter
// continues or starts (bullet, numbered, task, quote, nested items, heading, paragraph), at the
// note's end and with words below, the empty line made by Enter sits where its first letter, or its
// first Chinese character from an input method, is then drawn; and what follows does not move.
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
      lineAt(p: number): { number: number; from: number; text: string };
      line(n: number): { from: number; text: string };
      lines: number;
    };
  };
  coordsAtPos(p: number): { top: number; bottom: number } | null;
  contentDOM: HTMLElement;
}

/** The caret's top, its line's box, and the next line with words, in the editor's coordinates. */
const where = (page: Page) =>
  page.evaluate(() => {
    const v = (document.querySelector(".live-editor") as unknown as { liveView: View }).liveView;
    const base = v.contentDOM.getBoundingClientRect().top;
    const head = v.state.selection.main.head;
    const ln = v.state.doc.lineAt(head);
    const sel = window.getSelection();
    const node = sel?.focusNode;
    const el = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
    const box = el?.getBoundingClientRect();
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
      lineTop: box ? box.top - base : null,
      lineHeight: box ? box.height : null,
      text: ln.text,
      next,
    };
  });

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
let notes = 0;

// Each block kind: the note, the text the caret starts after (its end), and what Enter should leave
// on the new line (the list's marks carried on, or nothing).
const KINDS: Array<[string, string, string, string]> = [
  ["a bullet item ending the note (the user's)", "- Document\n", "- Document", "- "],
  ["a bullet item, words below", "- Document\n\nWords below.\n", "- Document", "- "],
  ["a bullet item after another", "- First\n- Document\n", "- First\n- Document", "- "],
  ["a loose bullet list", "- First\n\n- Document\n", "- First\n\n- Document", "- "],
  ["a numbered item", "1. Document\n", "1. Document", "2. "],
  ["a task", "- [ ] Document\n", "- [ ] Document", "- [ ] "],
  ["a quote", "> Document\n", "> Document", "> "],
  ["a nested bullet item", "- Top\n  - Document\n", "- Top\n  - Document", "  - "],
  ["a nested numbered item", "1. Top\n   1. Document\n", "1. Top\n   1. Document", "   2. "],
  // Two items opened on one line, in a loose list (Codex review, 30 November 2026).
  [
    "items opened on one line, loose",
    "- First\n\n- - Document\n",
    "- First\n\n- - Document",
    "  - ",
  ],
  ["a heading", "# Document\n", "# Document", ""],
  ["a paragraph", "Document words.\n", "Document words.", ""],
];

describe('the first key on a new empty block never moves its line (30 November 2026: "the line jumps up")', () => {
  test.each(KINDS)(
    "%s: the empty line after Enter sits where its first letter and its first Chinese are drawn",
    async (_name, text, upTo, marks) => {
      const w = await watchedPage(h);
      try {
        for (const first of ["letter", "chinese"] as const) {
          await openNote(h, w.page, `First key ${++notes}.md`, text);
          await placeCursor(w.page, upTo.length);
          await w.page.keyboard.press("Enter");
          await pause(w.page);
          await settled(w.page);
          const empty = await where(w.page);
          expect(empty.text, `Enter's new line (${first})`).toBe(marks);
          if (first === "letter") await w.page.keyboard.type("a");
          else await compose(w.page, "ni", "你");
          await pause(w.page);
          const typed = await where(w.page);
          await settled(w.page);
          const rested = await where(w.page);
          const say = (what: string) =>
            `${what} (${first}): empty ${JSON.stringify(empty)}, typed ${JSON.stringify(typed)}, settled ${JSON.stringify(rested)}`;
          expect(typed.caret, say("the caret as the key lands")).toBeCloseTo(empty.caret, 0);
          expect(rested.caret, say("the caret, settled")).toBeCloseTo(empty.caret, 0);
          expect(rested.lineTop ?? 0, say("the line's top")).toBeCloseTo(empty.lineTop ?? 0, 0);
          if (empty.next !== null && rested.next !== null)
            expect(rested.next, say("what follows")).toBeCloseTo(empty.next, 0);
          expect(await editorText(w.page)).toContain(`${marks}${first === "letter" ? "a" : "你"}`);
        }
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    },
    90_000,
  );
});
