// The tag and property menus (docs/completion-plan.md, 15.2): where they open and where they never
// do, what taking a row writes, and that a take is checked with core again and dropped if anything
// was typed meanwhile.
import {
  type Completion,
  CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  type FactSource,
  inProperties,
  type KeyRow,
  propertyCompletion,
  type TagRow,
  tagCompletion,
  type ValueRow,
} from "./factMenus.ts";
import { tabRows } from "./menuRows.ts";
import { openProperties, propertiesOpen } from "./rhythm.ts";

const TAGS: TagRow[] = [
  { tag: "project/pompom", notes: 3, private: false, write: "project/pompom" },
  { tag: "pro-tips", notes: 1, private: false, write: "pro-tips" },
  { tag: "health", private: true, write: "health" },
];
const KEYS: KeyRow[] = [
  { key: "status", notes: 4, write: "status" },
  { key: "Stage", notes: 1, write: "Stage" },
];
const VALUES: ValueRow[] = [
  { value: "draft", kind: "text", notes: 2, write: "draft" },
  { value: "2026", kind: "text", notes: 1, write: '"2026"' },
  { value: "done", kind: "text", notes: 1, write: "done" },
];

interface Asked {
  kind: string;
  start: string;
  text?: string | undefined;
  typing?: { from: number; to: number };
}
/**
 * `goneWhenTaken`: the row is gone by the time it is taken, so the ask made again then finds
 * nothing. Tags: every ask after the menu's first (the menu itself asks with the words too);
 * keys and values: an ask with the words.
 */
function sourceOf(asked: Asked[] = [], o: { goneWhenTaken?: boolean } = {}): FactSource {
  return {
    tags: async (start, _limit, text, typing) => {
      asked.push({ kind: "tags", start, text, ...(typing ? { typing } : {}) });
      return o.goneWhenTaken && asked.filter((a) => a.kind === "tags").length > 1 ? [] : TAGS;
    },
    keys: async (start, _limit, text) => {
      asked.push({ kind: "keys", start, text });
      return o.goneWhenTaken && text !== undefined ? [] : KEYS;
    },
    values: async (key, start, _limit, text) => {
      asked.push({ kind: `values ${key}`, start, text });
      return o.goneWhenTaken && text !== undefined ? [] : VALUES;
    },
  };
}

function stateOf(doc: string, open = true, pos = doc.length) {
  let state = EditorState.create({
    doc,
    selection: { anchor: pos },
    extensions: [markdown({ base: markdownLanguage }), propertiesOpen],
  });
  if (open) state = state.update({ effects: openProperties.of(true) }).state;
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

type Result = (Omit<CompletionResult, "options"> & { options: Completion[] }) | null;
/** A doc, or a doc with the caret at a place in it (the properties' line before their end). */
type Where = string | { doc: string; pos: number };
const docOf = (w: Where) => (typeof w === "string" ? w : w.doc);
const posOf = (w: Where) => (typeof w === "string" ? w.length : w.pos);

async function menu(w: Where, source = sourceOf(), open = true) {
  const state = stateOf(docOf(w), open, posOf(w));
  const ctx = new CompletionContext(state, posOf(w), false);
  const tag = (await tagCompletion(source)(ctx)) as Result;
  const prop = (await propertyCompletion(source)(ctx)) as Result;
  return { state, r: tag ?? prop };
}
const labels = async (w: Where, source = sourceOf()) =>
  (await menu(w, source)).r?.options.map((o) => o.label) ?? null;

async function take(
  w: Where,
  label: string,
  o: { goneWhenTaken?: boolean; typed?: string; composing?: boolean } = {},
) {
  const asked: Asked[] = [];
  const source = sourceOf(asked, o);
  const { state, r } = await menu(w, source);
  const row = r?.options.find((x) => x.label === label);
  if (!row || typeof row.apply !== "function") throw new Error(`no row ${label}`);
  let now = state;
  let changes = 0;
  const specs: TransactionSpec[] = [];
  const view = {
    dom: { isConnected: true },
    composing: false,
    compositionStarted: false,
    get state() {
      return now;
    },
    dispatch: (spec: TransactionSpec) => {
      changes++;
      specs.push(spec);
      now = now.update(spec).state;
    },
  };
  row.apply(view as never, row, r?.from ?? 0, posOf(w));
  const before = now.doc.toString();
  if (o.typed) now = now.update({ changes: { from: posOf(w), insert: o.typed } }).state;
  // An input method begun before core answered.
  if (o.composing) view.compositionStarted = true;
  await new Promise((go) => setTimeout(go, 0));
  return {
    before,
    text: now.doc.toString(),
    caret: now.selection.main.head,
    changes,
    asked,
    specs,
  };
}

describe("the tag menu", () => {
  it("opens after # and a letter where a tag is read, with counts and what a private tag does", async () => {
    const { r } = await menu("Notes on #pro");
    expect(r?.options.map((o) => [o.label, o.detail])).toEqual([
      ["project/pompom", "3 notes"],
      ["pro-tips", "1 note"],
      ["health", "makes this note private"],
    ]);
    expect(r?.options.every((o) => tabRows.has(o))).toBe(true);
    expect(await labels("#p")).not.toBeNull();
    expect(await labels("(#p")).not.toBeNull();
    expect(await labels('"#p')).not.toBeNull();
    expect(await labels("#中")).not.toBeNull();
  });

  it("asks with the note's words as written and where the tag being typed is (a half-typed tag autosaved is not offered back)", async () => {
    const asked: Asked[] = [];
    const doc = "Notes #research and #proj then more";
    await labels({ doc, pos: 25 }, sourceOf(asked));
    expect(asked).toEqual([
      { kind: "tags", start: "proj", text: doc, typing: { from: 20, to: 25 } },
    ]);
    expect(doc.slice(20, 25)).toBe("#proj");
  });

  it("never opens for a heading, a number, a word's middle, code, a link or an address", async () => {
    // Inside inline code, the caret before its closing mark.
    expect(await labels({ doc: "`code #ta`", pos: 9 })).toBeNull();
    for (const doc of [
      "# ",
      "#",
      "#2026",
      "word#tag",
      "中文#tag",
      "```\n#tag",
      "[[Note#Res",
      "[[#Res",
      "[[Note #Res",
      "[label #he",
      "#/abc",
      "see [x](http://example.com/#top",
      "example.com/#top",
    ])
      expect(await labels(doc), doc).toBeNull();
    // An escaped bracket is plain text, and a tag after it is a tag.
    expect(await labels("\\[label #pro")).not.toBeNull();
  });

  it("writes the tag as one change after core gives it again with the note's words now", async () => {
    const t = await take("Notes on #pro", "project/pompom");
    expect(t.before).toBe("Notes on #pro");
    expect(t.text).toBe("Notes on #project/pompom");
    expect(t.caret).toBe(t.text.length);
    expect(t.changes).toBe(1);
    // Core is asked about the note as it would be with the tag written: a tag that takes the
    // place of a private tag being typed is judged as the note it leaves.
    expect(t.asked.at(-1)).toEqual({
      kind: "tags",
      start: "pro",
      text: "Notes on #project/pompom",
    });
    // Kept apart in the history, so one Cmd-Z takes it back alone.
    const notes = [t.specs[0]?.annotations ?? []].flat() as { type: unknown; value: unknown }[];
    expect(notes.some((a) => a.type === isolateHistory && a.value === "full")).toBe(true);
  });

  it("writes nothing once an input method has begun meanwhile", async () => {
    expect((await take("Notes on #pro", "pro-tips", { composing: true })).text).toBe(
      "Notes on #pro",
    );
  });

  it("writes nothing when core no longer gives the row, or something was typed meanwhile", async () => {
    expect((await take("Notes on #pro", "pro-tips", { goneWhenTaken: true })).text).toBe(
      "Notes on #pro",
    );
    expect((await take("Notes on #pro", "pro-tips", { typed: "x" })).text).toBe("Notes on #prox");
  });
});

const PROPS = (body: string) => `---\n${body}\n---\nWords\n`;
/** The note with these properties, the caret at the end of the line `body` ends with. */
const at = (body: string) => ({ doc: PROPS(body), pos: `---\n${body}`.length });

describe("the properties' menus", () => {
  it("reads where the caret is: a key, a value after key: , or an item under a key", () => {
    const s = (body: string) => {
      const { doc, pos } = at(body);
      return inProperties(EditorState.create({ doc, selection: { anchor: pos } }), pos);
    };
    expect(s("type: idea\nsta")).toMatchObject({ kind: "key", start: "sta" });
    expect(s("status: dr")).toMatchObject({ kind: "value", key: "status", start: "dr" });
    expect(s("status: ")).toMatchObject({ kind: "value", key: "status", start: "" });
    const item = s("topics:\n  - maths\n  - m");
    expect(item).toMatchObject({ kind: "value", key: "topics", start: "m" });
    expect(item && [...item.have]).toEqual(["maths"]);
    expect(s('status: "dr')).toBeUndefined();
    expect(s("status: [dr")).toBeUndefined();
    expect(s("status: done # dr")).toBeUndefined();
    expect(s("  stray")).toBeUndefined();
    // A key written in quotes is read as YAML reads it.
    expect(s('"2026": dr')).toMatchObject({ kind: "value", key: "2026", start: "dr" });
    const held = s('"2026": x\n20');
    expect(held && [...held.have]).toEqual(["2026"]);
    // A list item at the line's start, as YAML allows.
    expect(s("tags:\n- a\n- b")).toMatchObject({ kind: "value", key: "tags", start: "b" });
  });

  it("offers keys and values only while the properties are open", async () => {
    const { doc, pos } = at("status: ");
    const state = stateOf(doc, false, pos);
    const r = await propertyCompletion(sourceOf())(new CompletionContext(state, pos, false));
    expect(r).toBeNull();
  });

  it("writes a value as core says it is written, quoted when it must be", async () => {
    const t = await take(at("label: "), "2026");
    expect(t.text).toBe(PROPS('label: "2026"'));
    const d = await take(at("status: dr"), "draft");
    expect(d.text).toBe(PROPS("status: draft"));
    expect(d.asked.at(-1)).toMatchObject({ kind: "values status", start: "dr" });
  });

  it("leaves out values a list already holds, and gives tags for the tags key", async () => {
    const asked: Asked[] = [];
    const l = await labels(at("status:\n  - done\n  - "), sourceOf(asked));
    expect(l).toEqual(["draft", "2026"]);
    const t = await take(at("tags:\n  - pro"), "project/pompom");
    expect(t.text).toBe(PROPS("tags:\n  - project/pompom"));
    expect(t.asked.every((a) => a.kind === "tags")).toBe(true);
  });

  it("after `key: ` alone, opens only for a value used in two notes or more", async () => {
    const one: FactSource = {
      ...sourceOf(),
      values: async () => [{ value: "My title", kind: "text", notes: 1, write: "My title" }],
    };
    expect(await labels(at("title: "), one)).toBeNull();
    expect(await labels(at("title: M"), one)).toEqual(["My title"]);
  });

  it("asks core for as many more rows as it leaves out as held", async () => {
    const limits: number[] = [];
    const counting: FactSource = {
      ...sourceOf(),
      values: async (_k, _s, limit) => {
        limits.push(limit);
        return VALUES;
      },
    };
    await labels(at("status:\n  - draft\n  - done\n  - "), counting);
    expect(limits).toEqual([10]);
  });

  it("writes a key with its colon, and leaves out keys the properties already hold", async () => {
    expect(await labels(at("status: draft\nst"))).toEqual(["Stage"]);
    const k = await take(at("type: idea\nst"), "status");
    expect(k.text).toBe(PROPS("type: idea\nstatus: "));
  });
});
