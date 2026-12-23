import { describe, expect, test } from "vitest";
import { filesWords, groupsWords, kindOfType, kindWord, sizeWords } from "./noteFilesWords.ts";

const f = (...kinds: ("picture" | "pdf" | "audio" | "video" | "other")[]) =>
  kinds.map((kind) => ({ kind }));

describe("the note's files piece's words", () => {
  test("each kind alone, singular and plural", () => {
    expect(filesWords(f("picture"), false)).toBe("1 picture");
    expect(filesWords(f("picture", "picture"), false)).toBe("2 pictures");
    expect(filesWords(f("pdf"), false)).toBe("1 PDF");
    expect(filesWords(f("pdf", "pdf"), false)).toBe("2 PDFs");
    expect(filesWords(f("audio"), false)).toBe("1 recording");
    expect(filesWords(f("video", "video"), false)).toBe("2 videos");
    expect(filesWords(f("other"), false)).toBe("1 file");
  });
  test("two kinds in a fixed order, whatever the note's order", () => {
    expect(filesWords(f("pdf", "picture", "picture"), false)).toBe("2 pictures, 1 PDF");
    expect(filesWords(f("other", "other", "other", "pdf"), false)).toBe("1 PDF, 3 files");
  });
  test("the short form with three kinds, and at phone width", () => {
    expect(filesWords(f("picture", "pdf", "audio"), false)).toBe("3 files");
    expect(filesWords(f("picture", "picture"), true)).toBe("2 files");
    expect(filesWords(f("picture"), true)).toBe("1 file");
  });
  test("none says nothing", () => {
    expect(filesWords([], false)).toBe("");
  });
  test("a tile's kind and size in plain words", () => {
    expect(kindWord("pdf")).toBe("PDF");
    expect(sizeWords(500)).toBe("500 bytes");
    expect(sizeWords(2048)).toBe("2 KB");
    expect(sizeWords(2.4 * 1024 * 1024)).toBe("2.4 MB");
  });
  test("a folder's summary in the same words, from its counts by type (section 13.1)", () => {
    const g = (...xs: [string, number][]) => xs.map(([type, count]) => ({ type, count }));
    expect(groupsWords(g(["picture", 128], ["pdf", 3]), false)).toBe("128 pictures, 3 PDFs");
    expect(groupsWords(g(["picture", 128], ["pdf", 3]), true)).toBe("131 files");
    expect(groupsWords(g(["picture", 2], ["pdf", 1], ["other", 1]), false)).toBe("4 files");
    // A type the tiles do not draw counts among the files.
    expect(groupsWords(g(["note", 1], ["other", 2]), false)).toBe("3 files");
    expect(kindOfType("note")).toBe("other");
    expect(groupsWords([], false)).toBe("");
    // Thousands as the user reads them, in the short form too.
    expect(groupsWords(g(["picture", 10_000]), false)).toBe("10,000 pictures");
    expect(groupsWords(g(["picture", 1_200], ["pdf", 3]), true)).toBe("1,203 files");
  });
});
