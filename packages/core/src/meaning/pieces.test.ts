// Pieces for search by meaning (docs/search-by-meaning-plan.md, section 8): within a heading, the
// heading included, at most 80 tokens whatever the text, at most 400 a note, each with its hash and
// where it came from.
import { describe, expect, it } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { passagesOf } from "../related/passages.ts";
import { lineNow, MAX_PIECES, PIECE_TOKENS, piecesOf, piecesOfPassage } from "./pieces.ts";

/** A stand-in for the model's tokenizer: a word or a Chinese character is one token. */
const count = (t: string) => (t.match(/\p{Script=Han}|[^\s\p{Script=Han}]+/gu) ?? []).length;
const sentence = (i: number) => `Sentence ${i} has exactly seven words here.`;

describe("a note cut into pieces", () => {
  it("keeps sentences together under their heading, the heading in each piece", () => {
    const text = [
      "# Gripper",
      "",
      Array.from({ length: 20 }, (_, i) => sentence(i)).join(" "),
      "",
      "## Tests",
      "",
      "Held a cup for an hour.",
    ].join("\n");
    const ps = piecesOf(parseNote("Gripper.md", text), count);
    expect(ps.length).toBeGreaterThan(2);
    for (const p of ps) expect(count(p.text)).toBeLessThanOrEqual(PIECE_TOKENS);
    expect(ps.slice(0, -1).every((p) => p.text.startsWith("Gripper\n"))).toBe(true);
    expect(ps.at(-1)).toMatchObject({ text: "Tests\nHeld a cup for an hour.", line: 7 });
    // Each piece ends at a sentence's end, and together they are the paragraph.
    const first = ps.slice(0, -1);
    expect(first.every((p) => p.words.endsWith("here."))).toBe(true);
    expect(first.map((p) => p.words).join(" ")).toBe(
      Array.from({ length: 20 }, (_, i) => sentence(i)).join(" "),
    );
  });

  it("cuts a sentence longer than a piece by tokens, English or Chinese, and never a character in two", () => {
    const long = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    const zh = "夹爪的力矩不够时会打滑😀".repeat(30);
    const ps = piecesOf(parseNote("Long.md", `# 标题\n\n${long}\n\n${zh}`), count);
    for (const p of ps) {
      expect(count(p.text)).toBeLessThanOrEqual(PIECE_TOKENS);
      expect(p.text.startsWith("标题\n")).toBe(true);
      expect(p.text).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u,
      );
    }
    expect(ps.length).toBeGreaterThan(5);
  });

  it("gives a long heading at most half a piece", () => {
    const heading = Array.from({ length: 70 }, (_, i) => `h${i}`).join(" ");
    const ps = piecesOf(parseNote("H.md", `# ${heading}\n\n${sentence(1)}`), count);
    expect(ps).toHaveLength(1);
    expect(count(ps[0]?.text ?? "")).toBeLessThanOrEqual(PIECE_TOKENS);
    expect(ps[0]?.words).toBe(sentence(1));
  });

  it("an unchanged piece keeps its hash wherever it moves; its place is kept apart", () => {
    const a = piecesOf(parseNote("A.md", "# Tests\n\nHeld a cup for an hour."), count);
    const b = piecesOf(parseNote("B.md", "Intro.\n\n# Tests\n\nHeld a cup for an hour."), count);
    expect(b.at(-1)?.hash).toBe(a[0]?.hash);
    expect([a[0]?.line, b.at(-1)?.line]).toEqual([3, 5]);
  });

  it("at most 400 a note", () => {
    // Long clippings without full stops: each cut by tokens into many pieces.
    const text = Array.from(
      { length: 60 },
      (_, i) => `Part ${i} ${Array.from({ length: 600 }, (_, j) => `w${j}`).join(" ")}`,
    ).join("\n\n");
    expect(piecesOf(parseNote("Big.md", text), count)).toHaveLength(MAX_PIECES);
  });

  it("are each passage's pieces in turn, so a passage's pieces can be told apart (step 9b)", () => {
    const text = [
      "# One",
      "",
      Array.from({ length: 30 }, (_, i) => sentence(i)).join(" "),
      "",
      "## Two",
      "",
      "Held a cup for an hour. 然后放下。",
    ].join("\n");
    const note = parseNote("Two.md", text);
    const passages = passagesOf(note, count);
    expect(passages.length).toBeGreaterThan(1);
    const each = passages.map((p, i) => piecesOfPassage(p, count, i));
    expect(each.flat()).toEqual(piecesOf(note, count));
    for (const [i, ps] of each.entries())
      for (const piece of ps) expect(piece.line).toBe((passages[i] as { line: number }).line);
  });
});

describe("a piece's words in a note changed since (Codex recheck)", () => {
  const before =
    "# Tea\n\nOolong leaves steep.\nIn the teapot for long.\n\n## Cups\n\nThin porcelain.\n";
  const pieces = piecesOf(parseNote("Tea.md", before), count);
  const oolong = pieces.find((p) => p.words.includes("Oolong"));
  const cups = pieces.find((p) => p.words.includes("porcelain"));

  it("an edit elsewhere keeps them, at the line they now start on", () => {
    const after = `Added at the top.\n\n${before}More at the end.\n`;
    const note = parseNote("Tea.md", after);
    expect(lineNow(note, oolong?.words ?? "")).toBe(5);
    expect(lineNow(note, cups?.words ?? "")).toBe(10);
  });

  it("words edited away are not found; nor is empty text", () => {
    const after = before.replace("Oolong leaves steep.", "Green leaves steep.");
    const note = parseNote("Tea.md", after);
    expect(lineNow(note, oolong?.words ?? "")).toBeUndefined();
    expect(lineNow(note, cups?.words ?? "")).toBe(8);
    expect(lineNow(note, "  ")).toBeUndefined();
  });
});
