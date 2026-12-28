import { describe, expect, it } from "vitest";
import { namesFor } from "../../../packages/core/src/platform/names.ts";
import { opensNowLine, restoredLine } from "./defaultAppWords.ts";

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

describe("what the row says once Pompom opens .md files (clean-mac-md-default)", () => {
  const kinds = (app?: string, second = app) => [
    { ext: "md", pompom: true },
    { ext: "markdown", pompom: true },
    { ext: "mdown", pompom: false, ...(app ? { app } : {}) },
    { ext: "mkd", pompom: false, ...(second ? { app: second } : {}) },
  ];
  it("names no kind when all are Pompom's", () => {
    expect(opensNowLine([{ ext: "md", pompom: true }])).toBe("Pompom opens them now.");
  });
  it("names the kinds that are not Pompom's, and what opens them", () => {
    const ours = "Pompom opens .md and .markdown files now.";
    expect(opensNowLine(kinds("TextEdit"))).toBe(`${ours} .mdown and .mkd files open in TextEdit.`);
    expect(opensNowLine(kinds("TextEdit", "Xcode"))).toBe(
      `${ours} .mdown and .mkd files open in TextEdit and Xcode.`,
    );
    expect(opensNowLine(kinds())).toBe(`${ours} No app is chosen for .mdown and .mkd files.`);
    // One with an app and one with none: nothing claimed of either.
    expect(
      opensNowLine([...kinds().slice(0, 3), { ext: "mkd", pompom: false, app: "Xcode" }]),
    ).toBe(`${ours} .mdown and .mkd files do not open in Pompom yet.`);
  });
  it("never shows Windows' own name for an app", () => {
    expect(opensNowLine(kinds("Applications\\notepad.exe"), false)).not.toMatch(/notepad/);
  });
});
