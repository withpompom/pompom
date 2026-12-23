import { describe, expect, test } from "vitest";
import { findResting, isLong } from "./resume.ts";

const heads = [
  { text: "Intro", line: 1 },
  { text: "Second argument", line: 120 },
  { text: "Notes", line: 300 },
  { text: "Notes", line: 480 },
];

describe("Continue where you left off", () => {
  test("only a note taller than two and a half windows is long", () => {
    expect(isLong(2400, 1000)).toBe(false);
    expect(isLong(2600, 1000)).toBe(true);
  });

  test("finds the heading by its words", () => {
    expect(findResting({ text: "Second argument", line: 150 }, heads, 600)).toEqual({
      line: 120,
      label: "Second argument",
    });
  });

  test("of two headings with the same words, the one nearest to where it was", () => {
    expect(findResting({ text: "Notes", line: 470 }, heads, 600)?.line).toBe(480);
    expect(findResting({ text: "Notes", line: 310 }, heads, 600)?.line).toBe(300);
  });

  test("a heading that is gone leaves the line, if the note still reaches it", () => {
    expect(findResting({ text: "Old name", line: 200 }, heads, 600)).toEqual({
      line: 200,
      label: "",
    });
    expect(findResting({ text: "Old name", line: 900 }, heads, 600)).toBeNull();
  });
});
