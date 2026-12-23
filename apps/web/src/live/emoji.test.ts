// The `:` trigger's rules (docs/emoji-plan.md, section 3): when the emoji menu may open.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { triggerAt } from "./emoji.ts";

/** The trigger with the caret at the last `|`. */
function at(text: string) {
  const pos = text.lastIndexOf("|");
  const doc = text.slice(0, pos) + text.slice(pos + 1);
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return triggerAt(state, pos);
}

describe("the colon opens the menu", () => {
  test("at a line's start, after a space or a tab, or an opening bracket", () => {
    expect(at(":rocket|")).toEqual({ from: 0, name: "rocket" });
    expect(at("go :ro|")).toEqual({ from: 3, name: "ro" });
    expect(at("go\t:+1|")).toMatchObject({ name: "+1" });
    expect(at("(:tada|")).toMatchObject({ name: "tada" });
    expect(at("（:tada|")).toMatchObject({ name: "tada" });
    expect(at("[:tada|")).toMatchObject({ name: "tada" });
    expect(at("- :sm|")).toMatchObject({ name: "sm" });
    expect(at("- [ ] :sm|")).toMatchObject({ name: "sm" });
    expect(at("> :sm|")).toMatchObject({ name: "sm" });
    expect(at("1. :thumbs_up|")).toMatchObject({ name: "thumbs_up" });
  });
  test("for one Chinese character, or two Latin ones", () => {
    expect(at(":笑|")).toMatchObject({ name: "笑" });
    expect(at(" :火箭|")).toMatchObject({ name: "火箭" });
    expect(at(":s|")).toBeNull();
  });
  test("after a Chinese character only for a Latin name (card 5b)", () => {
    expect(at("好:rocket|")).toMatchObject({ name: "rocket" });
    expect(at("原因:火箭|")).toBeNull();
  });
});

describe("the colon stays quiet", () => {
  test("after a letter or a digit: times, ratios, labels and addresses", () => {
    for (const t of ["10:30|", "2:1|", "note:ab|", "https:|", "at 10:30|"])
      expect(at(t), t).toBeNull();
  });
  test("for faces and dashes, and the full-width colon", () => {
    for (const t of [":)|", ":-)|", ":D|", ":P|", ":-|", ":---|", "注意：笑|", ": rocket|"])
      expect(at(t), t).toBeNull();
  });
  test("in code, the properties, links, an open [[, a table's delimiter row, maths and HTML", () => {
    for (const t of [
      "`:rocket|`",
      "```\n:rocket|\n```",
      "---\ntags: :ab|\n---\n",
      "[[Note :ro|",
      "see [x](http://a.b/:ro|)",
      "| a | b |\n| :--- | -:|",
      "price $x :ab|$",
      "<!-- :ab| -->",
    ])
      expect(at(t), t).toBeNull();
  });
});
