import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { drawnEdit, type Hit } from "./clicks.ts";
import { openedLink } from "./focus.ts";
import {
  copiedSlice,
  deleteWord,
  forgetKey,
  linkFilter,
  linksDrawn,
  linksIn,
  normaliseCaret,
  noteKey,
  titleSelected,
} from "./linkEdges.ts";
import { webLink } from "./selectionBar.ts";

// docs/links-drawn-plan.md, sections 4.1 to 4.3: the helper, the normaliser and the rewriter,
// on text. `^` marks the caret; `{`...`}` a selection.
const stateOf = (marked: string) => {
  const open = marked.indexOf("{");
  let doc = marked;
  let selection: EditorSelection;
  if (open >= 0) {
    const close = marked.indexOf("}");
    doc = marked.slice(0, open) + marked.slice(open + 1, close) + marked.slice(close + 1);
    selection = EditorSelection.single(open, close - 1);
  } else {
    // `¦` marks the caret where the text holds a `^` of its own (a footnote).
    const mark = marked.includes("¦") ? "¦" : "^";
    const at = marked.indexOf(mark);
    doc = marked.replace(mark, "");
    selection = EditorSelection.create([EditorSelection.cursor(at)]);
  }
  const state = EditorState.create({
    doc,
    selection,
    extensions: [markdown({ base: markdownLanguage }), linksDrawn.of(true), linkFilter, openedLink],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
};
const show = (s: EditorState) => {
  const r = s.selection.main;
  const d = s.doc.toString();
  return r.empty
    ? `${d.slice(0, r.head)}^${d.slice(r.head)}`
    : `${d.slice(0, r.from)}{${d.slice(r.from, r.to)}}${d.slice(r.to)}`;
};
/** A key's change as the editor makes it: the user event, the change and where the caret ends. */
const act = (
  s: EditorState,
  spec: {
    changes?: { from: number; to?: number; insert?: string };
    userEvent: string;
    anchor?: number;
  },
) =>
  s.update({
    ...(spec.changes ? { changes: spec.changes } : {}),
    ...(spec.anchor !== undefined ? { selection: { anchor: spec.anchor } } : {}),
    userEvent: spec.userEvent,
  }).state;
const typeAt = (s: EditorState, at: number, text: string) =>
  act(s, {
    changes: { from: at, insert: text },
    userEvent: "input.type",
    anchor: at + text.length,
  });
const backspace = (s: EditorState) => {
  const h = s.selection.main.head;
  return act(s, { changes: { from: h - 1, to: h }, userEvent: "delete.backward", anchor: h - 1 });
};
const del = (s: EditorState) => {
  const h = s.selection.main.head;
  return act(s, { changes: { from: h, to: h + 1 }, userEvent: "delete.forward", anchor: h });
};
const move = (s: EditorState, to: number) => act(s, { userEvent: "select", anchor: to });

describe("the links on a line, from the text and its syntax", () => {
  it("finds both kinds with their drawn words, and skips code, embeds and footnotes", () => {
    const s = stateOf(
      "See [the arm](https://a.b) and [[Projects/Robot arm|arm]], `[[x]]` ![[p.png]] [^1]^",
    );
    const l = linksIn(s, 0, 0).map((l) => [l.kind, s.sliceDoc(l.titleFrom, l.titleTo), l.whole]);
    expect(l).toEqual([
      ["md", "the arm", false],
      ["wiki", "arm", false],
    ]);
  });
  it("draws a bare wikilink by its note's name; a day or a heading link is one piece", () => {
    const s = stateOf("[[Projects/Robot arm build]] [[Daily/2026-11-17]] [[Tea#Green]]^");
    const l = linksIn(s, 0, 0);
    expect(l.map((l) => [s.sliceDoc(l.titleFrom, l.titleTo), l.whole, l.bare])).toEqual([
      ["Robot arm build", false, "Projects/Robot arm build"],
      ["[[Daily/2026-11-17]]", true, undefined],
      ["[[Tea#Green]]", true, undefined],
    ]);
  });
});

describe("the cursor at a link's edges (section 4.2)", () => {
  const doc = "ab [cat](u) cd^";
  // [ at 3, title 4..7, ](u) 7..11
  it("a step right from before the link lands after its first letter; left from after it, before its last", () => {
    const s = stateOf(doc);
    expect(normaliseCaret(s, 4, 3)).toBe(5);
    expect(normaliseCaret(s, 7, 11)).toBe(6);
    expect(normaliseCaret(s, 10, 11)).toBe(6);
  });
  it("from inside, the inner edges are the outer ones: the cursor at an edge is outside", () => {
    const s = stateOf(doc);
    expect(normaliseCaret(s, 4, 5)).toBe(3);
    expect(normaliseCaret(s, 7, 6)).toBe(11);
    // A click on a hidden piece: the nearer edge.
    expect(normaliseCaret(s, 9, null)).toBe(11);
    expect(normaliseCaret(s, 4, null)).toBe(3);
  });
  it("steps by whole characters: an emoji or a Chinese character is never split", () => {
    const s = stateOf("[😀猫](u)^");
    expect(normaliseCaret(s, 1, 0)).toBe(3);
    expect(normaliseCaret(s, 4, 8)).toBe(3);
  });
  it("a cursor move through the filter does the same", () => {
    let s = stateOf("ab ^[cat](u) cd");
    s = move(s, 4);
    expect(show(s)).toBe("ab [c^at](u) cd");
    s = move(s, 4);
    expect(show(s)).toBe("ab ^[cat](u) cd");
  });
  it("a selection keeps its ends, a selection of exactly the title included", () => {
    const s = stateOf("ab [{cat}](u) cd");
    expect(show(move(s, 0))).toBe("^ab [cat](u) cd");
    const t = s.update({ selection: EditorSelection.single(4, 7), userEvent: "select" }).state;
    expect(show(t)).toBe("ab [{cat}](u) cd");
  });
});

describe("typing and deleting at a link (section 4.3; cards E, D and W)", () => {
  it("typing at either edge goes outside the link, even where the browser puts it inside (E)", () => {
    let s = stateOf("ab [cat](u)^ cd");
    // The browser types at the title's end, before the hidden `](u)`.
    s = act(s, { changes: { from: 7, insert: "s" }, userEvent: "input.type", anchor: 8 });
    expect(show(s)).toBe("ab [cat](u)s^ cd");
    s = stateOf("ab ^[cat](u) cd");
    s = act(s, { changes: { from: 4, insert: "x" }, userEvent: "input.type", anchor: 5 });
    expect(show(s)).toBe("ab x^[cat](u) cd");
    // Between its letters, as any words.
    s = stateOf("ab [c^at](u) cd");
    expect(show(typeAt(s, 5, "o"))).toBe("ab [co^at](u) cd");
  });
  it("Backspace after a link deletes its last letter; Delete before it, its first", () => {
    expect(show(backspace(stateOf("ab [cat](u)^ cd")))).toBe("ab [ca](u)^ cd");
    expect(show(del(stateOf("ab ^[cat](u) cd")))).toBe("ab ^[at](u) cd");
    expect(show(backspace(stateOf("[[Note|arm]]^")))).toBe("[[Note|ar]]^");
  });
  it("the last letter: the first press selects the whole link, the second deletes it (D)", () => {
    let s = backspace(stateOf("ab [c](u)^ cd"));
    expect(show(s)).toBe("ab {[c](u)} cd");
    s = act(s, { changes: { from: 3, to: 9 }, userEvent: "delete.backward", anchor: 3 });
    expect(show(s)).toBe("ab ^ cd");
    expect(show(backspace(stateOf("[[茶]]^")))).toBe("{[[茶]]}");
  });
  it("a selection of exactly the title: typing replaces its words, deleting takes the link", () => {
    let s = stateOf("ab [{cat}](u) cd");
    s = act(s, { changes: { from: 4, to: 7, insert: "dog" }, userEvent: "input.type", anchor: 7 });
    expect(show(s)).toBe("ab [dog^](u) cd");
    // Typing on, the words go on inside the title.
    expect(show(typeAt(s, 7, "s"))).toBe("ab [dogs^](u) cd");
    s = stateOf("ab [{cat}](u) cd");
    s = act(s, { changes: { from: 4, to: 7 }, userEvent: "delete.backward", anchor: 4 });
    expect(show(s)).toBe("ab ^ cd");
  });
  it("a selection over words and part of a title deletes what it covers of each", () => {
    let s = stateOf("a{b [ca}t](u) cd");
    s = act(s, { changes: { from: 1, to: 6 }, userEvent: "delete.backward", anchor: 1 });
    expect(show(s)).toBe("a^[t](u) cd");
  });
  it("a link with no words of its own gets its own words, still to the same note (W)", () => {
    expect(show(backspace(stateOf("[[Tea]]^")))).toBe("[[Tea|Te]]^");
    let s = stateOf("[[Projects/Robot arm]]^");
    // Typing between its letters: after "Robot".
    s = act(s, { changes: { from: 16, insert: "ic" }, userEvent: "input.type", anchor: 18 });
    expect(show(s)).toBe("[[Projects/Robot arm|Robotic^ arm]]");
  });
  it("Pompom's own edits, undo and an input method's composing pass untouched", () => {
    const s = stateOf("ab [cat](u)^ cd");
    const own = s.update({ changes: { from: 7, insert: "s" }, userEvent: "input.type.compose" });
    expect(own.state.doc.toString()).toBe("ab [cats](u) cd");
  });
});

describe("escapes, several cursors, a word at a time and copying (section 4.3)", () => {
  it("an escaping backslash and its letter are deleted as one letter", () => {
    expect(show(backspace(stateOf("[ab\\*](u)^")))).toBe("[ab](u)^");
    // Inside the title, Backspace after the escaped letter and Delete before its backslash.
    expect(show(backspace(stateOf("[a\\*^b](u)")))).toBe("[a^b](u)");
    expect(show(del(stateOf("[a^\\*b](u)")))).toBe("[a^b](u)");
  });
  it("a bracket typed into a title is escaped; into a wikilink's words it goes after the link", () => {
    expect(show(typeAt(stateOf("[a^b](u)"), 2, "]"))).toBe("[a\\]^b](u)");
    expect(show(typeAt(stateOf("[a^b](u)"), 2, "\\"))).toBe("[a\\\\^b](u)");
    expect(show(typeAt(stateOf("[[N|a^b]]"), 5, "|"))).toBe("[[N|ab]]|^");
  });
  it("with several cursors, each change is rewritten alike", () => {
    let s = EditorState.create({
      doc: "[cat](u) and [[Tea]]",
      selection: EditorSelection.create([EditorSelection.cursor(8), EditorSelection.cursor(20)]),
      extensions: [
        markdown({ base: markdownLanguage }),
        EditorState.allowMultipleSelections.of(true),
        linksDrawn.of(true),
        linkFilter,
      ],
    });
    ensureSyntaxTree(s, s.doc.length, 5000);
    s = s.update({
      changes: [
        { from: 7, to: 8 },
        { from: 19, to: 20 },
      ],
      userEvent: "delete.backward",
    }).state;
    expect(s.doc.toString()).toBe("[ca](u) and [[Tea|Te]]");
    expect(s.selection.ranges.map((r) => r.head)).toEqual([7, 22]);
  });
  it("Alt-Backspace takes the title's last word and stops at the link's edge", () => {
    const run = (marked: string, forward = false) => {
      let s = stateOf(marked);
      const view = {
        get state() {
          return s;
        },
        dispatch(...specs: TransactionSpec[]) {
          s = s.update(...specs).state;
        },
      };
      deleteWord(forward)(view as never);
      return show(s);
    };
    expect(run("say [robot arm](u)^")).toBe("say [robot ](u)^");
    expect(run("say ^[robot arm](u)", true)).toBe("say ^[ arm](u)");
    expect(run("[[Robot arm]]^")).toBe("[[Robot arm|Robot ]]^");
    // The last word selects the link first (card D).
    expect(run("say [arm](u)^")).toBe("say {[arm](u)}");
  });
  it("a copy over a whole link is its Markdown; over part of its title, only the words", () => {
    const s = stateOf("say [ro\\*bot](u) [[N|arm]] now");
    const at = (t: string) => s.doc.toString().indexOf(t);
    expect(copiedSlice(s, 0, at(" now"))).toBe("say [ro\\*bot](u) [[N|arm]]");
    expect(copiedSlice(s, 0, at("bot") + 1)).toBe("say ro*b");
    expect(copiedSlice(s, at("rm"), s.doc.length)).toBe("rm now");
  });
});

describe("round 1 review: edges, Shift-arrows, whole pieces, graphemes, pastes, drops", () => {
  const change = (
    marked: string,
    c: { from: number; to: number; insert?: string },
    userEvent = "input.type",
  ) =>
    show(
      act(stateOf(marked), {
        changes: c,
        userEvent,
        anchor: c.from + (c.insert?.length ?? 0),
      }),
    );
  it("a change reaching a link's edge never leaves a broken or empty link", () => {
    expect(change("{[ab](u) cd}", { from: 0, to: 10 }, "delete.selection")).toBe("^");
    expect(change("{x [ab](u)}", { from: 0, to: 9 }, "delete.selection")).toBe("^");
    expect(change("{[ab](u) cd}", { from: 0, to: 10, insert: "x" })).toBe("x^");
    // Shift-End from inside the title, the link ending the line: only words are selected, so
    // what is typed replaces them, in the link (as a URL pasted over part of a link's words, 9 November 2026; changed 18 November, it went after the link).
    expect(change("[a{b](u)}", { from: 2, to: 7, insert: "x" })).toBe("[ax^](u)");
    expect(change("[a{b](u)}", { from: 2, to: 7 }, "delete.selection")).toBe("[a](u)^");
    // Shift-Home from inside the title, the link starting the line.
    expect(change("{[a}b](u)", { from: 0, to: 2 }, "delete.selection")).toBe("^[b](u)");
    // A bare wikilink keeps leading to its note (card W).
    expect(change("{x [[T}ea]]", { from: 0, to: 5 }, "delete.selection")).toBe("^[[Tea|ea]]");
  });
  it("a Shift-arrow from a link's edge selects a letter, never only a hidden piece", () => {
    const s = stateOf("[ab](u)^");
    const t = s.update({ selection: { anchor: 7, head: 3 }, userEvent: "select.extend" }).state;
    expect(show(t)).toBe("[a{b](u)}");
    // Typing over a selected hidden piece goes outside the link.
    expect(change("[ab{](u)}", { from: 3, to: 7, insert: "x" })).toBe("[ab](u)x^");
  });
  it("a footnote mark the editor deletes whole from a caret beside it is selected first (F)", () => {
    const s = act(stateOf("See[^1]¦\n\n[^1]: n"), {
      changes: { from: 3, to: 7 },
      userEvent: "delete.backward",
    });
    expect(show(s)).toBe("See{[^1]}\n\n[^1]: n");
  });
  it("steps and deletes by whole graphemes: a flag, an emoji with its skin tone", () => {
    expect(show(backspace(stateOf("[ok 🇬🇧](u)^")))).toBe("[ok ](u)^");
    const s = stateOf("^[👍🏽x](u)");
    expect(normaliseCaret(s, 1, 0)).toBe(1 + "👍🏽".length);
  });
  it("a paste a wikilink's words cannot hold, or a line break, goes after the link", () => {
    expect(change("[[T{e}a]]", { from: 3, to: 4, insert: "a|b" })).toBe("[[Tea|Ta]]a|b^");
    expect(change("[[Tea|a^b]]", { from: 7, to: 7, insert: "x\ny" })).toBe("[[Tea|ab]]x\ny^");
    expect(change("[a^b](u)", { from: 2, to: 2, insert: "x\n\ny" })).toBe("[ab](u)x\n\ny^");
  });
  it("a typed `[`, paired by the editor, is one escaped bracket", () => {
    expect(change("[a^ b](u)", { from: 2, to: 2, insert: "[]" })).toBe("[a\\[^ b](u)");
  });
  it("a drop's deletion across a link's edge keeps the link", () => {
    const s = stateOf("x [ab](u) z^");
    const t = s.update({
      changes: [
        { from: 0, to: 4 },
        { from: 11, insert: "moved" },
      ],
      userEvent: "move.drop",
    }).state;
    expect(t.doc.toString()).toBe("[b](u) zmoved");
  });
  it("Cut of exactly a title takes the whole link: the clipboard gets all of it", () => {
    const s = stateOf("say [{cat}](u)");
    const l = titleSelected(s);
    expect(l && s.sliceDoc(l.from, l.to)).toBe("[cat](u)");
  });
});

describe("round 2 review: pairs, two links, several cursors, drops, wrapping", () => {
  const many = (doc: string, carets: number[]) => {
    const s = EditorState.create({
      doc,
      selection: EditorSelection.create(carets.map((c) => EditorSelection.cursor(c))),
      extensions: [
        markdown({ base: markdownLanguage }),
        EditorState.allowMultipleSelections.of(true),
        linksDrawn.of(true),
        linkFilter,
      ],
    });
    ensureSyntaxTree(s, s.doc.length, 5000);
    return s;
  };
  it("a pair typed just after a link passes as typed, the caret between", () => {
    const s = act(stateOf("[cat](u)^"), {
      changes: { from: 8, insert: "()" },
      userEvent: "input.type",
      anchor: 9,
    });
    expect(show(s)).toBe("[cat](u)(^)");
  });
  it("one deletion across two links keeps both", () => {
    const s = act(stateOf("[c{at](u) and [d}og](v)"), {
      changes: { from: 2, to: 15 },
      userEvent: "delete.selection",
      anchor: 2,
    });
    expect(show(s)).toBe("[c](u)^[og](v)");
  });
  it("two cursors in a link with no words of its own each type inside it (W)", () => {
    const s = many("[[Tea]]", [3, 4]).update({
      changes: [
        { from: 3, insert: "x" },
        { from: 4, insert: "x" },
      ],
      userEvent: "input.type",
    }).state;
    expect(s.doc.toString()).toBe("[[Tea|Txexa]]");
  });
  it("two cursors whose deletions touch, or one that deletes nothing, keep the link whole", () => {
    // The first Backspace widened by the editor over the hidden `](u)`, the second beside it.
    let s = many("[cat](u)x", [8, 9]).update({
      changes: [
        { from: 4, to: 8 },
        { from: 8, to: 9 },
      ],
      userEvent: "delete.backward",
    }).state;
    expect(s.doc.toString()).toBe("[ca](u)");
    s = many("x\n[cat](u)", [0, 10]).update({
      changes: { from: 6, to: 10 },
      userEvent: "delete.backward",
    }).state;
    expect(s.doc.toString()).toBe("x\n[ca](u)");
    expect(s.selection.ranges.length).toBe(2);
  });
  it("dragging exactly a link's words moves the whole link, the dropped words selected", () => {
    const s = stateOf("[{cat}](u) and more");
    const t = s.update({
      changes: [
        { from: 1, to: 4 },
        { from: 17, insert: "cat" },
      ],
      userEvent: "move.drop",
    }).state;
    expect(t.doc.toString()).toBe(" and more[cat](u)");
    expect(show(t)).toBe(" and more{[cat](u)}");
  });
  it("a `[` typed over exactly a title, which the editor wraps, is one escaped bracket", () => {
    const s = stateOf("[{cat}](u)").update({
      changes: [
        { from: 1, insert: "[" },
        { from: 4, insert: "]" },
      ],
      userEvent: "input.type",
    }).state;
    expect(show(s)).toBe("[\\[^](u)");
  });
  it("an empty `|` at a bare link's end is taken away as it gets its words", () => {
    expect(show(backspace(stateOf("[[Tea|]]^")))).toBe("[[Tea|Te]]^");
  });
});

describe("footnote marks and embeds among words (sections 4.6 and 4.7)", () => {
  it("are one piece each: the cursor steps over, the first Backspace selects, the second deletes", () => {
    const s = stateOf("Said so[^1] and ![[Call#^arm]] here.¦\n\n[^1]: The note.\n\n![[Alone]]");
    const l = linksIn(s, 0, 0).map((l) => [l.kind, s.sliceDoc(l.from, l.to), l.whole]);
    expect(l).toEqual([
      ["footnote", "[^1]", true],
      ["embed", "![[Call#^arm]]", true],
    ]);
    // The definition and an embed on a line of its own are not pieces of the words.
    expect(linksIn(s, s.doc.length, s.doc.length)).toEqual([]);
    expect(normaliseCaret(s, 9, 7)).toBe(11);
    expect(normaliseCaret(s, 9, 11)).toBe(7);
    let t = stateOf("Said so[^1]¦ and\n\n[^1]: The note.");
    t = backspace(t);
    expect(show(t)).toBe("Said so{[^1]} and\n\n[^1]: The note.");
    t = act(t, { changes: { from: 7, to: 11 }, userEvent: "delete.backward", anchor: 7 });
    expect(show(t)).toBe("Said so^ and\n\n[^1]: The note.");
  });
});

describe("maths in a line (card M, part 2)", () => {
  it("is one piece: stepped over, the first Backspace selects it; a price and code are words", () => {
    const s = stateOf("Energy $E=mc^2$¦ and $15 or $30 now.");
    expect(linksIn(stateOf("A `$x$` code.^"), 0, 0)).toEqual([]);
    const l = linksIn(s, 0, 0).map((l) => [l.kind, s.sliceDoc(l.from, l.to), l.whole]);
    expect(l).toEqual([["maths", "$E=mc^2$", true]]);
    expect(normaliseCaret(s, 8, 7)).toBe(15);
    expect(normaliseCaret(s, 14, 15)).toBe(7);
    const t = backspace(s);
    expect(show(t)).toBe("Energy {$E=mc^2$} and $15 or $30 now.");
  });
  it("is no piece in or across a link's source: there it keeps the old rule", () => {
    expect(linksIn(stateOf("[see $x$](u) and $a [[b$]]^"), 0, 0).map((l) => l.kind)).toEqual([
      "md",
      "wiki",
    ]);
  });
});

describe("the old tests' faults found on the branch (18 November 2026)", () => {
  it("Up or Down from another line lands at the link's nearer edge, never a letter inside", () => {
    // A line that is only a link, drawn short: Up from the end of a long line below lands in the
    // hidden `](u)`; that is not a step left, so the cursor goes after the link.
    const doc = "Above, a long line\n[Pompom](https://e.com)\nBelow, a long line^";
    let s = stateOf(doc);
    const end = doc.indexOf(")") + 1;
    s = move(s, end - 3);
    expect(s.selection.main.head).toBe(end);
    // Down from the line above onto the title's first letter's place: before the link.
    s = stateOf(doc.replace("^", "").replace("long line\n[", "long line^\n["));
    const from = doc.indexOf("[");
    s = move(s, from + 1);
    expect(s.selection.main.head).toBe(from);
  });
  it("End beside a link that ends its line stays after it; an arrow from there steps in", () => {
    // The editor's End lands before the hidden `]]` of a day link, and before a title's hidden
    // `](u)`: the same places a step left lands.
    const day = "Call [[Daily/2026-11-19]]^";
    noteKey({ key: "End" });
    expect(show(move(stateOf(day), day.length - 3))).toBe(day);
    noteKey({ key: "End" });
    expect(show(move(stateOf("See [cat](u)^"), 8))).toBe("See [cat](u)^");
    noteKey({ key: "ArrowLeft" });
    expect(show(move(stateOf(day), day.length - 3))).toBe("Call ^[[Daily/2026-11-19]]");
    noteKey({ key: "ArrowLeft" });
    expect(show(move(stateOf("See [cat](u)^"), 8))).toBe("See [ca^t](u)");
    // Ctrl-F and Ctrl-B on a Mac are steps, never stuck at a link's edge (Claude's review).
    noteKey({ key: "ArrowRight" });
    const arrow = show(move(stateOf("See ^[cat](u)"), 5));
    expect(arrow).not.toBe("See ^[cat](u)");
    noteKey({ key: "f", ctrlKey: true });
    expect(show(move(stateOf("See ^[cat](u)"), 5))).toBe(arrow);
    noteKey({ key: "e", ctrlKey: true });
    expect(show(move(stateOf(day), day.length - 3))).toBe(day);
    forgetKey();
  });
  it("a place Pompom sets with no key is the nearer edge, never a step into the words", () => {
    // As a place restored or a jump: dispatched with no user event and no key pressed.
    forgetKey();
    const s = stateOf("See [cat](u)^");
    expect(show(s.update({ selection: { anchor: 11 } }).state)).toBe("See [cat](u)^");
    // The same place reached by a key's step goes into the words.
    noteKey({ key: "ArrowLeft" });
    expect(show(s.update({ selection: { anchor: 11 } }).state)).toBe("See [ca^t](u)");
    forgetKey();
  });
  it("a link an input method has just made shows its source as typed", () => {
    const s = stateOf("Tea [[^]]");
    const tr = s.update({
      changes: { from: 6, insert: "中文" },
      selection: { anchor: 8 },
      userEvent: "input.type.compose",
    });
    expect(tr.state.field(openedLink)).toEqual({ from: 4, to: 10 });
  });
  it("Enter in a link's words puts the line break after the link and takes no space with it", () => {
    // The editor's Enter takes the spaces after the caret too: here they stay in the words.
    const s = act(stateOf("[[Fabric^ of reality]] x"), {
      changes: { from: 8, to: 9, insert: "\n" },
      userEvent: "input",
      anchor: 9,
    });
    expect(show(s)).toBe("[[Fabric of reality]]\n^ x");
  });
  it("a selection from a link's end into its words, as Shift-arrows make, is of the words alone", () => {
    // `[docs page](u)` with "page" selected from after the link: what is typed or pasted replaces
    // the words, inside the link.
    const s = stateOf("[docs page](u)^").update({
      selection: EditorSelection.single(14, 6),
    }).state;
    const typed = act(s, {
      changes: { from: 6, to: 14, insert: "x" },
      userEvent: "input.paste",
      anchor: 7,
    });
    expect(show(typed)).toBe("[docs x^](u)");
    // From before the link, the same.
    const t = stateOf("^[docs page](u)").update({ selection: EditorSelection.single(0, 5) }).state;
    expect(
      show(
        act(t, { changes: { from: 0, to: 5, insert: "y" }, userEvent: "input.type", anchor: 1 }),
      ),
    ).toBe("[y^ page](u)");
    // All its words that way: one with exactly the words selected, typing keeps the link.
    const all = stateOf("[docs](u)^").update({ selection: EditorSelection.single(9, 1) }).state;
    expect(
      show(
        act(all, { changes: { from: 1, to: 9, insert: "z" }, userEvent: "input.type", anchor: 2 }),
      ),
    ).toBe("[z^](u)");
  });
  it("a one-letter title is stepped over in one press each way, never to its inner edge", () => {
    let s = stateOf("See ^[[A]] here");
    s = move(s, 5);
    expect(show(s)).toBe("See [[A]]^ here");
    s = move(s, 8);
    expect(show(s)).toBe("See ^[[A]] here");
    expect(normaliseCaret(stateOf("x [b](u)^"), 3, 2)).toBe(8);
  });
  it("a link being typed, closed by the editor's own `]]`, shows as typed: letters go in its words", () => {
    let s = stateOf("x [[^]]");
    s = typeAt(s, 4, "m");
    expect(s.field(openedLink)).toEqual({ from: 2, to: 7 });
    s = typeAt(s, 5, "o");
    s = typeAt(s, 6, "d");
    expect(show(s)).toBe("x [[mod^]]");
    // Out of it, it is drawn and a link like any other.
    s = move(s, 0);
    expect(s.field(openedLink)).toBe(null);
    expect(linksIn(s, 0, 0).map((l) => s.sliceDoc(l.titleFrom, l.titleTo))).toEqual(["mod"]);
    // A key typed inside a link already there is no new link.
    expect(typeAt(stateOf("[[Tea]]"), 3, "x").field(openedLink)).toBe(null);
  });
  it("an address typed or pasted into `[words]()` shows as typed, and `)` closes the link", () => {
    // `[Docs](` as the editor closes it: no address yet, so the cursor may stand in it.
    let s = typeAt(stateOf("See [Docs](^)"), 11, "h");
    expect(s.field(openedLink)).toEqual({ from: 4, to: 13 });
    for (const ch of "ttps://x.org") s = typeAt(s, s.selection.main.head, ch);
    expect(show(s)).toBe("See [Docs](https://x.org^)");
    // `)` typed over the closing one, as closeBrackets writes it.
    const over = (t: EditorState) => {
      const at = t.selection.main.head;
      return act(t, {
        changes: { from: at, to: at + 1, insert: ")" },
        userEvent: "input.type",
        anchor: at + 1,
      });
    };
    s = over(s);
    expect(show(s)).toBe("See [Docs](https://x.org)^");
    expect(s.field(openedLink)).toBe(null);
    const pasted = act(stateOf("See [Docs](^)"), {
      changes: { from: 11, insert: "https://x.org" },
      userEvent: "input.paste",
      anchor: 24,
    });
    expect(pasted.field(openedLink)).toEqual({ from: 4, to: 25 });
    expect(show(over(pasted))).toBe("See [Docs](https://x.org)^");
  });
  it("Web link: the address typed goes in the address, the words typed in the words", () => {
    let s = stateOf("Pick {these} words");
    s = s.update(webLink(s)).state;
    for (const ch of "https://x.org") s = typeAt(s, s.selection.main.head, ch);
    expect(s.doc.toString()).toBe("Pick [these](https://x.org) words");
    let t = stateOf("See {https://x.org} now");
    t = t.update(webLink(t)).state;
    for (const ch of "site") t = typeAt(t, t.selection.main.head, ch);
    expect(t.doc.toString()).toBe("See [site](https://x.org) now");
  });
  it("Edit link from rest puts the cursor beside the link, not wherever it was", () => {
    const hit: Hit = {
      kind: "wikilink",
      from: 4,
      to: 20,
      embed: false,
      target: "World models",
      shown: "",
    };
    const away = stateOf("^See [[World models]] here");
    expect(away.update(drawnEdit(away, hit)).state.selection.main.head).toBe(20);
    const at = stateOf("See [[World models]]^ here");
    expect(drawnEdit(at, hit).selection).toBeUndefined();
  });
});

describe("an address in square brackets is no drawn link (19 December 2026)", () => {
  it.each(["https://example.com/a", "www.example.com", "me@example.com"])(
    "`[%s]`: the keys beside its brackets take the brackets",
    (address) => {
      const doc = `see [${address}] x`;
      expect(linksIn(stateOf(`^${doc}`), 0, doc.length)).toEqual([]);
      const end = doc.indexOf("]") + 1;
      const s = stateOf(`${doc.slice(0, end)}^${doc.slice(end)}`);
      expect(
        show(act(s, { changes: { from: end - 1, to: end }, userEvent: "delete.backward" })),
      ).toBe(`see [${address}^ x`);
    },
  );
  it("an address among a link's words is not the link's own", () => {
    const doc = "[www.a.com](https://b.com)";
    const [link] = linksIn(stateOf(`^${doc}`), 0, doc.length);
    expect(link && doc.slice(link.titleFrom, link.titleTo)).toBe("www.a.com");
  });
});
