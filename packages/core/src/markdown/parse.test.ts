import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateVault, Random } from "@pompom/testkit";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { describe, expect, test } from "vitest";
import { expectations, SAMPLE_VAULT } from "../../test/sample.ts";
import { Vault } from "../vault/vault.ts";
import { parseNote, textOf } from "./parse.ts";

const vault = new Vault(SAMPLE_VAULT);
const note = (path: string) => parseNote(path, vault.read(path));
const nodes = (tree: Root, type: string) => {
  const out: unknown[] = [];
  visit(tree, type, (n) => {
    out.push(n);
  });
  return out as Record<string, unknown>[];
};
const sorted = (xs: string[]) => [...xs].sort();

describe("links in the sample vault", () => {
  for (const [path, expected] of Object.entries(expectations.notes)) {
    test(path, () => {
      const found = note(path).links.map((l) => `${l.embed ? "!" : ""}${l.raw}`);
      const want = expected.links.map((l) => `${l.embed ? "!" : ""}${l.raw}`);
      expect(sorted(found)).toEqual(sorted(want));
    });
  }
});

test("links inside code are not links", () => {
  expect(note("Tables and code.md").links).toEqual([]);
});

test("wikilink parts: target, heading, block and display text", () => {
  const links = note("Heading links.md").links;
  expect(links).toContainEqual(
    expect.objectContaining({ raw: "World models#^def", target: "World models", anchor: "^def" }),
  );
  expect(links).toContainEqual(
    expect.objectContaining({ raw: "#Same note", target: "", anchor: "Same note" }),
  );
  expect(links).toContainEqual(
    expect.objectContaining({
      target: "Reinforcement learning",
      anchor: "Words that come up",
      display: "the glossary",
    }),
  );
});

describe("tags", () => {
  for (const [path, { include, exclude }] of Object.entries(expectations.tags)) {
    test(path, () => {
      const tags = note(path).tags;
      for (const t of include) expect(tags).toContain(t);
      for (const t of exclude) expect(tags).not.toContain(t);
    });
  }
  test("Chinese tags from properties and text", () => {
    expect(note("模型预测控制.md").tags).toEqual(["research/robotics", "研究/控制"]);
  });
});

test("inline maths follows Obsidian's rules, so prices stay text", () => {
  const n = note("Math notes.md");
  const inline = nodes(n.tree, "inlineMath").map((m) => m.value);
  expect(inline).toContain("e^{i\\pi} + 1 = 0");
  expect(inline.some((v) => String(v).includes("400"))).toBe(false);
  expect(nodes(n.tree, "math")).toHaveLength(2);
  expect(
    n.paragraphs.some((p) =>
      p.text.includes("the robot arm cost $400 and the dexterous hand $120"),
    ),
  ).toBe(true);
});

test("callouts: type, fold and title", () => {
  const quotes = nodes(note("Callouts.md").tree, "blockquote");
  const callouts = quotes
    .map((q) => (q.data as { callout?: { type: string; fold: string } } | undefined)?.callout)
    .filter(Boolean);
  expect(callouts).toEqual([
    { type: "note", fold: "" },
    { type: "tip", fold: "" },
    { type: "warning", fold: "-" },
    { type: "quote", fold: "+" },
    { type: "info", fold: "" },
    { type: "example", fold: "" },
  ]);
  expect(quotes).toHaveLength(7);
});

test("block ids are taken off the text and kept on the block", () => {
  const wm = note("World models.md");
  expect(wm.blockIds).toEqual(["def"]);
  const def = wm.paragraphs.find((p) => p.blockId === "def");
  expect(def?.text.endsWith("^def")).toBe(false);
  expect(def?.headingPath).toEqual(["World models", "Definition"]);
  expect(note("Daily/2026-09-29.md").blockIds).toEqual(["arm-call"]);
});

test("tasks keep their state", () => {
  expect(note("Tables and code.md").tasks.map((t) => [t.text, t.done])).toEqual([
    ["Write the sample vault", true],
    ["Check every note renders", false],
  ]);
});

test("properties, aliases and id", () => {
  const n = note("Tags and properties.md");
  expect(n.properties.rating).toBe(4);
  expect(n.properties.reviewed).toBe(true);
  expect(n.aliases).toEqual(["Properties"]);
  expect(n.id).toBe("tp5stu");
  expect(note("World models.md").aliases).toEqual(["World model", "世界模型"]);
});

test("headings", () => {
  expect(note("World models.md").headings.map((h) => [h.level, h.text])).toEqual([
    [1, "World models"],
    [2, "Definition"],
    [2, "Why they matter"],
    [3, "Open problems"],
    [2, "Related"],
  ]);
});

test("the fingerprint ignores properties", () => {
  const a = parseNote("a.md", "---\ntags: [x]\n---\n\nSame text.");
  const b = parseNote("b.md", "---\ntags: [y]\nid: z\n---\n\nSame text.");
  expect(a.fingerprint).toBe(b.fingerprint);
});

test("broken YAML is reported, and the note still parses", () => {
  const n = parseNote("x.md", "---\ntags: [unclosed\n---\n\nBody text #tag");
  expect(n.propertyError).toBeTruthy();
  expect(n.tags).toEqual(["tag"]);
});

test("a property block opened and never closed is not trusted, a byte-order mark before it too", () => {
  expect(parseNote("x.md", "---\ntags: [health]\nWords.\n").tagsComplete).toBe(false);
  expect(parseNote("x.md", "\uFEFF---\ntags: [health]\nWords.\n").tagsComplete).toBe(false);
  // Windows line ends are made "\n" before the check (parseNoteUnsafe), so they are covered too.
  expect(parseNote("x.md", "---\r\ntags: [health]\r\nWords.\r\n").tagsComplete).toBe(false);
  expect(parseNote("x.md", "\uFEFF---\r\ntags: [health]\r\nWords.\r\n").tagsComplete).toBe(false);
  expect(parseNote("x.md", "\uFEFFWords.\n").tagsComplete).toBe(true);
});

test("the parser never throws: every generated note and random input", () => {
  const out = mkdtempSync(join(tmpdir(), "pompom-parse-"));
  try {
    generateVault({ out, notes: 500, seed: 11 });
    const generated = new Vault(out);
    for (const f of generated.notes())
      expect(() => parseNote(f.path, generated.read(f.path))).not.toThrow();
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  const rng = new Random(3);
  const pieces = [
    "[[",
    "]]",
    "![[",
    "$",
    "$$",
    "#",
    "^",
    "> [!",
    "```",
    "|",
    "\n",
    "---\n",
    "- [ ] ",
    "\\",
    "<",
    "*",
    "_",
    "中文",
    "a",
  ];
  for (let i = 0; i < 2000; i++) {
    let s = "";
    for (let j = rng.int(1, 40); j > 0; j--) s += rng.pick(pieces);
    expect(() => parseNote("fuzz.md", s)).not.toThrow();
  }
  void readFileSync;
  // A correctness check over thousands of inputs; the suite's other files run beside it.
}, 20_000);

describe("maths blocks only where the editor draws them (decided 11 October 2026)", () => {
  const kinds = (source: string) => parseNote("M.md", source).tree.children.map((n) => n.type);
  test("a closed $$ block is maths", () => {
    expect(kinds("$$\nx^2\n$$\n\nAfter.")).toEqual(["math", "paragraph"]);
  });
  test("a $$ that never closes stays words, and the headings after it stay headings", () => {
    const note = parseNote("M.md", "Before.\n\n$$\nx^2\n\n# Later\n\nText $5.");
    expect(note.tree.children.map((n) => n.type)).toEqual([
      "paragraph",
      "paragraph",
      "heading",
      "paragraph",
    ]);
    expect(note.headings.map((h) => h.text)).toEqual(["Later"]);
    expect(textOf(note.tree.children[1] as never)).toBe("$$\nx^2");
  });
  test("a $$ block with a blank line inside is words too, and the $ come back unchanged", () => {
    const note = parseNote("M.md", "$$\na\n\nb\n$$");
    expect(note.tree.children.every((n) => n.type !== "math")).toBe(true);
    expect(JSON.stringify(note.tree)).not.toContain("");
  });
  test("inside a list, an unclosed $$ stays words", () => {
    const note = parseNote("M.md", "- item\n\n  $$\n  y\n\n- next");
    expect(JSON.stringify(note.tree)).not.toContain('"type":"math"');
  });
});

describe("a lone - under a line of text (15 October 2026)", () => {
  const headings = (src: string) => parseNote("x.md", src).headings.map((h) => [h.level, h.text]);
  test("is no heading's underline: the line stays a paragraph", () => {
    expect(headings("Make this a flagship\n-\n")).toEqual([]);
    expect(headings("Windows line\r\n-\r\n")).toEqual([]);
    expect(headings("   Indented\n   -  \n")).toEqual([]);
  });
  test("two dashes or more, or =, still underline a heading; lists are untouched", () => {
    expect(headings("Real heading\n--\n")).toEqual([[2, "Real heading"]]);
    expect(headings("Title\n===\n")).toEqual([[1, "Title"]]);
    expect(headings("Title\n=\n")).toEqual([[1, "Title"]]);
    expect(headings("Text\n- item\n")).toEqual([]);
  });
  // 24 December 2026: Enter, then Tab, under a task left it out of Today and its reminders.
  test("a task with an empty item right under it is the same task as without it", () => {
    for (const [task, under] of [
      ["- [ ] Call Ann 23:45 [[2026-12-24]]", "\t- "],
      ["- [x] Call Ann", "  -"],
      ["* [X] **Call** Ann #home", "  - "],
      ["1. [ ] 买牛奶 [[2026-12-24]]", "\t- "],
      ["> - [ ] Call Ann", "> \t- "],
      ["- a\n\t- [ ] Call Ann ^b1", "\t\t- "],
      ["- [ ] Call Ann\n  and Bob", "  - "],
      ["- [ ]\n  Call Ann", "  - "],
      ["- [ ] [[Ann]] at noon", "  - "],
    ] as const)
      for (const end of ["\n", "\r\n"]) {
        const lines = (...l: string[]) => `${l.join("\n")}\n`.replaceAll("\n", end);
        const alone = parseNote("x.md", lines("Intro.", "", task));
        const note = parseNote("x.md", lines("Intro.", "", task, under));
        expect(alone.tasks, task).toHaveLength(1);
        expect(note.tasks, task).toEqual(alone.tasks);
        expect(note.links, task).toEqual(alone.links);
        expect(note.headings, task).toEqual([]);
        // A file that starts with a byte order mark, as some Windows tools write it.
        const marked = parseNote("x.md", `\uFEFF${lines(task, under)}`);
        expect(marked.tasks, task).toEqual(parseNote("x.md", `\uFEFF${lines(task)}`).tasks);
        expect(marked.tasks, task).toHaveLength(1);
        const after = parseNote("x.md", lines("Intro.", "", task, under, "- [ ] Next"));
        expect(after.tasks, task).toHaveLength(2);
      }
  });
  test("what is no task stays none with an empty item under it", () => {
    for (const words of [
      "- \\[ ] a",
      "- &#91; ] a",
      "- [ ]a",
      "- [y] a",
      "- a [ ] b",
      "[ ] a",
      "- \n  [ ] a",
    ])
      expect(parseNote("x.md", `${words}\n  -\n`).tasks, words).toEqual([]);
    expect(parseNote("x.md", "- [ ] a\n  --\n").tasks).toEqual([]);
  });
});

describe("note icons", () => {
  test.each(["🚀", "👨‍👩‍👧‍👦", "🇮🇪", "👍🏽", "1️⃣", "❤"])(
    "reads %s, plain or quoted, without adding a selector",
    (icon) => {
      for (const value of [icon, JSON.stringify(` ${icon} `)]) {
        const parsed = parseNote(
          "Launch.md",
          `---\nicon: ${value}\nother: still searched\n---\nBody.\n`,
        );
        expect(parsed.icon).toBe(icon);
        expect(parsed.propertyText).toBe("still searched");
      }
    },
  );
  test.each(["LiRocket", "rocket", "🚀🚀", "🚀 launch", "1", '"#"', '"*"', "[🚀]", "null"])(
    "leaves %s unset and out of property search",
    (value) => {
      const parsed = parseNote("Launch.md", `---\nicon: ${value}\n---\nBody.\n`);
      expect(parsed.icon).toBeUndefined();
      expect(parsed.propertyText).toBe("");
      expect(parsed.properties).toHaveProperty("icon");
    },
  );
});
