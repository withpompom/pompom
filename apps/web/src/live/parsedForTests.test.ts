import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { afterEach, expect, test, vi } from "vitest";
import { gapTarget } from "./gapCursor.ts";
import { backspaceLayer } from "./listKeys.ts";
import { listMarks } from "./listMarks.ts";
import { parsed } from "./parsedForTests.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A state made on a computer so busy that its first reading runs out of time at once. */
function cutShort(doc: string): EditorState {
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => {
    now += 1000;
    return now;
  });
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [markdown({ base: markdownLanguage }), listMarks(true)],
  });
  clock.mockRestore();
  return state;
}

test("a first reading cut short is made whole, which ensureSyntaxTree alone does not do", () => {
  const doc = "---\ntags: [x]\n---\n- ";
  const state = cutShort(doc);
  expect(syntaxTree(state).length).toBeLessThan(doc.length);
  ensureSyntaxTree(state, doc.length, 5000);
  expect(syntaxTree(state).length).toBeLessThan(doc.length);

  const whole = parsed(state);
  expect(syntaxTree(whole).length).toBe(doc.length);
  expect(backspaceLayer(whole)).not.toBeNull();
});

test("the place above a divider under properties is found once the reading is whole", () => {
  const props = "---\ntags: [x]\n---\n";
  const state = cutShort(`${props}---\n\nAfter.\n`);
  expect(gapTarget(parsed(state), props.length)?.kind).toBe("line");
  expect(gapTarget(state, props.length)?.kind).not.toBe("line");
});
