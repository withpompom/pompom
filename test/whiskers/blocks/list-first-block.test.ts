// A list item's marker sits beside its first block, whatever that block is (found by the user,
// 30 November 2026, through Desk: under a bullet, a nested item holding one tall phone screenshot
// drew its "◦" alone at the picture's middle, at the left edge, with the picture far to the right,
// so the marker looked like an empty item). The whole kind (the rule after a bug found by hand,
// docs/hand-checks-plan.md): for an item whose first block is a tall picture, a wide picture, a
// table, code, an embed or a callout, in bullet, nested, numbered and task lists and a quote, at
// 1,280 and 390 px, light and dark, the marker is drawn, its top is at the block's top (as beside a
// first line of words), and it ends just before the block starts, beside it. Rules 14 and 17.
import type { BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness } from "../shared/harness.ts";
import { sortFailures } from "./known.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

// Each case: its name, the note, and the item's first block (a selector inside the editor).
const PICTURE = ".cm-lp-picture";
// A fourth part, where given: the words of a sibling item at the block's level, whose start is the
// item's text edge, where the block must start too (Opus review, 1 December 2026: the marker's
// place alone held whatever the block's margin was).
const CASES: Array<[string, string, string, string?]> = [
  [
    "a nested item's tall picture (the user's)",
    "- Order the parts\n  - ![[Tall.png]]\n  - Sibling words\n\nAfter.\n",
    PICTURE,
    "Sibling words",
  ],
  ["a bullet item's tall picture", "- ![[Tall.png]]\n\nAfter.\n", PICTURE],
  [
    "a bullet item's wide picture",
    "- ![[Wide.png]]\n- Sibling words\n\nAfter.\n",
    PICTURE,
    "Sibling words",
  ],
  ["a numbered item's tall picture", "1. ![[Tall.png]]\n\nAfter.\n", PICTURE],
  ["a task's tall picture", "- [ ] ![[Tall.png]]\n\nAfter.\n", PICTURE],
  ["a quoted item's tall picture", "> - ![[Tall.png]]\n\nAfter.\n", PICTURE],
  ["a bullet item's embed", "- ![[Attention]]\n\nAfter.\n", ".cm-lp-embed, .cm-lp-drawn"],
  [
    "a bullet item's table",
    "- | Part | Price |\n  | --- | --- |\n  | Mini | 1 |\n- Sibling words\n\nAfter.\n",
    ".cm-lp-drawn-table",
    "Sibling words",
  ],
  [
    "a nested item's table",
    "- Order\n  - | Part | Price |\n    | --- | --- |\n    | Mini | 1 |\n  - Sibling words\n\nAfter.\n",
    ".cm-lp-drawn-table",
    "Sibling words",
  ],
  [
    "a bullet item's code",
    "- ```js\n  const a = 1;\n  ```\n- Sibling words\n\nAfter.\n",
    ".cm-lp-codeblock",
    "Sibling words",
  ],
  [
    "a bullet item's callout",
    "- > [!note] A callout\n  > With words.\n- Sibling words\n\nAfter.\n",
    ".cm-lp-drawn, .cm-lp-callout",
    "Sibling words",
  ],
];

// A hanging indent (`.cm-lp-lead`, an item's later line's white space) is no marker.
const MARKER = ".cm-lp-hangmark:not(.cm-lp-lead), .cm-lp-bullet, .cm-lp-task";

/** The item's marker (the last one before the block, as a nested item's is) and its first block, in page pixels. */
const measure = (page: Page, block: string, edge = "") =>
  page.evaluate(
    ({ block, marker, edge }) => {
      const root = document.querySelector(".live-editor .cm-content");
      const b = [...(root?.querySelectorAll<HTMLElement>(block) ?? [])].find(
        (e) => e.getBoundingClientRect().height > 0,
      );
      if (!b) return { block: null, marker: null, column: 0, sideways: false, edge: null };
      // Where the sibling item's words start: the item's text edge.
      let edgeLeft: number | null = null;
      if (edge && root) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          const at = (t.textContent ?? "").indexOf(edge);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(t, at);
          range.setEnd(t, at + 1);
          edgeLeft = range.getBoundingClientRect().left;
          break;
        }
      }
      const rect = b.getBoundingClientRect();
      // A code box in an item draws its ground from the item's indent, by its own layer: the box
      // is where that layer is.
      const ground = getComputedStyle(b, "::before");
      const from =
        b.matches(".cm-lp-codeblock") && ground.content !== "none" && ground.position === "absolute"
          ? Number.parseFloat(ground.left || "0")
          : 0;
      const bb = { top: rect.top, bottom: rect.bottom, left: rect.left + from, right: rect.right };
      const before = [...(root?.querySelectorAll<HTMLElement>(marker) ?? [])].filter((m) => {
        const r = m.getBoundingClientRect();
        // Beside the block, not the next item's marker under it.
        return r.width > 0 && r.top < bb.bottom - 1 && r.bottom >= bb.top - 40;
      });
      const m = before.at(-1);
      // A drawn glyph is the marker's ::before when the list-writing piece draws it.
      const glyph = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el, "::before");
        const drawn = s.content && s.content !== "none" && s.position === "absolute";
        // A marker drawn by its ::before shows only with its label in it (a bullet or a number,
        // from data-label), in a colour that is seen, with nothing above it fading it out.
        const needs = el.matches(".cm-lp-listmark, .cm-lp-drawn-mark");
        const label = el.dataset.label ?? "";
        let faded = false;
        for (let a: HTMLElement | null = el; a && a !== root; a = a.parentElement)
          if (Number.parseFloat(getComputedStyle(a).opacity) < 0.5) faded = true;
        const shown =
          !needs ||
          (!!drawn &&
            /[•◦▪\d]/.test(label) &&
            !/^(?:""|''|none|" ")$/.test(s.content) &&
            Number.parseFloat(s.opacity || "1") >= 0.5 &&
            s.color !== "rgba(0, 0, 0, 0)" &&
            s.visibility !== "hidden" &&
            !faded);
        return drawn
          ? { top: r.top + Number.parseFloat(s.top || "0"), right: r.right, shown }
          : { top: r.top, right: r.right, shown };
      };
      // Seen, not cut away by a box that clips what hangs out of it (a shut fence's line did).
      const clipped = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        for (let a = el.parentElement; a && a !== root; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === "visible" && s.overflowY === "visible") continue;
          const c = a.getBoundingClientRect();
          if (
            r.left < c.left - 1 ||
            r.right > c.right + 1 ||
            r.top < c.top - 1 ||
            r.bottom > c.bottom + 1
          )
            return true;
        }
        return false;
      };
      return {
        block: { top: bb.top, left: bb.left, right: bb.right },
        // The column's right edge, and whether the page scrolls sideways (it never should).
        column: Math.min(
          root?.getBoundingClientRect().right ?? 0,
          root?.closest(".live-editor")?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY,
          document.documentElement.clientWidth,
        ),
        sideways:
          (document.scrollingElement?.scrollWidth ?? 0) >
          (document.scrollingElement?.clientWidth ?? 0) + 1,
        marker: m ? { ...glyph(m), clipped: clipped(m) } : null,
        edge: edgeLeft,
      };
    },
    { block, marker: MARKER, edge },
  );

describe("a list item's marker sits beside its first block, whatever the block (30 November 2026)", () => {
  for (const scheme of ["light", "dark"] as const)
    for (const width of [1280, 390])
      test(`${scheme}, ${width} px: every kind of first block`, async () => {
        const context: BrowserContext = await h.browser.newContext({
          viewport: { width, height: 900 },
          colorScheme: scheme,
        });
        await context.addInitScript(() => {
          try {
            localStorage.setItem("pompom.left.open", "0");
          } catch {
            // No storage.
          }
        });
        const page = await context.newPage();
        const problems: string[] = [];
        page.on("pageerror", (e) => problems.push(`error: ${e.message}`));
        try {
          await page.goto(h.server.signInUrl());
          await page.waitForFunction(() => "pompomSettled" in window, null, { timeout: 60_000 });
          await settled(page, 30_000);
          const failures: string[] = [];
          let n = 0;
          for (const [name, text, block, edge] of CASES) {
            await openNote(h, page, `List first block ${scheme} ${width} ${++n}.md`, text);
            await page
              .locator(`.live-editor :is(${block})`)
              .first()
              .waitFor({ timeout: 5_000 })
              .catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            await settled(page);
            const got = await measure(page, block, edge);
            const say = `list first block · ${name}: ${JSON.stringify(got)}`;
            // Indented to the item's text edge, the block still ends inside the column, its own
            // edge and corners seen, and nothing scrolls sideways (Desk, 30 November 2026, at 390 px).
            if (got.block && got.block.right > got.column + 1)
              failures.push(
                `${say}: block ${Math.round(got.block.right - got.column)} px past the column's right edge`,
              );
            if (got.sideways) failures.push(`${say}: the page scrolls sideways`);
            // At the item's text edge: where its sibling's words start.
            if (edge && got.block && got.edge === null)
              failures.push(`${say}: sibling words not found`);
            if (edge && got.block && got.edge !== null && Math.abs(got.block.left - got.edge) > 1)
              failures.push(
                `${say}: block starts ${Math.round(got.block.left - got.edge)} px from the item's text edge`,
              );
            if (!got.block) failures.push(`${say}: no block drawn`);
            else if (!got.marker) failures.push(`${say}: no marker drawn beside the block`);
            else if (!got.marker.shown) failures.push(`${say}: marker holds no glyph`);
            else if (got.marker.clipped) failures.push(`${say}: marker cut away, not seen`);
            else {
              // Its top at the block's top, as beside a first line of words (a line's half-leading).
              if (Math.abs(got.marker.top - got.block.top) > 12)
                failures.push(
                  `${say}: marker top ${Math.round(got.marker.top - got.block.top)} px from the block's top`,
                );
              // Ending before the block starts, and beside it, not across the column.
              if (got.marker.right > got.block.left + 1)
                failures.push(`${say}: marker over the block`);
              if (got.block.left - got.marker.right > 40)
                failures.push(
                  `${say}: block ${Math.round(got.block.left - got.marker.right)} px from its marker`,
                );
            }
          }
          expect(sortFailures(failures, "list first block", true)).toEqual([]);
          expect(problems).toEqual([]);
        } finally {
          await context.close();
        }
      }, 180_000);
});

// Opus review, 1 December 2026, feared one Backspace there deletes the item's indent unseen; the
// markdown keymap already joins the line (checked: this passes without a key of Pompom's own), so
// this guards it.
describe("code in a list item keeps its item while written in (Opus review, 1 December 2026)", () => {
  test("Backspace where a code line's hidden indent ends joins the line above, and the item holds", async () => {
    const context: BrowserContext = await h.browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    try {
      await page.goto(h.server.signInUrl());
      await page.waitForFunction(() => "pompomSettled" in window, null, { timeout: 60_000 });
      await settled(page, 30_000);
      const TEXT = "- ```js\n  x\n  y\n  ```\n\nAfter.\n";
      await openNote(h, page, "Code in an item.md", TEXT);
      await page.locator(".live-editor .cm-lp-codeblock").first().waitFor();
      type View = {
        dispatch(t: unknown): void;
        focus(): void;
        state: { doc: { toString(): string }; selection: { main: { head: number } } };
      };
      // The caret where "y" starts, after its line's hidden indent, as a click before it puts it.
      await page.evaluate((at) => {
        const v = (document.querySelector(".live-editor") as unknown as { liveView: View })
          .liveView;
        v.focus();
        v.dispatch({ selection: { anchor: at } });
      }, TEXT.indexOf("y"));
      await settled(page);
      await page.keyboard.press("Backspace");
      const text = () =>
        page.evaluate(() =>
          (
            document.querySelector(".live-editor") as unknown as { liveView: View }
          ).liveView.state.doc.toString(),
        );
      // The line joins the one above, as at a code line's start at the top level; nothing of the
      // item's indent goes alone, so the fence still closes and "After." stays words.
      await expect.poll(text).toBe("- ```js\n  xy\n  ```\n\nAfter.\n");
      // One undo takes it back.
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await expect.poll(text).toBe(TEXT);
    } finally {
      await context.close();
    }
  }, 120_000);
});
