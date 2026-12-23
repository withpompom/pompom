// A question is searched by words without its asking words (bug, 24 November 2026: the bar
// found no note by words for "宽带什么时候续?", though Renewal Table has a 宽带 row).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { looksLikeQuestion as barLooksLikeQuestion } from "../../../../apps/web/src/question.ts";
import { Vault } from "../vault/vault.ts";
import { looksLikeQuestion, withoutAskingWords } from "./question.ts";
import { matchesInNote, search } from "./search.ts";
import { SearchIndex } from "./store.ts";

describe("withoutAskingWords", () => {
  test.each([
    // A question that ended with its mark ends with a space: its last word is finished.
    ["宽带什么时候续?", "宽带 续 "],
    ["宽带什么时候续？", "宽带 续 "],
    ["宽带是什么时候续的？", "宽带 续 "],
    ["我的护照什么时候到期", "护照 到期"],
    ["猫粮还有吗", "猫粮还有"],
    ["为什么天是蓝的？", "天是蓝的 "],
    ["宽带多少钱", "宽带 钱"],
    ["When is my passport due?", "passport due "],
    ["how to cook rice", "cook rice"],
    ["Is the boiler serviced?", "boiler serviced "],
    ["what does PyTorch训练 need", "PyTorch训练 need"],
    ["Who is Will Smith?", "Will Smith "],
    ["Where is The Who playing?", "The Who playing "],
    // Codex round 2: a capital is likely a name; a space after the last word finishes it; 知了 is a
    // word, its 了 not a particle; 何时 and 能不能 ask too.
    ["When did It premiere?", "It premiere "],
    ["When is my passport due ", "passport due "],
    ["知了什么时候叫？", "知了 叫 "],
    ["如何饲养知了？", "饲养知了 "],
    ["WHEN IS MY PASSPORT DUE?", "PASSPORT DUE "],
    ["宽带何时续", "宽带 续"],
    ["宽带能不能续", "宽带 续"],
    ["what's my passport number", "passport number"],
    ["who is b", "b"],
  ])("%s searches %s", (asked, words) => {
    expect(withoutAskingWords(asked)).toBe(words);
  });

  test.each([
    "宽带",
    "吗啡 dose",
    "Is the boiler serviced",
    "Renewal Table",
    "how",
    "who is",
    "什么?",
    '"what is love"',
    "Will Smith",
    "多少有点奇怪",
    "任何时候都可以",
    "几乎完成",
    "",
  ])("%s is searched as typed", (typed) => {
    expect(withoutAskingWords(typed)).toBe(typed);
  });

  test("没什么特别 keeps 没什么 (nothing much), though it reads as a question", () => {
    expect(withoutAskingWords("没什么特别")).toBe("没什么特别");
  });

  test("the question rule is the bar's own", () => {
    for (const t of [
      "what did I save",
      "What's a world model",
      "Did I call the vet",
      "sim to real？",
      "summarise my notes",
      "世界模型是什么",
      "在哪里",
      "几个人",
      "花了多少钱",
      "哪怕下雨",
      "几何",
      "多少有点",
      "how-to guide",
      "Renewal Table",
      "宽带",
      "宽带何时续",
      "宽带能不能续",
      "是不是真的",
    ])
      expect([t, looksLikeQuestion(t)]).toEqual([t, barLooksLikeQuestion(t)]);
  });
});

describe("search, for a question", () => {
  const root = mkdtempSync(join(tmpdir(), "pompom-question-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, "vault");
  mkdirSync(vault, { recursive: true });
  writeFileSync(
    join(vault, "Renewal Table.md"),
    "| 项目 | 续费日期 |\n| --- | --- |\n| 宽带 | 2027-04-14 |\n| 保险 | 2027-01-02 |\n",
  );
  writeFileSync(
    join(vault, "Passport.md"),
    "# Passport\n\nThe passport is due for renewal in May.\n",
  );
  writeFileSync(join(vault, "Duel.md"), "# Duel\n\nThe passport duel at dawn.\n");
  writeFileSync(join(vault, "How to Read a Book.md"), "# How to Read a Book\n\nSlowly.\n");
  writeFileSync(join(vault, "Read Book.md"), "# Read Book\n\nA book to read.\n");
  writeFileSync(join(vault, "Other.md"), "Nothing about it here.\n");
  writeFileSync(join(vault, "Taxi.md"), "通知：明天叫出租车。\n");
  const index = new SearchIndex(new Vault(vault), join(root, "cache"));
  index.sync();
  afterAll(() => index.close());

  test("宽带什么时候续? finds Renewal Table by its words, and lists where in the note", () => {
    for (const q of ["宽带什么时候续?", "宽带是什么时候续的？", "宽带何时续", "宽带能不能续"]) {
      expect(search(index, q).map((r) => r.path)).toEqual(["Renewal Table.md"]);
      expect(matchesInNote(index, q, "Renewal Table.md").total).toBeGreaterThan(0);
    }
  });

  test("an English question finds the note by its words, its last word finished", () => {
    // "due?" is a whole word: never "duel".
    expect(search(index, "When is my passport due?").map((r) => r.path)).toEqual(["Passport.md"]);
    // So is "due " with a space after it, while typing on.
    expect(search(index, "When is my passport due ").map((r) => r.path)).toEqual(["Passport.md"]);
  });

  test("a word inside the question keeps its small characters: 知了 is not 知", () => {
    expect(search(index, "知了什么时候叫？").map((r) => r.path)).not.toContain("Taxi.md");
  });

  test("a title that opens with an asking word keeps its own title's place", () => {
    expect(search(index, "How to Read a Book")[0]?.path).toBe("How to Read a Book.md");
    expect(search(index, "How to Re")[0]?.path).toBe("How to Read a Book.md");
  });
});
