// When the margin's first look starts (docs/margin-grows-plan.md, section 1, card 4).

/** One drawing of the margin's marks, as the first look's decision sees it. */
export type LookDrawing = {
  /** How many marks the drawing has. */
  marks: number;
  /** Whether any of them is in the window. */
  inSight: boolean;
  /** The drawing that brings the layer back after typing (it is still fading in then). */
  fromTyping: boolean;
};

/**
 * Decided once per view, at its first drawing with any mark, and never later: it starts there if a
 * mark is in sight and the drawing is not the one coming back from typing; else this view's marks
 * were shown without it, and the next note has it. So marks already on screen never fade to nothing
 * and slide back at a later redraw (a scroll then the minute's tick, a save's facts, a resize), nor
 * just after a pause in writing (rule 15). Drawings with no mark decide nothing.
 */
export function lookDecision(
  decided: boolean,
  d: LookDrawing,
): { decided: boolean; start: boolean } {
  if (decided || d.marks === 0) return { decided, start: false };
  return { decided: true, start: d.inSight && !d.fromTyping };
}
