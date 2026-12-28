// One reader of where a note's properties start and end (properties-at.ts), and the Markdown parser
// itself: they must agree on every shape, or a writer puts a block where the parser reads words
// (rule 8; Desk and Stream A, 12 December 2026).
import { describe, expect, it } from "vitest";
import { parseNote, propertiesOnly } from "./parse.ts";
import { plainLines, propertiesAt, withoutBlock, wordsFrom, yamlIn } from "./properties-at.ts";

const MARKS = ["", "\uFEFF", "\uFEFF\uFEFF"];
const OPENS = [
  "---",
  "--- ",
  "---\t",
  "---  \t",
  " ---",
  "----",
  "--",
  "---x",
  "\u2014",
  "---\u00a0",
];
const YAMLS = [
  "",
  "tags: [health]",
  "a: 1\ntags: [health]",
  "# words\na: 1",
  "\n\na: 1\n",
  "a:\n  - b\n  ---",
];
const CLOSES = ["---", "--- ", "---\t", "...", "----", " ---", "---x", ""];
const ENDS = ["\n", "\r\n", "\r"];
const AFTER = ["", "Words.", "\nWords.\n---\nMore.", "---\nb: 2\n---\nWords."];

describe("where a note's properties are", () => {
  it("agrees with the Markdown parser on every odd shape", () => {
    let blocks = 0;
    let shapes = 0;
    for (const mark of MARKS)
      for (const open of OPENS)
        for (const yaml of YAMLS)
          for (const close of CLOSES)
            for (const after of AFTER)
              for (const end of ENDS) {
                const lines = [open, ...(yaml === "" ? [] : yaml.split("\n")), close];
                const text = (mark + lines.join("\n") + (after === "" ? "" : `\n${after}`)).replace(
                  /\n/g,
                  end,
                );
                const at = propertiesAt(text);
                const tree = parseNote("N.md", text).tree.children[0];
                const said = JSON.stringify(text);
                shapes++;
                expect(at.kind === "block", said).toBe(tree?.type === "yaml");
                if (at.kind !== "block") continue;
                blocks++;
                // The same YAML, and the same words after it.
                const own = yamlIn(text, at).replace(/\r\n/g, "\n").replace(/\n$/, "");
                expect(own, said).toBe((tree as { value: string }).value);
                expect(parseNote("N.md", text).tree.children[0]?.position?.end.line, said).toBe(
                  text.slice(0, at.to).split(/\r\n|\n|\r/).length,
                );
              }
    expect(shapes).toBeGreaterThan(10_000);
    expect(blocks).toBeGreaterThan(1000);
    // Tens of thousands of notes read twice: about 40 s on a busy machine, and no speed is judged.
  }, 180_000);

  it("tells properties nothing closes from a rule over words", () => {
    const kind = (t: string) => propertiesAt(t).kind;
    expect(kind("---\ntags: [health]\nBody.\n")).toBe("open");
    expect(kind("\uFEFF---\r\n# mine\r\nid: x\r\nBody.\r\n")).toBe("open");
    expect(kind("---\nWords first.\ntags: [health]\n")).toBe("open");
    for (const yaml of [
      "{tags: [health]}",
      "  tags: [health]",
      "  a: 1",
      "&a {b: 1}",
      "? tags\n: x",
      "&meta\n{tags: [health]}",
      "!!map\na: 1",
      "{",
      '{"a": 1}',
      '{"id":1,"tags":["health"]}',
      "{'id':1}",
      "{a, tags: [health]}",
      '{"priority":1,"tags":["health"]}\n...',
      '? "ta\\u0067s"\n: [health]\n...',
      "? title\n: |\n  > ~~~\ntags: [health]\nb: |\n  ~~~\n...",
      "Here is an example.\n\n```yaml\ntags: [health]\n```",
      "&a !!str tags: [health]",
      "Words.\n\n```md\n- ```\n```\ntags: [health]\n\n```\nMore.\n```",
      "$schema: local\nscreenshot: true",
    ])
      expect(kind(`---\n${yaml}\nBody.\n`), yaml).toBe("open");
    for (const words of [
      "{{date}}",
      "{% note %}",
      "![[Map.png]]",
      "- one: two",
      "> said: so",
      "Reading list\n\nTags\n====",
      "{x} is a placeholder.",
      "![[Map.png]]\n\nNote: so",
    ])
      expect(kind(`---\n${words}\nBody.\n`), words).toBe("none");
    expect(kind("---\n\nJust words under a rule.\n")).toBe("none");
    expect(kind("---")).toBe("none");
    expect(kind("")).toBe("none");
    expect(wordsFrom("---\ntags: [health]\nBody.\n")).toBe(4);
    // Either way the parser does not know its tags.
    expect(parseNote("N.md", "\uFEFF---\ntags: [health]\nBody.\n").tagsComplete).toBe(false);
  });

  it("is read by propertiesOnly too", () => {
    expect(propertiesOnly("\uFEFF--- \r\na: 1\r\n---\t\r\nWords.")).toEqual({ a: 1 });
    expect(propertiesOnly("---\n---\nWords.")).toEqual({});
  });

  it("a block taken out never lets the words under it become the properties", () => {
    const out = (t: string) => {
      const at = propertiesAt(t);
      if (at.kind !== "block") throw new Error("no block");
      return withoutBlock(t, at);
    };
    expect(out("\uFEFF---\na: 1\n---\nWords.\n")).toBe("\uFEFFWords.\n");
    expect(out("---\na: 1\n---\n--- \n# health\n---\n")).toBe("---\n---\n--- \n# health\n---\n");
  });

  it("a comment, indented or not, says nothing of whether the lines under it are plain", () => {
    expect(plainLines("  # mine\na: 1\n")).toBe(true);
    expect(plainLines("# mine\n\na: 1\n")).toBe(true);
    expect(plainLines("  # mine\n  a: 1\n")).toBe(false);
    expect(plainLines("  # mine\n{a: 1}\n")).toBe(false);
  });
});
