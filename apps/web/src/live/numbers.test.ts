import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { listWriting } from "./listMarks.ts";
import { changeLevel, labelOfMark, numberLabel } from "./numbers.ts";

/** A stand-in view: the state, and a count of the transactions a key makes. */
function press(text: string, at: string, more: boolean, to?: string, on = false) {
  let state = EditorState.create({
    doc: text,
    extensions: [markdown(), indentUnit.of("\t"), listWriting.of(on)],
    selection: EditorSelection.range(text.indexOf(at), text.indexOf(to ?? at) + (to ?? at).length),
  });
  let transactions = 0;
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      transactions++;
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  const ran = changeLevel(more)(view);
  return { text: state.doc.toString(), transactions, ran, state };
}

describe("Tab and Shift-Tab in a numbered list", () => {
  it("indents selected fenced code without treating its words as task descriptions", () => {
    const text = "```ts\nconst a = 1;\n  const b = 2;\n```\n";
    expect(press(text, "const a", true, "const b = 2;").text).toBe(
      "```ts\n\tconst a = 1;\n\t  const b = 2;\n```\n",
    );
  });

  const list = "1. aa\n2. bb\n3. xxx\n4. ttt\n";
  it("Tab makes the item the first of a list under the one above; the list it left closes up", () => {
    const r = press(list, "xxx", true);
    expect(r.text).toBe("1. aa\n2. bb\n\t1. xxx\n3. ttt\n");
    expect(r.transactions).toBe(1);
  });
  it("Tab on several items numbers them from 1, and the rest of the list follows on", () => {
    expect(press("1. a\n2. b\n3. c\n4. d\n5. e\n", "c", true, "d").text).toBe(
      "1. a\n2. b\n\t1. c\n\t2. d\n3. e\n",
    );
  });
  it("Tab under an item that already has a list continues that list", () => {
    expect(press("1. a\n\t1. p\n\t2. q\n2. b\n", "b", true).text).toBe(
      "1. a\n\t1. p\n\t2. q\n\t3. b\n",
    );
  });
  it("Shift-Tab numbers the item after the one it came out of, and the list it left closes up", () => {
    expect(press("1. aa\n2. bb\n\t1. x\n\t2. y\n\t3. z\n3. cc\n", "x", false).text).toBe(
      "1. aa\n2. bb\n3. x\n\t1. y\n\t2. z\n4. cc\n",
    );
  });
  it("the first item of a list indented leaves the rest starting where the list did", () => {
    expect(press("1. a\n2. b\n3. c\n", "a", true).text).toBe("\t1. a\n1. b\n2. c\n");
  });
  it("a bullet list is left alone, and a list's own start is kept", () => {
    expect(press("- a\n- b\n", "b", true).text).toBe("- a\n\t- b\n");
    expect(press("7. a\n8. b\n3. far\n", "far", true).text).toBe("7. a\n8. b\n\t1. far\n");
  });
  it("keeps the cursor in the item's words", () => {
    const r = press(list, "xxx", true);
    expect(r.state.doc.sliceString(r.state.selection.main.from)).toMatch(/^xxx/);
  });
});

describe("the number a nested item shows", () => {
  /** The labels drawn for every numbered mark of a note, in order. */
  const labels = (text: string) => {
    const state = EditorState.create({ doc: text, extensions: [markdown()] });
    const out: (string | null)[] = [];
    ensureSyntaxTree(state, state.doc.length, 5000)?.iterate({
      enter: (n) => {
        if (n.name === "ListMark") out.push(labelOfMark(n.node, (a, b) => state.sliceDoc(a, b)));
      },
    });
    return out;
  };
  it("joins the ancestors' numbers and keeps the delimiter", () => {
    expect(numberLabel([], 1, ".")).toBe("1.");
    expect(numberLabel([2], 1, ")")).toBe("2.1)");
    expect(numberLabel([2, 1], 3, ".")).toBe("2.1.3.");
  });
  it("shows 2.1 under item 2, and 2.1.1 a level deeper", () => {
    expect(labels("1. a\n2. b\n   1. c\n   2. d\n      1. e\n3. f\n")).toEqual([
      "1.",
      "2.",
      "2.1.",
      "2.2.",
      "2.2.1.",
      "3.",
    ]);
  });
  it("counts from where a list starts: 3 then 3.1", () => {
    expect(labels("3. a\n   1. b\n4. c\n")).toEqual(["3.", "3.1.", "4."]);
  });
  it("counts as markdown and Reading do: 1. 1. 1. reads 1, 2, 3, and 2.1 under the second", () => {
    expect(labels("1. a\n1. b\n   1. c\n   1. d\n1. e\n")).toEqual([
      "1.",
      "2.",
      "2.1.",
      "2.2.",
      "3.",
    ]);
  });
  it("keeps ) as written", () => {
    expect(labels("1) a\n   1) b\n")).toEqual(["1)", "1.1)"]);
  });
  it("shows plain numbers for a numbered list under a bullet, at any depth", () => {
    expect(labels("- a\n  1. b\n  2. c\n     1. d\n")).toEqual([null, "1.", "2.", "1."]);
  });
  it("is null for a bullet", () => {
    expect(labels("- a\n  - b\n")).toEqual([null, null]);
  });
  it("works for items of Chinese text", () => {
    expect(labels("1. 买菜\n2. 做饭\n   1. 洗米\n   2. 煮饭\n")).toEqual([
      "1.",
      "2.",
      "2.1.",
      "2.2.",
    ]);
  });
});

describe("Tab over lines of words (22 October 2026: a task's description lines turned ragged)", () => {
  const task =
    "- [ ] 15:00 Video Meeting\n\nDescription\nThis appointment will take place.\n\nAttendees: Dr Sweeney\n";
  it("words under an item join it, indented to its words, never into a code block", () => {
    const r = press(task, "Description", true, "Sweeney");
    expect(r.text).toBe(
      "- [ ] 15:00 Video Meeting\n\n  Description\n  This appointment will take place.\n\n  Attendees: Dr Sweeney\n",
    );
    expect(r.transactions).toBe(1);
  });
  it("words already part of the item stay where they are, and the key is still taken", () => {
    const inside = "- [ ] task\n\n  Description\n  More words.\n";
    const r = press(inside, "Description", true, "words.");
    expect(r.text).toBe(inside);
    expect(r.ran).toBe(true);
    expect(r.transactions).toBe(0);
  });
  it("words with no item above stay where they are", () => {
    const plain = "First paragraph.\n\nSecond paragraph.\n";
    expect(press(plain, "First", true, "Second").text).toBe(plain);
  });
  it("an item moved in takes its own words with it", () => {
    expect(press("- a\n- b\n  more of b\n", "b", true, "more").text).toBe(
      "- a\n\t- b\n\t  more of b\n",
    );
  });
  it("words under a numbered item line up with its words", () => {
    expect(press("1. one\nwords\n", "words", true).text).toBe("1. one\n   words\n");
  });
});

describe("Tab and Shift-Tab with the list-writing piece (docs/list-writing-plan.md, 3.8 and 3.11)", () => {
  const tab = (text: string, at: string, to?: string) => press(text, at, true, to, true);
  const back = (text: string, at: string, to?: string) => press(text, at, false, to, true);

  it("a list written 1. 1. 1. is left as written (fails today: the rest is renumbered)", () => {
    expect(tab("1. a\n1. b\n1. c\n", "b").text).toBe("1. a\n\t1. b\n1. c\n");
    // Without the piece, today's rule renumbers it.
    expect(press("1. a\n1. b\n1. c\n", "b", true).text).toBe("1. a\n\t1. b\n2. c\n");
  });
  it("a list out of order is left as written, and so is the list it joins", () => {
    expect(tab("1. a\n\t4. p\n\t2. q\n2. b\n3. c\n", "b").text).toBe(
      "1. a\n\t4. p\n\t2. q\n\t2. b\n2. c\n",
    );
  });
  it("a list in sequence is still put right, from any start", () => {
    expect(tab("5. a\n6. b\n7. c\n", "b").text).toBe("5. a\n\t1. b\n6. c\n");
    expect(back("1. a\n\t1. b\n\t2. x\n2. c\n", "b").text).toBe("1. a\n2. b\n\t1. x\n3. c\n");
  });
  it("an item's own words and a quote inside it move with it by its step (Codex review, steps 4-9)", () => {
    // Shift-Tab: the continuation after a blank line stays the item's words, not a paragraph.
    expect(back("- p\n  - target\n\n    continuation\n  - sibling\n", "target").text).toBe(
      "- p\n- target\n\n  continuation\n  - sibling\n",
    );
    // Tab: a quote written inside the item is its words, not a quote that holds it.
    expect(tab("- p\n- target\n  > quote\n", "target").text).toBe("- p\n\t- target\n\t  > quote\n");
  });
  it("a quoted list written inside an item moves with it and is never the lead (Codex recheck)", () => {
    expect(back("- p\n  - target\n\n      > - inside\n", "target").text).toBe(
      "- p\n- target\n\n    > - inside\n",
    );
    expect(tab("- p\n  - other\n  - target\n    > - inside\n", "target").text).toBe(
      "- p\n  - other\n    - target\n      > - inside\n",
    );
  });
  it("Tab on a list's first item does nothing, and the key is still taken", () => {
    for (const text of ["- a\n- b\n", "Words\n\n1. a\n2. b\n", "- p\n\t- a\n\t- b\n"]) {
      const r = tab(text, "a");
      expect(r.text).toBe(text);
      expect(r.ran).toBe(true);
      expect(r.transactions).toBe(0);
    }
  });
  it("Tab follows the spaces the note nests with", () => {
    expect(tab("- a\n  - x\n- b\n- c\n", "c").text).toBe("- a\n  - x\n- b\n  - c\n");
    expect(tab("- a\n    - x\n- b\n- c\n", "c").text).toBe("- a\n    - x\n- b\n    - c\n");
    // A numbered parent's words start at column 3: spaces to there.
    expect(tab("- a\n  - x\n\n1. b\n2. c\n", "c").text).toBe("- a\n  - x\n\n1. b\n   1. c\n");
  });
  it("Tab follows tabs where the note nests with tabs, and the editor's tab where it has no nesting", () => {
    expect(tab("- a\n\t- x\n- b\n- c\n", "c").text).toBe("- a\n\t- x\n- b\n\t- c\n");
    expect(tab("- a\n- b\n", "b").text).toBe("- a\n\t- b\n");
  });
  it("Tab joins the list already under the item above, at its indent", () => {
    expect(tab("1. a\n   1. p\n2. b\n", "b").text).toBe("1. a\n   1. p\n   2. b\n");
  });
  it("Tab never gives fewer columns than the parent's words: five spaces under 100.", () => {
    expect(tab("100. a\n101. b\n", "b").text).toBe("100. a\n     1. b\n");
  });
  it("Tab and Shift-Tab change levels inside a quote, after its marks", () => {
    expect(tab("> - a\n> - b\n", "b").text).toBe("> - a\n>   - b\n");
    expect(back("> - a\n>   - b\n", "b").text).toBe("> - a\n> - b\n");
    expect(tab("> [!note]\n> 1. a\n> 2. b\n> 3. c\n", "b").text).toBe(
      "> [!note]\n> 1. a\n>    1. b\n> 2. c\n",
    );
  });
  it("Shift-Tab takes an item to its parent's indent, however deep it was written", () => {
    expect(back("100. a\n     - b\n", "b").text).toBe("100. a\n- b\n");
    expect(back("- a\n  - b\n    - c\n", "b", "c").text).toBe("- a\n- b\n  - c\n");
  });
  it("selected items move together, deeper ones keeping their place under the first", () => {
    expect(tab("- a\n  - x\n- b\n  - c\n- d\n", "b", "d").text).toBe(
      "- a\n  - x\n  - b\n    - c\n  - d\n",
    );
  });
});

describe("Tab and Shift-Tab, Codex review findings", () => {
  const tab = (text: string, at: string, to?: string) => press(text, at, true, to, true);
  const back = (text: string, at: string, to?: string) => press(text, at, false, to, true);
  it("an item's later words move by the item's own step, never into code", () => {
    expect(tab("- a\n  - x\n- b\n\n  more\n", "b", "more").text).toBe(
      "- a\n  - x\n  - b\n\n    more\n",
    );
  });
  it("a number that grows a digit takes its items with its words", () => {
    expect(back("8. a\n   1. x\n9. b\n   - kid\n", "x").text).toBe(
      "8. a\n9. x\n10. b\n    - kid\n",
    );
  });
  it("a number that grows a digit takes a quote written inside its item too (Codex recheck)", () => {
    expect(back("8. a\n   1. x\n9. b\n   > quote\n", "x").text).toBe(
      "8. a\n9. x\n10. b\n    > quote\n",
    );
    expect(back("> 8. a\n>    1. x\n> 9. b\n>    > quote\n", "x").text).toBe(
      "> 8. a\n> 9. x\n> 10. b\n>     > quote\n",
    );
  });
  it("an item takes the items under it along, Tab and Shift-Tab (step 6; fails without: the children stay)", () => {
    const on = (t: string, at: string, more: boolean) => press(t, at, more, undefined, true).text;
    expect(on("- a\n- b\n\t- c\n", "b", true)).toBe("- a\n\t- b\n\t\t- c\n");
    expect(on("- a\n\t- b\n\t\t- c\n\t\t  more\n", "b", false)).toBe("- a\n- b\n\t- c\n\t  more\n");
    // A custom start under the item is kept as written.
    expect(on("1. a\n2. b\n\t5. x\n\t6. y\n", "b", true)).toBe(
      "1. a\n\t1. b\n\t\t5. x\n\t\t6. y\n",
    );
  });
  it("with the piece off, quoted numbers are left as they were", () => {
    const text = "> 1. a\n> 1. b\n> 1. c\n";
    expect(press(text, "b", false).text).toBe(text);
  });
});
