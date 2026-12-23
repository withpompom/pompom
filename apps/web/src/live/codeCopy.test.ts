import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { codeOfBlock } from "./livePreview.ts";

test("Copy leaves out a fenced code block's quote markers and keeps the code's own indent", () => {
  const doc = "> ```js\n>   console.log(1);\n> \n>   console.log(2);\n> ```\n";
  const state = EditorState.create({ doc, extensions: [markdown()] });
  expect(codeOfBlock(state, doc.indexOf("console"))).toBe("  console.log(1);\n\n  console.log(2);");
});
