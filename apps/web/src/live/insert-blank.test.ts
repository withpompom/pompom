import { EditorState } from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { blankToday } from "./insert.ts";

it("a day with words is not read again at each move of the cursor", () => {
  const text = "A line of words.\n".repeat(6000);
  let state = EditorState.create({ doc: text, extensions: blankToday });
  const read = vi.spyOn(EditorState.prototype, "sliceDoc");
  for (let i = 1; i <= 20; i++) state = state.update({ selection: { anchor: i * 100 } }).state;
  state = state.update({ selection: { anchor: text.length } }).state;
  const characters = read.mock.results.reduce((n, r) => n + String(r.value).length, 0);
  read.mockRestore();
  expect(characters).toBe(0);
});
