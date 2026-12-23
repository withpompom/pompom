// Smart tables, step 2 (docs/smart-table-plan.md, section 1): the drawing's small readers.
import { describe, expect, test } from "vitest";
import { columnKinds } from "../../../../packages/core/src/tables/index.ts";
import { leadingEmoji, percentOf, siteName, ticked } from "./tableKinds.ts";

describe("smart tables' drawing helpers", () => {
  test("a first column's emoji: flags, sequences and a plain picture; words are not one", () => {
    expect(leadingEmoji("🇨🇳 Alex")).toBe("🇨🇳");
    expect(leadingEmoji("👩‍💻 Work")).toBe("👩‍💻");
    expect(leadingEmoji("📱 Mobile")).toBe("📱");
    expect(leadingEmoji("Mobile")).toBeNull();
    expect(leadingEmoji("1 Mobile")).toBeNull();
    expect(leadingEmoji("")).toBeNull();
  });
  test("a site's name from its address, without www; not for other kinds of address", () => {
    expect(siteName("https://www.example.com/a?b")).toBe("example.com");
    expect(siteName("http://shop.example.org")).toBe("shop.example.org");
    expect(siteName("mailto:a@b.c")).toBeNull();
    expect(siteName("not an address")).toBeNull();
  });
  test("a tick in the column's own style, and nothing for words that are not a tick", () => {
    expect(ticked("[ ]", "brackets")).toBe("[x]");
    expect(ticked("[x]", "brackets")).toBe("[ ]");
    expect(ticked("[X]", "brackets")).toBe("[ ]");
    expect(ticked("✓", "symbols")).toBe("✗");
    expect(ticked("✗", "symbols")).toBe("✓");
    expect(ticked("done", "brackets")).toBeNull();
    expect(ticked("[x]", "symbols")).toBeNull();
  });
  test("a percent's figure, in the column's number style", () => {
    const [column] = columnKinds({
      header: ["Share"],
      body: [["45%"], ["12,5 %"], ["120%"]],
    });
    expect(column?.kind).toBe("percent");
    if (!column) return;
    expect(percentOf("45%", column)).toBe(45);
    expect(percentOf("120%", column)).toBe(120);
    expect(percentOf("nothing", column)).toBeNull();
  });
});
