import { describe, expect, test } from "vitest";
import { type LookDrawing, lookDecision } from "./firstLook.ts";

/** The drawings a view makes, in order: which of them start the first look. */
function starts(drawings: LookDrawing[]): number[] {
  let decided = false;
  const out: number[] = [];
  drawings.forEach((d, i) => {
    const r = lookDecision(decided, d);
    decided = r.decided;
    if (r.start) out.push(i);
  });
  return out;
}

const plain = (marks = 1, inSight = true): LookDrawing => ({ marks, inSight, fromTyping: false });

describe("the first look is decided once per view, at its first drawing with any mark", () => {
  test("marks in sight at the first drawing: it starts there, and no later drawing starts it", () => {
    expect(starts([plain(), plain(), plain(3)])).toEqual([0]);
  });
  test("drawings with no mark yet decide nothing", () => {
    expect(starts([plain(0), plain(0, false), plain()])).toEqual([2]);
  });
  test("marks out of sight at first: never later, when a scroll and the minute's tick bring them in", () => {
    expect(starts([plain(1, false), plain(), plain()])).toEqual([]);
  });
  test("first drawn coming back from typing: not by the plain redraw the facts schedule 120 ms later", () => {
    expect(starts([{ marks: 2, inSight: true, fromTyping: true }, plain(2), plain(2)])).toEqual([]);
  });
});
