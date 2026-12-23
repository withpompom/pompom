import { describe, expect, it } from "vitest";
import { clippedFrom } from "./clippedFrom.ts";

describe("clippedFrom: a clipped page's source, from its url property", () => {
  it("names the site, without www., and keeps the whole address", () => {
    expect(clippedFrom("---\ntitle: A\nurl: https://www.example.com/a?b=1\n---\n# A\n")).toEqual({
      url: "https://www.example.com/a?b=1",
      site: "example.com",
    });
  });
  it("reads a quoted or bracketed address", () => {
    expect(clippedFrom('---\nurl: "https://news.site.org/x"\n---\n')?.site).toBe("news.site.org");
    expect(clippedFrom("---\nurl: <https://a.cn/页>\n---\n")?.site).toBe("a.cn");
  });
  it("shows nothing for no properties, no url, or an address that is not the web's", () => {
    expect(clippedFrom("# Just words\n\nurl: https://x.com\n")).toBeUndefined();
    expect(clippedFrom("---\nsource: clip\n---\n")).toBeUndefined();
    expect(clippedFrom("---\nurl: javascript:alert(1)\n---\n")).toBeUndefined();
    expect(clippedFrom("---\nurl: file:///etc/passwd\n---\n")).toBeUndefined();
    expect(clippedFrom("---\nurl: not an address\n---\n")).toBeUndefined();
    expect(clippedFrom(undefined)).toBeUndefined();
  });
});
