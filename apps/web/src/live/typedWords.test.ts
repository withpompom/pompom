// The words typed here this session (A3): only they give a line authority to set its own reminder.
import { history, isolateHistory, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { typedIn, typedOver, typedWords } from "./typedWords.ts";

const LINE = "- [ ] call the vet  tomorrow 3pm";
const fresh = () => EditorState.create({ doc: "", extensions: [typedWords, history()] });
const run = (s: EditorState, spec: TransactionSpec) => s.update(spec).state;
/** Type text at a place, one key at a time. */
function type(s: EditorState, at: number, text: string): EditorState {
  for (const [i, ch] of [...text].entries())
    s = run(s, { changes: { from: at + i, insert: ch }, userEvent: "input.type" });
  return s;
}

describe("the words typed here", () => {
  it("counts keys and an input method's text, joined into one run", () => {
    let s = type(fresh(), 0, LINE);
    s = run(s, {
      changes: { from: s.doc.length, insert: " 提醒我" },
      userEvent: "input.type.compose",
    });
    expect(typedIn(s, 0, s.doc.length)).toEqual([[0, s.doc.length]]);
    expect(typedOver(s, 0, s.doc.length)).toBe(true);
  });

  it("never a paste, even inside a typed run, nor text put in by Pompom, an agent or a completion", () => {
    const at = LINE.indexOf("  ") + 1;
    for (const userEvent of ["input.paste", "input.complete", undefined]) {
      let s = type(fresh(), 0, LINE);
      s = run(s, {
        changes: { from: at, insert: "remind me" },
        ...(userEvent ? { userEvent } : {}),
      });
      expect(s.doc.toString()).toBe("- [ ] call the vet remind me tomorrow 3pm");
      expect(typedOver(s, at, at + 9), String(userEvent)).toBe(false);
      // The typed words around it still count.
      expect(typedOver(s, 0, at)).toBe(true);
      expect(typedOver(s, at + 9, s.doc.length)).toBe(true);
    }
  });

  it("not a whole typed line rewritten from outside, nor words an undo puts back", () => {
    let s = type(fresh(), 0, LINE);
    s = run(s, { changes: { from: 0, to: s.doc.length, insert: `${LINE} remind me` } });
    expect(typedOver(s, 0, 1)).toBe(false);
    expect(typedIn(s, 0, s.doc.length)).toEqual([]);

    let t = type(fresh(), 0, `${LINE} remind me`);
    t = run(t, {
      changes: { from: LINE.length, to: t.doc.length },
      userEvent: "delete",
      annotations: isolateHistory.of("full"),
    });
    const back = (() => {
      let out = t;
      undo({ state: t, dispatch: (tr) => (out = tr.state) });
      return out;
    })();
    expect(back.doc.toString()).toBe(`${LINE} remind me`);
    expect(typedOver(back, LINE.length, back.doc.length)).toBe(false);
  });
});
