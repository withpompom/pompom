// An embed among words, selected and taken away (23 December 2026): Backspace took the whole
// paragraph, and Alt-Backspace everything up to the next line's words.
import { EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { choose, chosen } from "./stay.ts";
import { removalSpec } from "./stayKeys.ts";

const EMBED = "![[A]]";
const without = (doc: string) => {
  const state = EditorState.create({ doc });
  const from = doc.indexOf(EMBED);
  return state.update(removalSpec(state, { from, to: from + EMBED.length })).state.doc.toString();
};

test("an embed among words goes alone, the words beside it staying", () => {
  expect(without(`a\n\nSee ${EMBED} for more.\n\nb`)).toBe("a\n\nSee  for more.\n\nb");
  expect(without(`${EMBED} and more\nb`)).toBe(" and more\nb");
  expect(without(`a\n\nSee ${EMBED}`)).toBe("a\n\nSee ");
  expect(without(`- ${EMBED}\n  - b`)).toBe("- \n  - b");
});

test("on a line of its own in a paragraph, it goes with that line", () => {
  expect(without(`a\n${EMBED}\nb`)).toBe("a\nb");
  expect(without(`a\n${EMBED}\n\nb`)).toBe("a\n\nb");
  expect(without(`${EMBED}\nb`)).toBe("b");
  expect(without(`> a\n> ${EMBED}\n> b`)).toBe("> a\n> b");
});

test("an embed that is a block by itself goes with the blank line after it, as before", () => {
  expect(without(`a\n\n${EMBED}\n\nb`)).toBe("a\n\nb");
  expect(without(`a\n\n${EMBED}`)).toBe("a");
});

test("once taken away it is selected no more, so the next key is an ordinary one", () => {
  const span = { from: 4, to: 4 + EMBED.length };
  const state = EditorState.create({ doc: `See ${EMBED} for more.`, extensions: [chosen] }).update({
    selection: { anchor: span.from, head: span.to },
    effects: choose.of(span),
  }).state;
  expect(state.field(chosen)).toEqual(span);
  expect(state.update(removalSpec(state, span)).state.field(chosen)).toBeNull();
});

test("moved, a block stays selected where it went, though its old place is gone", () => {
  const doc = `a\n\n${EMBED}\n\nb\n`;
  const span = { from: 3, to: 3 + EMBED.length };
  const state = EditorState.create({ doc, extensions: [chosen] }).update({
    selection: { anchor: span.from, head: span.to },
    effects: choose.of(span),
  }).state;
  const now = `a\n\nb\n\n${EMBED}\n`;
  const at = now.indexOf(EMBED);
  const moved = state.update({
    changes: { from: 0, to: doc.length, insert: now },
    selection: { anchor: at, head: at + EMBED.length },
    userEvent: "move",
  }).state;
  expect(moved.field(chosen)).toEqual({ from: at, to: at + EMBED.length });
});
