import { describe, expect, it } from "vitest";
import { captionPlace } from "./captionPlace.ts";

/** The source with the place marked: [words] selected, | written, ^ the cursor. */
function shown(source: string): string | null {
  const p = captionPlace(source);
  if (!p) return null;
  const s = p.bar === undefined ? source : `${source.slice(0, p.bar)}|${source.slice(p.bar)}`;
  return p.from === p.to
    ? `${s.slice(0, p.from)}^${s.slice(p.from)}`
    : `${s.slice(0, p.from)}[${s.slice(p.from, p.to)}]${s.slice(p.to)}`;
}

describe("captionPlace", () => {
  it("selects a description's words", () => {
    expect(shown("![[gull.jpg|A gull]]")).toBe("![[gull.jpg|[A gull]]]");
    expect(shown("![A gull](gull.jpg)")).toBe("![[A gull]](gull.jpg)");
  });
  it("keeps a written size after the words", () => {
    expect(shown("![[gull.jpg|A gull|300]]")).toBe("![[gull.jpg|[A gull]|300]]");
    expect(shown("![A gull|300](gull.jpg)")).toBe("![[A gull]|300](gull.jpg)");
  });
  it("writes the bar that starts a description when there is none", () => {
    expect(shown("![[gull.jpg]]")).toBe("![[gull.jpg|^]]");
    expect(shown("![[gull.jpg|300]]")).toBe("![[gull.jpg|^|300]]");
    expect(shown("![300](gull.jpg)")).toBe("![^|300](gull.jpg)");
  });
  it("puts the cursor in an empty description", () => {
    expect(shown("![](gull.jpg)")).toBe("![^](gull.jpg)");
  });
  it("reads nothing else", () => {
    expect(captionPlace("[[gull.jpg]]")).toBeNull();
    expect(captionPlace("text")).toBeNull();
  });
});
