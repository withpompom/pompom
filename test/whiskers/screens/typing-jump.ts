// The hour of typing's jump rule (typing-hour.test.ts), kept apart so it can be tested without a
// browser (typing-jump.test.ts). Judged on screen: a fold of an empty line above the window that
// the editor makes up for in the same frame takes room out of the note, so the paragraph moves in
// the note, but it stays still where the writer looks. That is information, never a jump (the 6
// December 2026 nightly's 126 "moved -18.0 px in the note").

/**
 * Where things are after a key. `base` is the editor's content top on the page; `caret` and `para`
 * (the start of the caret's paragraph) are in the editor's own coordinates, their top minus `base`;
 * `caretOnScreen` and `paraOnScreen` are the same tops as the screen shows them.
 */
export interface Where {
  line: number;
  base: number;
  caret: number;
  para: number;
  caretOnScreen: number;
  paraOnScreen: number;
  lineHeight: number;
}

/** A typed letter or composing key, a Backspace, an input method's characters taking the place of
 * its pinyin (narrower, so the caret may go back up a line, or down), or Enter. */
export type Key = "letter" | "back" | "commit" | "enter";

/** What one key did: a jump fails the session; a fold above, made up for, is printed only. */
export interface Judged {
  jump?: string;
  fold?: string;
}

const px = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}`;

/**
 * What moved that should not have, from one key to the next. On the same line the paragraph stays
 * still on screen, except that the page scrolls up by up to two lines to follow the caret when the
 * words wrap; if it moved in the note only (an empty line folded above, the page making up for it),
 * that is said as a fold. The caret, measured from its paragraph's start, goes down a line when the
 * words wrap, back up one on a Backspace, else stays on its line. At an Enter the editor stays still
 * on the page, except that it scrolls up by up to three lines to follow the new paragraph.
 */
export function jumpOf(a: Where, b: Where, key: Key): Judged {
  const lh = b.lineHeight;
  // A caret or paragraph with no place on screen is a jump too, never a pass by NaN's compare.
  if (
    [
      a.caret,
      a.para,
      a.caretOnScreen,
      a.paraOnScreen,
      b.caret,
      b.para,
      b.caretOnScreen,
      b.paraOnScreen,
    ].some(Number.isNaN)
  )
    return { jump: "the caret or its paragraph has no place on screen" };
  const sameLine = key !== "enter" && b.line === a.line;
  const dBase = b.base - a.base;
  const dPara = b.para - a.para;
  const dScreen = b.paraOnScreen - a.paraOnScreen;
  // Every flagged key says how the page, the note and the screen moved.
  const moves = `(the page ${px(dBase)} px, the paragraph ${px(dPara)} px in the note, ${px(dScreen)} px on screen)`;
  // On the same line the caret is measured from its paragraph's start, so a fold above moves it no
  // more than it moves the paragraph; across lines, in the note, as before.
  const dCaret = sameLine ? b.caret - b.para - (a.caret - a.para) : b.caret - a.caret;
  const wrapped = key !== "enter" && Math.abs(dCaret) > 0.5 * lh;
  // The caret's top is its glyph's: a Latin letter's and a Chinese character's differ by a few
  // pixels on the same line (5 px in the first session), so within half a line it has not moved.
  const caretOff =
    (key === "letter" && (dCaret < -0.5 * lh || dCaret > 1.6 * lh)) ||
    (key === "back" && (dCaret < -1.6 * lh || dCaret > 0.5 * lh)) ||
    (key === "commit" && Math.abs(dCaret) > 1.6 * lh);
  if (caretOff) return { jump: `the caret moved ${px(dCaret)} px in its paragraph ${moves}` };
  if (sameLine) {
    // The paragraph on screen: still, or up by the page following a wrapped line. A fold not made
    // up for moves it by the fold's height; one made up for twice moves it the other way.
    const follow = wrapped ? 2 * lh : 1;
    if (dScreen > 1 || dScreen < -follow)
      return { jump: `the paragraph moved ${px(dScreen)} px on screen ${moves}` };
    if (Math.abs(dPara) > 1) return { fold: `a fold above, made up for ${moves}` };
    return {};
  }
  // A new line (Enter): its paragraph is another, so the page itself is judged.
  const follow = key === "enter" ? 3 * lh : wrapped ? 2 * lh : 1;
  if (dBase > 1 || dBase < -follow) return { jump: `the page moved ${px(dBase)} px ${moves}` };
  return {};
}
