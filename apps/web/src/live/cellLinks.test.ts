import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { dayName } from "../route.ts";
import { cellLinkParts, cellRender, cellTarget, draw, linksOfCell } from "./cellLinks.ts";
import { elementAt } from "./clicks.ts";
import type { Render } from "./drawn.ts";
import { openedLink } from "./focus.ts";
import { escapedBars, linkFilter, linksDrawn, linksIn, normaliseCaret } from "./linkEdges.ts";
import { linkFor, renderLinks } from "./linkMap.ts";
import { parsed } from "./parsedForTests.ts";
import { drawnToSource, placeInCell } from "./tableCell.ts";

// docs/links-drawn-plan.md, 4.8 (part 2): links in a table cell's editor, where a `|` in a link is
// written `\|`. `^` marks the caret; `{`...`}` a selection.

const cellOf = (marked: string) => {
  const open = marked.indexOf("{");
  let doc = marked;
  let selection: EditorSelection;
  if (open >= 0) {
    const close = marked.indexOf("}");
    doc = marked.slice(0, open) + marked.slice(open + 1, close) + marked.slice(close + 1);
    selection = EditorSelection.single(open, close - 1);
  } else {
    const at = marked.indexOf("^");
    doc = marked.replace("^", "");
    selection = EditorSelection.create([EditorSelection.cursor(at)]);
  }
  let state = EditorState.create({
    doc,
    selection,
    extensions: [
      markdown({ base: markdownLanguage }),
      escapedBars.of(true),
      linksDrawn.of(true),
      linkFilter,
      openedLink,
    ],
  });
  state = parsed(state);
  return state;
};
const show = (s: EditorState) => {
  const r = s.selection.main;
  const d = s.doc.toString();
  return r.empty
    ? `${d.slice(0, r.head)}^${d.slice(r.head)}`
    : `${d.slice(0, r.from)}{${d.slice(r.from, r.to)}}${d.slice(r.to)}`;
};
const act = (
  s: EditorState,
  spec: {
    changes?: { from: number; to?: number; insert?: string };
    userEvent: string;
    anchor: number;
  },
) =>
  s.update({
    ...(spec.changes ? { changes: spec.changes } : {}),
    selection: { anchor: spec.anchor },
    userEvent: spec.userEvent,
  }).state;
const backspace = (s: EditorState) => {
  const h = s.selection.main.head;
  return act(s, { changes: { from: h - 1, to: h }, userEvent: "delete.backward", anchor: h - 1 });
};

describe("a cell's links, read with the escaped bar", () => {
  it("draws `[[a\\|b]]` by its words; the bar's backslash is the bar's", () => {
    const s = cellOf("[[Tea\\|green tea]] and [[Coffee\\|]] then [[Milk]]^");
    const l = linksIn(s, 0, s.doc.length).map((l) => [s.sliceDoc(l.titleFrom, l.titleTo), l.bare]);
    expect(l).toEqual([
      ["green tea", undefined],
      ["Coffee", "Coffee"],
      ["Milk", "Milk"],
    ]);
  });
  it("a `\\|` among a link's words shows as `|`: its backslash is hidden as an escape", () => {
    const s = cellOf("[[Tea\\|a\\|b]]^");
    const [l] = linksIn(s, 0, s.doc.length);
    expect(s.sliceDoc(l?.titleFrom, l?.titleTo)).toBe("a\\|b");
    expect(l?.escapes).toEqual([8]);
  });
  it("outside a cell, nothing changes: `[[Coffee\\|]]` keeps its backslash in the title", () => {
    const s = EditorState.create({
      doc: "[[Coffee\\|]]",
      extensions: [markdown({ base: markdownLanguage }), linksDrawn.of(true)],
    });
    const [l] = linksIn(s, 0, s.doc.length);
    expect(s.sliceDoc(l?.titleFrom, l?.titleTo)).toBe("Coffee\\");
  });
  it("a link's target, for its card and for opening, has no backslash", () => {
    expect(cellTarget("Tea\\")).toBe("Tea");
    const s = cellOf("[[Tea\\|green]]^");
    expect(elementAt(s, 3)).toMatchObject({ kind: "wikilink", target: "Tea", shown: "green" });
  });
});

describe("the cursor and the keys in a cell's link (4.2, 4.3 with the escaped bar)", () => {
  it("steps into the words from either edge, never into `[[Tea\\|`", () => {
    const s = cellOf("x [[Tea\\|green]]^");
    // The words start at 9 and end at 14; the link runs from 2 to 16.
    expect(normaliseCaret(s, 3, 2)).toBe(10);
    expect(normaliseCaret(s, 15, 16)).toBe(13);
    expect(normaliseCaret(s, 9, 10)).toBe(2);
  });
  it("typing at the link's end goes outside it", () => {
    const s = cellOf("[[Tea\\|green]]^");
    const t = act(s, { changes: { from: 12, insert: "!" }, userEvent: "input.type", anchor: 13 });
    expect(show(t)).toBe("[[Tea\\|green]]!^");
  });
  it("Backspace after it takes its last letter; the last one left selects the whole link first", () => {
    let s = cellOf("[[Tea\\|gr]]^");
    s = backspace(s);
    expect(show(s)).toBe("[[Tea\\|g]]^");
    s = backspace(s);
    expect(show(s)).toBe("{[[Tea\\|g]]}");
  });
  it("a bare link's words changed keep it to its note (card W), the cell escaping the bar later", () => {
    const s = backspace(cellOf("[[Tea]]^"));
    expect(show(s)).toBe("[[Tea|Te]]^");
  });
});

describe("a click in a drawn cell, by the link's own spans (4.8)", () => {
  it("`[[ab\\|ab]]`: a click after the link lands after it, never in its hidden target", () => {
    const source = "[[ab\\|ab]] x";
    // Before the fix: the drawn "ab" matched the target's letters.
    expect(drawnToSource("ab x", 2, source)).toBe(4);
    expect(placeInCell("ab x", 2, source, true)).toBe(10);
    expect(placeInCell("ab x", 3, source, true)).toBe(11);
    // In the words: between them.
    expect(placeInCell("ab x", 1, source, true)).toBe(7);
    // The piece off: as before.
    expect(placeInCell("ab x", 2, source, false)).toBe(4);
  });
  it("a markdown link's address is never matched; marks around words still are", () => {
    const source = "**go** [ab](https://ab.org) b";
    expect(placeInCell("go ab b", 5, source, true)).toBe(27);
    expect(placeInCell("go ab b", 2, source, true)).toBe(4);
  });
});

describe("where a cell's links lead", () => {
  it("the note's link map for the cell's words, at the cell's places", () => {
    const note = EditorState.create({
      doc: "| a |\n| - |\n| [[Tea]] |",
      extensions: [renderLinks],
    });
    expect(linksOfCell(note, 14, 21)).toEqual([]);
    const withMap = EditorState.create({
      doc: note.doc,
      extensions: [
        renderLinks.init(() => [
          { from: 14, to: 21, kind: "note", path: "Tea.md", fresh: true },
          { from: 0, to: 3, kind: "web", fresh: true },
        ]),
      ],
    });
    expect(linksOfCell(withMap, 14, 21)).toEqual([
      { from: 0, to: 7, kind: "note", path: "Tea.md", fresh: true },
    ]);
  });
  it("core reads a cell's words as a table's cell, and its links come back at the cell's places", async () => {
    let asked = "";
    const render = async (text: string): Promise<Render> => {
      asked = text;
      return {
        html: "",
        blocks: [{ from: 0, to: text.length }],
        links: [{ from: 12, to: 23, kind: "note", path: "Tea.md" }],
      } as unknown as Render;
    };
    const r = await cellRender(render)("[[Tea\\|tea]]");
    expect(asked).toBe("| |\n| - |\n| [[Tea\\|tea]] |");
    expect(r.blocks).toEqual([]);
    expect(r.links).toEqual([{ from: 0, to: 11, kind: "note", path: "Tea.md" }]);
  });
});

/** What a cell shows of its words: each range a replacing decoration covers is left out. */
const drawnText = (s: EditorState) => {
  const doc = s.doc.toString();
  const cuts: Array<[number, number]> = [];
  draw(s, undefined).between(0, doc.length, (from, to, d) => {
    if (d.point && to > from) cuts.push([from, to]);
  });
  let out = "";
  let at = 0;
  for (const [from, to] of cuts.sort((x, y) => x[0] - y[0])) {
    if (from < at) continue;
    out += doc.slice(at, from);
    at = to;
  }
  return out + doc.slice(at);
};

describe("a link typed in a cell a moment ago (Codex, 21 December 2026)", () => {
  it("is asked about at once and followed; fails without: opening it did nothing", async () => {
    const words = "See [[Tea]]";
    const render = async (text: string) => {
      const from = text.indexOf("[[Tea]]");
      const link = { from, to: from + 7, kind: "note", href: "#/note/Tea.md" };
      return { path: "Table.md", html: "", blocks: [], links: [link] } as unknown as Render;
    };
    let state = EditorState.create({
      doc: words,
      extensions: cellLinkParts({
        on: true,
        deps: undefined,
        known: [],
        render,
        parent: {} as HTMLElement,
      }),
    });
    const view = {
      get state() {
        return state;
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    expect(await linkFor(view, 4, 11)).toMatchObject({ from: 4, to: 11, href: "#/note/Tea.md" });
  });
});

describe("a cell's drawing (Claude's review)", () => {
  it("an embed with words among other words shows its words alone, as the note's lines do", () => {
    // Replaced ranges (marks are not) left out: what is hidden.
    const s = cellOf("See ![[Doc.pdf|the plan]] now^");
    expect(drawnText(s)).toBe("See the plan now");
  });
  it("a link with words, a bare one in a folder, and an escaped empty bar", () => {
    expect(drawnText(cellOf("[[Tea\\|green tea]] x^"))).toBe("green tea x");
    expect(drawnText(cellOf("[[Drinks/Tea]] x^"))).toBe("Tea x");
    expect(drawnText(cellOf("[[Drinks/Tea\\|]] x^"))).toBe("Tea x");
  });
});

describe("a click after a link drawn whole, in a drawn cell (Claude's review)", () => {
  it("a heading link is matched by the words it shows, never left for the cell's start", () => {
    const source = "[[Note#Head]] x";
    // Drawn "Note › Head x": after the link, and after the space.
    expect(placeInCell("Note › Head x", 11, source, true)).toBe(13);
    expect(placeInCell("Note › Head x", 12, source, true)).toBe(14);
  });
  it("a day link likewise, by its day's words", () => {
    const source = "[[Daily/2026-11-19]] x";
    const day = dayName("Daily/2026-11-19.md") as string;
    expect(placeInCell(`${day} x`, day.length, source, true)).toBe(20);
    expect(placeInCell(`${day} x`, day.length + 1, source, true)).toBe(21);
  });
});

describe("the card of a cell's link (Claude's review)", () => {
  it("reads its words with plain bars; outside a cell a backslash is the target's, as before", () => {
    expect(elementAt(cellOf("[[Tea\\|a\\|b]]^"), 3)).toMatchObject({ target: "Tea", shown: "a|b" });
    const note = EditorState.create({
      doc: "[[Tea\\|b]]",
      extensions: [markdown({ base: markdownLanguage })],
    });
    expect(elementAt(note, 3)).toMatchObject({ target: "Tea\\", shown: "b" });
  });
});
