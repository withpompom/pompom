import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { elementAt } from "./clicks.ts";

// A click finds a tag by core's one rule (tag-word.ts), as the parser reads it (20 November
// 2026, through Desk: "fix them all"; Codex review: test the hit itself, not only the drawing).
const hit = (doc: string, piece: string, offset = 1) => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const at = doc.indexOf(piece) + offset;
  const h = elementAt(state, at, true);
  return h?.kind === "tag" ? h.tag : null;
};

describe("a click on a # word", () => {
  it.each([
    ["Paper #f5f0e6 here", "#f5f0e6"],
    ["Plain #fff here", "#fff"],
    ["The #3rd floor", "#3rd"],
    ["A #4k screen", "#4k"],
    ["Keycap #️⃣ here", "#️⃣"],
    ["Open **#todo there", "#todo"],
    ["Spaced **#todo ** there", "#todo"],
    ["In code **#todo `x**` there", "#todo"],
    ["A letter **~#todo** there", "#todo"],
    ['<a href="#top">up</a>', "#top"],
    ['<div title="#todo">\n\n</div>', "#todo"],
  ])("finds no tag in %j", (doc, piece) => expect(hit(doc, piece)).toBeNull());

  it.each([
    ["A tag #design here", "#design", "#design"],
    ["The #1990s", "#1990s", "#1990s"],
    ["Said “#quoted” once", "#quoted", "#quoted"],
    ["Bold **#bold** once", "#bold", "#bold"],
    ["Em _#em_ once", "#em", "#em"],
    ["A #facade tag", "#facade", "#facade"],
    ["Strong __#bold__ once", "#bold", "#bold"],
    ["Gone ~~#gone~~ once", "#gone", "#gone"],
    ["One ~#gone~ tilde", "#gone", "#gone"],
    ["Across **#todo\ncontinued** lines", "#todo", "#todo"],
  ])("finds the tag in %j", (doc, piece, tag) => expect(hit(doc, piece)).toBe(tag));
});
