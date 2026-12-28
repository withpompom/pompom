import { CompletionContext } from "@codemirror/autocomplete";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { ADDRESS_ENDS } from "@pompom/core/address-end";
import { describe, expect, it } from "vitest";
import { elementAt } from "./clicks.ts";
import { tagCompletion } from "./factMenus.ts";

const a = "https://example.com/c";
const open = (doc: string) => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const urls: string[] = [];
  ensureSyntaxTree(state, doc.length, 5000)?.iterate({
    enter: (n) => {
      if (n.name === "URL") urls.push(state.sliceDoc(n.from, n.to));
    },
  });
  return { state, urls };
};

describe("where a bare address ends in the editor (core's address-end.test.ts is the same for Reading)", () => {
  it("at Chinese punctuation, as it is drawn and as it is followed", () => {
    for (const end of ADDRESS_ENDS) {
      const { state, urls } = open(`见 ${a}${end}后面 ${a}.${end}`);
      expect(urls, end).toEqual([a, a]);
      expect(elementAt(state, 5), end).toMatchObject({ kind: "url", url: a, from: 2 });
      expect(elementAt(state, 2 + a.length + 2), end).toBeNull();
    }
    expect(open("https://zh.wikipedia.org/wiki/北京").urls).toEqual([
      "https://zh.wikipedia.org/wiki/北京",
    ]);
  });
  it("an address given as one keeps them", () => {
    expect(open(`[x](${a}，d)`).urls).toEqual([`${a}，d`]);
    const { state, urls } = open(`<${a}（#work）>`);
    expect(urls).toEqual([`${a}（#work）`]);
    expect(elementAt(state, 28)).toMatchObject({ kind: "url", url: `${a}（#work）`, from: 1 });
    // A `<` written as itself begins none; one after an escaped backslash does.
    for (const [before, want] of [
      ["\\", a],
      ["\\\\", `${a}，d`],
    ] as const) {
      const { state, urls } = open(`${before}<${a}，d>`);
      expect(urls, before).toEqual([want]);
      expect(elementAt(state, before.length + 3), before).toMatchObject({ kind: "url", url: want });
    }
  });
  it("and a tag begun after it is offered", async () => {
    const asked: string[] = [];
    const source = {
      tags: (typed: string) => {
        asked.push(typed);
        return Promise.resolve([]);
      },
    };
    for (const [doc, want] of [
      [`${a}（#wo`, 1],
      [`${a}/“x`, 0],
      [`${a}?（x) (#wo`, 1],
      [`${a}'#wo`, 0],
      [`<${a}（#wo`, 0],
    ] as const) {
      asked.length = 0;
      const { state } = open(doc);
      await tagCompletion(source as never)(new CompletionContext(state, doc.length, false));
      expect(asked.length, doc).toBe(want);
    }
  });
});
