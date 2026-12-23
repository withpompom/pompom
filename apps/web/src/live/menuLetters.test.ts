import { describe, expect, it } from "vitest";
import { collisions, letterOf, MENU_LETTERS, rowFor, typedLetter } from "./menuLetters.ts";

describe("the block menu's letters (docs/keyboard-plan.md, section 3)", () => {
  it("has no letter on two rows of one menu, and the table says what the plan says", () => {
    expect(collisions()).toEqual([]);
    expect(MENU_LETTERS.block).toEqual({
      copy: "C",
      turn: "T",
      duplicate: "D",
      link: "L",
      fold: "F",
      below: "N",
      ask: "A",
      "to-note": "M",
      delete: "X",
      story: "H",
      note: "O",
      // A task's day offered from its words, and a reminder before it
      // (docs/task-reminder-offer-plan.md).
      remind: "R",
      earlier: "E",
      // Skip a repeating task to its next date (docs/recurring-tasks-plan.md, section 7).
      skip: "S",
      // Change a repeating task's repeat (docs/reminders-review-plan.md, Part C).
      "change-repeat": "G",
      // Tab and Shift-Tab as rows (22 October 2026).
      indent: "I",
      outdent: "U",
      // Show the source of a list (docs/list-writing-plan.md, section 3.9; step 7).
      source: "V",
      // Add emoji (docs/emoji-plan.md, section 4; step 6).
      emoji: "Y",
    });
    expect(MENU_LETTERS.earlier).toEqual({
      day: "D",
      hour: "H",
      week: "W",
      words: "T",
      every: "E",
    });
    // Every one, on a repeating task (docs/reminders-review-plan.md, A4).
    expect(MENU_LETTERS.every).toEqual({ day: "D", hour: "H", week: "W", none: "N" });
    // Turn into: P Text, 1 2 3 Heading 1 to 3, B Bullet, N Numbered, X Task, Q Quote, A Callout, `.
    expect(Object.values(MENU_LETTERS.turn)).toEqual([
      "P",
      "1",
      "2",
      "3",
      "B",
      "N",
      "X",
      "Q",
      "A",
      "`",
    ]);
    // The note menu: F Find, P Print, W Done writing, R Dim the rest, S Check spelling (docs/spelling-plan.md),
    // D Pin to Desk or Unpin (docs/at-hand-tab-plan.md, section 2), C Copy for another AI
    // (docs/chatbot-bridge-plan.md, 4.1), I Icon… (docs/emoji-plan.md, section 6), E Edit
    // properties (20 November 2026).
    expect(Object.values(MENU_LETTERS.note)).toEqual([
      "F",
      "P",
      "W",
      "R",
      "S",
      "D",
      "C",
      "I",
      "E",
      "M",
      "K",
      "L",
      "T",
      "N",
      "G",
    ]);
    // Moving a block keeps its chords and has no letter.
    expect(letterOf("block", "move-up")).toBeUndefined();
  });

  it("finds a collision, whatever the case", () => {
    expect(collisions({ menu: { a: "C", b: "c", d: "D" } })).toEqual(["menu: C (a, b)"]);
    expect(collisions({ one: { a: "C" }, two: { b: "C" } })).toEqual([]);
  });

  it("matches a letter by the character when it is Latin, else by the key's place", () => {
    // Plain, and with the hand on another Latin layout: AZERTY's A is on the Q key, Dvorak's X on B.
    expect(typedLetter({ key: "c", code: "KeyC" })).toBe("C");
    expect(typedLetter({ key: "a", code: "KeyQ" })).toBe("A");
    expect(typedLetter({ key: "x", code: "KeyB" })).toBe("X");
    expect(typedLetter({ key: "X", code: "KeyX" })).toBe("X");
    // A Cyrillic or Greek layout types something else: the key's place.
    expect(typedLetter({ key: "в", code: "KeyD" })).toBe("D");
    expect(typedLetter({ key: "χ", code: "KeyX" })).toBe("X");
    // Digits and the backtick: AZERTY's unshifted digit row types symbols, so the place decides.
    expect(typedLetter({ key: "2", code: "Digit2" })).toBe("2");
    expect(typedLetter({ key: "é", code: "Digit2" })).toBe("2");
    expect(typedLetter({ key: "`", code: "Backquote" })).toBe("`");
    expect(typedLetter({ key: "@", code: "Backquote" })).toBe("`");
    // Not a character: never a letter, and an input method's key above all.
    expect(typedLetter({ key: "Process", code: "KeyX" })).toBeNull();
    expect(typedLetter({ key: "Dead", code: "KeyE" })).toBeNull();
    expect(typedLetter({ key: "Shift", code: "ShiftLeft" })).toBeNull();
    expect(typedLetter({ key: "Unidentified", code: "KeyX" })).toBeNull();
    // A punctuation mark on a letter's place is not that letter: Dvorak's ' on Q, , on W and
    // AZERTY's , on M.
    expect(typedLetter({ key: "'", code: "KeyQ" })).toBeNull();
    expect(typedLetter({ key: ",", code: "KeyW" })).toBeNull();
    expect(typedLetter({ key: ",", code: "KeyM" })).toBeNull();
    expect(rowFor("block", { key: ",", code: "KeyM" })).toBeUndefined();
    // A character on no letter's place.
    expect(typedLetter({ key: "!", code: "Comma" })).toBeNull();
  });

  it("chooses the row of a menu that has the letter, and none if no row has it", () => {
    expect(rowFor("block", { key: "x", code: "KeyX" })).toBe("delete");
    expect(rowFor("block", { key: "ч", code: "KeyX" })).toBe("delete");
    expect(rowFor("turn", { key: "x", code: "KeyX" })).toBe("task");
    expect(rowFor("turn", { key: "&", code: "Digit1" })).toBe("h1");
    expect(rowFor("turn", { key: "`", code: "Backquote" })).toBe("code");
    expect(rowFor("note", { key: "w", code: "KeyW" })).toBe("done-writing");
    // A letter with no row.
    expect(rowFor("block", { key: "z", code: "KeyZ" })).toBeUndefined();
    expect(rowFor("note", { key: "x", code: "KeyX" })).toBeUndefined();
    expect(rowFor("block", { key: "Process", code: "KeyX" })).toBeUndefined();
  });
});
