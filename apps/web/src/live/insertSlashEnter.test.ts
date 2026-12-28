// Enter pressed before the / menu will take it, while it is still to show or in its first moments,
// means the row a slower Enter takes, never a new line after "/rule" (17 December 2026).
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { slashRowNow, slashSource, slashSourceOf } from "./insert.ts";

const at = (doc: string, anchor = doc.length) => EditorState.create({ doc, selection: { anchor } });

describe("a quick Enter in the / menu", () => {
  it.each([
    ["/rule", "Rule"],
    ["/h2", "Heading 2"],
    ["/Table", "Table"],
    ["/公式", "Formula"],
    ["/headin", "Heading 1"],
  ])("%s names %s, the first row the menu shows", (typed, name) => {
    const state = at(`Words.\n\n  ${typed}`);
    const shown = slashSource(new CompletionContext(state, state.doc.length, false));
    const now = slashRowNow(state, slashSource, "pending");
    expect(now?.row.label).toBe(name);
    expect(shown && "options" in shown && shown.options[0]?.label).toBe(name);
    expect(now).toMatchObject({ from: 10, to: 10 + typed.length });
    expect(slashRowNow(state, slashSource, "active")?.row.label).toBe(name);
  });

  it("the Emoji row only where the menu has it", () => {
    expect(slashRowNow(at("/smiley"), slashSource, "pending")).toBeNull();
    expect(slashRowNow(at("/smiley"), slashSourceOf({ emoji: true }), "pending")?.row.label).toBe(
      "Emoji",
    );
  });

  it("is a new line as ever where no row is meant", () => {
    // Closed with Escape, or never open: the words are the words.
    expect(slashRowNow(at("/rule"), slashSource, null)).toBeNull();
    // A "/" alone names no row; nor do words no row has, nor a path, nor words before it.
    for (const doc of ["/", "/zzz", "/usr/rule", "and /rule", "@rule", "[[rule"])
      expect(slashRowNow(at(doc), slashSource, "pending"), doc).toBeNull();
    // Inside code, with words selected, and in a note that may not be written in.
    expect(
      slashRowNow(
        EditorState.create({ doc: "/rule", selection: { anchor: 0, head: 5 } }),
        slashSource,
        "pending",
      ),
    ).toBeNull();
    expect(
      slashRowNow(
        EditorState.create({
          doc: "/rule",
          selection: { anchor: 5 },
          extensions: EditorState.readOnly.of(true),
        }),
        slashSource,
        "pending",
      ),
    ).toBeNull();
  });
});
