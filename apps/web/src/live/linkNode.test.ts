// Core's render reaches the spell checker, whose package has no types of its own.
/// <reference path="../../../../packages/core/src/spell/nspell.d.ts" />
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { ResolvedLink } from "../../../../packages/core/src/links/resolve.ts";
import { parseNote } from "../../../../packages/core/src/markdown/parse.ts";
import { type RenderEnvironment, renderNote } from "../../../../packages/core/src/render/render.ts";
import { isLink, restsOnUnread } from "./linkNode.ts";

/** The `[...]` of a text that are links, as written. */
function links(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const out: string[] = [];
  ensureSyntaxTree(state, doc.length, 5000)?.iterate({
    enter(n) {
      if (n.name === "Link" && isLink(state, n.node)) out.push(state.sliceDoc(n.from, n.to));
    },
  });
  return out;
}

const env: RenderEnvironment = {
  resolve: (l): ResolvedLink => ({ ...l, to: null, status: "broken" }),
  read: () => undefined,
  noteHref: (p) => p,
  fileHref: (p) => p,
  tagHref: (t) => t,
  mermaid: "code",
  asNote: true,
  editable: true,
};

const WORDS = [
  "- & ([scriptblock]::Create((irm https://example.com/install.ps1)))",
  "Use [x] here",
  "[a] and [b]",
  "array[0] and map[key]",
  "Array.from([1,2])",
  "[1, 2, 3]",
  "see [text][ref] here",
  "see [text][] here",
  "[link](not a url)",
  "[the **bold** words]",
  "见 [注一] 处",
  "[a]\n\n[b]: https://example.com",
  "[a][c]\n\n[a]: https://example.com",
  "[10:30] standup",
  "[TODO]: fix this thing\n\nand [TODO] again",
  "[Speaker 1]: hello there all",
  "[a]\n\n```\n[a]: /b\n```",
  "[a]\n\nwords\n[a]: /b",
  '[a]\n\n[a]: /b "First part\n\nsecond part"',
  "see [https://example.com/a] x",
];

const LINKS: [string, string[]][] = [
  ["[a](https://example.com)", ["[a](https://example.com)"]],
  ["[a](<b c>)", ["[a](<b c>)"]],
  ["[a]()", ["[a]()"]],
  ["[a]\n\n[a]: https://example.com", ["[a]"]],
  ["[A  b]\n\n[a B]: https://example.com", ["[A  b]"]],
  ["[words][a]\n\n[a]: https://example.com", ["[words][a]"]],
  ["[a][]\n\n[a]: https://example.com", ["[a][]"]],
  ["[a]\n\n> [a]: https://example.com", ["[a]"]],
  ["[a]\n\n- [a]: https://example.com", ["[a]"]],
  ["[a]\n\n[a]:\n  https://example.com", ["[a]"]],
  ['[a]\n\n[a]: https://example.com "A title"', ["[a]"]],
  ['[a]\n\n[a]: https://example.com "Say \\"hi\\""', ["[a]"]],
  ['[a]\n\n[a]: https://example.com "First part\nsecond part"', ["[a]"]],
  ['[a]\n\n[a]: https://example.com "C:\\\ntemp"', ["[a]"]],
  ["[a]\n\n> [a]: https://example.com (First part\n> second part)", ["[a]"]],
  ["> [a\n> b]\n\n[a b]: https://example.com", ["[a\n> b]"]],
  ["[注一]\n\n[注一]: https://example.com", ["[注一]"]],
];

/** What Reading draws: its links' count, and whether a bracket is seen. */
const reading = (text: string) => {
  const html = renderNote("Note.md", text, env).html;
  return { links: html.match(/<a\b/g)?.length ?? 0, html };
};

describe("which [words] are links", () => {
  // Read beside Reading's own drawing, so the two never part.
  it.each(WORDS.filter((t) => !/https?:/.test(t)))("Reading shows %j as words too", (text) => {
    expect(reading(text).links).toBe(0);
    expect(reading(text).html).toContain("[");
  });

  it.each(LINKS)("Reading does not show the brackets of %j", (text) => {
    expect(reading(text).html.replace(/<[^>]*>/g, "")).not.toContain("[");
  });

  it.each(WORDS)("leaves the brackets of %j as words", (text) => {
    expect(links(text)).toEqual([]);
  });

  it.each(LINKS)("reads %j as a link", (text, want) => {
    expect(links(text)).toEqual(want);
  });

  it("a name whose definition is past what the parser has read is asked about again", () => {
    const text = `See [a] here\n\n${"Words of the note. ".repeat(400)}\n\n\`\`\`\n[a]: https://example.com\n\`\`\`\n`;
    let state = EditorState.create({
      doc: text,
      extensions: [markdown({ base: markdownLanguage })],
    });
    const drawn = () => {
      for (let n = syntaxTree(state).resolveInner(6, 1); ; ) {
        if (n.name === "Link") return isLink(state, n);
        if (!n.parent) throw new Error("no [a]");
        n = n.parent;
      }
    };
    // Nothing is asked of the note until it shows a name.
    expect(restsOnUnread(state)).toBe(false);
    expect(drawn()).toBe(true);
    expect(restsOnUnread(state)).toBe(true);
    ensureSyntaxTree(state, text.length, 5000);
    state = state.update({}).state;
    expect(drawn()).toBe(false);
    expect(restsOnUnread(state)).toBe(false);
  });
});
