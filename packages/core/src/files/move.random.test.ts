// Random testing of moves and the links they update (recorded in a private test report):
// on a temporary vault copied from the sample vault, generated notes link to each other in every
// form; then generated sequences of renames and moves of notes and folders (Private included),
// block moves, and undo of any of them, run through the real command layer, each step checked
// against rules that must always hold (rules 5 and 6: no word lost, no link broken by a move; rule
// 8: nothing private leaks). The run in `pnpm test:unit` uses a fixed seed; `RANDOM_RUNS=<n>` runs
// longer with a new seed, printed, and `RANDOM_SEED=<seed> RANDOM_PATH=<path>` replays a failure as
// fast-check reported it.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { SAMPLE_VAULT } from "../../test/sample.ts";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { CommandError, PlainError } from "../commands/registry.ts";
import { LinkResolver } from "../links/resolve.ts";
import { type LinkRef, parseNote } from "../markdown/parse.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { Scope } from "../privacy/scope.ts";
import { Vault } from "../vault/vault.ts";
import { offsetMap, targetSpan } from "./move.ts";

const RUNS = Number(process.env.RANDOM_RUNS ?? 0);
if (process.env.RANDOM_SEED && !/^-?\d+$/.test(process.env.RANDOM_SEED))
  throw new Error("RANDOM_SEED must be a whole number");
const SEED = process.env.RANDOM_SEED
  ? Number(process.env.RANDOM_SEED)
  : RUNS
    ? (Date.now() ^ (Math.random() * 0x7fffffff)) | 0
    : 20261024;
if (RUNS) console.log(`move.random: seed ${SEED}, ${RUNS} runs`);

const NOW = Date.UTC(2026, 9, 24, 9, 0);
/** A private tag the settings name, so a note can be private wherever it is. */
const SECRET_TAG = "secret";

// ---- The notes ----

/** Names, some shared with the sample vault or with each other, Chinese, with spaces, `#` and `^`. */
const NAMES = [
  "Alpha",
  "Beta note",
  "茶话",
  "Ideas",
  "World models",
  "C# notes",
  "Up^down",
  "Gamma",
];
/** Folders the generated notes live in and move between. */
const FOLDERS = ["Web", "Web/Deep", "Other", "新文件夹", "Private", "Private/Inner", ""];
/** Folders that may be renamed or moved, and where to. */
const MOVABLE = ["Web", "Web/Deep", "Other", "新文件夹", "Private/Inner"];

const LINK_FORMS = [
  "name",
  "path",
  "label",
  "heading",
  "block",
  "embed",
  "relative",
  "rooted",
  "alias",
  "property",
  "md-heading",
  "spaced",
  "with-md",
  "lower-case",
  "heading-label",
  "angle",
  "titled",
  "picture",
  "wiki-picture",
  "in-table",
  "in-callout",
  "in-item",
  "property-single",
  "property-plain",
] as const;
type Form = (typeof LINK_FORMS)[number];

const noteSpec = fc.record({
  name: fc.constantFrom(...NAMES),
  folder: fc.constantFrom(...FOLDERS),
  alias: fc.boolean(),
  secret: fc.boolean(),
  crlf: fc.boolean(),
  links: fc.array(fc.record({ to: fc.nat({ max: 20 }), form: fc.constantFrom(...LINK_FORMS) }), {
    maxLength: 6,
  }),
});
type NoteSpec = typeof noteSpec extends fc.Arbitrary<infer A> ? A : never;

/** Characters a Markdown link's address cannot carry as they are. */
const encode = (p: string) =>
  p.replace(/[ %()<>#?&[\]\\^]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The relative path from one note's folder to another file, as a Markdown link writes it. */
function relativePath(from: string, to: string): string {
  const a = from.split("/").slice(0, -1);
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => "..");
  const rest = b.slice(i);
  const rel = [...up, ...rest].join("/");
  return up.length ? rel : `./${rel}`;
}

interface Made {
  path: string;
  n: number;
}

/** The notes' texts, by path: each with its own word first, unique headings and blocks, and links. */
function writeNotes(root: string, specs: NoteSpec[]): Made[] {
  const made: Made[] = [];
  const taken = new Set<string>();
  specs.forEach((s, n) => {
    const path = `${s.folder ? `${s.folder}/` : ""}${s.name}.md`;
    if (taken.has(path.toLowerCase())) return;
    taken.add(path.toLowerCase());
    made.push({ path, n });
  });
  let k = 0;
  for (const { path, n } of made) {
    const s = specs[n] as NoteSpec;
    const props: string[] = [];
    const lines: string[] = [];
    for (const l of s.links) {
      const to = made[l.to % made.length] as Made;
      const name = to.path.slice(to.path.lastIndexOf("/") + 1).replace(/\.md$/, "");
      const stem = to.path.replace(/\.md$/, "");
      const key = `lk${k++}x`;
      const link = linkText(l.form, { path, to, name, stem, key });
      if (l.form === "property") props.push(`"${link}"`);
      else if (l.form === "property-single") props.push(`'${link}'`);
      else if (l.form === "property-plain") props.push(link);
      else if (l.form === "in-table") lines.push(`| ${key} ${link} | x |\n| --- | --- |`);
      else if (l.form === "in-callout") lines.push(`> [!note] ${key}\n> ${key} ${link} end.`);
      else if (l.form === "in-item") lines.push(`- ${key} ${link} end.`);
      else lines.push(`${key} ${link} end.`);
    }
    const front = [
      ...(s.alias ? [`aliases: [alias${n}]`] : []),
      ...(s.secret ? [`tags: [${SECRET_TAG}]`] : []),
      ...(props.length ? ["related:", ...props.map((p) => `  - ${p}`)] : []),
    ];
    const text = [
      ...(front.length ? ["---", ...front, "---", ""] : []),
      `${markerOf(n)} is this note's own word.`,
      "",
      `## Part ${n}a`,
      "",
      `A paragraph of part ${n}a. ^b${n}x`,
      "",
      ...lines.flatMap((l) => [l, ""]),
      `## Part ${n}b`,
      "",
      `- an item ^b${n}y`,
      "- another item",
      "",
      `Last words of ${n}.`,
      "",
    ].join(s.crlf ? "\r\n" : "\n");
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return made;
}

function linkText(
  form: Form,
  o: { path: string; to: Made; name: string; stem: string; key: string },
): string {
  const { to, name, stem, key, path } = o;
  switch (form) {
    case "name":
      return `[[${name}]]`;
    case "path":
      return `[[${stem}]]`;
    case "label":
      return `[[${name}|label ${key}]]`;
    case "heading":
      return `[[${name}#Part ${to.n}a]]`;
    case "block":
      return `[[${name}#^b${to.n}x]]`;
    case "embed":
      return `![[${name}#^b${to.n}y]]`;
    case "relative":
      return `[label ${key}](${encode(relativePath(path, to.path))})`;
    case "rooted":
      return `[label ${key}](${encode(to.path)})`;
    case "alias":
      return `[[alias${to.n}]]`;
    case "property":
      return `[[${name}]]`;
    case "md-heading":
      return `[label ${key}](${encode(to.path)}#Part%20${to.n}b)`;
    case "spaced":
      return `[[ ${name} ]]`;
    case "with-md":
      return `[[${stem}.md]]`;
    case "lower-case":
      return `[[${name.toLowerCase()}]]`;
    case "heading-label":
      return `[[${name}#Part ${to.n}b|label ${key}]]`;
    case "angle":
      return `[label ${key}](<${to.path}>)`;
    case "titled":
      return `[label ${key}](${encode(relativePath(path, to.path))} "a title")`;
    case "picture":
      return `![a picture ${key}](${encode(relativePath(path, "Attachments/diagram.png"))})`;
    case "wiki-picture":
      return `![[diagram.png|120]]`;
    case "in-table":
    case "in-callout":
    case "in-item":
    case "property-single":
    case "property-plain":
      return `[[${name}]]`;
  }
}

const LETTERS = "bcdfghjklmnpqrstvwxz";
/** A word no generated text can make. */
function markerOf(n: number): string {
  let s = "";
  let k = n;
  do {
    s += LETTERS[k % LETTERS.length];
    k = Math.floor(k / LETTERS.length);
  } while (k > 0);
  return `qzxmark${s}q`;
}

// ---- The vault ----

class MoveVault {
  readonly dir = mkdtempSync(join(tmpdir(), "pompom-move-random-"));
  readonly root = join(this.dir, "vault");
  readonly cache = join(this.dir, "cache");
  made: Made[] = [];

  constructor(specs: NoteSpec[]) {
    cpSync(SAMPLE_VAULT, this.root, { recursive: true, verbatimSymlinks: true });
    const yaml = readFileSync(join(this.root, "pompom.yaml"), "utf8");
    writeFileSync(
      join(this.root, "pompom.yaml"),
      yaml.replace(/^private_tags:.*$/m, `private_tags: [${SECRET_TAG}]`),
    );
    // Each sample note carries a word of its own too, at its end.
    for (const [i, path] of this.files().entries()) {
      if (!/\.md$/i.test(path)) continue;
      const file = join(this.root, path);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, `${text}${text.endsWith("\n") ? "" : "\n"}\n${markerOf(500 + i)}\n`);
    }
    this.made = writeNotes(this.root, specs);
  }

  /** Every file outside hidden folders, sorted. */
  files(): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) out.push(relative(this.root, p).split("\\").join("/"));
      }
    };
    walk(this.root);
    return out.sort();
  }

  /** Every file's bytes, as text, by path. */
  snapshot(): Map<string, string> {
    return new Map(this.files().map((p) => [p, readFileSync(join(this.root, p), "utf8")]));
  }

  folders(): string[] {
    const out = new Set<string>();
    for (const f of this.files()) {
      const parts = f.split("/").slice(0, -1);
      for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join("/"));
    }
    return [...out].sort();
  }

  /** Run a command as the CLI runs it without a server: a fresh context, so the index catches up. */
  async run(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    const ctx = new Context({ vault: this.root, cacheDir: this.cache, now: NOW });
    try {
      return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
    } finally {
      ctx.close();
    }
  }

  /** Run commands' scoped versions, as an outside client without the Private grant would. */
  async scoped(calls: [string, Record<string, unknown>][]): Promise<[string, unknown][]> {
    const ctx = new Context({ vault: this.root, cacheDir: this.cache, now: NOW });
    try {
      const index = ctx.index();
      const out: [string, unknown][] = [];
      for (const [name, input] of calls) {
        const command = COMMANDS.find((c) => c.name === name);
        if (!command?.scoped) throw new Error(`${name} has no scoped version`);
        const scope = new Scope(index, new Vault(this.root));
        try {
          out.push([
            `${name} ${JSON.stringify(input)}`,
            await command.scoped({ scope, now: NOW }, command.input.parse(input)),
          ]);
        } catch (error) {
          out.push([`${name} ${JSON.stringify(input)}`, { error: (error as Error).message }]);
        }
      }
      return out;
    } finally {
      ctx.close();
    }
  }

  close() {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

// ---- What the vault's links say ----

interface LinkState {
  /** Where the link is: a keyed link by its key, any other by its note's word and its place. */
  id: string;
  /** The note's word it is in. */
  note: string;
  raw: string;
  anchor: string | undefined;
  display: string | undefined;
  embed: boolean;
  /** What it reaches, by identity: a note's word, a block, a heading of a note, a file; or null. */
  dest: string | null;
}

/** Each note's own word, and the identity of every other file, by path. */
function identities(snap: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, text] of snap)
    out.set(
      path,
      /\.md$/i.test(path) ? (/qzxmark[a-z]+q/.exec(text)?.[0] ?? path) : `file:${path}`,
    );
  return out;
}

function linksOf(snap: Map<string, string>): Map<string, LinkState> {
  const files = [...snap.keys()];
  const notes = files
    .filter((p) => /\.md$/i.test(p))
    .map((path) => {
      const p = parseNote(path, snap.get(path) as string);
      return {
        path,
        aliases: p.aliases,
        headings: p.headings,
        blockIds: p.blockIds,
        links: p.links,
      };
    });
  const resolver = new LinkResolver(files, notes);
  const ids = identities(snap);
  const out = new Map<string, LinkState>();
  for (const n of notes) {
    // Links' places are in the parsed text: Windows line endings made `\n`.
    const text = (snap.get(n.path) as string).replace(/\r\n?/g, "\n");
    const word = ids.get(n.path) as string;
    let unkeyed = 0;
    let leftCount = 0;
    for (const l of n.links) {
      const key =
        l.source === "property"
          ? undefined
          : l.start === undefined
            ? undefined
            : /lk\d+x/.exec(text.slice(text.lastIndexOf("\n", l.start) + 1, l.start))?.[0];
      // A link a block move left where its block was: a wikilink alone on its line (or its item).
      // Its undo takes it away, and it may travel with a later block into any note, so it is counted
      // apart from the note's own links (a sample note's lone links are counted so too).
      const line =
        l.start === undefined
          ? ""
          : (text.slice(text.lastIndexOf("\n", l.start) + 1).split("\n")[0] ?? "");
      const left =
        !key &&
        l.source === "body" &&
        line.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/, "").trim() === `[[${l.raw}]]`;
      const id =
        key ??
        (left ? `left ${l.raw} in ${word} ${leftCount++}` : `${word} ${l.source} ${unkeyed++}`);
      const r = resolver.resolve(l, n.path);
      let dest: string | null = null;
      if (r.status === "ok" && r.to) {
        if (l.anchor?.startsWith("^")) dest = `block ${l.anchor}`;
        else if (l.anchor) {
          // A generated note's headings are the vault's only ones of their words, and follow their
          // section when a block move takes it to another note.
          const heading = l.anchor.split("#").pop() as string;
          dest = /^Part \d+[ab]$/.test(heading)
            ? `heading ${heading}`
            : `${ids.get(r.to)} # ${heading}`;
        } else dest = ids.get(r.to) ?? r.to;
      }
      out.set(id, {
        id,
        note: word,
        raw: l.raw,
        anchor: l.anchor,
        display: l.display,
        embed: l.embed,
        dest,
      });
    }
  }
  return out;
}

/** A note's text with the target of every link blanked: what must not change but for links. */
function skeleton(path: string, text: string): string {
  const map = offsetMap(text);
  if (!map) return text;
  const links: LinkRef[] = parseNote(path, text).links;
  const spans = links
    .filter((l) => l.source !== "property")
    .map((l) => targetSpan(map.parsed, l))
    .filter((s): s is { start: number; end: number } => !!s)
    .map((s) => ({ start: map.original(s.start), end: map.original(s.end) }))
    .sort((a, b) => b.start - a.start);
  let out = text;
  for (const s of spans) out = `${out.slice(0, s.start)}\u0000${out.slice(s.end)}`;
  // A property's link is written again in its own quoting: its target, and any quotes, blanked.
  const fm = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(out)?.[0];
  if (fm) {
    const blanked = fm.replace(/^.*\[\[.*$/gm, (line) =>
      line.replace(/\[\[([^\]|#]*)/g, "[[\u0000").replace(/["']/g, ""),
    );
    out = blanked + out.slice(fm.length);
  }
  return out;
}

// ---- What a step can be ----

const pick = fc.nat({ max: 1000 });
const RENAMES = [...NAMES, "Delta", "新名字", "With space", "alpha", "GAMMA"];
const action = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("rename" as const),
      note: pick,
      name: fc.constantFrom(...RENAMES),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("move" as const),
      note: pick,
      folder: fc.constantFrom(...FOLDERS, "Fresh"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("folder rename" as const),
      folder: fc.constantFrom(...MOVABLE),
      name: fc.constantFrom("Renamed", "改名", "Web 2"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("folder move" as const),
      folder: fc.constantFrom(...MOVABLE),
      to: fc.constantFrom("", "Other", "Private", "Web", "新文件夹"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("block move" as const),
      note: pick,
      which: pick,
      to: pick,
      leave: fc.constantFrom("nothing" as const, "nothing" as const, "link" as const),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant("undo" as const), last: fc.boolean(), which: pick }),
  },
);
type Action = typeof action extends fc.Arbitrary<infer A> ? A : never;

// ---- The rules ----

class Broken extends Error {
  override name = "Broken";
}
const rule = (ok: boolean, message: string) => {
  if (!ok) throw new Broken(message);
};

/** Tally of what each command did, so a run where every move refused cannot pass unnoticed. */
const tally = new Map<string, number>();
const count = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);

/** A refusal the command is allowed to give: a name taken, a privacy question, a block it cannot move. */
async function attempt(
  v: MoveVault,
  name: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  try {
    const out = await v.run(name, input);
    count(`${name}: done`);
    return out;
  } catch (error) {
    if (error instanceof CommandError || error instanceof PlainError) {
      count(`${name}: refused`);
      return null;
    }
    throw error;
  }
}

interface Done {
  change: number;
  /** For a block move, the words of the two notes it changed, and whether it left a link. */
  pair?: string[];
  left?: boolean;
  /** The vault as it was just before, while nothing after it has been undone out of order. */
  before: Map<string, string> | null;
}

async function runSequence(specs: NoteSpec[], actions: Action[]) {
  const v = new MoveVault(specs);
  /**
   * Links that led nowhere and came to reach a note: a link broken before is left as written, so it
   * may (see the report, "Needs a decision"). Such a link is not followed after that.
   */
  const captured = new Set<string>();
  const done: Done[] = [];
  try {
    let snap = v.snapshot();
    let links = linksOf(snap);
    for (const [step, a] of actions.entries()) {
      const at = `step ${step + 1} (${JSON.stringify(a)})`;
      const notes = [...snap.keys()].filter((p) => /\.md$/i.test(p));
      const mine = notes.filter((p) =>
        /qzxmark[a-z]+q is this note's own word/.test(snap.get(p) ?? ""),
      );
      const before = snap;
      /** The words of the notes a block move, or its undo, changes. */
      let pair: string[] | undefined;
      let left = false;
      let undid: Done | undefined;
      let out: Record<string, unknown> | null = null;
      switch (a.kind) {
        case "rename": {
          const note = (mine.length && a.note % 3 ? mine : notes)[
            a.note % (mine.length && a.note % 3 ? mine.length : notes.length)
          ] as string;
          out = await attempt(v, "note rename", { note, name: a.name });
          break;
        }
        case "move": {
          const note = (mine.length && a.note % 3 ? mine : notes)[
            a.note % (mine.length && a.note % 3 ? mine.length : notes.length)
          ] as string;
          out = await attempt(v, "note move", {
            note,
            folder: a.folder,
            privacy: "accept",
            daily: "accept",
          });
          break;
        }
        case "folder rename": {
          if (!v.folders().includes(a.folder)) continue;
          out = await attempt(v, "folder rename", {
            folder: a.folder,
            name: a.name,
            privacy: "accept",
          });
          break;
        }
        case "folder move": {
          if (!v.folders().includes(a.folder)) continue;
          out = await attempt(v, "folder move", { folder: a.folder, to: a.to, privacy: "accept" });
          break;
        }
        case "block move": {
          if (!mine.length) continue;
          const from = mine[a.note % mine.length] as string;
          const to = notes[a.to % notes.length] as string;
          if (from === to) continue;
          // A line that holds a block: a heading, a paragraph with an id, a list item.
          const lines = (snap.get(from) as string).split("\n");
          const candidates = lines
            .map((l, i) => ({ l, i: i + 1 }))
            .filter((x) => /^## |\^b\d+x$|^- /.test(x.l));
          if (!candidates.length) continue;
          const line = (candidates[a.which % candidates.length] as { i: number }).i;
          out = await attempt(v, "block move", {
            note: from,
            line,
            to,
            leave: a.leave,
            privacy: "accept",
          });
          if (out) {
            const ids = identities(snap);
            pair = [ids.get(from) as string, ids.get(to) as string];
            left = a.leave === "link";
          }
          break;
        }
        case "undo": {
          if (!done.length) continue;
          const i = a.last ? done.length - 1 : a.which % done.length;
          const target = done[i] as Done;
          out = await attempt(v, "change undo", { id: target.change, privacy: "accept" });
          if (out) {
            // Byte for byte only when it was the last change kept.
            undid = i === done.length - 1 ? target : { ...target, before: null };
            pair = target.pair;
            left = !!target.left;
            done.splice(i, 1);
            // Undone out of order: the later changes' snapshots no longer describe the vault.
            for (const d of done.slice(i)) d.before = null;
          }
          break;
        }
      }
      if (process.env.MOVE_DEBUG) console.log(at, JSON.stringify(out));
      if (!out) continue;
      if (a.kind !== "undo" && typeof out.change === "number")
        done.push({ change: out.change, before, ...(pair ? { pair, left } : {}) });
      snap = v.snapshot();
      const now = linksOf(snap);

      // 3. Undo puts everything back, byte for byte, when nothing after the change was kept.
      if (undid?.before) {
        const was = undid.before;
        const changed = [...new Set([...was.keys(), ...snap.keys()])].filter(
          (p) => was.get(p) !== snap.get(p),
        );
        const first = changed[0] as string;
        rule(
          changed.length === 0,
          `${at}: the undo left ${changed.slice(0, 5).join(", ")} different\n--- ${first} was ---\n${was.get(first)}\n--- is ---\n${snap.get(first)}`,
        );
      }

      // 1. Every link follows its note, its label, heading or block kept.
      const beforeIds = identities(before);
      const nowIds = identities(snap);
      for (const [id, l] of links) {
        const n = now.get(id);
        if (l.dest === null) {
          if (n?.dest) captured.add(id);
          continue;
        }
        if (captured.has(id)) continue;
        if (id.startsWith("left ")) continue;
        rule(!!n, `${at}: the link ${id} (${l.raw}) in ${l.note} is gone`);
        if (!n) continue;
        rule(
          n.dest === l.dest,
          `${at}: the link ${id} (${l.raw} → ${n.raw}) reached ${l.dest} and now reaches ${n.dest}`,
        );
        rule(
          n.anchor === l.anchor && n.display === l.display && n.embed === l.embed,
          `${at}: the link ${id} (${l.raw} → ${n.raw}) lost its label, heading or block`,
        );
      }

      // 2. No other byte changes: every note, by its word, is as before but for its links' targets.
      const wordsBefore = new Map(
        [...before].map(([p, t]) => [beforeIds.get(p) as string, { p, t }]),
      );
      const wordsNow = new Map([...snap].map(([p, t]) => [nowIds.get(p) as string, { p, t }]));
      rule(
        JSON.stringify([...wordsBefore.keys()].sort()) ===
          JSON.stringify([...wordsNow.keys()].sort()),
        `${at}: the vault's notes changed: ${[...wordsBefore.keys()].filter((w) => !wordsNow.has(w)).join(", ")} gone, ${[...wordsNow.keys()].filter((w) => !wordsBefore.has(w)).join(", ")} new`,
      );
      const moved = new Set<string | undefined>(pair ?? []);
      for (const [w, b] of wordsBefore) {
        const n = wordsNow.get(w);
        if (!n || moved.has(w)) continue;
        if (!/\.md$/i.test(b.p)) {
          rule(b.t === n.t, `${at}: the file ${b.p} changed`);
          continue;
        }
        rule(
          skeleton(b.p, b.t) === skeleton(n.p, n.t),
          `${at}: ${b.p} (now ${n.p}) changed beyond its links:\n--- before ---\n${b.t}\n--- after ---\n${n.t}`,
        );
      }
      // A block move: the lines of the two notes, together, are the same lines but for links, and
      // a link left where the block was.
      if (pair) {
        const lines = (m: Map<string, { p: string; t: string }>) =>
          [...moved]
            .flatMap((w) => {
              const x = m.get(w as string);
              return x ? skeleton(x.p, x.t).split(/\r?\n/) : [];
            })
            .filter((l) => l.trim() !== "")
            .sort();
        const was = lines(wordsBefore);
        const after = lines(wordsNow);
        const gone = [...was];
        const added: string[] = [];
        for (const l of after) {
          const i = gone.indexOf(l);
          if (i >= 0) gone.splice(i, 1);
          else added.push(l);
        }
        rule(
          (a.kind === "undo" ? added : gone).length === 0 &&
            (a.kind === "undo" ? gone : added).length <= (left ? 1 : 0) &&
            [...gone, ...added].every((l) => /\[\[/.test(l)),
          `${at}: the block move changed lines: ${JSON.stringify(gone)} became ${JSON.stringify(added)}`,
        );
      }

      // 4. Nothing private reaches an outside client without the Private grant.
      await checkScope(v, snap, at);

      links = now;
    }
  } finally {
    v.close();
  }
}

async function checkScope(v: MoveVault, snap: Map<string, string>, at: string) {
  const policy = readPolicy(new Vault(v.root));
  const notes = [...snap].filter(([p]) => /\.md$/i.test(p));
  const hidden = new Set(
    notes.filter(([p, t]) => classifyNote(p, t, policy) !== "public").map(([p]) => p),
  );
  const shown = notes.filter(([p]) => !hidden.has(p)).map(([, t]) => t);
  const words = [...hidden]
    .map((p) => /qzxmark[a-z]+q/.exec(snap.get(p) ?? "")?.[0])
    .filter((w): w is string => !!w && !shown.some((t) => t.includes(w)));
  const out = await v.scoped([
    ["notes", { limit: 1000 }],
    ["graph", {}],
    ...words.slice(0, 4).map((w): [string, Record<string, unknown>] => ["search", { query: w }]),
    ...[...snap.keys()]
      .filter(
        (p) =>
          /\.md$/i.test(p) && !hidden.has(p) && /qzxmark[a-z]+q is this/.test(snap.get(p) ?? ""),
      )
      .slice(0, 4)
      .map((p): [string, Record<string, unknown>] => ["links", { note: p }]),
  ]);
  for (const [call, result] of out) {
    const leak = findLeak(result, hidden, words, shown);
    rule(leak === null, `${at}: ${call} shows ${leak} to an outside client`);
  }
}

/** Fields that carry a shown note's own words, where a private note's path may be written. */
const WORDS = new Set(["raw", "text", "snippet", "display"]);

function findLeak(
  value: unknown,
  paths: Set<string>,
  words: string[],
  shown: string[],
  key = "",
): string | null {
  if (typeof value === "string") {
    if (paths.has(value) && (!WORDS.has(key) || !shown.some((t) => t.includes(value))))
      return `the private path ${value} (as ${key || "a value"})`;
    const w = words.find((w) => value.includes(w));
    return w ? `the private word ${w} (in ${key || "a value"})` : null;
  }
  if (Array.isArray(value)) {
    for (const x of value) {
      const l = findLeak(x, paths, words, shown, key);
      if (l) return l;
    }
    return null;
  }
  if (value && typeof value === "object")
    for (const [k, x] of Object.entries(value)) {
      const l = findLeak(x, paths, words, shown, k);
      if (l) return l;
    }
  return null;
}

describe("random moves and the links they update", () => {
  test("every link follows its note, nothing else changes, undo puts it back, nothing private leaks", {
    // Each run builds a vault through the real commands: about 3 s a run on the Mac, 1.3 s in the
    // cloud; the limit leaves room for a busy Mac. RANDOM_RUNS runs as many as asked.
    timeout: RUNS ? 0 : 180_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(noteSpec, { minLength: 3, maxLength: 8 }),
        fc.array(action, { minLength: 1, maxLength: 20 }),
        runSequence,
      ),
      {
        seed: SEED,
        numRuns: RUNS || 18,
        ...(process.env.RANDOM_PATH ? { path: process.env.RANDOM_PATH } : {}),
        ...(RUNS ? {} : { endOnFailure: true }),
      },
    );
    if (!process.env.RANDOM_PATH)
      for (const name of [
        "note rename",
        "note move",
        "folder rename",
        "folder move",
        "block move",
        "change undo",
      ])
        expect(tally.get(`${name}: done`) ?? 0, `${name} never succeeded`).toBeGreaterThan(0);
    if (process.env.RANDOM_TALLY)
      console.log(
        [...tally]
          .sort()
          .map(([k, n]) => `${k}  ${n}`)
          .join("\n"),
      );
  });
});
