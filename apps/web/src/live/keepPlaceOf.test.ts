// The place kept on the screen as a change from elsewhere comes in (keep-place.ts, placeOf).
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { placeOf } from "./keep-place.ts";
import { difference, lineChanges } from "./textChanges.ts";

beforeEach(() => vi.stubGlobal("window", { innerHeight: 800 }));
afterEach(() => vi.unstubAllGlobals());

/** Where the cursor at `head` is once `was` became `now`, when it is the place kept. */
function kept(was: string, now: string, head: number): number | undefined {
  const state = EditorState.create({ doc: was, selection: { anchor: head } });
  const top = (pos: number) => state.doc.lineAt(pos).number * 20;
  const view = {
    state,
    coordsAtPos: (pos: number) => ({ top: top(pos) }),
    posAtCoords: () => 0,
    contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
  } as unknown as EditorView;
  const set = lineChanges(was, now);
  const place = placeOf(view, difference(was, now), set);
  return place?.pos === head ? set.mapPos(place.pos, place.side) : undefined;
}

test("the cursor at the end of its line is the place, with lines put in above and right after", () => {
  const was = "Top\nMiddle\nWriting\nEnd";
  const now = "Top\nAbove\nMiddle\nWriting\nBelow\nEnd";
  expect(kept(was, now, was.indexOf("\nEnd"))).toBe(now.indexOf("\nBelow"));
});

test("the same at the end of the note", () => {
  const was = "Top\nMiddle\nWriting";
  const now = "Top\nAbove\nMiddle\nWriting\nBelow";
  expect(kept(was, now, was.length)).toBe(now.indexOf("\nBelow"));
});

test("lines put in right above the cursor's own line: the place goes with its line", () => {
  const was = "Top\nMiddle\nWriting\nEnd";
  const now = "Over\nTop\nMiddle\nAbove\nWriting\nEnd";
  expect(kept(was, now, was.indexOf("Writing"))).toBe(now.indexOf("Writing"));
});

test("a blank line put in right above the words the cursor stands before: the place goes with them", () => {
  expect(kept("Top\nWriting\nEnd", "Top\n\nWriting\nEnd", 4)).toBe(5);
});

test("the cursor inside words rewritten is not the place", () => {
  expect(kept("Top\nWriting\nEnd", "Top!\nWaiting\nEnd", 6)).toBeUndefined();
});
