// The net under every writer that changes part of a note (docs/property-block-plan.md, part 3, 19
// December 2026): words under a note's properties never end up inside them, nor are the properties
// left with no closing line, whatever the writer missed.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { joinsProperties, type TextEdit, WORDS_JOIN } from "../markdown/properties-at.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "./records.ts";
import { VaultWriter } from "./writer.ts";

const P = "---\nid: a\n---";
const ICON = "---\nicon: x\n---\n";
const BLOCK = "---\nk: v\n---\n";
const JOINS: [string, string, string][] = [
  ["words joined to the closing line", `${P}\n\n## Tea\n\ncup\nLater`, `${P}Later`],
  [
    "joined, with a later rule to close them",
    `${P}\n\nTea\nLater: yes\n---\nBody`,
    `${P}Later: yes\n---\nBody`,
  ],
  ["the closing line joined to a rule", `${P}\n\nX\n---\nid: b\n---\nT`, `${P}---\nid: b\n---\nT`],
  ["properties taken out above the same shape", `${ICON}${BLOCK}Keep`, `${BLOCK}Keep`],
  ["the same, never closed", `${ICON}---\nk: v`, "---\nk: v"],
  // Codex's read, 19 December 2026.
  [
    "words joined to the closing line under a comment alone",
    "---\n# mine\n---\nBody",
    "---\n# mine\n---Body",
  ],
  [
    "a closing line put in among the properties",
    "---\na: 1\nb: 2\n---\nBody",
    "---\na: 1\n---\nb: 2\n---\nBody",
  ],
  [
    "the closing line and the last words at once",
    "---\na: 1\n---\nb: 2\n---\nTail",
    "---\na: 1\nb: 2\n---\nDone",
  ],
  ["a rule added under words that start with one", "---\nWalk home\n", "---\nWalk home\n\n---\n"],
  [
    "the same, a section with a rule of its own",
    "---\nWalk home\n",
    "---\nWalk home\n\n## Kept\n\n---\n\nhome\n",
  ],
  // Claude's read, 19 December 2026.
  [
    "a first task moved away above a rule",
    "- [ ] tea\n---\nWalk\n---\nBody",
    "---\nWalk\n---\nBody",
  ],
  [
    "the closing line and a word at once, the last word kept",
    "---\na: 1\n---\nb: 2\n---\nOld\nEnd",
    "---\na: 1\nb: 2\n---\nNew\nEnd",
  ],
  [
    "a property put below the closing line, the last word kept",
    "---\na: 1\ntags: private\n---\nOld\nEnd",
    "---\na: 1\n---\ntags: private\n---\nNew\nEnd",
  ],
  [
    "words added under a rule that end as the note did",
    "---\nWalk home\n",
    "---\nWalk home\n\n---\n\nWalk home\n",
  ],
  ["the first words under a rule taken out, and a rule added", "---\nA\nB\n", "---\nB\n\n---\n"],
];
const PASSES: [string, string, string][] = [
  ["the first task moved away", `${P}\n- [ ] tea\nmore\n`, `${P}\nmore\n`],
  ["the only task moved away", `${P}\n- [ ] tea\n`, `${P}\n`],
  ["a rule in the words taken out", `${P}\nX\n---\n`, `${P}\n`],
  ["a property set", `${BLOCK}W`, "---\nk: v\nicon: y\n---\nW"],
  ["the last property cleared", `${ICON}W`, "W"],
  ["cleared, and kept empty", `${ICON}---\nW`, "---\n---\n---\nW"],
  ["words added", `${P}\nA`, `${P}\nA\n\nB\n`],
  ["words added right at the closing line", P, `${P}\n\nB\n`],
  ["words under a rule", "---", "---\n\nTime: noon\n"],
  ["properties put above a rule", "---\nWalk home\n", "---\nid: a\n---\n---\nWalk home\n"],
  ["words added under a rule", "---\nWalk home\n", "---\nWalk home\n\nAnd back\n"],
  ["the first line and a property at once", `${P}\nA\nB\n`, "---\nid: a\nicon: y\n---\nB\n"],
  ["the block taken out above a rule", `${ICON}---\nWalk`, "---\nWalk"],
  ["a rule added under a rule alone", "---\n", "---\n\n---\n"],
  ["properties never closed already", "---\nid: a\nB\n", "---\nid: a\nB\nC\n"],
  ["words that read as the same block", "---\nid: a\n---", "---\nid: a\n---\n\nid: a\n---"],
];
const FORMS: [string, (t: string) => string][] = [
  ["LF", (t) => t],
  ["CRLF", (t) => t.replaceAll("\n", "\r\n")],
  ["CR", (t) => t.replaceAll("\n", "\r")],
  ["a byte order mark", (t) => `\uFEFF${t}`],
];

describe.each(FORMS)("the question itself, %s", (_, form) => {
  it.each(JOINS)("stops: %s", (_what, before, after) => {
    expect(joinsProperties(form(before), form(after))).toBe(true);
  });
  it.each(PASSES)("passes: %s", (_what, before, after) => {
    expect(joinsProperties(form(before), form(after))).toBe(false);
  });

  it("tells a copy moved away from properties taken out, by the command's own edits", () => {
    // Two blocks alike: the same two texts, made in two ways.
    const top = form(BLOCK);
    const block = form(BLOCK.replace("\uFEFF", "")).replace("\uFEFF", "");
    const before = `${top}${block}Keep`;
    const after = `${top}Keep`;
    const edit = (from: number, to: number): TextEdit[] => [{ from, to, insert: "" }];
    expect(joinsProperties(before, after, edit(top.length, top.length + block.length))).toBe(false);
    const mark = top.length - block.length;
    const out = joinsProperties(before, after, edit(mark, top.length));
    // The same properties stay at the top either way, so nothing is lost and nothing is asked.
    expect(out).toBe(false);
    // With the property block changed as well, only the edits can tell.
    const other = `${form(ICON)}${block}${block}Keep`;
    const left = `${top}${block}Keep`;
    const gone = form(ICON).length;
    expect(
      joinsProperties(other, left, [
        { from: 0, to: gone, insert: top },
        { from: gone, to: gone + block.length, insert: "" },
      ]),
    ).toBe(false);
    expect(joinsProperties(other, left, edit(mark, gone))).toBe(true);
  });
});

it("passes a command that leaves no words under the properties", () => {
  // Every word taken out, and the new properties end as those words did.
  const before = `${ICON}Tea\nk: v\n---\n`;
  const after = `${BLOCK}`;
  expect(joinsProperties(before, after, [{ from: 0, to: before.length, insert: after }])).toBe(
    false,
  );
  expect(joinsProperties(before, after)).toBe(true);
});

it("takes edits that did not make the text for none", () => {
  const before = `${ICON}${BLOCK}Keep`;
  expect(joinsProperties(before, `${BLOCK}Keep`, [{ from: 0, to: 3, insert: "" }])).toBe(true);
  expect(joinsProperties(before, `${BLOCK}Keep`, [{ from: 9, to: 999, insert: "" }])).toBe(true);
});

it("never stops whole lines taken out of the words, the properties changed with them", () => {
  const line = fc.constantFrom("a", "---", "k: v", "- [ ] t", "", "---x", "id: b");
  fc.assert(
    fc.property(
      fc.array(line, { minLength: 1, maxLength: 7 }),
      fc.nat(6),
      fc.integer({ min: 1, max: 7 }),
      fc.constantFrom("\n", "\r\n", "\r"),
      fc.constantFrom(["id: a"], ["id: b"], ["id: a", "k: v"], []),
      (body, i, n, eol, yaml) => {
        const text = (lines: string[]) => lines.map((l) => l + eol).join("");
        const top = ["---", "id: a", "---"];
        const made = ["---", ...yaml, "---"];
        const from = Math.min(i, body.length);
        const to = Math.min(i + n, body.length);
        const after = text([...made, ...body.slice(0, from), ...body.slice(to)]);
        const edits = [
          { from: 0, to: text(top).length, insert: text(made) },
          {
            from: text([...top, ...body.slice(0, from)]).length,
            to: text([...top, ...body.slice(0, to)]).length,
            insert: "",
          },
        ];
        expect(joinsProperties(text([...top, ...body]), after, edits)).toBe(false);
      },
    ),
    { numRuns: 2000 },
  );
});

let dir: string;
let w: VaultWriter;
const at = (path: string) => join(dir, "vault", path);
const put = (path: string, text: string) => writeFileSync(at(path), text);
const read = (path: string) => readFileSync(at(path), "utf8");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-words-"));
  mkdirSync(join(dir, "vault"));
  w = new VaultWriter(new Vault(join(dir, "vault")), join(dir, "cache"));
});
afterEach(() => {
  w.close();
  rmSync(dir, { recursive: true, force: true });
});
const BEFORE = `${P}\n\nTea\nLater`;
const AFTER = `${P}Later`;
const ask = (path: string, content: string | Uint8Array) => ({
  path,
  content,
  expected: sha256(readFileSync(at(path))),
});
const WHO = { author: "pompom", reason: "Test" };

describe("the writer", () => {
  it.each([undefined, "typed", "asked", "put back"] as const)(
    "stops such a write, mayOpen %s, and the note stays as it was",
    (mayOpen) => {
      put("a.md", BEFORE);
      const may = mayOpen ? { mayOpen } : {};
      expect(() => w.write({ ...ask("a.md", AFTER), ...WHO, ...may })).toThrow(WORDS_JOIN);
      expect(() => w.write({ ...ask("a.md", Buffer.from(AFTER)), ...WHO, ...may })).toThrow(
        WORDS_JOIN,
      );
      expect(read("a.md")).toBe(BEFORE);
    },
  );

  it("never asks about a whole text the user gave, nor a file that is no note", () => {
    put("a.md", BEFORE);
    w.write({ ...ask("a.md", AFTER), ...WHO, whole: true });
    expect(read("a.md")).toBe(AFTER);
    put("a.txt", BEFORE);
    w.write({ ...ask("a.txt", AFTER), ...WHO });
    expect(read("a.txt")).toBe(AFTER);
  });

  it("stops a change to several files before any of them is touched", () => {
    put("a.md", BEFORE);
    put("b.md", "B\n");
    const ops = [
      { op: "write" as const, ...ask("b.md", "C\n") },
      { op: "write" as const, ...ask("a.md", AFTER) },
    ];
    expect(() => w.change({ kind: "test", ...WHO, ops })).toThrow(WORDS_JOIN);
    expect([read("a.md"), read("b.md")]).toEqual([BEFORE, "B\n"]);
    w.change({ kind: "test", ...WHO, ops: ops.map((o) => ({ ...o, whole: true })) });
    expect(read("a.md")).toBe(AFTER);
  });

  it("stops a note moved with its words rewritten into its properties", () => {
    put("a.md", BEFORE);
    const { expected } = ask("a.md", "");
    expect(() =>
      w.change({
        kind: "test",
        ...WHO,
        ops: [
          { op: "create", path: "b.md", content: AFTER },
          { op: "delete", path: "a.md", expected },
        ],
      }),
    ).toThrow(WORDS_JOIN);
    expect(read("a.md")).toBe(BEFORE);
  });

  it("never asks about a whole version made again beside another note's removal", () => {
    put("new.md", `${P}\nHi\n`);
    const { expected } = ask("new.md", "");
    const old = "---\nid: o\nTea\n";
    w.change({
      kind: "test",
      ...WHO,
      ops: [
        { op: "create", path: "old.md", content: old, whole: true },
        { op: "delete", path: "new.md", expected },
      ],
    });
    expect(read("old.md")).toBe(old);
  });

  it("stops an undo worked out anew, and the change stays done", () => {
    put("a.md", `${P}\n`);
    const { id } = w.change({
      kind: "test",
      ...WHO,
      ops: [{ op: "write", ...ask("a.md", `${P}\n\nTea\n`) }],
    });
    put("a.md", BEFORE);
    expect(() => w.undoChange(id, "you", undefined, [], () => Buffer.from(AFTER))).toThrow(
      WORDS_JOIN,
    );
    expect(read("a.md")).toBe(BEFORE);
    w.undoChange(id, "you", undefined, [], () => Buffer.from(`${P}\nLater`));
    expect(read("a.md")).toBe(`${P}\nLater`);
  });
});
