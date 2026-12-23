// The block matrix (docs/hand-checks-plan.md, section 3a): every special block in every surrounding,
// the same checks after each step. Run alone: `pnpm whiskers blocks`; one case: WHISKERS_ONLY set to
// part of its name (as a failure prints it). Chromium on merges; POMPOM_ENGINE=webkit nightly.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ENGINE } from "../../engine.ts";
import {
  aboveHeld,
  cursorFaults,
  drawnFaults,
  LINE_ROOM,
  movedFaults,
  readAfter,
  ringFaults,
  startFrames,
  stopFrames,
  textFaults,
} from "../shared/checks.ts";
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
import {
  type Case,
  caseName,
  cases,
  FOUND_SHAPES,
  noteFor,
  RAW_MARKS,
  type Step,
} from "./kinds.ts";
import { sortFailures } from "./known.ts";

const WIDTH = 1280;
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const ONLY = process.env.WHISKERS_ONLY;

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** Where the step starts: the anchor line next to the block, or the block's own edge. */
function startAt(text: string, n: ReturnType<typeof noteFor>, step: Step): number | null {
  if (step.at === "edge") return step.from === "above" ? n.from : n.to;
  if (step.from === "above") {
    if (!n.above) return null;
    return text.indexOf(n.above) + n.above.length;
  }
  if (!n.below) return null;
  return text.indexOf(n.below, n.to);
}

/** Runs one case on the note open in the page; returns its faults. */
async function runCase(w: Watched, c: Case, text: string): Promise<string[]> {
  const page: Page = w.page;
  const n = { ...noteFor(c), text };
  const at = startAt(text, n, c.step);
  if (at === null) return [];
  // Nothing stands above properties: their top edge takes no step.
  if (c.kind.topOnly && c.step.at === "edge" && c.step.from === "above") return [];
  // From the note's end first, so a block an earlier case on this note opened is closed again and
  // each case starts as the note opened (the table's cases ran on its open source after Enter).
  await placeCursor(page, text.length);
  await placeCursor(page, at);
  const picked = await page.evaluate(
    ([f, t]) => {
      const r = (
        document.querySelector(".live-editor") as HTMLElement & {
          liveView: { state: { selection: { main: { from: number; to: number } } } };
        }
      ).liveView.state.selection.main;
      return r.from === f && r.to === t && f < t;
    },
    [n.from, n.to],
  );
  // Problems from opening the note and placing the cursor are this case's too.
  const before = w.problems.splice(0).map((p) => `before the step: ${p}`);
  const anchors = [n.above, n.below].filter((a): a is string => !!a);
  await startFrames(page, anchors);
  for (const key of c.step.keys) await page.keyboard.press(key);
  await settled(page);
  const frames = await stopFrames(page);
  const faults: string[] = [...before];
  const after = (await editorText(page)) ?? "";
  // The room the step's text makes below: its lines added or taken, one more for a line that now
  // wraps; none of it when the step changed the block's own source, whose drawing may change.
  const lines = (t: string) => t.split("\n").length;
  const own = after.split("\n");
  const blockKept = c.kind.markdown.split("\n").every((l) => own.includes(l));
  const most = blockKept
    ? (Math.abs(lines(after) - lines(text)) + 1) * LINE_ROOM
    : Number.POSITIVE_INFINITY;
  // Above the step's line nothing moves; below it, only by the room of text the step added or
  // took away, and not at all for a move onto a block that does not open as its source.
  anchors.forEach((a, i) => {
    const isAbove = a === n.above;
    // The line above is held while a blank line still stands between it and the change; an edit
    // that joins the block to it (Backspace taking the blank line) may restyle it.
    const held = isAbove
      ? aboveHeld(after, a, n.from, c.step.edits)
      : !c.step.edits && !c.kind.opensAsSource;
    faults.push(
      ...movedFaults(
        isAbove ? "the line above" : "the line below",
        frames[i] ?? [],
        held ? "held" : "between",
        c.kind.opensAsSource ? Number.POSITIVE_INFINITY : most,
      ),
    );
  });
  if (!c.step.edits && after !== text) faults.push("a move changed the text");
  // A drawn block selected at its edge (as a key coming to it selects it): Backspace or Delete
  // takes it whole, with the blank line after it, as the block menu's Delete does.
  const taken = text.slice(0, n.from) + text.slice(n.to).replace(/^\n\n/, "");
  const removed =
    picked && ["Backspace", "Delete"].includes(c.step.keys[0] ?? "") && after === taken;
  if (c.step.edits && !removed) faults.push(...textFaults(text, after, at));
  const head = await page.evaluate(
    () =>
      (
        document.querySelector(".live-editor") as HTMLElement & {
          liveView: { state: { selection: { main: { head: number } } } };
        }
      ).liveView.state.selection.main.head,
  );
  const open =
    c.kind.opensAsSource && head >= n.from && head <= n.to + 1
      ? ([n.from, n.to] as [number, number])
      : null;
  const a = await readAfter(page, open, RAW_MARKS);
  faults.push(...cursorFaults(a), ...drawnFaults(a));
  if (c.kind.picture) faults.push(...(await ringFaults(page, a, WIDTH)));
  if (c.step.edits && after !== text) {
    await page.keyboard.press(UNDO);
    await settled(page);
    if ((await editorText(page)) !== text) faults.push("one Cmd-Z did not give the text back");
  }
  faults.push(...w.problems);
  if (faults.length && process.env.WHISKERS_SHOTS)
    await page.screenshot({
      path: `${process.env.WHISKERS_SHOTS}/${caseName(c).replace(/[^\w]+/g, "-")}.png`,
    });
  return faults;
}

describe("the block matrix", () => {
  const all = cases().filter((c) => !ONLY || caseName(c).includes(ONLY));
  if (!all.length) test.skip("no case matches WHISKERS_ONLY", () => {});
  // Every kind in a case: the first tier, then the empty item met only under properties.
  for (const kind of new Set(cases().map((c) => c.kind))) {
    const mine = all.filter((c) => c.kind === kind);
    if (!mine.length) continue;
    test(`${kind.name}: every surrounding and every step`, async () => {
      const w = await watchedPage(h);
      const failures: string[] = [];
      let opened: string | undefined;
      let file = 0;
      for (const c of mine) {
        const { text } = noteFor(c);
        // A case whose note is the one open, and still as it opened, reuses it.
        if (opened !== text || (await editorText(w.page)) !== text) {
          file++;
          await openNote(h, w.page, `Matrix ${kind.name} ${file}.md`, text);
          opened = text;
        }
        try {
          const faults = await runCase(w, c, text);
          for (const f of faults) failures.push(`${caseName(c)}: ${f}`);
        } catch (e) {
          failures.push(`${caseName(c)}: ${(e as Error).message.split("\n")[0]}`);
          opened = undefined;
        }
      }
      await w.page.close();
      expect(
        sortFailures(failures, kind.name, !ONLY, ENGINE),
        `run one with WHISKERS_ONLY="<case>"`,
      ).toEqual([]);
    }, 600_000);
  }
});

describe("the shapes, walked line by line", () => {
  for (const shape of FOUND_SHAPES) {
    if (ONLY && !shape.name.includes(ONLY)) continue;
    test(shape.name, async () => {
      const w = await watchedPage(h);
      await openNote(h, w.page, `Shape ${FOUND_SHAPES.indexOf(shape) + 1}.md`, shape.text);
      await placeCursor(w.page, 0);
      const failures: string[] = [];
      const lines = shape.text.split("\n").length;
      for (const key of ["ArrowDown", "ArrowUp"])
        for (let i = 0; i < lines; i++) {
          w.problems.length = 0;
          const line = await w.page.evaluate(() => {
            const v = (
              document.querySelector(".live-editor") as HTMLElement & {
                liveView: {
                  state: {
                    doc: { lineAt(p: number): { number: number } };
                    selection: { main: { head: number } };
                  };
                };
              }
            ).liveView;
            return v.state.doc.lineAt(v.state.selection.main.head).number;
          });
          await startFrames(w.page, shape.anchors);
          await w.page.keyboard.press(key);
          await settled(w.page);
          const frames = await stopFrames(w.page);
          const step = `${shape.name} · ${key} from line ${line}`;
          shape.anchors.forEach((a, n) => {
            for (const f of movedFaults(`"${a}"`, frames[n] ?? [], "held"))
              failures.push(`${step}: ${f}`);
          });
          for (const f of [
            ...cursorFaults(await readAfter(w.page, null, RAW_MARKS)),
            ...w.problems,
          ])
            failures.push(`${step}: ${f}`);
        }
      if ((await editorText(w.page)) !== shape.text) failures.push("the arrows changed the text");
      await w.page.close();
      expect(sortFailures(failures, shape.name, !ONLY, ENGINE)).toEqual([]);
    }, 300_000);
  }
});
