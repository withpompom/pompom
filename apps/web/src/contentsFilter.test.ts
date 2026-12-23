import { describe, expect, test } from "vitest";
import { excerpt, foldText, matchSections } from "./contentsFilter.ts";

const TEXT = [
  "# World models", // 0
  "",
  "A world model is a learned simulator.",
  "",
  "## Sim-to-real", // 38
  "",
  "The sim is never exact.",
  "Train in sim, test on hardware.",
  "More about the SIM gap.",
  "A fourth line about sim.",
  "A fifth line about sim.",
  "",
  "# 世界模型",
  "",
  "世界模型是学到的模拟器。",
  "",
].join("\n");
const heads = (() => {
  let pos = 0;
  const out: { label: string; level: number; from: number }[] = [];
  for (const line of TEXT.split("\n")) {
    const m = /^(#+) (.*)$/.exec(line);
    if (m) out.push({ label: m[2] as string, level: (m[1] as string).length, from: pos });
    pos += line.length + 1;
  }
  return out;
})();

describe("the Contents filter", () => {
  test("folds case and full-width characters", () => {
    expect(foldText("ＷＯＲＬＤ")).toBe("world");
    expect(foldText("Ｓｉｍ")).toBe(foldText("sim"));
  });

  test("an empty query matches nothing", () => {
    const m = matchSections(heads, TEXT, "  ");
    expect(m.total).toBe(0);
    expect(m.rows.size).toBe(0);
  });

  test("matches headings by name and keeps the headings above a match", () => {
    const m = matchSections(heads, TEXT, "SIM-TO");
    expect([...m.named]).toEqual([1]);
    // The heading it sits under is kept, so the match shows where it is.
    expect([...m.rows].sort()).toEqual([0, 1]);
  });

  test("lists at most three matches inside a section and counts the rest", () => {
    const m = matchSections(heads, TEXT, "sim");
    const hits = m.hits.get(1) ?? [];
    expect(hits.map((h) => h.line)).toEqual([7, 8, 9]);
    expect(m.more.get(1)).toBe(2);
    // The parent section also holds its own line, "simulator".
    expect(m.hits.get(0)?.map((h) => h.line)).toEqual([3]);
    // A heading's own words are matched once, never also as a line.
    expect(m.named.has(1)).toBe(true);
    expect(m.hits.get(1)?.some((h) => h.line === 5)).toBe(false);
  });

  test("finds Chinese without spaces as plain text", () => {
    const m = matchSections(heads, TEXT, "模型");
    expect([...m.named]).toEqual([2]);
    expect(m.hits.get(2)?.[0]?.line).toBe(15);
    expect(m.hits.get(2)?.[0]?.match).toBe("模型");
  });

  test("a full-width query finds half-width text and the other way round", () => {
    expect(matchSections(heads, TEXT, "ＳＩＭ").total).toBeGreaterThan(0);
    expect(
      matchSections(heads, "# 世界ＡＢＣ\n\nx\n".replace("世界ＡＢＣ", "ABC"), "ａｂｃ").named.size,
    ).toBe(0);
  });

  test("an excerpt starts after a list's marks and marks the match", () => {
    const e = excerpt("- [ ] buy milk and eggs", 6, 3);
    expect(e).toEqual({ before: "", match: "buy", after: " milk and eggs" });
    const long = excerpt(`${"x".repeat(60)} needle ${"y".repeat(60)}`, 61, 6);
    expect(long.before.startsWith("…")).toBe(true);
    expect(long.after.endsWith("…")).toBe(true);
    expect(long.match).toBe("needle");
  });
});
