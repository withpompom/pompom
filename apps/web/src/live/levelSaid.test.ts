import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type StateEffect } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { itemDepth, levelWords, sayLevel } from "./levelSaid.ts";
import { enterEmpty } from "./listKeys.ts";

/** A state with the caret at `|`. */
function at(marked: string): EditorState {
  const state = EditorState.create({
    doc: marked.replace("|", ""),
    selection: { anchor: marked.indexOf("|") },
    extensions: [markdown({ base: markdownLanguage })],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

describe("levels said (list-writing plan, section 9; step 8)", () => {
  it("says an item's level wherever the caret is on its line, and Out of the list off an item", () => {
    expect(levelWords(at("- a|"))).toBe("Level 1");
    expect(levelWords(at("- a\n\t- |b"))).toBe("Level 2");
    expect(levelWords(at("1. a\n   - b\n     - c|"))).toBe("Level 3");
    expect(levelWords(at("- a\n\t|- b"))).toBe("Level 2");
    expect(levelWords(at("> - a\n>   - b|"))).toBe("Level 2");
    expect(levelWords(at("- [ ] a\n\t- [ ] b|"))).toBe("Level 2");
    expect(levelWords(at("- a\n\n|"))).toBe("Out of the list");
    expect(levelWords(at("words|"))).toBe("Out of the list");
    // A lazy line of words under an item is no item of its own.
    expect(itemDepth(at("- a\nlazy|"), 7)).toBe(0);
  });

  it("an Enter that goes out a level carries the effect; one in words does not", () => {
    const out = enterEmpty(at("- a\n\t- |"));
    expect([out?.effects].flat().some((e) => e && (e as StateEffect<unknown>).is(sayLevel))).toBe(
      true,
    );
    const left = enterEmpty(at("- a\n- |"));
    expect([left?.effects].flat().some((e) => e && (e as StateEffect<unknown>).is(sayLevel))).toBe(
      true,
    );
    expect(enterEmpty(at("- a|"))).toBeNull();
  });
});
