import { describe, expect, it } from "vitest";
import { convertLogseq, type ImportWarning } from "./logseq.ts";

describe("Logseq outlines", () => {
  it("converts tasks in pages and journals without properties and keeps ordinary Markdown wording", () => {
    const texts = new Map([
      ["pages/Page.md", "- TODO Read\n  - DONE Done\n"],
      ["journals/2026_10_25.md", "- TODO Write\n"],
      ["Other.md", "- TODO A word in an ordinary list\n"],
    ]);
    convertLogseq(texts, []);
    expect(texts.get("pages/Page.md")).toBe("- [ ] Read\n  - [x] Done\n");
    expect(texts.get("journals/2026_10_25.md")).toBe("- [ ] Write\n");
    expect(texts.get("Other.md")).toBe("- TODO A word in an ordinary list\n");
  });

  it("does not consume blank lines before a property or put two anchors on one block", () => {
    const texts = new Map([
      [
        "pages/Page.md",
        "tags:: research\n- TODO First\n  id:: 12345678-1234-1234-1234-123456789abc\n  id:: abcdef01-1234-1234-1234-123456789abc\n\n- Second\n  colour:: blue\n",
      ],
    ]);
    const warnings: ImportWarning[] = [];
    convertLogseq(texts, warnings);
    expect(texts.get("pages/Page.md")).not.toMatch(/\^[^\n]+ \^/);
    expect(texts.get("pages/Page.md")).toContain("\n\n- Second");
    expect(warnings.some((w) => /Several block ids/.test(w.why))).toBe(true);
  });

  it("reports duplicate property names after alias normalisation and retains the second value as text", () => {
    const texts = new Map([["pages/Page.md", "aliases:: First\nalias:: Second\n\n- Words\n"]]);
    const warnings: ImportWarning[] = [];
    convertLogseq(texts, warnings);
    expect(texts.get("pages/Page.md")).toContain("alias:: Second");
    expect(warnings.some((w) => /Repeated/.test(w.why))).toBe(true);
  });

  it("attaches a property after a child to its indented parent", () => {
    const texts = new Map([
      ["pages/Page.md", "- Parent\n  - Child\n  id:: 12345678-1234-1234-1234-123456789abc\n"],
    ]);
    convertLogseq(texts, []);
    expect(texts.get("pages/Page.md")).toBe(
      "- Parent ^12345678-1234-1234-1234-123456789abc\n  - Child\n",
    );
  });
});
