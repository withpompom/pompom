// Copying leaves out block ids (3 November 2026: "^f-krsa also included when you copy a block").
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { copiedText } from "./copy.ts";

/** The note with the selection from `«` to `»`. */
function selected(text: string): EditorState {
  const from = text.indexOf("«");
  const to = text.indexOf("»") - 1;
  return EditorState.create({
    doc: text.replace(/[«»]/g, ""),
    selection: EditorSelection.range(from, to),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

describe("copied text", () => {
  it("leaves out a block id at a line's end", () => {
    expect(copiedText(selected("«- [ ] 2 free reviews ^f-sq2p»\n"))).toBe("- [ ] 2 free reviews");
  });

  it("leaves out each line's id in a copy of several lines, and keeps the rest", () => {
    expect(copiedText(selected("«One line ^f-krsa\nTwo line\nThree ^abc-1»"))).toBe(
      "One line\nTwo line\nThree",
    );
  });

  it("leaves out the part of an id a selection ends in", () => {
    expect(copiedText(selected("«Words ^f-k»rsa"))).toBe("Words");
  });

  it("keeps a caret at the end of a word that is not an id", () => {
    expect(copiedText(selected("«2^10 and x ^ y»"))).toBe("2^10 and x ^ y");
  });

  it("keeps an id-like ending inside code", () => {
    expect(copiedText(selected("«```\nlet x = 1 ^abc\n```»"))).toBe("```\nlet x = 1 ^abc\n```");
  });
});
