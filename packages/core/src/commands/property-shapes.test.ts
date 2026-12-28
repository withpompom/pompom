// Every command that writes into a note, over every shape a note's top can have (the edge catalogue's
// class "properties"): a block with no line end after it, Windows and lone CR line ends, a byte order
// mark, padded dashes, an empty block, one never closed, a rule over words, and more. Whatever the
// command does, or refuses: no words from below the properties end up inside them, no block is left
// without its closing line, and no words go but the ones the command takes (19 December 2026).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { edgesOf } from "@pompom/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { propertiesAt, wordsFrom } from "../markdown/properties-at.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { CommandError } from "./registry.ts";

let dir: string;
let vault: string;
const NOW = Date.UTC(2026, 9, 6, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const h = (s: string) => sha256(Buffer.from(s));

// biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name in each test
type Answer = Record<string, any>;
let checkpoints = false;
async function run(name: string, input: Record<string, unknown>): Promise<Answer> {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    const out = (await command.run(ctx, command.input.parse(input))) as Answer;
    // A checkpoint for each command only where the test reads history: git is most of the time.
    if (checkpoints) await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

beforeEach(() => {
  checkpoints = false;
  dir = mkdtempSync(join(tmpdir(), "pompom-shapes-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const BODY = ["Alpha words.", "", "- [ ] Buy tea", "", "Beta roses.", "", "Keep me last.", ""];

/** Each shape with words under it, in its own line ends; the two that are a block alone stay so. */
const SHAPES = edgesOf("markdown")
  .filter((e) => e.class === "properties")
  .map((e, i) => {
    const top = e.value as string;
    const eol = /\r\n|\n|\r/.exec(top)?.[0] ?? "\n";
    const alone = e.id === "md.props-alone" || !/[\r\n]$/.test(top);
    const id = e.id.slice("md.props-".length);
    const day = `2026-10-${String(i + 10).padStart(2, "0")}`;
    return { id, day, top, eol, alone, text: alone ? top : top + BODY.join(eol) };
  });
type Shape = (typeof SHAPES)[number];
const WORDED = SHAPES.filter((s) => !s.alone);

const linesOf = (text: string) =>
  text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** What must hold of a note before and after; `gone` are the lines the command takes or changes. */
function holds(
  what: string,
  before: string,
  after: string,
  o: { gone?: string[]; properties?: boolean } = {},
) {
  const was = propertiesAt(before);
  const is = propertiesAt(after);
  const say = `${what}: ${JSON.stringify(before.slice(0, 120))} -> ${JSON.stringify(after.slice(0, 200))}`;
  expect(after.startsWith("\uFEFF"), say).toBe(before.startsWith("\uFEFF"));
  // Never opened by the command, and never closed by it either: its words are not known.
  if (o.properties) expect(is.kind === "open", say).toBe(was.kind === "open");
  else expect(is.kind, say).toBe(was.kind);
  if (was.kind === "block" && is.kind === "block" && !o.properties)
    expect(after.slice(is.start, is.to), say).toBe(before.slice(was.start, was.to));
  // Every word line under the properties is under them still, in its order, as often as it was.
  const left = linesOf(after.slice(wordsFrom(after)));
  const words = linesOf(before.slice(wordsFrom(before)));
  let from = 0;
  for (const line of words) {
    if (o.gone?.includes(line)) continue;
    const i = left.indexOf(line, from);
    expect(
      i,
      `${say}: "${line}" is under the properties still, in its place`,
    ).toBeGreaterThanOrEqual(0);
    from = i + 1;
    const times = (all: string[]) => all.filter((l) => l === line).length;
    expect(times(left), `${say}: "${line}" as often as it was`).toBe(times(words));
  }
}

/**
 * Runs a command over one note of each shape. A refusal is right when nothing was written; `never`
 * says the shapes that must not be refused, so a command that refused all would not pass.
 */
async function over(
  shapes: Shape[],
  act: (s: Shape, path: string) => Promise<unknown>,
  o: {
    path?: (s: Shape) => string;
    gone?: string[];
    properties?: boolean;
    refused?: string[];
    also?: (s: Shape, after: string) => void;
  } = {},
) {
  const pathOf = o.path ?? ((s: Shape) => `Shape ${s.id}.md`);
  for (const s of shapes) put(pathOf(s), s.text);
  const refused: string[] = [];
  const said: string[] = [];
  for (const s of shapes) {
    const path = pathOf(s);
    try {
      await act(s, path);
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      refused.push(s.id);
      said.push(`${s.id}: ${e.message}`);
      expect(read(path), `${s.id} refused, and left as it was`).toBe(s.text);
      continue;
    }
    holds(s.id, s.text, read(path), o);
    o.also?.(s, read(path));
  }
  expect(refused.sort(), said.join("\n")).toEqual([...(o.refused ?? [])].sort());
}

/**
 * Tops whose tags cannot be told: opened and never closed, and a rule over words, which the parser
 * takes for one. Words from them are of unknown privacy, so they move only where that is asked.
 */
const UNKNOWN = ["dots", "open", "rule"];
const daily = { path: (s: Shape) => `Daily/${s.day}.md` };
/** The task's line, as the index counts it. */
const taskLine = (s: Shape) => s.text.split(/\r\n|\n|\r/).indexOf("- [ ] Buy tea") + 1;
const task = (s: Shape, path: string) => ({ path, line: taskLine(s), hash: h(s.text) });

/** The commands that change part of a note's text, tried below over every shape. */
const TRIED = [
  "block move",
  "change undo",
  "daily append",
  "history restore",
  "margin put-back",
  "note alias",
  "note append",
  "note icon",
  "note replace",
  "table column align",
  "table column delete",
  "table column insert",
  "table column move",
  "table convert",
  "table make",
  "table remind",
  "table row add",
  "table row delete",
  "table row duplicate",
  "table row insert",
  "table row move",
  "table sort",
  "table tidy",
  "task add",
  "task move",
  "task tick",
];
/** Every other command that may write to the vault, and why it is not tried here. */
const NOT_TRIED: Record<string, string[]> = {
  "writes a file of its own, or the whole text it is given": [
    "ask",
    "ask keep",
    "ask save",
    "attach",
    "guidelines make",
    "import apply",
    "import undo",
    "init",
    "note add",
    "note keep",
    "note new",
    "note write",
    "opened bring",
  ],
  "moves, removes or brings back whole files; the links to them are changed where they stand": [
    "examples remove",
    "files move",
    "folder move",
    "folder new",
    "folder rename",
    "folder trash",
    "names fix",
    "note move",
    "note rename",
    "note trash",
    "trash empty",
    "trash purge",
    "trash remove",
    "trash restore",
  ],
  "writes settings, or Pompom's own files": [
    "folder icon",
    "graph topic rename",
    "graph view delete",
    "graph view save",
    "pin add",
    "pin move",
    "pin remove",
    "settings set",
    "spell add",
    "spell remove",
  ],
  "keeps or brings back whole versions": [
    "backup",
    "change settle",
    "forget",
    "history checkpoint",
    "history revert",
    "restore",
    "savepoint create",
    "savepoint restore",
  ],
  "changes part of a note and is not tried over the shapes yet": [
    "ask put accept",
    "capture keep",
    "capture unkeep",
    "clip keep",
    "file accept",
    "file rename-sections",
    "file to",
    "file undo",
    "history reverse",
    "link mention",
    "margin put-back-properties",
    "reminder answer",
    "table not-private",
    "task change-repeat",
    "task move all",
    "task set",
    "task skip",
    "task stop-repeat",
    "task typed",
  ],
};

it("every command that may write to the vault is tried below, or says why not", () => {
  // A new one is put in a list here: tried, if it changes part of a note.
  const writes = COMMANDS.filter((c) => c.effects.vault === "write").map((c) => c.name);
  expect([...TRIED, ...Object.values(NOT_TRIED).flat()].sort()).toEqual(writes.sort());
});

describe("a command that writes into a note, over every shape of its properties", {
  timeout: 60_000,
}, () => {
  const added = (words: string) => (s: Shape, after: string) =>
    expect(linesOf(after.slice(wordsFrom(after))), s.id).toContain(words);

  it("note append", () =>
    over(SHAPES, (_, note) => run("note append", { note, text: "New words." }), {
      also: added("New words."),
    }));

  it("note append, of a line of dashes under a rule over words, is refused", async () => {
    put("Rule.md", "---\nWalk home\n");
    await expect(run("note append", { note: "Rule.md", text: "---" })).rejects.toThrow(
      "into its properties, so nothing was written",
    );
    expect(read("Rule.md")).toBe("---\nWalk home\n");
  });

  it("daily append", () =>
    over(SHAPES, (s) => run("daily append", { date: s.day, text: "New words." }), {
      ...daily,
      also: added("New words."),
    }));

  it("change undo, of a block moved out and one moved in: the note byte for byte as it was", async () => {
    const line = (s: Shape) => s.text.split(/\r\n|\n|\r/).indexOf("Alpha words.") + 1;
    put("Other.md", "Other words.\n");
    await over(
      WORDED,
      async (s, note) => {
        const r = await run("block move", { note, line: line(s), to: "Other.md" });
        await run("change undo", { id: r.change });
        expect(read(note), s.id).toBe(s.text);
      },
      { refused: UNKNOWN },
    );
    await over(
      SHAPES,
      async (s, note) => {
        put("Source.md", `Moved ${s.id}.\n\nStays.\n`);
        const r = await run("block move", { note: "Source.md", line: 1, to: note });
        await run("change undo", { id: r.change });
        expect(read(note), s.id).toBe(s.text);
      },
      { refused: UNKNOWN },
    );
  });

  it("note replace", () =>
    over(
      WORDED,
      async (_, note) => {
        const found = await run("note find", { note, find: "roses" });
        await run("note replace", {
          note,
          find: "roses",
          with: "tulips",
          nth: 1,
          hash: found.hash,
        });
      },
      { gone: ["Beta roses."], also: added("Beta tulips.") },
    ));

  it("note icon, set and cleared", () =>
    over(
      SHAPES,
      async (s, note) => {
        await run("note icon", { note, set: "🚀" });
        holds(`${s.id} set`, s.text, read(note), { properties: true });
        await run("note icon", { note, clear: true });
      },
      { properties: true, refused: ["dots", "map", "open", "rule"] },
    ));

  it("note alias, added and removed", () =>
    over(
      SHAPES,
      async (s, note) => {
        await run("note alias", { note, add: "Other name" });
        holds(`${s.id} added`, s.text, read(note), { properties: true });
        await run("note alias", { note, remove: "Other name" });
      },
      { properties: true, refused: ["dots", "open"] },
    ));

  it("task tick", () =>
    over(WORDED, (s, path) => run("task tick", task(s, path)), {
      gone: ["- [ ] Buy tea"],
      also: (s, after) => expect(after).toBe(s.text.replace("- [ ] Buy tea", "- [x] Buy tea")),
    }));

  it("task tick, of a checkbox inside the properties, is refused", async () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const text = ["---", "summary: |", "  - [ ] example", "---", "Words.", ""].join(eol);
      put("In.md", text);
      await expect(
        run("task tick", { path: "In.md", line: 3, hash: h(text) }),
      ).rejects.toBeInstanceOf(CommandError);
      expect(read("In.md")).toBe(text);
    }
  });

  it("task move, out of a day and into a day", async () => {
    await over(WORDED, (s, path) => run("task move", { ...task(s, path), to: "2026-11-20" }), {
      ...daily,
      gone: ["- [ ] Buy tea"],
      refused: UNKNOWN,
    });
  });

  it("task move, into a day of each shape", () =>
    over(
      SHAPES,
      async (s) => {
        put("Daily/2026-10-01.md", `- [ ] Call ${s.id}\n`);
        await run("task move", {
          path: "Daily/2026-10-01.md",
          line: 1,
          hash: h(`- [ ] Call ${s.id}\n`),
          to: s.day,
        });
      },
      {
        ...daily,
        refused: UNKNOWN,
        also: (s, after) => expect(after.slice(wordsFrom(after))).toContain(`Call ${s.id}`),
      },
    ));

  it("task add, into a day", () =>
    over(SHAPES, (s) => run("task add", { words: "Water the garden", on: s.day }), {
      ...daily,
      also: (_, after) => expect(after.slice(wordsFrom(after))).toContain("Water the garden"),
    }));

  it("block move, out of a note and into one", async () => {
    put("Other.md", "Other words.\n");
    const line = (s: Shape) => s.text.split(/\r\n|\n|\r/).indexOf("Alpha words.") + 1;
    await over(WORDED, (s, note) => run("block move", { note, line: line(s), to: "Other.md" }), {
      gone: ["Alpha words."],
      refused: UNKNOWN,
    });
    await over(
      SHAPES,
      async (s, note) => {
        put("Source.md", `Moved ${s.id}.\n\nStays.\n`);
        await run("block move", { note: "Source.md", line: 1, to: note });
      },
      { refused: UNKNOWN, also: (s, after) => added(`Moved ${s.id}.`)(s, after) },
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ["table column align", { column: 1, align: "right" }],
    ["table column delete", { column: 2 }],
    ["table column insert", { column: 1 }],
    ["table column move", { column: 1, where: "right" }],
    ["table remind", { column: 2, before: "1d" }],
    ["table row add", { cells: ["1=new"] }],
    ["table row delete", { row: 1 }],
    ["table row duplicate", { row: 1 }],
    ["table row insert", { row: 1 }],
    ["table row move", { row: 1, where: "down" }],
    ["table sort", { column: 1, direction: "desc" }],
    ["table tidy", {}],
    ["table make", {}],
    ["table convert", { lines: 2 }],
  ])("%s", async (name, input) => {
    const start =
      name === "table make"
        ? [""]
        : name === "table convert"
          ? ["a,when", "tea,2026-12-01"]
          : ["| a | when |", "|---|---|", "| tea | 2026-12-01 |", "| ale | 2026-12-02 |"];
    const shapes = WORDED.map((s) => ({
      ...s,
      text: s.top + ["Alpha words.", "", ...start, "", "Keep me last.", ""].join(s.eol),
    }));
    const lineOf = (s: Shape) => s.text.split(/\r\n|\n|\r/).indexOf("Alpha words.") + 3;
    await over(
      shapes,
      (s, note) => run(name, { note, line: lineOf(s), expected: h(s.text), ...input }),
      {
        gone: start.filter((l) => l !== ""),
        also: (_, after) => {
          expect(after).toContain("|");
          // One row gone, the other as it was: never a delete that did nothing.
          if (name === "table row delete") {
            expect(["tea", "ale"].filter((w) => after.includes(`| ${w} |`))).toHaveLength(1);
          }
        },
        // A table command finds its line by \n, so in a note of lone CRs it finds no table.
        refused: ["cr"],
      },
    );
  });

  // One test each: every part is a git checkpoint and a comparison, too slow for one together.
  it.each(["history restore", "margin put-back"])(
    "%s, of one paragraph added since a checkpoint",
    async (command) => {
      checkpoints = true;
      const no: string[] = [];
      for (const s of WORDED) put(`Shape ${s.id}.md`, s.text);
      const c = await run("history checkpoint", {});
      expect(c).toBeDefined();
      // One checkpoint is enough: git after every command took the test past its time on a busy Mac.
      checkpoints = false;
      for (const s of WORDED) {
        const note = `Shape ${s.id}.md`;
        const since = (await run("history list", { note })).checkpoints[0].commit as string;
        const now = s.text.replace("Beta roses.", `Added since.${s.eol}${s.eol}Beta roses.`);
        put(note, now);
        const d = await run("history diff", { note, from: since });
        const part = d.diff.blocks.findIndex(
          (b: Answer) => b.type === "added" && b.after.text.includes("Added since."),
        );
        expect(part, `${s.id}: the added paragraph is told`).toBeGreaterThanOrEqual(0);
        const { from, to } = d.diff.blocks[part].after.lines;
        const input =
          command === "history restore"
            ? { from: since, part: part + 1 }
            : { block: `${from}-${to}`, since };
        const refused = await run(command, { note, ...input, base: h(now) }).then(
          () => false,
          (e) => {
            if (!(e instanceof CommandError)) throw e;
            return true;
          },
        );
        if (refused) {
          no.push(`${command}, ${s.id}`);
          expect(read(note), `${s.id} refused, and left as it was`).toBe(now);
          continue;
        }
        expect(read(note), `${command}, ${s.id}: the note as it was`).toBe(s.text);
      }
      // The parser takes a rule at the top for properties never closed, so how private the words were is
      // not known, and they do not come back: the safe side.
      expect(no).toEqual([`${command}, rule`]);
    },
  );
});
