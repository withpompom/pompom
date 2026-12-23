import { describe, expect, it } from "vitest";
import { namesFor } from "../../../packages/core/src/platform/names.ts";
import { restoredLine } from "./defaultAppWords.ts";

describe("what Put back says, in each system's words (step 4, part 5)", () => {
  it("on a Mac, Finder's Get Info and macOS's kinds", () => {
    const mac = namesFor("mac");
    expect(restoredLine([{ type: "t.md", result: "none recorded" }], mac)).toBe(
      "No app opened them before Pompom: to choose one, use Get Info on a Markdown file in Finder.",
    );
    expect(restoredLine([{ type: "t.md", result: "not asked" }], mac)).toMatch(/macOS/);
  });

  it("on Linux, Open With in the file manager, and nothing of the Mac", () => {
    const linux = namesFor("linux");
    const lines = [
      restoredLine([{ type: "text/markdown", result: "restored", app: "Text Editor" }], linux),
      restoredLine([{ type: "text/markdown", result: "none recorded" }], linux),
      restoredLine([{ type: "text/markdown", result: "not installed", app: "Kate" }], linux),
      restoredLine([{ type: "text/markdown", result: "changed since" }], linux),
    ];
    expect(lines).toEqual([
      "Text Editor opens Markdown files again.",
      "No app opened them before Pompom: to choose one, use Open With on a Markdown file in your file manager.",
      "Kate is not installed any more: to choose an app, use Open With on a Markdown file in your file manager.",
      "Where you chose another app since, it is left as it is.",
    ]);
    for (const l of lines) expect(l).not.toMatch(/Finder|macOS|Get Info/);
  });
});
