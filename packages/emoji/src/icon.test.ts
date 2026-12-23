import { describe, expect, test } from "vitest";
import { iconOf } from "./index.ts";

describe("one note icon", () => {
  test.each(["🚀", "👨‍👩‍👧‍👦", "🇮🇪", "🏳️‍🌈", "1️⃣", "#️⃣", "*️⃣", "👍🏽", "👩🏿‍💻", "❤", "❤️", "©"])(
    "keeps %s as written",
    (emoji) => {
      expect(iconOf(`  ${emoji}\n`)).toBe(emoji);
    },
  );
  test.each([
    "",
    " ",
    "1",
    "#",
    "*",
    "LiRocket",
    "rocket",
    "🚀🚀",
    "🚀 rocket",
    "❤❤",
    "🇮",
    "👍🏽🏽",
    "❤︎",
    1,
    null,
    undefined,
    ["🚀"],
    { icon: "🚀" },
  ])("refuses %j", (value) => {
    expect(iconOf(value)).toBeUndefined();
  });
});
