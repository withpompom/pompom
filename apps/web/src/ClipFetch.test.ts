import { describe, expect, test } from "vitest";
import { isAddress } from "./ClipFetch.tsx";

describe("Clip this page in the command bar", () => {
  test("only one web address the browser can read is offered", () => {
    expect(isAddress("https://en.wikipedia.org/wiki/Hamster")).toBe(true);
    expect(isAddress("  http://example.com/a?b=1  ")).toBe(true);
    expect(isAddress("https://zh.wikipedia.org/wiki/仓鼠")).toBe(true);
    // Addresses the browser refuses never reach the card, which would fail to draw them.
    expect(isAddress("http://x:99999")).toBe(false);
    expect(isAddress("https://%zz")).toBe(false);
    expect(isAddress("see https://example.com")).toBe(false);
    expect(isAddress("ftp://example.com")).toBe(false);
  });
});
