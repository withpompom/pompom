// A note saved by some Windows tools starts with a byte order mark (U+FEFF). Its properties are read
// after the mark, so a writer that puts anything before the mark, or looks for the properties at the
// very start, turns the note's private tag into words and the note public (rule 8; found on main by
// Stream A, 12 December 2026, in an alias and an id). Every way Pompom writes into the top of a note
// is run here on such notes, with spaces after the dashes and every line ending too, and the scan below
// stops a new writer from looking for the properties itself.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { DAMAGED } from "@pompom/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { editAliases } from "../files/aliases.ts";
import { editIcon } from "../files/icon.ts";
import { withEntries, withOwnerProperty, withoutEntries } from "../filing/section.ts";
import { parseNote } from "../markdown/parse.ts";
import { withLineAdded, withTasksOnTop } from "../tasks/tasks.ts";
import { withNoteId } from "../vault/settings.ts";
import { classifyNote, policyFromSettings } from "./classify.ts";

const SETTINGS = "version: 1\nprivate_tags: [health]\n";
const policy = policyFromSettings(Buffer.from(SETTINGS));
const MARK = "﻿";
const PLAIN = '---\ntags: [health]\nrelated: "[[Old]]"\n---\n\nSee the clinic.\n\nSecond words.\n';
const MARKED = MARK + PLAIN;

const stillPrivate = (text: string, what: string) => {
  expect(text.startsWith(`${MARK}---`), `${what}: the mark first, then the properties`).toBe(true);
  expect(text.indexOf(MARK, 1), `${what}: one mark`).toBe(-1);
  expect(classifyNote("Clinic.md", text, policy), what).toBe("private");
};

const ENTRY = [{ day: "2026-12-02", line: "![[Daily/2026-12-02#^e1]]" }];
/** Every function that writes into the top of a note's text. */
const WRITERS: Record<string, (text: string) => string> = {
  "an alias": (t) => editAliases(t, { add: "Other" }).text,
  "an alias taken away": (t) =>
    editAliases(editAliases(t, { add: "Other" }).text, { remove: "Other" }).text,
  "an id": (t) => withNoteId(t, "abc1234567").text,
  "an icon": (t) => editIcon(t, { set: "🌱" }).text,
  "an icon taken away": (t) => editIcon(editIcon(t, { set: "🌱" }).text, { clear: true }).text,
  "the Echoes record": (t) => withOwnerProperty(t),
  "a first echo": (t) => withEntries("Clinic.md", t, ENTRY) ?? t,
  "an echo taken away": (t) =>
    withoutEntries("Clinic.md", withEntries("Clinic.md", t, ENTRY) ?? t, ["Daily/2026-12-02#^e1"])
      .text,
  "a task at its end": (t) => withLineAdded(t, "- [ ] Call"),
  "tasks at its top": (t) => withTasksOnTop(t, ["- [ ] Call"], "Clinic"),
};

describe("a private note stays private whatever Pompom writes, however its properties are written", () => {
  const shapes: Array<[string, string]> = [];
  for (const [m, mark] of [
    ["", ""],
    ["a mark, ", MARK],
  ] as const)
    for (const open of ["---", "--- ", "---\t"])
      for (const close of ["---", "--- ", "---\t"])
        for (const [e, end] of [
          ["LF", "\n"],
          ["CRLF", "\r\n"],
          ["CR", "\r"],
        ] as const)
          shapes.push([
            `${m}${JSON.stringify(open)} to ${JSON.stringify(close)}, ${e}`,
            mark +
              [
                open,
                "tags: [health]",
                'related: "[[Old]]"',
                close,
                "",
                "See the clinic.",
                "",
                "Second.",
                "",
              ].join(end),
          ]);
  it.each(Object.entries(WRITERS))("%s", (what, write) => {
    for (const [shape, given] of shapes) {
      expect(classifyNote("Clinic.md", given, policy), shape).toBe("private");
      const out = write(given);
      expect(classifyNote("Clinic.md", out, policy), `${what}; ${shape}`).toBe("private");
      // By the note's own properties, still its first block, not by the net for damaged notes.
      const read = parseNote("Clinic.md", out);
      expect(read.tags, `${what}; ${shape}`).toContain("health");
      expect(read.hidden, `${what}; ${shape}`).toEqual([]);
      // As it would be without the mark: the mark changes nothing else.
      if (given.startsWith(MARK)) expect(out, shape).toBe(MARK + write(given.slice(1)));
    }
  });

  // Properties nothing closes: unknown, and never public after a write; a writer may refuse.
  it.each(Object.entries(WRITERS))("%s, on properties nothing closes", (what, write) => {
    for (const mark of ["", MARK])
      for (const end of ["\n", "\r\n", "\r"]) {
        const given = mark + ["---", "tags: [health]", "Body.", ""].join(end);
        expect(classifyNote("Clinic.md", given, policy)).toBe("unknown");
        let out = given;
        try {
          out = write(given);
        } catch (e) {
          expect((e as Error).message).toMatch(/properties/);
        }
        expect(classifyNote("Clinic.md", out, policy), what).not.toBe("public");
      }
  });

  // Notes damaged before this was mended, and then written to again.
  it.each(Object.entries(DAMAGED))("every writer on a note damaged before: %s", (shape, given) => {
    expect(classifyNote("Clinic.md", given, policy), shape).toBe("private");
    for (const [what, write] of Object.entries(WRITERS))
      expect(classifyNote("Clinic.md", write(given), policy), `${what}; ${shape}`).toBe("private");
  });

  describe("through the commands", () => {
    let dir: string;
    let vault: string;
    let ctx: Context | undefined;
    const put = (p: string, t: string) => {
      mkdirSync(dirname(join(vault, p)), { recursive: true });
      writeFileSync(join(vault, p), t);
    };
    const read = (p: string) => readFileSync(join(vault, p), "utf8");
    const run = async (name: string, input: Record<string, unknown>) => {
      ctx?.close();
      ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: Date.UTC(2026, 11, 12, 9) });
      const c = COMMANDS.find((x) => x.name === name);
      if (!c) throw new Error(`no command ${name}`);
      return c.run(ctx, c.input.parse(input));
    };
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "pompom-marked-"));
      vault = join(dir, "vault");
      mkdirSync(vault);
      put("pompom.yaml", SETTINGS);
      put("Clinic.md", MARKED);
      put("Old.md", "Old words.\n");
      put("Private/A.md", "One.\n\nTwo.\n");
      put("Private/Only.md", `${MARK}---\ntags: [health]\n---\n`);
    });
    afterEach(() => {
      ctx?.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it.each([
      ["note alias", { note: "Clinic", add: "Other" }],
      ["note append", { note: "Clinic", text: "More." }],
      ["task add", { words: "call tomorrow 9am", from: "Clinic.md" }],
      ["note rename", { note: "Old", name: "New" }],
      ["block move", { note: "Private/A.md", line: 3, to: "Clinic.md" }],
    ])("%s", async (name, input) => {
      await run(name, input);
      expect(read("Clinic.md"), `${name} wrote it`).not.toBe(MARKED);
      stillPrivate(read("Clinic.md"), name);
    });

    it("a block moved into a note of only properties goes below them", async () => {
      await run("block move", { note: "Private/A.md", line: 3, to: "Private/Only.md" });
      stillPrivate(read("Private/Only.md"), "block move");
    });

    it.each([
      ["note new", { name: "Made", text: MARKED }, "Made.md"],
      ["folder new", { folder: "Made", name: "First", text: MARKED }, "Made/First.md"],
    ])("%s from text that starts with the mark", async (name, input, path) => {
      await run(name, input);
      stillPrivate(read(path), name);
    });
  });
});

// Where a note's properties are is asked of one reader (markdown/properties-at.ts). Any other code
// that looks for a line of dashes is listed here with how many such lines it has and why it may: a
// new one fails until it asks the reader, or its reason is added. It must write nothing into an
// existing note by what it finds; a writer asks the reader.
const THE_READER = "the reader itself, or the parser's own check";
const READS = "reads only: writes nothing by it";
const NEW_NOTE = "writes a whole new note of its own making";
const FROM_READER = "writes a block where the reader found none, or around what it found";
const TYPED = "a typed line of dashes or a menu item, at the cursor";
const IMPORT = "an import into a new file, its text read without a mark and with plain line ends";
const CAPTURED = "a captured text's own block, put in a new note's words";
const RECORD = "renames the section's record where its line stands; adds and takes away nothing";
const TABLE = "a table's row of dashes";
const WHOLE =
  "matches a whole note with no words, only an id Pompom made: any other note is no match";
const KNOWN: Record<string, [number, string]> = {
  "apps/web/src/CommandBar.tsx": [2, READS],
  "apps/web/src/NotePage.tsx": [1, READS],
  "apps/web/src/clippedFrom.ts": [1, READS],
  "apps/web/src/live/LiveEditor.tsx": [3, FROM_READER],
  "apps/web/src/live/afterProperties.ts": [1, FROM_READER],
  "apps/web/src/live/assist.ts": [2, READS],
  "apps/web/src/live/daysSection.ts": [4, READS],
  "apps/web/src/live/factMenus.ts": [1, READS],
  "apps/web/src/live/insert.ts": [1, TYPED],
  "apps/web/src/live/keys.ts": [6, TYPED],
  "apps/web/src/live/listPaste.ts": [2, READS],
  "apps/web/src/live/listStarts.ts": [3, TYPED],
  "apps/web/src/live/livePreview.ts": [1, READS],
  "apps/web/src/live/noteIcon.ts": [1, FROM_READER],
  "apps/web/src/live/selectionBar.ts": [1, READS],
  "apps/web/src/live/sequence.ts": [2, READS],
  "apps/web/src/live/vaultNames.ts": [1, READS],
  "apps/web/src/mascot/mood.ts": [4, READS],
  "packages/core/src/capture/article.ts": [1, TABLE],
  "packages/core/src/capture/clip.ts": [1, NEW_NOTE],
  "packages/core/src/capture/keep.ts": [3, CAPTURED],
  "packages/core/src/commands/client-commands.ts": [1, NEW_NOTE],
  "packages/core/src/commands/guidelines-commands.ts": [1, NEW_NOTE],
  // Its own new Guidelines note, and a look at whether the one there is exactly that (writes nothing).
  "packages/core/src/commands/init.ts": [2, NEW_NOTE],
  "packages/core/src/commands/property-put-back.ts": [1, FROM_READER],
  "packages/core/src/commands/spell-commands.ts": [1, READS],
  "packages/core/src/files/aliases.ts": [1, FROM_READER],
  "packages/core/src/files/icon.ts": [1, FROM_READER],
  "packages/core/src/filing/plan.ts": [2, READS],
  "packages/core/src/filing/section.ts": [1, RECORD],
  "packages/core/src/filing/signals.ts": [1, READS],
  "packages/core/src/history/diff.ts": [1, READS],
  "packages/core/src/history/property-back.ts": [2, FROM_READER],
  "packages/core/src/https/certs.ts": [1, READS],
  "packages/core/src/markdown/code-guess.ts": [2, READS],
  "packages/core/src/markdown/mermaid-safe.ts": [2, READS],
  "packages/core/src/markdown/parse.ts": [4, THE_READER],
  "packages/core/src/markdown/properties-at.ts": [2, THE_READER],
  "packages/core/src/migrate/apple-notes.ts": [1, IMPORT],
  "packages/core/src/migrate/documents.ts": [1, IMPORT],
  "packages/core/src/migrate/evernote.ts": [1, IMPORT],
  "packages/core/src/migrate/html.ts": [1, TABLE],
  "packages/core/src/migrate/keep.ts": [1, IMPORT],
  "packages/core/src/migrate/logseq.ts": [2, IMPORT],
  "packages/core/src/migrate/markdown.ts": [4, IMPORT],
  "packages/core/src/migrate/notion.ts": [2, IMPORT],
  "packages/core/src/models/ask-keep.ts": [2, NEW_NOTE],
  "packages/core/src/models/ask.ts": [1, NEW_NOTE],
  "packages/core/src/opened/search.ts": [1, READS],
  "packages/core/src/render/render.ts": [2, READS],
  "packages/core/src/spell/sequence.ts": [2, READS],
  "packages/core/src/tables/make.ts": [1, TABLE],
  "packages/core/src/vault/settings.ts": [1, WHOLE],
  "packages/core/src/write/writer.ts": [2, FROM_READER],
};

describe("where a note's properties are is asked of one reader", () => {
  it("every other look for a line of dashes is known, with its reason", () => {
    const root = resolve(import.meta.dirname, "../../../..");
    const looks =
      /\^[^ ]{0,12}-{3}(?!-)|(?:startsWith|indexOf|split|lastIndexOf)\(["'`]---|["'`]---(?:["'`]|\\n|\\r|\$\{)|-\{3\}/;
    const found: Record<string, string[]> = {};
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const at = join(d, e.name);
        if (e.isDirectory()) {
          if (!/^(?:node_modules|dist)$/.test(e.name)) walk(at);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
          for (const line of readFileSync(at, "utf8").split("\n"))
            if (looks.test(line) && !/^\s*(?:\/\/|\*|\/\*)/.test(line)) {
              const file = relative(root, at).replaceAll("\\", "/");
              found[file] = [...(found[file] ?? []), line.trim()];
            }
      }
    };
    for (const d of ["packages/core/src", "packages/server/src", "packages/ai/src"])
      walk(join(root, d));
    for (const a of readdirSync(join(root, "apps")))
      if (existsSync(join(root, "apps", a, "src"))) walk(join(root, "apps", a, "src"));
    const counts = Object.fromEntries(Object.entries(found).map(([f, l]) => [f, l.length]));
    const known = Object.fromEntries(Object.entries(KNOWN).map(([f, [n]]) => [f, n]));
    expect(counts, JSON.stringify(found, null, 1)).toEqual(known);
  });
});
