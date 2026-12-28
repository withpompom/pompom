// A link to a daily note reads as its day, drawn in place of what is written, and is still a link:
// its words carry the link's mark, so they are underlined and a click or Tab reaches them
// (22 December 2026: the words were drawn outside the mark, as plain ones, since 20 October).
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, RangeSet } from "@codemirror/state";
import type { Decoration, DecorationSet } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { draw } from "./cellLinks.ts";
import { openedLink, writing } from "./focus.ts";
import { escapedBars, linkFilter, linksDrawn } from "./linkEdges.ts";
import { type MapLink, renderLinks } from "./linkMap.ts";
import { LinkFolder, LinkWords } from "./linkWidgets.ts";
import { build, type LiveLinks, movedWith } from "./livePreview.ts";

/** What stands on the line, in order: its words, and the marks around each as the editor nests them. */
function pieces(set: DecorationSet, doc: string) {
  const out: Array<[string, string]> = [];
  const marks = (active: readonly Decoration[]) =>
    active.map((d) => d.spec.attributes?.["data-lp-target"] ?? "").join("");
  RangeSet.spans([set], 0, doc.length, {
    span: (from, to, active) => out.push([doc.slice(from, to), marks(active)]),
    point: (_from, _to, value, active) => {
      const w = value.spec.widget;
      if (w instanceof LinkWords) out.push([w.text, marks(active)]);
      if (w instanceof LinkFolder) out.push(["folder", marks(active)]);
    },
  });
  return out;
}

const resolve = (target: string) => {
  const day = /^(?:Daily\/)?(2020-\d\d-\d\d)/.exec(target)?.[1];
  return day ? `Daily/${day}.md` : null;
};

/** The link of `doc`, as core says it: a day with a namesake elsewhere, so its folder is shown. */
const namesake = (doc: string): MapLink[] => [
  {
    from: doc.indexOf("[["),
    to: doc.indexOf("]]") + 2,
    kind: "note",
    path: "Daily/2020-03-04.md",
    folder: "Daily",
    fresh: true,
  },
];

function noteSet(doc: string, known: MapLink[] = []) {
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      writing,
      openedLink,
      linksDrawn.of(true),
      renderLinks.init(() => known),
    ],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  const links = { resolve } as unknown as LiveLinks;
  return { state, set: build({ state, visibleRanges: [{ from: 0, to: doc.length }] }, links) };
}

const inNote = (doc: string, known?: MapLink[]) => pieces(noteSet(doc, known).set, doc);

function inCell(doc: string, known: MapLink[] = []) {
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      escapedBars.of(true),
      linksDrawn.of(true),
      linkFilter,
      openedLink,
      renderLinks.init(() => known),
    ],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return pieces(draw(state, undefined), doc);
}

describe("a link to a daily note, read as its day, carries the link's mark", () => {
  it("in a note: by its date, by its path, and to a block of it", () => {
    for (const target of ["2020-03-04", "Daily/2020-03-04", "2020-03-04#^tea"])
      expect(inNote(`See [[${target}]] next.`)).toEqual([
        ["See ", ""],
        ["Wed 4 Mar 2020", target],
        [" next.", ""],
      ]);
  });

  it("in a note, to a heading: the day and the heading alike", () => {
    const said = inNote("See [[2020-03-04#Morning]] next.");
    expect(said).toContainEqual(["Wed 4 Mar 2020", "2020-03-04#Morning"]);
    expect(said).toContainEqual(["Morning", "2020-03-04#Morning"]);
    // Not written yet, by its place in Daily: its day too, in a note and in a cell.
    for (const at of [inNote, inCell])
      expect(at("See [[Daily/2033-02-03#Morning]] next.")).toContainEqual([
        "Thu 3 Feb 2033",
        "Daily/2033-02-03#Morning",
      ]);
  });

  it("with words of its own, and a day not written yet, as before", () => {
    expect(inNote("See [[2020-03-04|that day]].")).toContainEqual(["that day", "2020-03-04"]);
    expect(inNote("See [[2033-02-03]].")).toContainEqual(["2033-02-03", "2033-02-03"]);
    // By its place in Daily it reads as its day though it is not written yet.
    expect(inNote("See [[Daily/2033-02-03]].")).toContainEqual([
      "Thu 3 Feb 2033",
      "Daily/2033-02-03",
    ]);
  });

  it("in a table's cell", () => {
    expect(inCell("See [[Daily/2020-03-04]] x")).toEqual([
      ["See ", ""],
      ["Wed 4 Mar 2020", "Daily/2020-03-04"],
      [" x", ""],
    ]);
  });
  it("words composed over it are plain ones; composed beside it, it stays a link", () => {
    const doc = "See [[2020-03-04]] next.";
    const { state, set } = noteSet(doc);
    const after = (from: number, to: number) => {
      const tr = state.update({ changes: { from, to, insert: "你好" } });
      return pieces(movedWith(set, tr.changes), tr.state.doc.toString());
    };
    // Over the link alone, and over a stretch with it.
    for (const from of [4, 0])
      expect(after(from, 18).filter(([, target]) => target !== "")).toEqual([]);
    for (const at of [0, 4, 18])
      expect(after(at, at)).toContainEqual(["Wed 4 Mar 2020", "2020-03-04"]);
  });

  it("and the folder that tells it from a namesake stands beside the link, not in it", () => {
    const doc = "See [[2020-03-04]] x";
    for (const said of [inNote(doc, namesake(doc)), inCell(doc, namesake(doc))])
      expect(said).toEqual([
        ["See ", ""],
        ["Wed 4 Mar 2020", "2020-03-04"],
        ["folder", ""],
        [" x", ""],
      ]);
  });
});
