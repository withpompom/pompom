// The cursor above a divider that starts the note's words (2 December 2026): Enter there opens
// an empty line before the divider with a blank line between, so what is typed next is a paragraph
// of its own and never turns a `---` divider into a heading's underline (review of a-echoes-top,
// 4 December 2026).

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { daysSection } from "./daysSection.ts";
import { focusIn, writing } from "./focus.ts";
import { gapTarget } from "./gapCursor.ts";
import { parsed } from "./parsedForTests.ts";
import { gapAt, setGap } from "./stay.ts";
import { stayDrawn } from "./stayKeys.ts";

const PROPS = "---\ntags: [first]\n---\n";

/** A note being written, the cursor above the line at `at`. */
function atGap(doc: string, at: number): EditorState {
  let state = parsed(
    EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), writing, stayDrawn(true)],
    }),
  );
  state = state.update({ effects: focusIn.of(true) }).state;
  state = state.update({ selection: { anchor: at }, effects: setGap.of(at) }).state;
  expect(state.field(gapAt)).toBe(at);
  expect(gapTarget(state, at)?.kind).toBe("line");
  return state;
}

/** Presses Enter as the editor's keymap takes it; the note after. */
function enter(state: EditorState): EditorState {
  let now = state;
  const view = {
    get state() {
      return now;
    },
    dispatch(spec: TransactionSpec) {
      now = now.update(spec).state;
    },
  };
  const taken = now
    .facet(keymap)
    .flat()
    .filter((b) => b.key === "Enter")
    .some((b) => b.run?.(view as never));
  expect(taken).toBe(true);
  return now;
}

/** Types text at the caret, as the browser does with the cursor above gone. */
function type(state: EditorState, text: string): EditorState {
  const at = state.selection.main.head;
  return state.update({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: "input.type",
  }).state;
}

/** The nodes of a kind in the note's words, past its properties (`from`). */
function count(state: EditorState, from: number, kind: RegExp): number {
  let n = 0;
  syntaxTree(state).iterate({
    from,
    enter: (node) => {
      if (node.from >= from && kind.test(node.name)) n++;
    },
  });
  return n;
}

describe("Enter at the cursor above a divider that starts the words", () => {
  for (const [name, props, rule] of [
    ["a --- divider under properties", PROPS, "---"],
    ["a - - - divider under properties", PROPS, "- - -"],
    ["a *** divider under properties", PROPS, "***"],
    ["a --- divider in a note with no properties", "", "---"],
  ] as const) {
    test(`${name}: what is typed next is a paragraph, the divider stays`, () => {
      const words = `${rule}\n\nAfter.\n`;
      const after = type(enter(atGap(props + words, props.length)), "a");
      const text = after.doc.toString();
      expect(text.startsWith(`${props}a\n`)).toBe(true);
      expect(text.endsWith(`${rule}\n\nAfter.\n`)).toBe(true);
      expect(count(after, props.length, /^HorizontalRule$/)).toBe(1);
      expect(count(after, props.length, /^SetextHeading/)).toBe(0);
    });
  }

  test("a line break typed at the cursor above a --- divider (the guard): a blank line too", () => {
    const state = atGap(`${PROPS}---\n\nAfter.\n`, PROPS.length);
    const after = type(
      state.update({
        changes: { from: PROPS.length, insert: "\n" },
        userEvent: "input",
      }).state,
      "a",
    );
    expect(after.doc.toString()).toBe(`${PROPS}a\n\n---\n\nAfter.\n`);
  });
});

describe("Down or Right from the cursor above the Echoes heading", () => {
  const ECHOES = "---\ndays_section: Echoes from your daily notes\n---\n";
  const SECTION =
    "## Echoes from your daily notes\n\n### Wednesday, 2 December 2026\n\n![[Daily/2026-12-02#^a1]]\n";
  const press = (doc: string, key: string) => {
    let now = EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        writing,
        daysSection("Echoes test.md"),
        stayDrawn(true),
      ],
    });
    now = parsed(now).update({ effects: focusIn.of(true) }).state;
    const at = ECHOES.length;
    now = now.update({ selection: { anchor: at }, effects: setGap.of(at) }).state;
    expect(gapTarget(now, at)?.kind).toBe("line");
    const view = {
      get state() {
        return now;
      },
      dispatch(spec: TransactionSpec) {
        now = now.update(spec).state;
      },
    };
    const taken = now
      .facet(keymap)
      .flat()
      .filter((b) => b.key === key)
      .some((b) => b.run?.(view as never));
    expect(taken).toBe(true);
    return now;
  };
  for (const key of ["ArrowDown", "ArrowRight"]) {
    // The section is read-only, with nothing to write in (29 November 2026).
    test(`${key}: stays above it when nothing of yours follows`, () => {
      const now = press(ECHOES + SECTION, key);
      expect(now.selection.main.head).toBe(ECHOES.length);
      expect(now.field(gapAt)).toBe(ECHOES.length);
    });

    test(`${key}: goes on to your words after it`, () => {
      const now = press(`${ECHOES}${SECTION}\n## Later\n\nMine.\n`, key);
      expect(now.selection.main.head).toBe(now.doc.toString().indexOf("## Later"));
      expect(now.field(gapAt)).toBeNull();
    });
  }
});
