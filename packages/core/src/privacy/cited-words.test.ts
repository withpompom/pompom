// Quotation checking for Ask's citations (docs/ask-signature-plan.md, part B).
import { describe, expect, test } from "vitest";
import { quoted } from "./cited-words.ts";

describe("the passage's own words a quotation names", () => {
  const p =
    "Measured the Brita output today. Got about 180 ppm equivalent - so it cuts the hardness roughly in half.";

  test("found exactly, and given back in the passage's own characters", () => {
    expect(quoted(p, "about 180 ppm equivalent")).toBe("about 180 ppm equivalent");
  });

  test("spaces, case, width and punctuation do not decide", () => {
    expect(quoted(p, "ABOUT  １８０ ppm-equivalent")).toBe("about 180 ppm equivalent");
    expect(quoted(p, "so it cuts the hardness, roughly in half")).toBe(
      "so it cuts the hardness roughly in half",
    );
  });

  test("words not in the passage are not found, whatever they mean", () => {
    expect(quoted(p, "about 200 ppm")).toBeNull();
    expect(quoted(p, "halves the hardness")).toBeNull();
  });

  test("an ellipsis matches its pieces in order, never out of order", () => {
    expect(quoted(p, "Brita output … roughly in half")).toBe(
      "Brita output today. Got about 180 ppm equivalent - so it cuts the hardness roughly in half",
    );
    expect(quoted(p, "roughly in half ... Brita output")).toBeNull();
  });

  test("Chinese is matched character by character, full-width punctuation ignored", () => {
    const zh = "小火盖好，三个小时。中间开过两次盖子看，肉慢慢变软。";
    expect(quoted(zh, "小火盖好三个小时")).toBe("小火盖好，三个小时");
    expect(quoted(zh, "三个半小时")).toBeNull();
  });

  test("mixed text, and a character outside the basic plane kept whole", () => {
    const mixed = "试了 Rodinal 1:25，9 分钟最好，在𠮷野家旁边";
    expect(quoted(mixed, "rodinal 1:25")).toBe("Rodinal 1:25");
    expect(quoted(mixed, "在𠮷")).toBe("在𠮷");
  });

  test("an ellipsis's pieces each long enough to count, so a tiny piece cannot stretch the words", () => {
    expect(quoted(p, "M…f")).toBeNull();
    expect(quoted(p, "Measured … in half")).not.toBeNull();
    const zh = "小火盖好，三个小时。中间开过两次盖子看，肉慢慢变软。";
    expect(quoted(zh, "小火…变软")).toBe(zh.slice(0, -1));
  });

  test("an accent written as a separate mark matches the accent written as one", () => {
    const decomposed = "Cafe\u0301 au lait, every morning";
    expect(quoted(decomposed, "Café au lait")).toBe("Cafe\u0301 au lait");
    expect(quoted("Café au lait", "Cafe\u0301 au lait")).toBe("Café au lait");
  });

  test("never a match inside one character's wider form", () => {
    expect(quoted("½ mg twice", "2 mg")).toBeNull();
    expect(quoted("the ﬃ ligature", "fi ligature")).toBeNull();
    expect(quoted("the ﬃ ligature", "ffi ligature")).toBe("ﬃ ligature");
    // A later match whole is still found past a partial one.
    expect(quoted("½ mg, then 2 mg", "2 mg")).toBe("2 mg");
  });

  test("Korean written in pieces matches Korean written as syllables", () => {
    expect(quoted("한글 노트".normalize("NFD"), "한글")).toBe("한글".normalize("NFD"));
  });

  test("too little to count is not a quotation", () => {
    expect(quoted(p, "a")).toBeNull();
    expect(quoted(p, "...")).toBeNull();
    expect(quoted(p, "")).toBeNull();
  });
});
