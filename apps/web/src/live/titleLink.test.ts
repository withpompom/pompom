// Which addresses may be one-time links (docs/link-titles-plan.md): those ask before a fetch.
import { describe, expect, it } from "vitest";
import { mayBeOneTime } from "./titleLink.ts";

describe("mayBeOneTime", () => {
  it("reads a path as decoded: an encoded key is still a key", () => {
    expect(mayBeOneTime("https://example.com/a1b2c3d4e5f6g7h8")).toBe(true);
    const encoded = [..."a1b2c3d4e5f6g7h8"].map((c) => `%${c.charCodeAt(0).toString(16)}`).join("");
    expect(mayBeOneTime(`https://example.com/${encoded}`)).toBe(true);
  });

  it("an encoded Chinese path is words, not a key", () => {
    expect(mayBeOneTime(`https://zh.wikipedia.org/wiki/${encodeURIComponent("世界模型")}`)).toBe(
      false,
    );
    expect(mayBeOneTime("https://example.com/a%ZZ-article")).toBe(false);
  });
});
