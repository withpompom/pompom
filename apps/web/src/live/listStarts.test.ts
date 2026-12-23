import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { startingForm } from "./listStarts.ts";

/** The line as it would read with a space typed at `|` (null: the space stays a space). */
function space(marked: string): string | null {
  const at = marked.indexOf("|");
  const doc = marked.replace("|", "");
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const form = startingForm(state, at);
  if (!form) return null;
  return `${doc.slice(0, form.from)}${form.insert} ${doc.slice(at)}`;
}

describe("starting a list by typing (docs/list-writing-plan.md, section 3.5, decision L6)", () => {
  it("[] and [ ] at a line's start make a task, in the list's own marker", () => {
    expect(space("[]|")).toBe("- [ ] ");
    expect(space("[ ]|")).toBe("- [ ] ");
    expect(space("[]|buy milk")).toBe("- [ ] buy milk");
    expect(space("* a\n[]|")).toBe("* a\n* [ ] ");
    expect(space("1. a\n[]|")).toBe("1. a\n2. [ ] ");
    expect(space("1) a\n[]|")).toBe("1) a\n2) [ ] ");
    expect(space("Words\n[]|")).toBe("Words\n- [ ] ");
  });
  it("- [] makes a task, the marker kept as typed", () => {
    expect(space("- []|")).toBe("- [ ] ");
    expect(space("* []|")).toBe("* [ ] ");
    expect(space("2. []|")).toBe("2. [ ] ");
  });
  it("the Chinese keyboards' forms: 【】 a task, － a bullet, 1。 a numbered item", () => {
    expect(space("【】|")).toBe("- [ ] ");
    expect(space("－|")).toBe("- ");
    expect(space("1。|")).toBe("1. ");
    expect(space("12。|")).toBe("12. ");
    expect(space("- 【】|")).toBe("- [ ] ");
  });
  it("in a quote and indented, after the quote marks and the indent", () => {
    expect(space("> []|")).toBe("> - [ ] ");
    expect(space("> - a\n> []|")).toBe("> - a\n> - [ ] ");
    expect(space("- a\n\t[]|")).toBe("- a\n\t- [ ] ");
  });
  it("never mid-line, never in code or the properties, never for Markdown's own forms", () => {
    expect(space("a []|")).toBeNull();
    expect(space("```\n[]|\n```")).toBeNull();
    expect(space("\t\t[]|")).toBeNull();
    expect(space("---\ntags: []|\n---\n")).toBeNull();
    expect(space("---\n[]|")).toBeNull();
    expect(space("-|")).toBeNull();
    expect(space("1.|")).toBeNull();
    expect(space("[x]|")).toBeNull();
    expect(space("| a |\n| - |\n| []| |")).toBeNull();
  });
});
