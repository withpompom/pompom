import { describe, expect, it } from "vitest";
import { pinyinTyped, pinyinWinner, SYLLABLES, wholeSyllables } from "./pinyin.ts";

describe("letters typed as Pinyin (15.3)", () => {
  it("knows the syllables, ü as v or u", () => {
    expect(SYLLABLES.size).toBeGreaterThan(400);
    for (const s of ["zhuang", "lv", "lve", "nue", "er", "xiong"])
      expect(SYLLABLES.has(s)).toBe(true);
    for (const s of ["zhuangg", "bv", "don"]) expect(SYLLABLES.has(s)).toBe(false);
  });

  it("splits letters into whole syllables, the last begun only when allowed", () => {
    expect(wholeSyllables("yewenjie")).toBe(true);
    expect(wholeSyllables("xian")).toBe(true);
    expect(wholeSyllables("yewenj")).toBe(false);
    expect(wholeSyllables("yewenj", true)).toBe(true);
    expect(wholeSyllables("t", true)).toBe(true);
    expect(wholeSyllables("t")).toBe(false);
    expect(wholeSyllables("")).toBe(false);
  });

  it("reads the run of letters at the end, alone", () => {
    expect(pinyinTyped("I met ywj")).toEqual({ typed: "ywj", letters: "ywj", full: false });
    expect(pinyinTyped("ywj")).toEqual({ typed: "ywj", letters: "ywj", full: false });
    expect(pinyinTyped("我们yewenj")).toEqual({ typed: "yewenj", letters: "yewenj", full: false });
    expect(pinyinTyped("(santi")?.letters).toBe("santi");
    expect(pinyinTyped("，lcx")?.letters).toBe("lcx");
  });

  it("is not read after what joins a word, or outside 3 to 16 letters, or with capitals", () => {
    for (const t of [
      "foo_ywj",
      "a-ywj",
      "x.ywj",
      "@ywj",
      "#ywj",
      "a/ywj",
      "1ywj",
      "Bywj",
      "yw",
      "a".repeat(17),
    ])
      expect(pinyinTyped(t), t).toBeNull();
    expect(pinyinTyped("YWJ")).toBeNull();
  });

  it("takes an apostrophe only between whole syllables, and then full Pinyin only", () => {
    expect(pinyinTyped("xi'an")).toEqual({ typed: "xi'an", letters: "xian", full: true });
    expect(pinyinTyped("xi’an")).toEqual({ typed: "xi’an", letters: "xian", full: true });
    expect(pinyinTyped("ye'wen'j")).toEqual({ typed: "ye'wen'j", letters: "yewenj", full: true });
    // `don't` parses as Pinyin with a begun last syllable only if "don" were whole: it is not.
    expect(pinyinTyped("don't")).toBeNull();
    expect(pinyinTyped("xi''an")).toBeNull();
    expect(pinyinTyped("'xian")).toBeNull();
    expect(pinyinTyped("xian'")).toBeNull();
  });

  it("finds one clear winner, at least twice as likely as the next", () => {
    expect(pinyinWinner([{ weight: 5 }, { weight: 2 }])).toEqual({ weight: 5 });
    expect(pinyinWinner([{ weight: 3 }, { weight: 2 }])).toBeNull();
    expect(pinyinWinner([{ weight: 1 }])).toEqual({ weight: 1 });
    expect(pinyinWinner([])).toBeNull();
    expect(pinyinWinner([{ weight: 0 }])).toBeNull();
  });
});
