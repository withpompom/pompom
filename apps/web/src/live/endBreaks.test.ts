import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { endBreaks } from "./resting.ts";

const at = (text: string, crlf = false) =>
  endBreaks(
    EditorState.create({
      doc: text,
      extensions: crlf ? [EditorState.lineSeparator.of("\r\n")] : [],
    }),
  );

describe("the line made under a block drawn whole at the end (Codex review, 1 November 2026)", () => {
  it("adds what is missing for a blank line between, counting breaks already there", () => {
    expect(at("Words.\n\n![[A.png]]")).toBe(2);
    expect(at("Words.\n\n![[A.png]]\n")).toBe(1);
    expect(at("Words.\n\n![[A.png]]\n\n")).toBe(0);
    expect(at("| a | b |\n| - | - |\n| 1 | 2 |")).toBe(2);
    expect(at("$$\nx\n$$\n")).toBe(1);
  });
  it("adds nothing after words", () => {
    expect(at("Words.")).toBe(0);
    expect(at("Words.\n")).toBe(0);
  });
  it("counts breaks as positions in a note with CRLF endings", () => {
    expect(at("Words.\r\n\r\n![[A.png]]", true)).toBe(2);
    expect(at("Words.\r\n\r\n![[A.png]]\r\n", true)).toBe(1);
  });
});

describe("the breaks written in the note's own line endings", () => {
  it("make new lines in a CRLF note, not characters inside the last one", () => {
    const state = EditorState.create({
      doc: "Words.\r\n\r\n![[A.png]]",
      extensions: [EditorState.lineSeparator.of("\r\n")],
    });
    const need = endBreaks(state);
    const next = state.update({
      changes: { from: state.doc.length, insert: state.lineBreak.repeat(need) },
      selection: { anchor: state.doc.length + need },
    }).state;
    expect(next.doc.lines).toBe(5);
    expect(next.selection.main.head).toBe(next.doc.length);
    expect(next.doc.sliceString(0, next.doc.length, "\r\n")).toBe(
      "Words.\r\n\r\n![[A.png]]\r\n\r\n",
    );
  });
});
