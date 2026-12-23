// The menu after `[[Note#` and `[[#` (docs/completion-plan.md, 15.4): which headings it offers,
// what taking one writes, and that its rule for a heading's words is core's.
import {
  type Completion,
  CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { linkHeading } from "./anchors.ts";
import { headingCompletion, type LinkHeading, ownHeadings } from "./editor.ts";

const stateOf = (doc: string) => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
};

/** A stand-in view that types on after a take. */
interface Typist {
  state: EditorState;
  dispatch: (spec: TransactionSpec) => void;
}
type Row = Completion & { level: number; same: boolean };

const ARM: LinkHeading[] = [
  { level: 1, text: "Arm", anchor: "Arm", same: false, words: "Overview." },
  { level: 2, text: "Results | Discussion", anchor: "Results Discussion", same: false, words: "" },
  { level: 2, text: "Results Discussion", anchor: "Results Discussion", same: true, words: "" },
  { level: 3, text: "Grippers", anchor: "Grippers", same: false, words: "Soft ones." },
];

async function menu(doc: string, find = async (_: string) => ARM, asked: string[] = []) {
  const state = stateOf(doc);
  const source = headingCompletion({
    find: (name) => {
      asked.push(name);
      return find(name);
    },
  });
  const r = (await source(new CompletionContext(state, doc.length, false))) as
    | (Omit<CompletionResult, "options"> & { options: Row[] })
    | null;
  return { state, r };
}

/** Take a row as CodeMirror would, on a stand-in view, and give the text and caret after. */
async function take(
  doc: string,
  label: string,
  after = "",
  find = async (_: string) => ARM,
  typing?: (view: Typist) => void,
) {
  const { state, r } = await menu(doc, find);
  const row = r?.options.find((o) => o.label === label);
  if (!row || typeof row.apply !== "function") throw new Error(`no row ${label}`);
  let now = EditorState.create({ doc: doc + after, extensions: [markdown()] });
  const view = {
    dom: { isConnected: true },
    get state() {
      return now;
    },
    dispatch: (spec: TransactionSpec) => {
      now = now.update(spec).state;
    },
  };
  row.apply(view as never, row, r?.from ?? 0, state.doc.length);
  // Nothing written before core is asked again.
  const written = now.doc.toString();
  typing?.(view);
  await new Promise((go) => setTimeout(go, 0));
  return { written, text: now.doc.toString(), caret: now.selection.main.head };
}

describe("the [[Note# menu", () => {
  it("offers the note's headings in its order, indented by level, with the section's words", async () => {
    const asked: string[] = [];
    const { r } = await menu("See [[Arm#", async () => ARM, asked);
    expect(asked).toEqual(["Arm"]);
    expect(r?.options.map((o) => [o.label, o.level, o.detail])).toEqual([
      ["Arm", 1, "Overview."],
      ["Results | Discussion", 2, ""],
      ["Results Discussion", 2, "same as above"],
      ["Grippers", 3, "Soft ones."],
    ]);
  });

  it("keeps only the headings holding what was typed, ignoring case and what a link leaves out", async () => {
    const { r } = await menu("See [[Arm#results disc");
    expect(r?.options.map((o) => o.label)).toEqual(["Results | Discussion", "Results Discussion"]);
  });

  it("does not open after | (your own words) or without a #", async () => {
    expect((await menu("See [[Arm#Grippers|soft")).r).toBeNull();
    expect((await menu("See [[Arm")).r).toBeNull();
  });

  it("writes [[Note#Heading]] with what a link holds, closing the link, the caret after it", async () => {
    const doc = "See [[Arm#res";
    const { text, caret } = await take(doc, "Results | Discussion");
    expect(text).toBe("See [[Arm#Results Discussion]]");
    expect(caret).toBe(text.length);
  });

  it("uses a ]] already there, and works the same in an embed", async () => {
    const closed = await take("See [[Arm#gr", "Grippers", "]] after");
    expect(closed.text).toBe("See [[Arm#Grippers]] after");
    expect(closed.caret).toBe("See [[Arm#Grippers]]".length);
    expect((await take("![[Arm#", "Grippers")).text).toBe("![[Arm#Grippers]]");
  });

  it("never takes a heading with the same words as an earlier one", async () => {
    const doc = "See [[Arm#";
    const { state, r } = await menu(doc);
    const row = r?.options.find((o) => o.same);
    let written = false;
    const view = {
      state,
      dispatch: () => {
        written = true;
      },
    };
    if (typeof row?.apply === "function") row.apply(view as never, row, r?.from ?? 0, doc.length);
    await new Promise((go) => setTimeout(go, 0));
    expect(written).toBe(false);
  });

  it("writes only once core, asked again, still gives the heading", async () => {
    let calls = 0;
    const find = async () => (calls++ === 0 ? ARM : []);
    const r = await take("See [[Arm#gr", "Grippers", "", find);
    expect(r.written).toBe("See [[Arm#gr");
    expect(r.text).toBe("See [[Arm#gr");
  });

  it("writes nothing when something was typed before core answered: the typing wins", async () => {
    const typeOn = (view: Typist) =>
      view.dispatch({
        changes: { from: view.state.doc.length, insert: " and" },
        selection: { anchor: view.state.doc.length + 4 },
      });
    const r = await take("See [[Arm#gr", "Grippers", "", async () => ARM, typeOn);
    expect(r.text).toBe("See [[Arm#gr and");
  });

  it("sends core the note's words as they are now, unsaved changes and all", async () => {
    const texts: string[] = [];
    const state = stateOf("x #health\n[[Arm#");
    const source = headingCompletion({
      find: async (_name, text) => {
        texts.push(text);
        return ARM;
      },
    });
    await source(new CompletionContext(state, state.doc.length, false));
    expect(texts).toEqual(["x #health\n[[Arm#"]);
  });

  it("adds no ]] before | and your own words", async () => {
    const r = await take("See [[Arm#gr", "Grippers", "|soft]]");
    expect(r.text).toBe("See [[Arm#Grippers|soft]]");
    expect(r.caret).toBe("See [[Arm#Grippers".length);
  });

  it("shows nothing for a name that finds no note, or none that may be shown here", async () => {
    expect((await menu("See [[Nothing#", async () => [])).r).toBeNull();
  });
});

describe("the [[# menu: the note's own headings, from the editor's text", () => {
  const doc = [
    "# Plan",
    "",
    "First words of the plan.",
    "",
    "```",
    "# not a heading",
    "```",
    "",
    "## Steps | order",
    "- step one",
    "",
    "Written",
    "===",
    "",
    "## Plan",
    "",
    "See [[#st",
  ].join("\n");

  it("lists them with levels, words and what a link writes, code left out", () => {
    expect(ownHeadings(stateOf(doc))).toEqual([
      { level: 1, text: "Plan", anchor: "Plan", same: false, words: "First words of the plan." },
      { level: 2, text: "Steps | order", anchor: "Steps order", same: false, words: "step one" },
      { level: 1, text: "Written", anchor: "Written", same: false, words: "" },
      { level: 2, text: "Plan", anchor: "Plan", same: true, words: "See [[#st" },
    ]);
  });

  it("leaves out the properties' closing ---, a lone - underline, and markup in the words", () => {
    const hs = ownHeadings(
      stateOf(
        "---\ntags: [a]\n---\n# The **big** `idea` [site](https://x.y)\n\nIt *is* big.\n\nnot a heading\n-\n",
      ),
    );
    expect(hs.map((h) => [h.text, h.anchor, h.words])).toEqual([
      ["The big idea site", "The big idea site", "It is big."],
    ]);
  });

  it("reads a heading's own words: not a quote's marks, a Setext heading's every line, references read", () => {
    const hs = ownHeadings(stateOf("> ## Topic &amp; more ##\n\nTwo\nlines\n---\n\npara\n"));
    expect(hs.map((h) => [h.level, h.text, h.anchor])).toEqual([
      [2, "Topic & more", "Topic & more"],
      [2, "Two lines", "Two lines"],
    ]);
  });

  it("reads named references as the parser does, and leaves inline code as written", () => {
    const hs = ownHeadings(stateOf("## &copy; 2026 and `&amp;`\n"));
    expect(hs.map((h) => h.text)).toEqual(["© 2026 and &amp;"]);
  });

  it("asks core for nothing and writes [[#Heading]]", async () => {
    const asked: string[] = [];
    const { r } = await menu(doc, async () => ARM, asked);
    expect(asked).toEqual([]);
    expect(r?.options.map((o) => o.label)).toEqual(["Steps | order"]);
    expect((await take(doc, "Steps | order")).text.endsWith("See [[#Steps order]]")).toBe(true);
  });
});

describe("a heading's words in a link", () => {
  it("are left out by the same rule as core's", async () => {
    const core = await import("../../../packages/core/src/links/heading-path.ts");
    for (const s of [
      "Results | Discussion",
      "  C# and [[F#]]  ^x ",
      "|#[]^",
      "Café  au lait",
      "中文 | 标题",
      "étude",
    ])
      expect(linkHeading(s)).toBe(core.linkHeading(s));
  });
});
