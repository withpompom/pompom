// A piece whose source runs over two lines, as other apps wrap a picture's words, is drawn without
// covering the line break: the editor refuses such a cover, and then draws nothing of the note.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { openedLink, writing } from "./focus.ts";
import { linksDrawn } from "./linkEdges.ts";
import { renderLinks } from "./linkMap.ts";
import { build, type LiveLinks } from "./livePreview.ts";
import { blocksStay } from "./stay.ts";

/** What is drawn in place of words: from, to, and the widget's kind or "" for words hidden. */
function covers(doc: string, resolve: (target: string) => string | null, stay: boolean) {
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      writing,
      openedLink,
      linksDrawn.of(true),
      renderLinks.init(() => []),
      blocksStay.of(stay),
    ],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  const links = { resolve } as unknown as LiveLinks;
  const set = build({ state, visibleRanges: [{ from: 0, to: doc.length }] }, links);
  const out: Array<{ from: number; to: number; kind: string }> = [];
  set.between(0, doc.length, (from, to, value) => {
    if (value.point && to > from)
      out.push({ from, to, kind: value.spec.widget?.constructor.name ?? "" });
  });
  return { state, out };
}

const PICTURES: Array<[string, string]> = [
  ["its words over two lines", "Before\n\n![A gull\nflying](b.png)\n\nAfter"],
  ["over three lines", "![A gull\nflying\nhome](b.png)"],
  ["its title on the next line", '![x](b.png\n"A title")'],
  ["among words", "Words ![A gull\nflying](b.png) and more"],
  ["in a quotation", "> ![A gull\n> flying](b.png)"],
  ["in a list item", "- ![A gull\n  flying](b.png)"],
  ["from the web", "![A gull\nflying](https://example.com/b.png)"],
  ["in Chinese", "![一只海鸥\n在飞](b.png)"],
  ["with a width", "![A gull\nflying|300](b.png)"],
  ["in a callout", "> [!note] Birds\n> ![A gull\n> flying](b.png)"],
];

describe("a piece over two lines", () => {
  for (const stay of [false, true])
    for (const [name, doc] of PICTURES)
      it(`a picture ${name} is drawn once, on its last line${stay ? ", blocks staying" : ""}`, () => {
        const { state, out } = covers(doc, () => "b.png", stay);
        for (const c of out)
          expect(c.to, JSON.stringify(c)).toBeLessThanOrEqual(state.doc.lineAt(c.from).to);
        const drawn = out.filter((c) => /Picture/.test(c.kind));
        expect(drawn).toHaveLength(1);
        // The picture's last line, up to where its source ends.
        const end = doc.indexOf(")", doc.indexOf("](")) + 1;
        expect(drawn[0]?.to).toBe(end);
        expect(state.doc.lineAt(drawn[0]?.from ?? 0).number).toBe(state.doc.lineAt(end).number);
      });

  it("a link, its title, a formula and a comment over two lines cover no line break", () => {
    for (const doc of [
      "See [the long\nname](Plan.md) there",
      'See [Plan](Plan.md\n"A title") there',
      "Take $a +\nb$ here",
      "[![A gull\nflying](b.png)](https://example.com)",
      "Words <!-- not\nshown --> more",
      "See [[Plan|the long\nname]] there",
      "A **bold\nword** and ==marked\nwords==",
      "Said^[in a\nnote] and [^1]\n\n[^1]: more\n  words",
      'Words <span style="color: red">over\ntwo</span> and <img\nsrc="b.png"> more',
      '> [!note] Title\n> See [Plan](Plan.md\n> "A title") there',
      "`code over\ntwo` and ~~gone\nwords~~ and <https://example.com>",
    ]) {
      const { state, out } = covers(doc, () => "Plan.md", true);
      for (const c of out)
        expect(c.to, `${doc} ${JSON.stringify(c)}`).toBeLessThanOrEqual(
          state.doc.lineAt(c.from).to,
        );
    }
  });

  it("a picture on one line is drawn as before, over the whole of its source", () => {
    const { out } = covers("![A gull](b.png)", () => "b.png", true);
    expect(out.map((c) => [c.from, c.to])).toEqual([[0, 16]]);
  });
});
