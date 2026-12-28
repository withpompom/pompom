// The matrix's opening check (docs/hand-checks-plan.md, section 3a, "Opening, widths and zoom"): a
// note of many large pictures and albums opens with nothing moving from the first frame its words
// are drawn to settled (rule 17), and scrolling an album into view moves nothing either.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ENGINE } from "../../engine.ts";
import { movedFaults, startFrames, stopFrames } from "../shared/checks.ts";
import {
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";
import { sortFailures } from "./known.ts";

const ANCHORS = [
  "Anchor one, at the top.",
  "Anchor two, under a wide picture.",
  "Anchor three, under an album row.",
  "Anchor four, under a tall picture.",
  "Anchor five, under an album grid.",
  "Anchor six, under a square picture.",
  "Anchor seven, at the end.",
];

/** Pictures at their real size, albums of three and four, words between each. */
const MANY = [
  "Words before the pictures, on a line of their own.",
  "",
  ANCHORS[0],
  "",
  "![[Wide.png]]",
  "",
  ANCHORS[1],
  "",
  "![[Wide.png|220]] ![[Square.png|220]] ![[Tall.png|220]]",
  "",
  ANCHORS[2],
  "",
  "![[Tall.png]]",
  "",
  ANCHORS[3],
  "",
  "![[Wide.png|220]] ![[Square.png|220]]",
  "![[Tall.png|220]] ![[Small.png|220]]",
  "",
  ANCHORS[4],
  "",
  "![[Square.png]]",
  "",
  ANCHORS[5],
  "",
  "![[Wide.png]] ![[Tall.png]]",
  "",
  ANCHORS[6],
  "",
].join("\n");

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
}, 120_000);

/**
 * Each anchor drawn when the frames end holds its place from its first frame. One not drawn at the
 * end lies outside what the editor keeps drawn, far from the window, and is not counted (it may be
 * drawn for a frame as the note arrives); the first two always are.
 */
function faults(frames: (number | null)[][]): string[] {
  const out: string[] = [];
  ANCHORS.forEach((a, i) => {
    const f = frames[i] ?? [];
    if (f[f.length - 1] == null && i >= 2) return;
    out.push(...movedFaults(`"${a}"`, f, "held"));
  });
  return out;
}

describe("opening a note of many pictures (section 3a)", () => {
  test("nothing moves from the first frame to settled", async () => {
    const w = await watchedPage(h);
    // Another note open first, so the frames see this one arrive in the open editor.
    await openNote(h, w.page, "Opening first.md", "A short note to start from.\n");
    await startFrames(w.page, ANCHORS);
    await openNote(h, w.page, "Opening many.md", MANY);
    await settled(w.page);
    const frames = await stopFrames(w.page);
    const name = "opening · nothing moves from the first frame to settled";
    const found = [...faults(frames), ...w.problems].map((f) => `${name}: ${f}`);
    expect(sortFailures(found, "opening", true, ENGINE)).toEqual([]);
    await w.page.close();
  }, 120_000);

  test("scrolling an album into view moves nothing", async () => {
    const w = await watchedPage(h);
    await openNote(h, w.page, "Opening scroll.md", MANY);
    await startFrames(w.page, ANCHORS);
    // The last album, far down: scrolled to as a reader would, by the page, not the cursor.
    await w.page.evaluate(() => {
      const rows = document.querySelectorAll(".live-editor .cm-lp-picture-row");
      rows[rows.length - 1]?.scrollIntoView({ block: "center" });
    });
    await settled(w.page);
    const frames = await stopFrames(w.page);
    expect([...faults(frames), ...w.problems]).toEqual([]);
    await w.page.close();
  }, 120_000);

  // Selecting a picture with a key drew it again: its select state was part of the widget's
  // equality and nothing updated it in place, so a new picture was made, which starts hidden and
  // fades in once its file says it has loaded. In WebKit (Safari, Pompom's window on a Mac) that
  // took frames, so the picture and its ring flashed pale (the matrix's ring check, 2 December 2026).
  test("a picture selected by a key keeps its drawing: never drawn again, never faded", async () => {
    const w = await watchedPage(h);
    const text = "Words above the picture.\n\n![[Wide.png]]\nWords below the picture.\n";
    await openNote(h, w.page, "Opening select.md", text);
    await settled(w.page);
    await placeCursor(w.page, text.indexOf("Words below"));
    // The opening's own fade done first (WebKit ends it after settled): only the key's frames count.
    await w.page.waitForFunction(() => {
      const img = document.querySelector(".live-editor .cm-lp-picture img");
      return !!img && getComputedStyle(img).opacity === "1";
    });
    await w.page.evaluate(() => {
      const img = document.querySelector(".live-editor .cm-lp-picture img") as HTMLElement;
      img.dataset.kept = "yes";
      const seen: string[] = [];
      (window as unknown as { seen: string[]; seenOn: boolean }).seen = seen;
      (window as unknown as { seenOn: boolean }).seenOn = true;
      const frame = () => {
        if (!(window as unknown as { seenOn: boolean }).seenOn) return;
        const now = document.querySelector(".live-editor .cm-lp-picture img") as HTMLElement | null;
        seen.push(now ? getComputedStyle(now).opacity : "none");
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await w.page.keyboard.press("ArrowUp");
    await settled(w.page);
    await w.page.waitForTimeout(300);
    const after = await w.page.evaluate(() => {
      (window as unknown as { seenOn: boolean }).seenOn = false;
      const img = document.querySelector(
        ".live-editor .cm-lp-picture.is-selected img",
      ) as HTMLElement | null;
      return {
        selected: !!img,
        kept: img?.dataset.kept === "yes",
        seen: (window as unknown as { seen: string[] }).seen,
      };
    });
    expect(after.selected, "the key selects the picture").toBe(true);
    expect(after.kept, "the same picture, not a new one").toBe(true);
    expect(
      after.seen.filter((o) => o !== "1"),
      "every frame draws it whole",
    ).toEqual([]);
    // Let go again: the ring comes off the same picture, in place.
    await w.page.keyboard.press("ArrowDown");
    await settled(w.page);
    const released = await w.page.evaluate(() => {
      const img = document.querySelector(".live-editor .cm-lp-picture img") as HTMLElement | null;
      return {
        selected: !!document.querySelector(".live-editor .cm-lp-picture.is-selected"),
        kept: img?.dataset.kept === "yes",
      };
    });
    expect(released.selected, "the ring comes off").toBe(false);
    expect(released.kept, "still the same picture").toBe(true);
    expect(w.problems).toEqual([]);
    await w.page.close();
  }, 60_000);
});
