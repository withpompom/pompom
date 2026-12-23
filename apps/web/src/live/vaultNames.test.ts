import { describe, expect, test } from "vitest";
import { namesIn } from "./vaultNames.ts";

describe("names in a note", () => {
  test("quoted aliases in a flow list lose their quotes, each", () => {
    const names = namesIn('---\naliases: ["叶文洁", "钱钟书"]\n---\n\nText.\n');
    expect(names.has("叶文洁")).toBe(true);
    expect(names.has("钱钟书")).toBe(true);
    expect(names.has('"钱钟书')).toBe(false);
  });
  test("a block list of aliases, links and tags", () => {
    const names = namesIn("---\naliases:\n  - 'Ye'\n  - 阿Q\n---\n\n[[A/B|shown]] #t/u\n");
    for (const n of ["Ye", "阿Q", "B", "shown", "t", "u", "t/u"])
      expect(names.has(n), n).toBe(true);
  });
});
