import { describe, expect, test } from "vitest";
import { aboveHeld, movedFaults, textFaults } from "./checks.ts";

const ABOVE = "Words above.";
const BLOCK = "![[Wide.png]]";
const before = `${ABOVE}\n\n${BLOCK}\n\nWords below.\n`;
const at = before.indexOf(BLOCK);

describe("Whiskers' shared checks", () => {
  test("the line above is held after Enter, Delete or a letter at the block's top edge, and not after the Backspace that joins them", () => {
    const enter = `${before.slice(0, at)}\n${before.slice(at)}`;
    const del = before.slice(0, at) + before.slice(at + 1);
    const x = `${before.slice(0, at)}x${before.slice(at)}`;
    const back = before.slice(0, at - 1) + before.slice(at);
    expect(aboveHeld(enter, ABOVE, at, true)).toBe(true);
    expect(aboveHeld(del, ABOVE, at, true)).toBe(true);
    expect(aboveHeld(x, ABOVE, at, true)).toBe(true);
    expect(aboveHeld(back, ABOVE, at, true)).toBe(false);
    expect(aboveHeld(before, ABOVE, at, false)).toBe(true);
  });

  test("a jump that comes back fails; a line gone for a frame fails; a move past the step's room fails", () => {
    expect(movedFaults("l", [10, 10, 50, 10], "held")).toHaveLength(1);
    expect(movedFaults("l", [10, 10, 11, 10], "held")).toEqual([]);
    expect(movedFaults("l", [10, null, 10], "held").join()).toContain("not drawn on 1");
    expect(movedFaults("l", [10, 30, 43], "between", 40)).toEqual([]);
    expect(movedFaults("l", [10, 260, 210], "between", 40).join()).toContain("more than the 40 px");
    expect(movedFaults("l", [null, null], "held")).toEqual(["l: never drawn"]);
  });

  test("the text may change only on the step's lines, an ordered list's renumbering aside", () => {
    const list = "Words.\n\n1. one\n   1. nested\n2. two\n3. three\n";
    const at = list.indexOf("1. one");
    const renumbered = "Words.\n\n1. \n2. one\n   1. nested\n3. two\n4. three\n";
    expect(textFaults(list, renumbered, at)).toEqual([]);
    const far = list.replace("three", "THREE");
    expect(textFaults(list, far, at)).toHaveLength(1);
    expect(textFaults(before, `${before.slice(0, at)}\n${before.slice(at)}`, at)).toEqual([]);
  });
});
