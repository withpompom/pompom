// The fixed questions for gate 1b, check 3, read offline: every expected passage must be a sentence
// that is really in its note, or the gate would be measured against passages that do not exist.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Question = {
  id: string;
  lang: "en" | "zh";
  question: string;
  expected: Array<{ path: string; quote: string }>;
  /** Background only: citing one is allowed but does not pass. */
  context?: Array<{ path: string; quote: string }>;
};
const file = JSON.parse(readFileSync(join(__dirname, "ask-questions.json"), "utf8")) as {
  vault: string;
  questions: Question[];
};
const vault = join(__dirname, "../..", file.vault);

describe("Ask gate questions", () => {
  it("has 10 questions in each language, with unique ids", () => {
    expect(file.questions.filter((q) => q.lang === "en")).toHaveLength(10);
    expect(file.questions.filter((q) => q.lang === "zh")).toHaveLength(10);
    expect(new Set(file.questions.map((q) => q.id)).size).toBe(20);
  });

  for (const q of file.questions) {
    it(`${q.id}: every expected passage is verbatim in its note`, () => {
      expect(q.expected.length).toBeGreaterThan(0);
      for (const { path, quote } of [...q.expected, ...(q.context ?? [])]) {
        // Private notes are never expected answers: Ask must not send them to a cloud model.
        expect(path.startsWith("Private/")).toBe(false);
        const text = readFileSync(join(vault, path), "utf8");
        expect(text.includes(quote), `${path} does not contain: ${quote}`).toBe(true);
      }
    });
  }
});
