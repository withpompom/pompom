// The hour of typing's jump rule (typing-jump.ts), without a browser: a fold above the window that
// the editor makes up for is not a jump; one not made up for, or made up for twice, still is
// (the 6 December 2026 nightly).
import { describe, expect, test } from "vitest";
import { jumpOf, type Where } from "./typing-jump.ts";

const LH = 30;
/** The caret at its paragraph's first line, the editor's content top at 100 px on screen. */
const before: Where = {
  line: 5,
  base: 100,
  caret: 600,
  para: 600,
  caretOnScreen: 700,
  paraOnScreen: 700,
  lineHeight: LH,
};
/** After a key: the editor's top, and the caret and paragraph in the note; on screen follows. */
const moved = (base: number, para: number, caret = para): Where => ({
  ...before,
  base,
  para,
  caret,
  paraOnScreen: para + base,
  caretOnScreen: caret + base,
});

describe("the hour of typing's jump rule (typing-jump.ts)", () => {
  test("an empty line folded above the window, made up for in the same frame, is a fold, not a jump", () => {
    // The paragraph 18 px higher in the note, the page 18 px lower, the line still on screen. The
    // old rule failed this: it judged the paragraph in the note (-18 > 1 px) and returned "the
    // paragraph moved -18.0 px in the note" before it looked at the page, the 6 December 126.
    const judged = jumpOf(before, moved(118, 582), "letter");
    expect(judged.jump).toBeUndefined();
    expect(judged.fold).toContain("the page +18.0 px");
  });

  test("a fold not made up for moves the line on screen: a jump", () => {
    const judged = jumpOf(before, moved(100, 582), "letter");
    expect(judged.jump).toContain("the paragraph moved -18.0 px on screen");
    expect(judged.jump).toContain("the page +0.0 px");
  });

  test("a fold made up for twice (the 5 December over-correction): a jump", () => {
    const judged = jumpOf(before, moved(136, 582), "letter");
    expect(judged.jump).toContain("the paragraph moved +18.0 px on screen");
    expect(judged.jump).toContain("the page +36.0 px");
  });

  test("an ordinary letter that wraps, the page following by a line: no jump, no fold", () => {
    // The caret a line down in its paragraph; the page scrolls up a line to keep it in view.
    expect(jumpOf(before, moved(70, 600, 630), "letter")).toEqual({});
  });

  test("a letter that moves the caret three lines: a jump", () => {
    const judged = jumpOf(before, moved(100, 600, 690), "letter");
    expect(judged.jump).toContain("the caret moved +90.0 px");
  });
});
