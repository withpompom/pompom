import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { bomHeading } from "./bom.ts";
import {
  drawnRanges,
  inTitleLine,
  keepOffTitle,
  lastPropertyEnd,
  noteTitle,
  propertiesEnd,
  READING,
  rhythm,
  rhythmParse,
  ruleLineMove,
  TITLE_SOURCE,
  titleBefore,
  titleHeld,
  withHeadingMarks,
} from "./rhythm.ts";

/** A long note of many short sections, with a list and a quote now and then (a code block in it would close a fence typed above it). */
function longNote(): string {
  const parts = ["---", "tags: [a]", "---", "", "# A long note", "", "Words at the top.", ""];
  for (let i = 0; parts.join("\n").length < 60_000; i++) {
    parts.push(`## Section ${i + 1}`, "", `Words of section ${i + 1}, 世界模型 and more.`, "");
    if (i % 5 === 0) parts.push("- an item", "- another", "", "> a quote", "");
  }
  return parts.join("\n");
}

const create = (doc: string) =>
  EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), rhythm(READING)] });

/** The drawing, as text: each decoration where it is, with its class or its height. */
function described(set: DecorationSet, to = Number.POSITIVE_INFINITY): string[] {
  const out: string[] = [];
  for (const c = set.iter(); c.value && c.from < to; c.next()) {
    const spec = c.value.spec as { class?: string; attributes?: object; widget?: object };
    const w = spec.widget as { height?: number } | undefined;
    out.push(
      `${c.from}-${c.to} ${spec.class ?? ""} ${JSON.stringify(spec.attributes ?? {})} ${w ? `w${w.height ?? ""}` : ""}`,
    );
  }
  return out;
}

describe("the rhythm's own parse", () => {
  test("a fence typed near the top is drawn at once in the window, and everywhere once idle time finishes the parse", () => {
    let state = create(longNote());
    expect(rhythmParse.whole(state)).toBe(true);
    // The editor's window: the first few thousand characters.
    rhythmParse.see(state, 3000);
    let at = state.doc.line(7).to;
    for (const insert of ["\n", "`", "`", "`"]) {
      state = state.update({ changes: { from: at, insert }, selection: { anchor: at + 1 } }).state;
      at += 1;
    }
    // Everything after the fence is code now, drawn as code in the window.
    const fresh = create(state.doc.toString());
    expect(described(rhythmParse.drawing(state), 6000)).toEqual(
      described(rhythmParse.drawing(fresh), 6000),
    );
    // Taken away again: the rest of the note reads as before, but parsing all of it waits.
    state = state.update({
      changes: { from: at - 1, to: at },
      selection: { anchor: at - 1 },
    }).state;
    expect(rhythmParse.whole(state)).toBe(false);
    const again = create(state.doc.toString());
    expect(described(rhythmParse.drawing(state), 5000)).toEqual(
      described(rhythmParse.drawing(again), 5000),
    );
    expect(described(rhythmParse.drawing(state))).not.toEqual(
      described(rhythmParse.drawing(again)),
    );
    // Typing on while it waits keeps the window right.
    state = state.update({
      changes: { from: at - 1, insert: "x" },
      selection: { anchor: at },
    }).state;
    expect(described(rhythmParse.drawing(state), 5000)).toEqual(
      described(rhythmParse.drawing(create(state.doc.toString())), 5000),
    );
    // Idle time finishes the parse: the whole note is drawn as a fresh editor draws it.
    state = state.update(rhythmParse.finish(state)).state;
    expect(rhythmParse.whole(state)).toBe(true);
    expect(described(rhythmParse.drawing(state))).toEqual(
      described(rhythmParse.drawing(create(state.doc.toString()))),
    );
  });

  test("idle time keeps its progress through steady typing: after a fence near the top, the whole note is drawn right in the end", () => {
    // Code blocks all the way down: a fence typed at the top turns each of them inside out.
    const parts = ["# A long note", "", "Words at the top.", ""];
    for (let i = 0; parts.join("\n").length < 60_000; i++) {
      parts.push(`## Section ${i + 1}`, "", `Words of section ${i + 1}, 世界模型.`, "");
      if (i % 3 === 0) parts.push("```", `code ${i}`, "```", "");
    }
    let state = create(parts.join("\n"));
    rhythmParse.see(state, 3000);
    let at = state.doc.line(3).to;
    for (const insert of ["\n", "`", "`", "`"]) {
      state = state.update({ changes: { from: at, insert }, selection: { anchor: at + 1 } }).state;
      at += 1;
    }
    expect(rhythmParse.whole(state)).toBe(false);
    // A letter, then a pause too short to parse the rest of the note from where the window ends.
    const idle = rhythmParse.idle();
    let done: ReturnType<typeof idle.run> = null;
    for (let key = 0; key < 200 && !done; key++) {
      done = idle.run(state, 40);
      if (done) break;
      const tr = state.update({
        changes: { from: at, insert: "p" },
        selection: { anchor: at + 1 },
      });
      at += 1;
      state = tr.state;
      idle.changed(tr);
    }
    expect(done).not.toBeNull();
    state = state.update(done ?? {}).state;
    expect(rhythmParse.whole(state)).toBe(true);
    expect(described(rhythmParse.drawing(state))).toEqual(
      described(rhythmParse.drawing(create(state.doc.toString()))),
    );
  });

  test("a parse finished for an older text is not used", () => {
    let state = create(longNote());
    rhythmParse.see(state, 3000);
    const at = state.doc.line(7).to;
    state = state.update({ changes: { from: at, insert: "\n```" } }).state;
    state = state.update({ changes: { from: at + 3, to: at + 4 } }).state;
    expect(rhythmParse.whole(state)).toBe(false);
    const late = rhythmParse.finish(state);
    state = state.update({ changes: { from: at, insert: "y" } }).state;
    state = state.update(late).state;
    expect(described(rhythmParse.drawing(state), 5000)).toEqual(
      described(rhythmParse.drawing(create(state.doc.toString())), 5000),
    );
  });

  test("an editor without a window parses the whole note in each change", () => {
    let state = create(longNote());
    const at = state.doc.line(7).to;
    state = state.update({ changes: { from: at, insert: "\n```" } }).state;
    state = state.update({ changes: { from: at + 3, to: at + 4 } }).state;
    expect(rhythmParse.whole(state)).toBe(true);
    expect(described(rhythmParse.drawing(state))).toEqual(
      described(rhythmParse.drawing(create(state.doc.toString()))),
    );
  });
});

describe("a change taken in as one span over several blocks (19 November 2026)", () => {
  test("ids added at two paragraphs' ends, in one span with a rule between, are drawn as a fresh note is; the rule never stretches over the blocks between", () => {
    const before =
      "* [ ] A task\n* [ ] Another task\n\n---\n\nA paragraph between.\n\nThe last one here.\n";
    const after = before
      .replace("* [ ] A task\n", "* [ ] A task ^f-abcd\n")
      .replace("The last one here.\n", "The last one here. ^f-efgh\n");
    let state = create(before);
    // One change from the first difference to the last, the line count the same: as an editor
    // took in a change made elsewhere before it went line by line.
    const from = before.indexOf("\n");
    const to = before.lastIndexOf("\n");
    state = state.update({
      changes: { from, to, insert: after.slice(from, after.lastIndexOf("\n")) },
    }).state;
    expect(state.doc.toString()).toBe(after);
    expect(described(rhythmParse.drawing(state))).toEqual(
      described(rhythmParse.drawing(create(after))),
    );
  });
});

describe("the title line kept off (docs/links-drawn-plan.md, card T)", () => {
  const titled = (doc: string, on = true, at = doc.length) =>
    EditorState.create({
      doc,
      selection: { anchor: at },
      extensions: [
        markdown({ base: markdownLanguage }),
        rhythm(READING),
        noteTitle.of("Ideas"),
        keepOffTitle.of(on),
      ],
    });
  const doc = "# Ideas\n\nWords here.";
  const words = doc.indexOf("Words");

  test("Cmd-Up, a click above the first line and a move onto it stop at the start of the words", () => {
    const s = titled(doc);
    expect(
      s.update({ selection: { anchor: 0 }, userEvent: "select" }).state.selection.main.head,
    ).toBe(words);
    expect(
      s.update({ selection: { anchor: 3 }, userEvent: "select.pointer" }).state.selection.main.head,
    ).toBe(words);
    // A selection from the words up onto it ends at their start.
    const sel = s.update({ selection: { anchor: doc.length, head: 2 }, userEvent: "select" }).state
      .selection.main;
    expect([sel.anchor, sel.head]).toEqual([doc.length, words]);
    // After the properties too.
    const props = "---\na: 1\n---\n# Ideas\n\nWords here.";
    const p = titled(props).update({ selection: { anchor: 0 }, userEvent: "select" }).state;
    expect(p.selection.main.head).toBe(props.indexOf("Words"));
  });

  test("with the piece off, or no words below the title, the cursor may stand on it as before", () => {
    expect(titled(doc, false).update({ selection: { anchor: 0 } }).state.selection.main.head).toBe(
      0,
    );
    expect(titled("# Ideas\n").update({ selection: { anchor: 3 } }).state.selection.main.head).toBe(
      3,
    );
    // A different first heading is words like any other.
    expect(
      titled("# Other\n\nWords").update({ selection: { anchor: 3 } }).state.selection.main.head,
    ).toBe(3);
  });

  test("undo that would put the cursor on it puts it at the start of the words", () => {
    const s = titled(doc);
    const tr = s.update({
      changes: { from: words, insert: "a " },
      selection: { anchor: 2 },
      userEvent: "undo",
    });
    expect(tr.state.selection.main.head).toBe(words);
  });

  test("the writer's own typing is never moved: a title line just written folds once left", () => {
    const s = titled("# Idea\n\nWords here.", true, 6);
    const typed = s.update({
      changes: { from: 6, insert: "s" },
      selection: { anchor: 7 },
      userEvent: "input.type",
    }).state;
    expect(typed.selection.main.head).toBe(7);
    // Moving within the line, standing on it, stays.
    expect(
      typed.update({ selection: { anchor: 2 }, userEvent: "select" }).state.selection.main.head,
    ).toBe(2);
    // Leaving it and coming back is kept off.
    const left = typed.update({ selection: { anchor: words }, userEvent: "select" }).state;
    expect(
      left.update({ selection: { anchor: 2 }, userEvent: "select" }).state.selection.main.head,
    ).toBe(words);
  });

  test("Backspace at the start of the words never joins them into the title line", () => {
    const close = "# Ideas\nWords";
    const s = titled(close, true, 8);
    const tr = s.update({
      changes: { from: 7, to: 8 },
      selection: { anchor: 7 },
      userEvent: "delete.backward",
    });
    expect(tr.state.doc.toString()).toBe(close);
    expect(tr.state.selection.main.head).toBe(8);
    // A blank line between goes first, as written; then it stops.
    const s2 = titled(doc, true, words);
    const one = s2.update({
      changes: { from: 8, to: 9 },
      selection: { anchor: 8 },
      userEvent: "delete.backward",
    }).state;
    expect(one.doc.toString()).toBe("# Ideas\nWords here.");
    const two = one.update({
      changes: { from: 7, to: 8 },
      selection: { anchor: 7 },
      userEvent: "delete.backward",
    }).state;
    expect(two.doc.toString()).toBe("# Ideas\nWords here.");
  });

  test("select all and type, Cut or Delete over everything keep the title line", () => {
    const s = titled(doc, true, words).update({ selection: { anchor: 0, head: doc.length } }).state;
    const typed = s.update({
      changes: { from: 0, to: doc.length, insert: "x" },
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe("# Ideas\nx");
    expect(typed.selection.main.head).toBe(9);
    const cut = s.update({ changes: { from: 0, to: doc.length }, userEvent: "delete.cut" }).state;
    expect(cut.doc.toString()).toBe("# Ideas\n");
    expect(cut.selection.main.head).toBe(8);
    // Pompom's own changes pass.
    expect(
      s.update({ changes: { from: 0, to: doc.length, insert: "y" } }).state.doc.toString(),
    ).toBe("y");
    // With the piece off, as before.
    const off = titled(doc, false).update({ selection: { anchor: 0, head: doc.length } }).state;
    expect(
      off
        .update({ changes: { from: 0, to: doc.length, insert: "x" }, userEvent: "input.type" })
        .state.doc.toString(),
    ).toBe("x");
  });

  test("Show the source on the first block puts the cursor on the title line, shown as written", () => {
    const s = titled(doc, true, words);
    expect(titleBefore(s, words)).toEqual({ from: 0, to: 7 });
    expect(titleBefore(s, words + 3)).toEqual({ from: 0, to: 7 });
    expect(titleBefore(titled(`${doc}\n\nMore.`), doc.length + 2)).toBeNull();
    expect(titleBefore(titled(doc, false), words)).toBeNull();
    const shown = s.update({ selection: { anchor: 7 }, userEvent: TITLE_SOURCE }).state;
    expect(shown.selection.main.head).toBe(7);
    // Standing there, the writer may edit it; leaving it folds it and keeps the cursor off again.
    const typed = shown.update({
      changes: { from: 7, insert: "!" },
      selection: { anchor: 8 },
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe("# Ideas!\n\nWords here.");
  });

  test("a cursor that only starts on it (a new editor's, a kept place) is kept off at the first move", () => {
    const s = titled(doc, true, 0);
    expect(s.field(titleHeld)).toBe(false);
    expect(
      s.update({ selection: { anchor: 2 }, userEvent: "select" }).state.selection.main.head,
    ).toBe(words);
    // Pompom's own change that maps the cursor onto it (a reload from disk) is kept off too.
    const at = titled(doc, true, words);
    const reload = at.update({
      changes: { from: 0, to: doc.length, insert: doc },
      selection: { anchor: 0 },
    });
    expect(reload.state.selection.main.head).toBe(words);
  });

  test("select all never unfolds it; Show the source holds it until the cursor leaves", () => {
    const all = titled(doc, true, words).update({
      selection: { anchor: 0, head: doc.length },
    }).state;
    expect(all.field(titleHeld)).toBe(false);
    const shown = all.update({ selection: { anchor: 7 }, userEvent: TITLE_SOURCE }).state;
    expect(shown.field(titleHeld)).toBe(true);
    const left = shown.update({ selection: { anchor: words }, userEvent: "select" }).state;
    expect(left.field(titleHeld)).toBe(false);
  });

  test("Alt-Up on the words just under it moves nothing; a pair typed over everything keeps its caret", () => {
    const close = "# Ideas\nWords";
    const s = titled(close, true, 10);
    const moved = s.update({
      changes: [
        { from: 0, to: 8 },
        { from: close.length, insert: "\n# Ideas" },
      ],
      selection: { anchor: 2 },
      userEvent: "move.line",
    }).state;
    expect(moved.doc.toString()).toBe(close);
    const all = titled(doc, true, words).update({
      selection: { anchor: 0, head: doc.length },
    }).state;
    const pair = all.update({
      changes: { from: 0, to: doc.length, insert: "()" },
      selection: { anchor: 1 },
      userEvent: "input.type",
    }).state;
    expect(pair.doc.toString()).toBe("# Ideas\n()");
    expect(pair.selection.main.head).toBe(9);
  });

  test("keys from a cursor that only started on it go where the words start", () => {
    const s = titled(doc, true, 7);
    const typed = s.update({
      changes: { from: 7, insert: "!" },
      selection: { anchor: 8 },
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe("# Ideas\n\n!Words here.");
    expect(typed.selection.main.head).toBe(words + 1);
    expect(typed.field(titleHeld)).toBe(false);
  });

  test("select all leaves the line folded in the drawing; one rule says what is in the line", () => {
    const folded = (st: EditorState) =>
      described(rhythmParse.drawing(st)).some((d) => d.startsWith("0-7 "));
    const s = titled(doc, true, words);
    expect(folded(s)).toBe(true);
    const all = s.update({ selection: { anchor: 0, head: doc.length } }).state;
    expect(folded(all)).toBe(true);
    // Shown as written while the writer stands on it.
    expect(folded(all.update({ selection: { anchor: 7 }, userEvent: TITLE_SOURCE }).state)).toBe(
      false,
    );
    const t = { from: 0, to: 7 };
    expect(inTitleLine(t, 2, 4)).toBe(true);
    expect(inTitleLine(t, 5, 12)).toBe(true); // across its end
    expect(inTitleLine(t, 7, 8)).toBe(true); // its line break
    expect(inTitleLine(t, 8, 9)).toBe(false);
  });
});

describe("a block's words selected whole, and more, take its marker (25 November 2026)", () => {
  const md = (doc: string) =>
    EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage, extensions: [bomHeading] })],
    });
  const s = md("# Project\n\n## Checks\n\nWords.\n");
  test("from just after a heading's marks past its line: the marks join, either way", () => {
    expect(withHeadingMarks(s, 2, 20)).toEqual([0, 20]);
    expect(withHeadingMarks(s, 20, 2)).toEqual([20, 0]);
    expect(withHeadingMarks(s, 1, 20)).toEqual([0, 20]);
    expect(withHeadingMarks(s, 14, 26)).toEqual([11, 26]);
  });
  test("within the line (a double click on a one-word heading), a cursor, or inside the words: as it is", () => {
    expect(withHeadingMarks(s, 2, 9)).toEqual([2, 9]);
    expect(withHeadingMarks(s, 2, 5)).toEqual([2, 5]);
    expect(withHeadingMarks(s, 2, 2)).toEqual([2, 2]);
    expect(withHeadingMarks(s, 3, 20)).toEqual([3, 20]);
    expect(withHeadingMarks(s, 23, 26)).toEqual([23, 26]);
  });
  test("a quote's line, a heading in a quote, and a byte order mark kept out", () => {
    expect(withHeadingMarks(md("> a quote\n> more\n"), 2, 16)).toEqual([0, 16]);
    expect(withHeadingMarks(md("> # Title\n> more\n"), 4, 15)).toEqual([0, 15]);
    expect(withHeadingMarks(md("\uFEFF# Title\n\nWords\n"), 3, 12)).toEqual([1, 12]);
  });
  test("a code block's # or > lines never", () => {
    const code = md("```sh\n# install deps\n> npm i\n```\n");
    expect(withHeadingMarks(code, 8, 25)).toEqual([8, 25]);
    expect(withHeadingMarks(code, 23, 33)).toEqual([23, 33]);
    expect(withHeadingMarks(md("Words.\n\n    > x\n    more\n"), 14, 24)).toEqual([14, 24]);
  });
});

describe("code as a list item's first block (30 November 2026)", () => {
  const at = (doc: string) => {
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdown({ base: markdownLanguage }), rhythm(READING)],
    });
    return described(rhythmParse.drawing(state));
  };

  test("the fence after the marker is shut at rest: only the fence's words go, the marker stays; the item's indent hangs", () => {
    const d = at("- ```js\n  const a = 1;\n  ```\n\nAfter.\n");
    expect(d.some((x) => x.startsWith("0-0 ") && x.includes("cm-lp-fence-shut"))).toBe(true);
    // The fence's words (2-7), not the marker (0-2).
    expect(d).toContain("2-7  {} ");
    expect(d.some((x) => x.startsWith("0-7 "))).toBe(false);
    // The item's two spaces before the code, out of the flow; the box drawn from the item's indent.
    expect(d.some((x) => x.startsWith("8-10 cm-lp-hangmark cm-lp-lead"))).toBe(true);
    expect(d.some((x) => x.startsWith("8-8 ") && x.includes('"--li-indent: 24px"'))).toBe(true);
  });

  test("backticks in indented code after a marker are words, never a fence shut away", () => {
    const d = at("-     ```js\n      text\n\nAfter.\n");
    expect(d.some((x) => x.includes("cm-lp-fence-shut"))).toBe(false);
    expect(d.some((x) => x.startsWith("6-11 "))).toBe(false);
  });

  test("backticks at the edges of indented code later in an item are words, never a fence", () => {
    const d = at("- words\n\n      ```js\n      text\n      ```\n\nAfter.\n");
    expect(d.some((x) => x.includes("cm-lp-fence"))).toBe(false);
  });

  test("indented code later in an item: the item's indent and the code's own mark hang out of the flow", () => {
    // "- words\n" is 8 characters and the blank line 1: the code's first line starts at 9.
    const d = at("- words\n\n      code\n      more\n\nAfter.\n");
    expect(d.some((x) => x.startsWith("9-15 cm-lp-hangmark cm-lp-lead"))).toBe(true);
    expect(d.some((x) => x.startsWith("20-26 cm-lp-hangmark cm-lp-lead"))).toBe(true);
  });

  test("an item's indent is counted in columns: of two tabs, only the item's one hangs", () => {
    const d = at("-\t```js\n\t\tfoo\n\t```\n\nAfter.\n");
    expect(d.some((x) => x.startsWith("8-9 cm-lp-hangmark cm-lp-lead"))).toBe(true);
    expect(d.some((x) => x.startsWith("8-10 cm-lp-hangmark cm-lp-lead"))).toBe(false);
  });
});

describe("a rule right under the properties (found-by: user 2026-12-10 product leading-rule-caret)", () => {
  // The user's Today note: Pompom's own id property, then his rule, a heading and a list.
  const TEXT = "---\nid: f6f99fx3nv\n---\n---\n\n# [[Harness]] optimization\n\n- first point\n";
  const ruleLine = TEXT.indexOf("---\n\n#");

  test("is drawn as a rule in place of its line while the cursor is elsewhere", () => {
    const s = create(TEXT).update({ selection: { anchor: TEXT.indexOf("first") } }).state;
    expect(drawnRanges(s)).toContainEqual({ from: ruleLine, to: ruleLine + 3 });
  });

  test("Backspace at its start takes the rule and leaves the properties as written", () => {
    const s = create(TEXT);
    const tr = s.update({
      changes: { from: ruleLine - 1, to: ruleLine },
      selection: { anchor: ruleLine - 1 },
      userEvent: "delete.backward",
    });
    expect(tr.state.doc.toString()).toBe(TEXT.replace("---\n---\n", "---\n"));
    // The cursor stays at the top of the words, never inside the properties.
    expect(tr.state.selection.main.head).toBeGreaterThanOrEqual(ruleLine);
    expect(tr.state.selection.main.head).toBeLessThanOrEqual(ruleLine + 1);
    // Anywhere else under the properties the join is still refused: the words stay where they are.
    const words = "---\nid: f6f99fx3nv\n---\nWords.\n";
    const w = create(words).update({
      changes: { from: words.indexOf("Words") - 1, to: words.indexOf("Words") },
      selection: { anchor: words.indexOf("Words") - 1 },
      userEvent: "delete.backward",
    });
    expect(w.state.doc.toString()).toBe(words);
  });

  test("Home and End stay on a rule's own line, with Shift too, and other lines are left to the editor", () => {
    const at = (doc: string, anchor: number) => create(doc).update({ selection: { anchor } }).state;
    const go = (s: EditorState, forward: boolean, extend = false) => {
      // Elsewhere the editor decides: here, the note's start.
      const spec = ruleLineMove(s, forward, extend, () => EditorSelection.cursor(0));
      const r = spec && s.update(spec).state.selection.ranges;
      return r?.flatMap((x) => [x.anchor, x.head]);
    };
    const s = at(TEXT, ruleLine + 2);
    expect(go(s, false)).toEqual([ruleLine, ruleLine]);
    expect(go(s, true)).toEqual([ruleLine + 3, ruleLine + 3]);
    expect(go(s, false, true)).toEqual([ruleLine + 2, ruleLine]);
    expect(go(at(TEXT, TEXT.indexOf("first")), false)).toBeUndefined();
    // Dashes in code are no rule.
    expect(go(at("```\n---\n```\n", 5), false)).toBeUndefined();
    // An indented rule: the dashes' start first, then the line's, as on any indented line.
    const inItem = "- a\n\n  ---\n";
    expect(go(at(inItem, 9), false)).toEqual([7, 7]);
    expect(go(at(inItem, 7), false)).toEqual([5, 5]);
    // Far down a long note, which is read a part at a time.
    const long = `${"words and more words ".repeat(400)}\n\n---\n\nend`;
    const far = EditorState.create({
      doc: long,
      selection: { anchor: long.indexOf("---") + 2 },
      extensions: [markdown({ base: markdownLanguage })],
    });
    expect(go(far, false)).toEqual([long.indexOf("---"), long.indexOf("---")]);
    // Several cursors: each on a rule stays on its line, the others go where the editor takes them.
    const two = EditorState.create({
      doc: "Above\n\n---\n\nBelow",
      selection: EditorSelection.create([EditorSelection.cursor(9), EditorSelection.cursor(14)], 1),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ base: markdownLanguage }),
      ],
    });
    expect(go(two, true)).toEqual([0, 0, 10, 10]);
  });

  test("Backspace before an indented line of code there takes none of it", () => {
    for (const code of ["    ---\n    code\n", "\t---\n\tcode\n", ">     ---\n>     code\n"]) {
      const doc = `---\nid: 1\n---\n${code}`;
      const at = doc.length - code.length;
      const tr = create(doc).update({
        changes: { from: at - 1, to: at },
        selection: { anchor: at - 1 },
        userEvent: "delete.backward",
      });
      expect(tr.state.doc.toString()).toBe(doc);
    }
  });
});

describe("the properties' end in a file with Windows line ends (Gemini's review, 14 December 2026)", () => {
  const PROPS = "---\r\nid: 1\r\na: 2\r\nb: 3\r\n---\r\n";
  const windows = (doc: string) =>
    EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        rhythm(READING),
        EditorState.lineSeparator.of("\r\n"),
      ],
    });

  test("is counted as the editor counts places", () => {
    const s = windows(`${PROPS}Words.\r\n`);
    expect(propertiesEnd(s)).toBe(s.doc.toString().indexOf("Words."));
  });

  // Edit properties put the cursor on the closing --- there, and what was typed broke the block.
  // Found by an outside read of the code (OpenAI, 19 December 2026).
  test.each([
    ["Windows line ends", `${PROPS}Words.\r\n`],
    ["nothing under them", PROPS],
    ["no line end after the closing ---", PROPS.trimEnd()],
  ])("the last property's line ends before the closing ---: %s", (_, doc) => {
    const s = windows(doc);
    expect(s.doc.lineAt(lastPropertyEnd(s)).text).toBe("b: 3");
    expect(lastPropertyEnd(s)).toBe(s.doc.toString().indexOf("b: 3") + 4);
  });

  test("words right under them can be changed", () => {
    const s = windows(`${PROPS}Words.\r\n`);
    const at = s.doc.toString().indexOf("Words.");
    const tr = s.update({ changes: { from: at + 1, to: at + 2 }, userEvent: "delete.backward" });
    expect(tr.state.sliceDoc()).toBe(`${PROPS}Wrds.\r\n`);
  });
});
