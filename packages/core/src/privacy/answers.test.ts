// The cites a saved answer is written with (docs/answer-privacy-plan.md, section 5).
import { describe, expect, test } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { answerOf, citesFor } from "./answers.ts";

describe("citesFor", () => {
  test("a note's name ending in a space keeps its .md, so it is read back as itself", () => {
    const { cites, exact } = citesFor(["Notes/Budget .md", "Notes/Plan.md", "Files/Report.pdf"]);
    expect(exact).toBe(true);
    expect(cites).toEqual(["[[Notes/Budget .md]]", "[[Notes/Plan]]", "[[Files/Report.pdf]]"]);
    const text = `---\nkind: answer\ncites_version: 2\ncites:\n${cites.map((c) => `  - "${c}"`).join("\n")}\n---\n`;
    expect(answerOf(parseNote("A.md", text))?.cites).toEqual([
      "Notes/Budget .md",
      "Notes/Plan",
      "Files/Report.pdf",
    ]);
  });

  test("a file whose name a trimmed link cannot hold is not exact", () => {
    expect(citesFor(["Files/Report.pdf "]).exact).toBe(false);
    expect(citesFor([" Notes/Lead.md"]).exact).toBe(false);
  });
});
