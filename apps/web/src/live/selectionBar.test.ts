import { describe, expect, test } from "vitest";
import { askWords, noteLength } from "./selectionBar.ts";

describe("a note's length, for its header (19 October 2026)", () => {
  test("counts words, not its properties or markdown's marks", () => {
    const text =
      "---\ntags: [research]\naliases: [RL]\n---\n\n# Reinforcement learning\n\n- [ ] Read **the** paper\n> A [[Notes/Sutton|book]] and [a link](https://example.com).\n";
    expect(noteLength(text).words).toBe(10);
  });
  test("a Chinese character is a word, as a selection's count has it", () => {
    expect(noteLength("强化学习 is fun").words).toBe(6);
  });
  test("characters leave out line breaks", () => {
    expect(noteLength("ab\ncd").characters).toBe(4);
  });
});

describe("the words Ask about this sends (docs/private-strictness-plan.md, card 3)", () => {
  test("a whole selection goes as chosen, past seven words, in English, Chinese and mixed", () => {
    const long =
      "The gripper friction was halved in the robot hand on the test bench today, and the arm reached further.";
    expect(askWords(long)).toBe(long);
    expect(askWords("世界模型是一个学会预测接下来会发生什么的模拟器，用来规划")).toBe(
      "世界模型是一个学会预测接下来会发生什么的模拟器，用来规划",
    );
    expect(askWords("- [ ] **Call** the 抓手 team about `friction`")).toBe(
      "Call the 抓手 team about friction",
    );
  });

  test("only past 4,000 characters is it cut, at a word", () => {
    const words = Array.from({ length: 1000 }, (_, i) => `word${i}`).join(" ");
    const got = askWords(words);
    expect(got.length).toBeLessThanOrEqual(4000);
    expect(got.length).toBeGreaterThan(3900);
    expect(words.startsWith(got)).toBe(true);
    expect(words[got.length]).toBe(" ");
  });
});
