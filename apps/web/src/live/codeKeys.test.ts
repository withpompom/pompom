import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { codeBlockAt, codeKeys, unitOf } from "./codeKeys.ts";

/** A note with the cursor at `|`, or a selection from `[` to `]`. */
function note(text: string, lineBreak = "\n"): EditorState {
  const plain = text.replace(/[|[\]]/g, "");
  // Positions count a line break as one character, whatever the endings.
  const one = text.replace(/\r\n/g, "\n");
  const cursor = one.indexOf("|");
  const selection =
    cursor >= 0
      ? EditorSelection.cursor(cursor)
      : EditorSelection.range(one.indexOf("["), one.indexOf("]") - 1);
  return EditorState.create({
    doc: plain,
    selection,
    extensions: [markdown({ base: markdownLanguage }), EditorState.lineSeparator.of(lineBreak)],
  });
}

/** Presses a key as the code keys take it: whether they took it, and the note after. */
function press(state: EditorState, key: "Tab" | "Shift-Tab" | "Enter") {
  const bindings = state.facet(keymap).flat();
  const binding = bindings.find((b) => b.key === (key === "Shift-Tab" ? "Tab" : key));
  let now = state;
  const view = {
    get state() {
      return now;
    },
    dispatch: (...specs: TransactionSpec[]) => {
      now = now.update(...specs).state;
    },
  } as unknown as EditorView;
  const run = key === "Shift-Tab" ? binding?.shift : binding?.run;
  const took = run?.(view) ?? false;
  return { took, text: now.sliceDoc(), head: now.selection.main.head };
}

const keyed = (text: string, lineBreak?: string) =>
  EditorState.create({
    doc: note(text, lineBreak).doc,
    selection: note(text, lineBreak).selection,
    extensions: [
      markdown({ base: markdownLanguage }),
      codeKeys,
      ...(lineBreak ? [EditorState.lineSeparator.of(lineBreak)] : []),
    ],
  });

describe("Tab, Shift-Tab and Enter in code", () => {
  it("indent by the block's own indent: its spaces, its tabs, else its language's", () => {
    const four = note("```py\ndef f():\n    return 1\n|```\n");
    const block = codeBlockAt(four, 8);
    expect(block && unitOf(four, block)).toBe("    ");
    const two = note("```\nif (a) {\n  b()\n}\n```\n");
    expect(unitOf(two, codeBlockAt(two, 6) as NonNullable<ReturnType<typeof codeBlockAt>>)).toBe(
      "  ",
    );
    const tabs = note("```\nif (a) {\n\tb()\n}\n```\n");
    expect(unitOf(tabs, codeBlockAt(tabs, 6) as NonNullable<ReturnType<typeof codeBlockAt>>)).toBe(
      "\t",
    );
    for (const [lang, unit] of <[string, string][]>[
      ["ts", "  "],
      ["go", "\t"],
      ["python", "    "],
      ["", "    "],
    ]) {
      const s = note(`\`\`\`${lang}\nx\n\`\`\`\n`);
      expect(unitOf(s, codeBlockAt(s, lang.length + 4) as never), lang).toBe(unit);
    }
  });

  it("Tab types the indent at the cursor, and moves selected lines in, blank ones left as they are", () => {
    expect(press(keyed("```py\ndef f():\n|x\n```\n"), "Tab").text).toBe(
      "```py\ndef f():\n    x\n```\n",
    );
    expect(press(keyed("```js\n[a()\n\nb()]\n```\n"), "Tab").text).toBe(
      "```js\n  a()\n\n  b()\n```\n",
    );
  });

  it("Shift-Tab takes one indent back from each line, however the cursor sits", () => {
    expect(press(keyed("```py\n        x|\n```\n"), "Shift-Tab").text).toBe("```py\n    x\n```\n");
    expect(press(keyed("```\n\t\t[x\n\ty]\n```\n"), "Shift-Tab").text).toBe("```\n\tx\ny\n```\n");
    // Nothing to take: the key is still kept in the text.
    const r = press(keyed("```\nx|\n```\n"), "Shift-Tab");
    expect(r.took).toBe(true);
    expect(r.text).toBe("```\nx\n```\n");
  });

  it("Enter keeps the line's indent, never turning spaces into tabs, and the quote's marks around it", () => {
    const py = press(keyed("```py\ndef f():\n    x = 1|\n```\n"), "Enter");
    expect(py.text).toBe("```py\ndef f():\n    x = 1\n    \n```\n");
    expect(py.head).toBe("```py\ndef f():\n    x = 1\n    ".length);
    expect(press(keyed("> ```py\n> def f():\n>     x = 1|\n> ```\n"), "Enter").text).toBe(
      "> ```py\n> def f():\n>     x = 1\n>     \n> ```\n",
    );
    expect(press(keyed("- a\n  ```js\n  if (a) {\n    b()|\n  ```\n"), "Enter").text).toBe(
      "- a\n  ```js\n  if (a) {\n    b()\n    \n  ```\n",
    );
    // A fence straight after a list's marker: its code stands under the fence.
    expect(press(keyed("- ~~~py\n  if a:\n      b|\n  ~~~\n"), "Enter").text).toBe(
      "- ~~~py\n  if a:\n      b\n      \n  ~~~\n",
    );
    // At the end of the opening fence, the first line of code, at the block's own left.
    expect(press(keyed("> ```py|\n> x\n> ```\n"), "Enter").text).toBe("> ```py\n> \n> x\n> ```\n");
    // With CRLF endings, the cursor lands after the indent.
    const crlf = press(keyed("```py\r\n    x|\r\n```\r\n", "\r\n"), "Enter");
    expect(crlf.text).toBe("```py\r\n    x\r\n    \r\n```\r\n");
    expect(crlf.head).toBe("```py\n    x\n    ".length);
  });

  it("outside code, and on a fence, the keys keep their usual meaning", () => {
    expect(press(keyed("- a|\n"), "Tab").took).toBe(false);
    expect(press(keyed("Words|\n"), "Enter").took).toBe(false);
    expect(press(keyed("```py\nx\n```|\n"), "Enter").took).toBe(false);
    expect(press(keyed("Text `co|de` here\n"), "Tab").took).toBe(false);
  });
});

describe("Enter at the end of a fence typed with no closing fence", () => {
  const enter = (text: string) => press(keyed(text), "Enter").text;

  it.each([
    ["```|", "```\n\n```"],
    ["```py|\nAfter.", "```py\n\n```\nAfter."],
    ["~~~|", "~~~\n\n~~~"],
    ["````|", "````\n\n````"],
    ["> ```|", "> ```\n> \n> ```"],
    ["- ```|", "- ```\n  \n  ```"],
  ])("%j writes its closing fence", (typed, after) => {
    expect(enter(typed)).toBe(after);
  });

  it.each([
    ["```py|\nx\n```\n\n- ```js\n  y\n  ```\n"],
    ["```py|\nx\n```\n\n```\nnever closed\n"],
    ["````md|\n```\n````\n"],
    ["```py|\nx\n```\n\n~~~\n```\n~~~\n"],
    ["```py|\nx\n```\n\n```a``` words\n"],
    ["````md|\n```js\ny\n```\n````\n"],
    // A block already there, with a fence and a language among its code.
    ["~~~md|\n~~~js\nx\n~~~"],
    ["```md|\n```js\nx\n```\n"],
    // Text cannot show a fence is new above a later block: it is left alone, as before.
    ["```|\n\n```js\nx\n```\n"],
  ])("%j has its own and gets no second one", (typed) => {
    const out = enter(typed);
    expect(out.split("\n").length).toBe(typed.split("\n").length + 1);
  });

  it("one change, with the cursor on the new line", () => {
    const r = press(keyed("```|"), "Enter");
    expect(r.head).toBe(4);
  });
});
