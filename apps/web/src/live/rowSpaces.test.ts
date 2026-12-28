// The spaces between the pictures of a row are marked, so the cursor keeps a place there (17 December
// 2026): between the pictures really drawn, and only over spaces. Read from the text instead, a
// "![[" in a picture's title was taken for a picture, and the next picture left the row.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { writing } from "./focus.ts";
import { build, type LiveLinks } from "./livePreview.ts";
import { blocksStay, chosen, openBlock, openedBlock, picked, pictureShapes } from "./stay.ts";

const links = { resolve: (target: string) => target } as unknown as LiveLinks;

function drawn(doc: string, opened?: string) {
  let state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      writing,
      chosen,
      openedBlock,
      picked,
      pictureShapes,
      blocksStay.of(true),
    ],
  });
  // Read to its end: on a busy computer the first state may stop before it.
  ensureSyntaxTree(state, doc.length, 5000);
  state = state.update({}).state;
  if (opened) {
    const from = doc.indexOf(opened);
    state = state.update({ effects: openBlock.of({ from, to: from + opened.length }) }).state;
  }
  const spaces: Array<[number, number]> = [];
  const pictures: string[] = [];
  build({ state, visibleRanges: [{ from: 0, to: doc.length }] }, links).between(
    0,
    doc.length,
    (from, to, value) => {
      if (value.spec.class === "cm-lp-row-space") spaces.push([from, to]);
      if (value.spec.widget?.constructor.name === "Picture") pictures.push(doc.slice(from, to));
    },
  );
  return { spaces, pictures };
}

describe("the spaces between the pictures of a row", () => {
  const cases: Array<[string, string, string[]]> = [
    ["two pictures", "![[a.png]] ![[b.png]]", [" "]],
    ["both ways of writing one", "![[a.png]]  ![B](b.png)\t![[c.png]]", ["  ", "\t"]],
    ["in a list", "- ![[a.png]] ![[b.png]]", [" "]],
    ["in a quotation", "> ![[a.png]] ![[b.png]]", [" "]],
    ["nothing between", "![[a.png]]![[b.png]]", []],
    ["two rows", "![[a.png]] ![[b.png]]\n![[c.png]] ![[d.png]]", [" ", " "]],
    ["a picture alone", "![[a.png]]", []],
  ];
  for (const [name, row, want] of cases)
    it(name, () => {
      const doc = `Words\n\n${row}\n\nEnd`;
      const { spaces } = drawn(doc);
      expect(spaces.map(([from, to]) => doc.slice(from, to))).toEqual(want);
    });

  it("a title that looks like a picture: every picture keeps its place in the row", () => {
    const doc = 'Words\n\n![A](a.png "Example ![[draft|") ![[b.png]] ![[c.png]]';
    const { spaces, pictures } = drawn(doc);
    expect(pictures).toHaveLength(3);
    expect(spaces.map(([from, to]) => doc.slice(from, to))).toEqual([" ", " "]);
  });

  it("a title with a whole picture written in it: the spaces after the outer one are marked", () => {
    const first = '![A](a.png "see ![[a.png]]")';
    const doc = `Words\n\n${first}  ![[b.png]] ![[c.png]]`;
    const at = doc.indexOf(first) + first.length;
    expect(drawn(doc).spaces).toEqual([
      [at, at + 2],
      [at + 12, at + 13],
    ]);
  });

  it("a row opened to its source has none", () => {
    expect(drawn("Words\n\n![[a.png]] ![[b.png]]", "![[a.png]]").spaces).toEqual([]);
  });
});
