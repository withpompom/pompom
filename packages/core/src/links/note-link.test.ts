// A note's Copy link (25 November 2026): the name alone when no other note has it, else as much
// of its path as makes it the one, as a file's embed (file-link.ts).
import { describe, expect, it } from "vitest";
import { noteLink } from "./file-link.ts";

describe("noteLink", () => {
  it("names a note alone by its name", () => {
    expect(noteLink("Plans/Garden plan.md")).toBe("[[Garden plan]]");
    expect(noteLink("中文 笔记.md")).toBe("[[中文 笔记]]");
  });
  it("names enough of the path when another note has its name, in any case", () => {
    expect(noteLink("Plans/Ideas.md", ["Work/ideas.md"])).toBe("[[Plans/Ideas]]");
    expect(noteLink("A/Plans/Ideas.md", ["B/Plans/Ideas.md"])).toBe("[[A/Plans/Ideas]]");
  });
  it("uses a Markdown link where a wikilink cannot carry it", () => {
    expect(noteLink("Plans/C#.md")).toBe("[C#](C%23.md)");
    expect(noteLink("a/x.md", ["b/a/x.md"])).toBe("[x](a/x.md)");
  });
  it("keeps a link from reaching another note: a name ending in .md, spaces at its ends, line breaks", () => {
    expect(noteLink("Plans/Report.md.md")).toBe("[Report.md](Plans/Report.md.md)");
    expect(noteLink("Plans/Report .md")).toBe("[Report](Plans/Report%20.md)");
    expect(noteLink("A\n\nB#.md")).toBe("[A B#](A%0A%0AB%23.md)");
  });
  it("shows the name as it is in a Markdown link's words: its marks escaped, never formatting", () => {
    expect(noteLink("Plans/*Draft*_v2 `x` #.md")).toBe(
      "[\\*Draft\\*\\_v2 \\`x\\` #](*Draft*_v2%20%60x%60%20%23.md)",
    );
    expect(noteLink("[a]#.md")).toBe("[\\[a\\]#](%5Ba%5D%23.md)");
  });
});
