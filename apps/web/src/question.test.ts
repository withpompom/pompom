// The question rule (docs/ask-plan.md, section 3), with the plan's own negative cases.
import { describe, expect, test } from "vitest";
import { looksLikeQuestion, titleMatches } from "./question.ts";

describe("looks like a question", () => {
  test.each([
    "what did I save about sim-to-real",
    "What's a world model",
    "why is the gripper slipping",
    "how do world models plan",
    "Did I call the vet",
    "is it raining",
    "sim to real?",
    "sim to real？",
    "summarise my notes on grippers",
    "Summarize the week",
    "compare the two arms",
    "tell me about grippers",
    "find me the vet's number",
    "世界模型是什么",
    "为什么会打滑",
    "这个怎么用",
    "如何规划",
    "谁写的",
    "是否需要",
    "有没有笔记",
    "在哪里",
    "几个人",
    "花了多少钱",
    "还剩多少",
    "下雨了吗",
    "你呢",
    "走吧",
    "总结一下这周",
    "比较两种方法",
    "列出所有任务",
    "解释一下",
    "the gripper 是什么",
  ])("%s", (q) => expect(looksLikeQuestion(q)).toBe(true));

  test.each([
    "",
    "   ",
    "Isaac's notes",
    "listening notes",
    "island",
    "world models",
    "how-to guides",
    "Doing laundry",
    "whatever",
    "哪怕下雨",
    "几何",
    "几乎完成",
    "多少有点累",
    "世界模型",
  ])("not: %s", (q) => expect(looksLikeQuestion(q)).toBe(false));
});

describe("a title matches", () => {
  test("equal ignoring case, spaces, NFC and a final question mark", () => {
    expect(titleMatches("world models?", ["World models"])).toBe(true);
    expect(titleMatches("  World Models ", ["world models"])).toBe(true);
    expect(titleMatches("café", ["café"])).toBe(true);
    expect(titleMatches("世界模型？", ["世界模型"])).toBe(true);
    expect(titleMatches("world", ["World models"])).toBe(false);
    expect(titleMatches("?", [""])).toBe(false);
  });
});
