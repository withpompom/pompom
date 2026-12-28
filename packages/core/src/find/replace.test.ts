// Replacing (docs/find-replace-plan.md, 4.3): the check on a scratch copy, the rules for what is
// left, Pattern's groups, positions and line ends, and how long it takes (logged to FIND_BENCH_LOG
// for the bench). Each test fails without its part.

import { appendFileSync } from "node:fs";
import { afterAll, describe, expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { replaceInNote } from "./in-note.ts";
import { closePatternRunner } from "./pattern-runner.ts";
import {
  applyChanges,
  checkEdits,
  type Edit,
  expandReplacement,
  findWords,
  noteWords,
  planReplace,
  type ReplacePlan,
} from "./replace.ts";

afterAll(() => closePatternRunner());

/** Every place a word is written, replaced by another. */
function edits(text: string, find: string, want: string | ((i: number) => string)): Edit[] {
  const out: Edit[] = [];
  let i = text.indexOf(find);
  let n = 0;
  while (i >= 0) {
    const w = typeof want === "string" ? want : want(n++);
    out.push({ from: i, to: i + find.length, insert: w, want: w });
    i = text.indexOf(find, i + find.length);
  }
  return out;
}

const written = (text: string, kept: Edit[]) => {
  let out = "";
  let p = 0;
  for (const e of kept) {
    out += text.slice(p, e.from) + e.insert;
    p = e.to;
  }
  return out + text.slice(p);
};

describe("the check keeps or leaves each change", () => {
  test("plain words are written as typed, with no needless escapes", () => {
    const t = "A cat sat.\n\nThe cat ran *fast*.\n";
    const r = checkEdits(t, edits(t, "cat", "cats"));
    expect(r.left).toEqual([]);
    expect(written(t, r.kept)).toBe("A cats sat.\n\nThe cats ran *fast*.\n");
  });

  test("words that would start a list or a heading are escaped, then hold", () => {
    const t = "one\nX two\n";
    const r = checkEdits(t, edits(t, "X", "-"));
    expect(written(t, r.kept)).toBe("one\n\\- two\n");
    const h = "X two\n";
    expect(written(h, checkEdits(h, edits(h, "X", "#")).kept)).toBe("\\# two\n");
  });

  test("a star that would make emphasis is escaped", () => {
    // Stars with spaces round them are plain words, written as typed; between letters, emphasis.
    const spaced = "a X b X c\n";
    expect(written(spaced, checkEdits(spaced, edits(spaced, "X", "*")).kept)).toBe("a * b * c\n");
    const t = "aXbXc\n";
    const r = checkEdits(t, edits(t, "X", "*"));
    expect(written(t, r.kept)).toBe("a*b\\*c\n");
  });

  test("a shortcut link [old] turned [new] is left when another definition would catch it", () => {
    const t = "See [old].\n\n[old]: https://a.example\n[new]: https://b.example\n";
    const r = checkEdits(t, [{ from: 5, to: 8, insert: "new", want: "new" }]);
    expect(r.kept).toEqual([]);
    expect(r.left).toHaveLength(1);
  });

  test("a pipe in a table cell is escaped; a line end in one is left", () => {
    const t = "| a | b |\n| - | - |\n| X | Y |\n";
    const pipe = checkEdits(t, edits(t, "X", "|"));
    expect(written(t, pipe.kept)).toBe("| a | b |\n| - | - |\n| \\| | Y |\n");
    const nl = checkEdits(t, edits(t, "Y", "1\n2"));
    expect(nl.kept).toEqual([]);
  });

  test("words that would open a fence and swallow the rest are escaped", () => {
    const t = "X b\n\nnext words\n";
    const r = checkEdits(t, edits(t, "X", "```"));
    expect(written(t, r.kept)).toBe("\\`\\`\\` b\n\nnext words\n");
  });

  test("a match across bold is left, words beside it kept", () => {
    const t = "a **b** c\n";
    // From inside the bold to past it: not at shown edges of one piece of words.
    const r = checkEdits(t, [{ from: 4, to: 8, insert: "x", want: "x" }]);
    expect(r.kept).toEqual([]);
  });
});

/** A note of about 100 KB: paragraphs with one match each, a list, a table, links. */
function bigNote(matches: number): string {
  const parts: string[] = [];
  for (let i = 0; i < matches; i++)
    parts.push(
      i % 10 === 5
        ? `- item ${i} with a cat and [a link](https://example.com/${i}) and more words here to fill`
        : `Paragraph ${i} has a cat in it, some **bold** words, \`code\` and filler text to reach size.`,
    );
  return `${parts.join("\n\n")}\n`;
}

const note = (line: string) => {
  // Kept only when asked for: there is no /dev/null on Windows (Windows suite, 17 November 2026).
  if (process.env.FIND_BENCH_LOG) appendFileSync(process.env.FIND_BENCH_LOG, `${line}\n`);
};

describe("timing", () => {
  test("Replace all: 1,000 matches in a 100 KB note", () => {
    const t = bigNote(1000);
    const e = edits(t, "cat", "dog");
    expect(e).toHaveLength(1000);
    const s = performance.now();
    const r = checkEdits(t, e);
    const ms = performance.now() - s;
    note(
      `spread: ${(t.length / 1024).toFixed(0)} KB, ${r.kept.length} kept, ${r.parses} parses, ${ms.toFixed(1)} ms ${JSON.stringify(r.timing)}`,
    );
    expect(r.kept).toHaveLength(1000);
    // As the page has it: the note's tree from its last render.
    const tree = parseTree(t);
    // Twice: the page runs it warm, after many renders.
    let r3: ReturnType<typeof checkEdits> | undefined;
    for (const run of ["once", "again"]) {
      const s3 = performance.now();
      r3 = checkEdits(t, e, { inert: false }, tree);
      note(
        `spread, tree given, every edit parsed (${run}): ${r3?.parses} parses, ${(performance.now() - s3).toFixed(1)} ms ${JSON.stringify(r3?.timing)}`,
      );
    }
    expect(r3?.kept).toHaveLength(1000);
    const s2 = performance.now();
    const r2 = checkEdits(t, e, {}, tree);
    note(
      `spread, tree given: ${r2.parses} parses, ${(performance.now() - s2).toFixed(1)} ms ${JSON.stringify(r2.timing)}`,
    );
    expect(r2.kept).toHaveLength(1000);
  });

  {
    const narrow = "halving";
    test("one paragraph of 1,000 matches, half that cannot be replaced, in about twenty parses", () => {
      const t = `${Array.from({ length: 1000 }, (_, i) => `w${i} X`).join(" ")}\n`;
      // Every other replacement opens a line that can never hold in a paragraph.
      const e = edits(t, "X", (i) => (i % 2 ? "\n\n" : "Y"));
      const s = performance.now();
      const r = checkEdits(t, e, {}, parseTree(t));
      const ms = performance.now() - s;
      note(
        `one paragraph (${narrow}): ${r.kept.length} kept, ${r.left.length} left, ${r.parses} parses, ${ms.toFixed(1)} ms ${JSON.stringify(r.timing)}`,
      );
      expect(r.kept).toHaveLength(500);
      expect(r.parses).toBeLessThan(40);
    });
  }

  test("one paragraph of 1,000 matches, three that cannot be replaced", () => {
    const t = `${Array.from({ length: 1000 }, (_, i) => `w${i} X`).join(" ")}\n`;
    const e = edits(t, "X", (i) => (i === 100 || i === 500 || i === 900 ? "\n\n" : "Y"));
    const s = performance.now();
    const r = checkEdits(t, e);
    const ms = performance.now() - s;
    note(
      `one paragraph, 3 fail: ${r.kept.length} kept, ${r.parses} parses, ${ms.toFixed(1)} ms ${JSON.stringify(r.timing)}`,
    );
    expect(r.kept).toHaveLength(997);
  });
});

/** Replaces all in a note through the commands' way in; the plan and the note after. */
async function replaced(
  raw: string,
  find: string,
  replace: string,
  options: { matchCase?: boolean; wholeWords?: boolean; pattern?: boolean; only?: number } = {},
): Promise<{ plan: Extract<ReplacePlan, { matches: unknown }>; after: string }> {
  const plan = await replaceInNote(raw, { find, replace, ...options });
  if (!("matches" in plan)) throw new Error(JSON.stringify(plan));
  return { plan, after: applyChanges(raw, plan.changes) };
}

describe("what is replaced and what is left", () => {
  test("a note with a byte order mark: its words are found, and the mark stays", async () => {
    for (const eol of ["\n", "\r\n"]) {
      const raw = ["\uFEFF---", "id: a1", "---", "Beta roses and roses.", ""].join(eol);
      const plan = await replaceInNote(raw, { find: "roses", replace: "tulips", only: 1 });
      if (!("changes" in plan)) throw new Error("not planned");
      expect(plan.matches).toHaveLength(2);
      expect(applyChanges(raw, plan.changes)).toBe(raw.replace("and roses", "and tulips"));
    }
  });

  test("cat to cats never matches inside its own result", async () => {
    const { plan, after } = await replaced("cat, cat and scatter\n", "cat", "cats");
    expect(after).toBe("cats, cats and scatster\n");
    expect(plan.replaced).toBe(3);
  });

  test("a link's own words change; its address and its note stay", async () => {
    const { after } = await replaced(
      "See [the cat](https://cat.example) and [[Cat notes|a cat]].\n",
      "cat",
      "dog",
    );
    expect(after).toBe("See [the dog](https://cat.example) and [[Cat notes|a dog]].\n");
  });

  test("a note's name in a link and a tag are found, counted and left", async () => {
    const { plan, after } = await replaced(
      "[[cat]] and #cat and [[cat#Fur]] and a cat\n",
      "cat",
      "dog",
    );
    expect(after).toBe("[[cat]] and #cat and [[cat#Fur]] and a dog\n");
    expect(plan.matches.map((m) => m.left ?? "")).toEqual(["name", "tag", "name", ""]);
    expect(plan.replaced).toBe(1);
    expect(plan.left).toBe(3);
  });

  test("a match across bold is found and left, counted", async () => {
    const { plan, after } = await replaced("a **big** cat and big cat\n", "big cat", "small dog");
    expect(after).toBe("a **big** cat and small dog\n");
    expect(plan.matches.map((m) => m.left ?? "")).toEqual(["across", ""]);
  });

  test("the note's properties and an embedded note's words are never found", async () => {
    const raw = "---\ntitle: cat\n---\n![[cat]]\n\ncat\n";
    const { plan, after } = await replaced(raw, "cat", "dog");
    expect(plan.matches).toHaveLength(1);
    expect(after).toBe("---\ntitle: cat\n---\n![[cat]]\n\ndog\n");
  });

  test("in code, words are written as typed, never escaped", async () => {
    const { after } = await replaced("```js\nlet cat = 1\n```\n", "cat", "*x*");
    expect(after).toBe("```js\nlet *x* = 1\n```\n");
  });

  test("words that would close a fence in code are left", async () => {
    const { plan } = await replaced("```\nX\n```\n\nafter\n", "X", "```");
    expect(plan.replaced).toBe(0);
    expect(plan.matches[0]?.left).toBe("check");
  });

  test("Replace on one match: only the nth changes", async () => {
    const { after } = await replaced("cat cat cat\n", "cat", "dog", { only: 1 });
    expect(after).toBe("cat dog cat\n");
  });

  test("an empty replacement deletes", async () => {
    const { after } = await replaced("a big cat\n", "big ", "");
    expect(after).toBe("a cat\n");
  });

  test("Match case and Whole words", async () => {
    expect((await replaced("Cat cat cats\n", "cat", "dog", { matchCase: true })).after).toBe(
      "Cat dog dogs\n",
    );
    expect((await replaced("Cat cat cats\n", "cat", "dog", { wholeWords: true })).after).toBe(
      "dog dog cats\n",
    );
  });

  test("a note with Windows line ends keeps them, and the places are the editor's", async () => {
    const { plan, after } = await replaced("one cat\r\ntwo cat\r\n", "cat", "dog");
    expect(after).toBe("one dog\r\ntwo dog\r\n");
    expect(plan.changes.map((c) => c.from)).toEqual([4, 12]);
  });

  test("decomposed letters: found as composed, replaced in the editor's text", async () => {
    const raw = "un cafe\u0301 noir\n";
    const { after } = await replaced(raw, "café", "thé");
    expect(after).toBe("un thé noir\n");
  });

  test("a match inside letters the note writes another way is left, never widened", async () => {
    // `e` and two accents read as `é` and one accent: the accent alone cannot be written by itself
    // in the file, where it would take the letter and the first accent with it (Codex review).
    const raw = "e\u0301\u0301\n";
    const { plan, after } = await replaced(raw, "\u0301", "x", { pattern: true });
    expect(after).toBe(raw);
    expect(plan.replaced).toBe(0);
    expect(plan.left).toBe(1);
  });

  test("a callout's title and the lines after it are found and replaced, the marker kept", async () => {
    // Their words had no place in the source, so they were found nowhere (Codex review, step 7).
    const raw = "> [!note] Cat title\n> A cat in a callout.\n> And a cat.\n\n> [!tip]\n> 猫 cat\n";
    const { plan, after } = await replaced(raw, "cat", "dog");
    expect(plan.replaced).toBe(4);
    expect(after).toBe(
      "> [!note] dog title\n> A dog in a callout.\n> And a dog.\n\n> [!tip]\n> 猫 dog\n",
    );
    // In a list in a quote: past every container's marks and indent (Codex recheck).
    const nested = await replaced("> - > [!note] Title\n>   > cat #tag\n", "cat", "dog");
    expect(nested.after).toBe("> - > [!note] Title\n>   > dog #tag\n");
    const crlf = await replaced("> [!note] Cat\r\n> a cat\r\n", "cat", "dog");
    expect(crlf.after).toBe("> [!note] dog\r\n> a dog\r\n");
  });

  test("Chinese, as words between other words", async () => {
    const { after } = await replaced("走廊的颜色要暖一点。\n", "颜色", "色彩");
    expect(after).toBe("走廊的色彩要暖一点。\n");
  });

  test("a result over twice the note's size is refused whole", async () => {
    const plan = await replaceInNote("aaaa\n", { find: "a", replace: "bbbbbbb" });
    expect(plan).toEqual({ tooMuch: true });
  });
});

describe("Pattern", () => {
  test("groups fill $1 to $9; $& is the match; $$ a dollar; other dollars as written", () => {
    expect(expandReplacement("$2, $1", "Ada Lovelace", ["Ada", "Lovelace"])).toBe("Lovelace, Ada");
    expect(expandReplacement("[$&] $$5 $0 $x", "cat")).toBe("[cat] $5 $0 $x");
    expect(expandReplacement("$3", "cat", ["a"])).toBe("");
  });

  test("$1 with Pattern off is a dollar and a one", async () => {
    expect((await replaced("a cat\n", "cat", "$1")).after).toBe("a $1\n");
  });

  test("replaced through the shared runner, segment by segment", async () => {
    const raw = "Ada Lovelace\n\n| a | b |\n| - | - |\n| Grace | Hopper |\n";
    const { after } = await replaced(raw, "^(\\w+) (\\w+)$", "$2, $1", { pattern: true });
    expect(after).toBe("Lovelace, Ada\n\n| a | b |\n| - | - |\n| Grace | Hopper |\n");
  });

  test("Whole words is Pompom's own test, never JavaScript's \\b", async () => {
    const { plan } = await replaced("猫cat cat\n", "cat", "dog", {
      pattern: true,
      wholeWords: true,
    });
    expect(plan.replaced).toBe(2);
    const latin = await replaced("cats cat\n", "cat", "dog", { pattern: true, wholeWords: true });
    expect(latin.after).toBe("cats dog\n");
  });

  test("a pattern stopped at the limit replaces nothing", async () => {
    const plan = await replaceInNote(`${"a".repeat(40)}b\n`, {
      find: "^(a+)+$",
      replace: "x",
      pattern: true,
    });
    expect(plan).toEqual({ stopped: "limit" });
  });
});

describe("letters for letters needs no parse, and is right without one", () => {
  // Each neighbour that could join letters to markup: with it beside the match, the parse path
  // decides, and both paths give the same result.
  const neighbours = "&;@:/.\\_*~=^[]()<>`$#|0".split("");
  for (const n of neighbours)
    test(`beside ${n}`, () => {
      const texts = [`a ${n}cat b\n`, `a cat${n} b\n`, `${n}cat\n`, `cat${n}\n`, `x&cat${n}\n`];
      for (const t of texts) {
        const note = noteWords(t);
        const e: Edit[] = findWords(note, "cat").map((m) => ({
          from: m.from,
          to: m.to,
          insert: "dog",
          want: "dog",
        }));
        const fast = checkEdits(note.parsed, e, {}, note.tree);
        const slow = checkEdits(note.parsed, e, { inert: false }, note.tree);
        expect(fast.kept, t).toEqual(slow.kept);
      }
    });

  test("letters that make a bare link's word with the letters beside them are parsed", () => {
    // `hxxp` made `http` reads as a link: the fast path looks at the whole word (Codex review).
    for (const [t, find, want] of [
      ["see hxxp://example.com now\n", "xx", "tt"],
      ["see wxw.example.com now\n", "x", "w"],
      ["mxilto:a@b.c\n", "x", "a"],
    ] as const) {
      const note = noteWords(t);
      const e = findWords(note, find).map((m) => ({ ...m, insert: want, want }));
      const fast = checkEdits(note.parsed, e, {}, note.tree);
      expect(fast.parses, t).toBeGreaterThan(0);
      expect(fast.kept, t).toEqual(checkEdits(note.parsed, e, { inert: false }, note.tree).kept);
    }
  });

  test("letters between letters take the fast path, with no parse", () => {
    const note = noteWords("A cat sat.\n");
    const e = findWords(note, "cat").map((m) => ({ ...m, insert: "dog", want: "dog" }));
    expect(checkEdits(note.parsed, e, {}, note.tree).parses).toBe(0);
    const found = findWords(note, "cat").map((match) => ({ match, with: "dog" }));
    expect(planReplace(note, found)).toMatchObject({
      replaced: 1,
      parses: 0,
    });
  });
});
