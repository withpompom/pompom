// Keys that turned words into code, or code's neighbours out of their item (Desk's review of lists,
// 19 December 2026). Each note is read again after the key.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { tabKeys } from "../editor.ts";
import { continueMarkup, footnoteDown } from "./keys.ts";
import { backspaceLayer, itemAbove } from "./listKeys.ts";
import { listWriting } from "./listMarks.ts";
import { changeLevel } from "./numbers.ts";

/** The state after a key, the cursor at `from`, or a selection to `to`. */
function run(
  text: string,
  from: number,
  press: (v: EditorView) => boolean,
  to = from,
  said = { taken: false },
) {
  let state = EditorState.create({
    doc: text,
    extensions: [
      markdown({ base: markdownLanguage }),
      indentUnit.of("\t"),
      listWriting.of(true),
      tabKeys,
      ...(text.includes("\r\n") ? [EditorState.lineSeparator.of("\r\n")] : []),
    ],
    selection: EditorSelection.single(from, to),
  });
  // Read to its end, then taken into the state: on a busy machine its first read stops short.
  ensureSyntaxTree(state, text.length, 5000);
  state = state.update({}).state;
  const view = {
    composing: false,
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  said.taken = press(view);
  return state;
}
/** A key with the cursor just before `at`: whether it was taken, and the note after. */
function key(text: string, at: string, press: (v: EditorView) => boolean) {
  const said = { taken: false };
  const state = run(text, text.indexOf(at), press, undefined, said);
  return { taken: said.taken, text: state.doc.toString() };
}
/** The note after a key over a selection from just before one place to just before another. */
const select = (text: string, from: string, to: string, press: (v: EditorView) => boolean) =>
  run(text, text.indexOf(from), press, text.indexOf(to)).doc.toString();
const tab = (v: EditorView) =>
  v.state
    .facet(keymap)
    .flat()
    .find((b) => b.key === "Tab")
    ?.run?.(v) ?? false;
const backspace = (v: EditorView) => {
  const spec = backspaceLayer(v.state);
  if (spec) v.dispatch(spec);
  return !!spec;
};

const HELD = "- How about:\n\n  ```\n  code line\n  more\n  ```\n\n  - first one\n- after it\n";

describe("Backspace beside a code block in an item", () => {
  it.each([
    ["the code's first line", HELD, "code line"],
    ["the opening fence", HELD, "```\n  code"],
    ["the closing fence", HELD, "```\n\n"],
    ["words under a table", "- a\n\n  | x |\n  | - |\n  | 1 |\n\n- b\n\n  # H\n  words\n", "words"],
  ])("does nothing at %s", (_, text, at) => {
    expect(key(text, at, backspace)).toEqual({ taken: true, text });
  });
  it.each([
    ["a tab typed there goes", "  \tcode", "  code"],
    ["its own spaces go a step at a time", "        code", "      code"],
    ["an empty first line goes", "  \n  code", "  code"],
    ["a tab over the fence's column leaves the spaces up to it", "\tcode", "  code"],
  ])("on the code's first line %s", (_, was, left) => {
    const text = HELD.replace("  code", was);
    const at = was.startsWith("  \n") ? "\n  code" : "code line";
    expect(key(text, at, backspace).text).toBe(HELD.replace("  code", left));
  });
  it.each([
    ["a tab", "\t"],
    ["a tab and spaces", "\t  "],
  ])("takes %s before later code back to the fence, never past it", (_, ws) => {
    const text = `- a\n\n  \`\`\`\n  x\n${ws}code\n  \`\`\`\n\n  - k\n- z`;
    let state = run(text, text.indexOf("code"), backspace);
    if (ws.length > 1) state = run(state.doc.toString(), state.selection.main.head, backspace);
    expect(state.doc.toString()).toBe(text.replace(`${ws}code`, "  code"));
    expect(state.selection.main.head).toBe(state.doc.toString().indexOf("code"));
  });
  it.each([
    ["of a block not closed", "- a\n  ```", "\n  ", ""],
    ["opened on the item's line", "- ```", "\n  ", ""],
    ["of an empty block", "- a\n  ```", "\n  ", "\n  ```\n- b"],
    ["with the next item after it", "- a\n  ```", "\n  ", "\n- b\n- c"],
    ["with a paragraph after it", "- a\n  ```", "\n  ", "\n\npara"],
    ["with code after it, in a quote", "> - a\n>   ```js", "\n>   ", "\n>   code\n>   ```"],
  ])("an empty first line goes, the caret at the fence's end: %s", (_, fence, empty, after) => {
    const state = run(fence + empty + after, (fence + empty).length, backspace);
    expect(state.doc.toString()).toBe(fence + after);
    expect(state.selection.main.head).toBe(fence.length);
  });
  it.each([
    ["an item on another's line", "- - a\n\n    ```\n    x\n    ", "code\n    ```\n- z"],
    ["a bullet on a number's line", "1. - a\n\n     ```\n     x\n     ", "code\n     ```\n2. z"],
    ["a quote in an item", "- a\n  > ```\n  > x\n  > ", "code\n  > ```\n- z"],
    ["a quote opened on the item's line", "- > ```\n  > x\n  > ", "code\n  > ```\n- z"],
  ])("joins a later line of the code, in %s", (_, before, after) => {
    const { text } = key(before + after, "code", backspace);
    expect(text).toBe(before.replace(/\n[ >]*$/, "") + after);
  });
  it.each([
    ["an item on another's line", "- - a\n    ```", "\n    ", "\n    ```\n- z"],
    ["a quote in an item", "- a\n  > ```", "\n  > ", "\n  > ```\n- z"],
  ])("an empty first line goes in one press, in %s", (_, fence, empty, after) => {
    const state = run(fence + empty + after, (fence + empty).length, backspace);
    expect(state.doc.toString()).toBe(fence + after);
  });
  it.each([
    ["a closing fence", "- a\n  ```\n  c\n  ```", "\n  ", "\n  para\n- b"],
    ["a heading", "- a\n\n  # H", "\n  ", "\n  para"],
    ["a table, a heading after it", "- a\n\n  | x |\n  | - |", "\n  ", "\n  # H"],
    ["a table, a quote after it", "- a\n\n  | x |\n  | - |", "\n  ", "\n\n> para"],
    ["a table, an item after it", "- a\n\n  | x |\n  | - |", "\n  ", "\n- b"],
  ])("an empty line goes under %s", (_, before, empty, after) => {
    const state = run(before + empty + after, (before + empty).length, backspace);
    expect(state.doc.toString()).toBe(before + after);
    expect(state.selection.main.head).toBe(before.length);
  });
  it("an empty line under a table stays before words, which would be a row of it", () => {
    const text = "- a\n\n  | x |\n  | - |\n  \n  para";
    expect(run(text, text.indexOf("\n  para"), backspace).doc.toString()).toBe(text);
  });
  it("joins the lines of one underlined heading, but not its underline", () => {
    const text = "- H\n  more\n  words\n  ---\n";
    const { text: now } = key(text, "words", backspace);
    expect(now).toMatch(/^- H\n {2}more ?words\n {2}---\n$/);
    expect(key(text, "---", backspace)).toEqual({ taken: true, text });
  });
  it("does nothing on the code's first line when it was opened on the item's own line", () => {
    const text = "- ```js\n  code\n  ```\n";
    expect(key(text, "code", backspace)).toEqual({ taken: true, text });
  });
  it("after a blank line in the code, the blank line goes", () => {
    const text = "- a\n\n  ```\n  x\n\n  two\n  ```\n\n  - k\n- z";
    expect(key(text, "two", backspace).text).toBe(text.replace("x\n\n", "x\n"));
  });
  it("joins a later line of the code to the one above, as before", () => {
    expect(key(HELD, "more", backspace).text).toBe(HELD.replace("line\n  more", "linemore"));
  });
});

describe("Backspace before an item's words, the item above ending in a table", () => {
  it.each([
    ["", "- a\n\n  | x | y |\n  | - | - |\n  | 1 | 2 |\n"],
    ["> ", "> - a\n>\n>   | x | y |\n>   | - | - |\n>   | 1 | 2 |\n"],
  ])("a blank line keeps them out of the table: %j", (q, table) => {
    expect(key(`${table}${q}- b`, "b", backspace).text).toBe(`${table}${q.trimEnd()}\n${q}  b`);
  });
});

describe("Tab before a line's words", () => {
  it.each([
    ["a paragraph", "Intro words\n- item\n", "Intro"],
    ["a quote's", "> > inner words\n", "inner"],
    ["a footnote's later paragraph", "a[^1]\n\n[^1]: one\n\n    second para\n", "second"],
    ["a footnote's own line", "a[^1]\n\n[^1]: one\n", "[^1]: one"],
  ])("writes nothing: %s", (_, text, at) => {
    expect(key(text, at, tab)).toEqual({ taken: true, text });
  });
  it.each([
    ["the opening fence", "```\na\n```\n\npara", "```\na"],
    ["the closing fence", "```\na\n```\n\npara", "```\n\npara"],
    ["a fence in an item", HELD, "```\n  code"],
  ])("leaves %s where it is", (_, text, at) => {
    expect(key(text, at, tab)).toEqual({ taken: true, text });
  });
  it("types a tab in HTML after its first line, and in a footnote's code", () => {
    expect(key("<div>\nin\n</div>\n", "in", tab).text).toBe("<div>\n\tin\n</div>\n");
    expect(key("<div>\nin\n</div>\n", "<div>", tab).text).toBe("<div>\nin\n</div>\n");
    const note = "a[^1]\n\n[^1]: one\n\n    ```\n    code\n    ```\n";
    expect(key(note, "code", tab).text).toBe(note.replace("code", "\tcode"));
    const own = "[^1]: ```\n    code\n    ```\n";
    expect(key(own, "code", tab).text).toBe(own.replace("code", "\tcode"));
    const other = "[^1]: one\n\n    ~~~\n    ```\n    code\n    ~~~\n";
    expect(key(other, "code", tab).text).toBe(other.replace("code", "\tcode"));
    const inline = "[^1]: ```x``` words\n\n    para\n";
    expect(key(inline, "para", tab)).toEqual({ taken: true, text: inline });
    // Its closing fence stays where it is.
    for (const text of [note, own])
      expect(run(text, text.lastIndexOf("```"), tab).doc.toString()).toBe(text);
  });
  it("still types a tab within the words, and in code", () => {
    expect(key("Intro words\n", "words", tab).text).toBe("Intro \twords\n");
    expect(key("```\ncode\n```\n", "code", tab).text).toBe("```\n\tcode\n```\n");
    expect(key("words\n\n    code\n", "code", tab).text).toBe("words\n\n    \tcode\n");
  });
});

describe("a level changed at a code block in an item", () => {
  it.each([
    ["the opening fence", "```\n  code"],
    ["the closing fence", "```\n\n"],
    ["the code", "code line"],
    ["a top-level item that holds it", "How"],
  ])("Shift-Tab moves nothing out of the item: %s", (_, at) => {
    expect(key(HELD, at, changeLevel(false))).toEqual({ taken: true, text: HELD });
  });
  it.each(["```\n  code", "```\n\n"])("Tab leaves a fence where it is: %j", (at) => {
    expect(key(HELD, at, changeLevel(true))).toEqual({ taken: true, text: HELD });
  });
  it("code goes out as far as its fence", () => {
    const deep = HELD.replace("  code", "    code");
    expect(key(deep, "code line", changeLevel(false)).text).toBe(HELD);
  });
  it("a selection from the code into a later item leaves the code at its fence", () => {
    const text = "- a\n  - b\n\n    ```\n    code\n    more\n    ```\n\n  - c\n- z";
    expect(select(text, "code", "c\n- z", changeLevel(false))).toBe(text.replace("  - c", "- c"));
    const after = "- z\n\n  ```\n  code\n  ```\n- b\n- c";
    expect(select(after, "code", "b\n- c", changeLevel(true))).toMatch(/\n {2}code\n {2}```\n/);
  });
  it("a selection of an item and its code moves them together", () => {
    const text = "- a\n  - b\n\n    ```\n    code\n    ```\n";
    expect(select(text, "b", "code", changeLevel(false))).toBe(
      "- a\n- b\n\n  ```\n  code\n  ```\n",
    );
  });
  it("long code in a selection is looked at once", () => {
    const text = `- a\n- b\n\n  \`\`\`\n${"  code line\n".repeat(8000)}  \`\`\`\n- c`;
    const began = performance.now();
    expect(select(text, "b", "c", changeLevel(true))).toContain("\n- c");
    // It took about a second when each line looked through the whole block; far less now.
    expect(performance.now() - began).toBeLessThan(5000);
  });
  it("the block moves with a nested item that holds it", () => {
    const text = "- a\n  - b\n\n    ```\n    code\n    ```\n";
    expect(key(text, "b", changeLevel(false)).text).toBe("- a\n- b\n\n  ```\n  code\n  ```\n");
  });
});

describe("Enter before a footnote's first words", () => {
  it("keeps them, and its later paragraph, the footnote's", () => {
    const text = "a[^1].\n\n[^1]: Note first\n    more\n\n    second para";
    expect(key(text, "Note", footnoteDown)).toEqual({
      taken: true,
      text: "a[^1].\n\n[^1]: \n    Note first\n    more\n\n    second para",
    });
    expect(key(`> ${"[^1]: Note"}\n`, "Note", footnoteDown).text).toBe("> [^1]: \n>     Note\n");
  });
  it("leaves other places to Enter", () => {
    expect(key("[^1]: Note first\n", "first", footnoteDown).taken).toBe(false);
    expect(key("```\n[^1]: Note\n```\n", "Note", footnoteDown).taken).toBe(false);
  });
});

describe("Enter before a footnote's words, as the file writes its lines", () => {
  it("puts the caret before them in a note with Windows line ends, its spaces gone", () => {
    const state = run("[^1]:   Note\r\n", 5, footnoteDown);
    expect(state.doc.toString()).toBe("[^1]:\n    Note\n");
    expect(state.selection.main.head).toBe(state.doc.toString().indexOf("Note"));
  });
});

describe("Enter before a numbered item's words", () => {
  it("a number grown wider keeps the items under it", () => {
    const enter = (v: EditorView) => {
      const spec = itemAbove(v.state);
      if (spec) v.dispatch(spec);
      return !!spec;
    };
    expect(key("8. a\n9. nine\n   - kid\n10. ten\n", "nine", enter).text).toBe(
      "8. a\n9. \n10. nine\n    - kid\n11. ten\n",
    );
  });
  it("so does one counted on by Enter after the item before it", () => {
    const text = "8. a\n9. nine\n   - kid\n\n   more\n10. ten\n    - low\n";
    expect(key(text, "\n9.", continueMarkup).text).toBe(
      "8. a\n9. \n10. nine\n    - kid\n\n    more\n11. ten\n    - low\n",
    );
  });
  it("and a new item with the wider number keeps the lines that go to it", () => {
    for (const [text, at, after] of [
      [
        "8. a\n9. nine\n   more\n10. ten\n",
        "\n   more",
        "8. a\n9. nine\n10. \n    more\n11. ten\n",
      ],
      ["9. nine\n   more\n10. ten\n", "ne\n", "9. ni\n10. ne\n    more\n11. ten\n"],
      ["> 9. nine\n>    more\n", "ne\n", "> 9. ni\n> 10. ne\n>     more\n"],
      ["9) 今天\n   去了海边\n", "天", "9) 今\n10) 天\n    去了海边\n"],
      ["3. nine\n   more\n", "ne\n", "3. ni\n4. ne\n   more\n"],
    ] as const)
      expect(key(text, at, continueMarkup).text, text).toBe(after);
    expect(key("9. nine\n\n   later\n", "ne\n", continueMarkup).text).toContain("\n    later\n");
    // Two cursors in the item: what follows moves once, so code stays code between fences.
    const two = "9. abc\n\n   ```\n   x\n   ```\n";
    let state = EditorState.create({
      doc: two,
      extensions: [
        markdown({ base: markdownLanguage }),
        listWriting.of(true),
        EditorState.allowMultipleSelections.of(true),
      ],
      selection: EditorSelection.create([EditorSelection.cursor(4), EditorSelection.cursor(5)]),
    });
    ensureSyntaxTree(state, two.length, 5000);
    state = state.update({}).state;
    continueMarkup({
      get state() {
        return state;
      },
      dispatch(spec: TransactionSpec) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView);
    expect(state.doc.toString()).toContain("\n\n    ```\n    x\n    ```\n");
  });
});
