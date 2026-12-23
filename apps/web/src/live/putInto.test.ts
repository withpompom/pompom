import { describe, expect, test } from "vitest";
import { notePut, putTakenAlready, takePut } from "./putInto.ts";

describe("a put into the open note", () => {
  test("taken as its own step only for the version written, the note with the words at its end", () => {
    notePut("A.md", "The answer [1].\n\n- [1] [[B]]", "h2", 1000);
    // Another version, though it has the same words added: not taken.
    expect(
      takePut(
        "A.md",
        "# A\n\nWords.\n",
        "# A\n\nWords.\n\nThe answer [1].\n\n- [1] [[B]]\n",
        "hX",
        1001,
      ),
    ).toBe(false);
    expect(takePut("A.md", "# A\n\nWords.\n", "# A\n\nWords.\n\nOther\n", "h2", 1001)).toBe(false);
    expect(
      takePut(
        "A.md",
        "# A\n\nWords.  \n\n",
        "# A\n\nWords.\n\nThe answer [1].\n\n- [1] [[B]]\n",
        "h2",
        1002,
      ),
    ).toBe(true);
    // Once only.
    expect(
      takePut(
        "A.md",
        "# A\n\nWords.",
        "# A\n\nWords.\n\nThe answer [1].\n\n- [1] [[B]]\n",
        "h2",
        1003,
      ),
    ).toBe(false);
  });

  test("Windows line endings read the same; another note or a late version is not taken", () => {
    notePut("A.md", "Yes.", "h", 0);
    expect(takePut("B.md", "x", "x\n\nYes.\n", "h", 1)).toBe(false);
    expect(takePut("A.md", "x\r\n", "x\r\n\r\nYes.\r\n", "h", 2)).toBe(true);
    notePut("A.md", "Yes.", "h", 0);
    expect(takePut("A.md", "x", "x\n\nYes.\n", "h", 31_000)).toBe(false);
  });

  test("taken in before the accept answered: the words found at the end of that version only", () => {
    notePut("A.md", "Yes.", "h", 0);
    expect(putTakenAlready("A.md", "x\n\nYes.\n", "other", 1)).toBeUndefined();
    expect(putTakenAlready("A.md", "x\n\nYes.\nmore\n", "h", 1)).toBeUndefined();
    expect(putTakenAlready("A.md", "x\n\nYes.\n", "h", 2)).toBe("\n\nYes.\n");
    expect(putTakenAlready("A.md", "x\n\nYes.\n", "h", 3)).toBeUndefined();
  });
});
