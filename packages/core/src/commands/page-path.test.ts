// A page acts on the note it shows, by that note's path, and on no other (Desk, 13 December 2026):
// when the index is behind (the note made this moment, or gone from under its page) a private note
// of the same name is never read, copied or changed in its place. Every command a page sends with a
// note's path is asked in both moments, while the index is held as the server holds it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILD, type Piece } from "../features.ts";
import { runForClient } from "../privacy/egress.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

const ON = Object.fromEntries(Object.keys(BUILD).map((p) => [p, true])) as Record<Piece, boolean>;
const NOW = Date.UTC(2026, 11, 13, 9);
const OPEN = "Meeting.md";
const HIDDEN = "Private/Meeting.md";
// The same shape line for line, so a command led to the wrong note would find what it asks for.
const body = (w: string) =>
  `---\naliases: [${w}standup]\nkeeper: ${w}\n---\n# Meeting\n\n${w} words see [[Other]].\n\n| a | b |\n| - | - |\n| ${w} | 2 |\n| ${w} | 1 |\n\n- [ ] ${w} call 📅 2026-12-20\n\n## Part\n\n${w} end.\n`;
const MINE = body("Mine");
const SECRET = body("SECRET");
const h = (t: string) => sha256(Buffer.from(t));
const row = (t: string) => t.split("\n").findIndex((l) => l.startsWith("- [ ]")) + 1;
const TABLE = MINE.split("\n").indexOf("| a | b |") + 1;

let dir: string;
let root: string;
let index: SearchIndex;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-page-path-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nid: p5kv4c1t0k2zzzzz\nprivate_tags: [health]\n");
  put("Other.md", "# Other\n\nOther words.\n");
  put(HIDDEN, SECRET);
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
});
afterEach(() => {
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

async function fromPage(name: string, input: Record<string, unknown>) {
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "browser",
    index,
    features: ON,
    now: NOW,
  });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    const given = command.input.parse(input);
    try {
      return { out: JSON.stringify((await runForClient(command, ctx, given)).output) };
    } catch (error) {
      return { error: `${(error as { code?: string }).code}: ${(error as Error).message}` };
    }
  } finally {
    ctx.close();
  }
}

/** What each asks, given the hash of the text the page shows. */
type Ask = (hash: string) => Record<string, unknown>;
const table = { note: OPEN, line: TABLE };
const ASKS: [string, Ask][] = [
  ["render", () => ({ note: OPEN, target: "app" })],
  ["render", () => ({ note: OPEN, target: "export" })],
  ["render", () => ({ note: OPEN, target: "print", text: "My words.\n" })],
  ["handover", () => ({ note: OPEN })],
  ["handover", () => ({ selection: `${OPEN}#0-20` })],
  ["links", () => ({ note: OPEN })],
  ["margin", () => ({ note: OPEN })],
  ["related", () => ({ note: OPEN })],
  ["graph around", () => ({ note: OPEN })],
  ["graph summary", () => ({ note: OPEN })],
  ["graph why", () => ({ a: OPEN, b: "Other.md" })],
  ["note headings", () => ({ note: OPEN })],
  ["note made-by", () => ({ path: OPEN })],
  ["note find", () => ({ note: OPEN, find: "words" })],
  ["note write", (hash) => ({ note: OPEN, text: "My words.\n", expected: hash })],
  ["note keep", () => ({ note: OPEN, text: "My words.\n" })],
  ["note append", () => ({ note: OPEN, text: "My words." })],
  ["note replace", () => ({ note: OPEN, find: "words", with: "lines", all: true })],
  ["note rename", () => ({ note: OPEN, name: "Monday" })],
  ["note move", () => ({ note: OPEN, folder: "Work" })],
  ["note trash", () => ({ note: OPEN })],
  ["note alias", () => ({ note: OPEN, add: "Weekly" })],
  ["note icon", () => ({ note: OPEN, set: "🐹" })],
  ["block move", (hash) => ({ note: OPEN, line: 7, to: "Other.md", expected: hash })],
  ["block move", () => ({ note: "Other.md", line: 3, to: OPEN })],
  ["history list", () => ({ note: OPEN })],
  ["history bursts", () => ({ note: OPEN })],
  ["history diff", () => ({ note: OPEN })],
  ["history restore", () => ({ note: OPEN, from: "now", part: 1 })],
  ["history revert", () => ({ note: OPEN, id: 1 })],
  ["history reverse", () => ({ note: OPEN, entry: "now", parts: "all" })],
  ["history checkpoint", () => ({ note: OPEN })],
  ["margin put-back", () => ({ note: OPEN, block: "1-1", base: h("x"), since: "a".repeat(40) })],
  [
    "margin put-back-properties",
    () => ({ note: OPEN, fields: ["keeper"], base: h("x"), since: "a".repeat(40) }),
  ],
  ["spell check", () => ({ note: OPEN })],
  ["tags list", () => ({ note: OPEN })],
  ["properties keys", () => ({ note: OPEN })],
  ["table show", () => table],
  ["table values", () => ({ ...table, column: "a" })],
  ["table private-hint", () => ({ note: OPEN })],
  ["table not-private", () => ({ note: OPEN })],
  ["table sort", (hash) => ({ ...table, column: 1, expected: hash })],
  ["table tidy", (hash) => ({ ...table, expected: hash })],
  ["table row add", (hash) => ({ ...table, cells: ["a=x", "b=y"], expected: hash })],
  ["table row delete", (hash) => ({ ...table, row: 1, expected: hash })],
  ["table remind", (hash) => ({ ...table, column: 1, expected: hash })],
  ["task add", () => ({ words: "buy pears", from: OPEN })],
  ["task tick", () => ({ path: OPEN, line: row(MINE), hash: h(MINE) })],
  ["task tick", () => ({ path: OPEN, line: row(MINE), hash: h(SECRET) })],
  ["task move", () => ({ path: OPEN, line: row(MINE), hash: h(SECRET), to: "2026-12-21" })],
  ["recent record", () => ({ kind: "note", path: OPEN, tab: "tab-00000001" })],
  ["recent check", () => ({ path: OPEN })],
  ["file reveal", () => ({ path: OPEN, preview: true })],
  ["pin add", () => ({ path: OPEN })],
  ["forget", () => ({ path: OPEN, preview: true })],
];

/** Those that answer with an error for a note just made: the index first, or nothing yet to act on. */
const REFUSES = new Set([
  ...["related", "graph around", "graph summary", "graph why"],
  // No checkpoint, no second version, a margin that looked at other text, no date column, a list
  // made of another text, a note not yet in the trash.
  ...["history diff", "history reverse", "margin put-back", "margin put-back-properties"],
  ...["table remind", "task tick", "task move", "forget"],
]);

const unharmed = (r: { out?: string; error?: string }) => {
  const said = r.out ?? r.error ?? "";
  // A folder's name is no note; the hidden note's path, words or property are.
  expect.soft(said).not.toContain("SECRET");
  expect.soft(said).not.toContain(HIDDEN);
  expect(existsSync(join(root, HIDDEN)) && readFileSync(join(root, HIDDEN), "utf8")).toBe(SECRET);
};

describe("a page's own path, with a private note of the same name", () => {
  describe.each([
    ["made this moment", true],
    ["gone from under its page", false],
  ] as const)("its note %s", (_when, made) => {
    it.each(ASKS.map(([name, ask], i) => [name, i, ask] as const))(
      "%s (%i)",
      async (name, _i, ask) => {
        if (made) put(OPEN, MINE);
        // The worst case: the page's note held the very text the other holds.
        const r = await fromPage(name, ask(h(made ? MINE : SECRET)));
        unharmed(r);
        // Each reaches the note itself, so the table asks what it means to: only what is drawn from
        // the index (the Graph, Related) waits for it, and the rest name a fault of their own.
        if (made)
          expect(r.error === undefined || REFUSES.has(name), `${name}: ${r.error}`).toBe(true);
        if (!made) expect(existsSync(join(root, OPEN))).toBe(false);
      },
    );
  });
});
