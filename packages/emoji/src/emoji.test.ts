import { describe, expect, test } from "vitest";
import { codeWord, fold, loadEmoji, mayHoldEmoji, tonelessCodeWord } from "./index.ts";

const data = await loadEmoji();
const chars = (q: string, limit = 8) => data.search(q, { limit }).map((e) => e.emoji);

describe("the table", () => {
  test("is the newest emojibase has, with English and Chinese names and GitHub's short names", () => {
    expect(data.source).toMatch(/^emojibase-data \d+/);
    expect(data.emojiVersion).toBeGreaterThanOrEqual(17);
    expect(data.all.length).toBeGreaterThan(1800);
    const rocket = data.byChar("🚀");
    expect(rocket).toMatchObject({ name: "rocket", zhName: "火箭", shortNames: ["rocket"] });
    expect(data.byChar("👍")?.shortNames).toEqual(["+1", "thumbsup"]);
    // No skin tone or hair component is offered on its own.
    expect(data.groups.map((g) => g.key)).not.toContain("component");
    expect(data.byChar("🏽")).toBeUndefined();
  });
  test("gives tones in order, and takes any tone back to its emoji", () => {
    const up = data.byChar("👍");
    if (!up) throw new Error("no thumbs up");
    expect(up.tones).toHaveLength(5);
    expect(data.withTone(up, 3)).toBe("👍🏽");
    expect(data.withTone(up, 0)).toBe("👍");
    expect(data.byChar("👍🏿")?.emoji).toBe("👍");
    // One that takes no tone stays as it is.
    const rocket = data.byChar("🚀");
    if (!rocket) throw new Error("no rocket");
    expect(data.withTone(rocket, 4)).toBe("🚀");
  });
  test("lists a category in Unicode's order", () => {
    const smileys = data.inGroup("smileys-emotion") ?? [];
    expect(smileys[0]?.emoji).toBe("😀");
    expect(smileys.every((e, i) => i === 0 || (smileys[i - 1] as typeof e).order < e.order)).toBe(
      true,
    );
    expect(data.inGroup("nothing")).toBeUndefined();
  });
});

describe("search", () => {
  test("ranks an exact name first, then a name that starts with it", () => {
    expect(chars("rocket")[0]).toBe("🚀");
    // Rock comes before rocket in Unicode's order; your use would put rocket first.
    expect(chars("roc", 3)).toContain("🚀");
    expect(chars("+1")[0]).toBe("👍");
    expect(chars("tada")[0]).toBe("🎉");
    expect(chars("火箭")[0]).toBe("🚀");
  });
  test("counts underscores, hyphens and spaces alike", () => {
    for (const q of ["thumbs_up", "thumbsup", "thumbs-up", "thumbs up"])
      expect(chars(q)[0]).toBe("👍");
  });
  test("finds a word inside a name, and Chinese inside a Chinese name", () => {
    expect(chars("up", 50)).toContain("👍");
    const laugh = chars("笑", 50);
    expect(laugh.length).toBeGreaterThan(3);
    // 笑 is the last character of 苦笑 (sweat smile).
    expect(laugh).toContain("😅");
  });
  test("finds an emoji by itself, in any tone or spelling", () => {
    expect(chars("🚀")).toEqual(["🚀"]);
    expect(chars("👍🏽")).toEqual(["👍"]);
    expect(chars("❤")).toEqual(["❤️"]);
  });
  test("ranks within a tier by your use, and leaves out what this machine cannot draw", () => {
    const plain = data.search("heart", { limit: 30 }).map((e) => e.emoji);
    const mine = plain.at(-1) as string;
    const ranked = data.search("heart", { limit: 30, use: (e) => (e === mine ? 5 : 0) });
    // Up within its tier, never above an exact name.
    expect(ranked[0]?.emoji).toBe("❤️");
    expect(ranked.findIndex((e) => e.emoji === mine)).toBeLessThan(plain.length - 1);
    expect(data.search("face", { limit: 500, upTo: 13 }).every((e) => e.version <= 13)).toBe(true);
  });
  test("asks for no menu on nothing", () => {
    expect(chars("")).toEqual([]);
    expect(chars("  ")).toEqual([]);
  });
});

describe("code words and the quick test", () => {
  test("a code word is the code points without the selector, and the toneless one drops tones", () => {
    expect(codeWord("🚀")).toBe("emo1f680");
    expect(codeWord("❤️")).toBe(codeWord("❤"));
    expect(codeWord("👨‍👩‍👧")).toBe("emo1f468x200dx1f469x200dx1f467");
    expect(tonelessCodeWord("👍🏽")).toBe(codeWord("👍"));
    expect(codeWord("🚀")).toMatch(/^[a-z0-9]+$/);
  });
  test("the quick test never misses an emoji the table has", () => {
    for (const e of data.all) expect(mayHoldEmoji(e.emoji), e.name).toBe(true);
    expect(mayHoldEmoji("plain words, 中文，and 1, 2, 3")).toBe(false);
  });
  test("scan finds each emoji once, sequences whole, and © only with its selector", () => {
    const found = [...data.scan("Go 🚀 with 👨‍👩‍👧 and 🇬🇧, 1️⃣ © ©️")].map((f) => f.text);
    expect(found).toEqual(["🚀", "👨‍👩‍👧", "🇬🇧", "1️⃣", "©️"]);
    expect([...data.scan("no emoji here")]).toEqual([]);
  });
  test("fold", () => {
    expect(fold("Thumbs_Up")).toBe("thumbsup");
  });
});
