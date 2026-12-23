// Random testing of the command layer (test coverage, step 4): generated sequences of commands on a
// temporary copy of the sample vault, each step checked against rules that must always hold. The
// run in `pnpm test` uses a fixed seed; `RANDOM_RUNS=<n>` runs longer with a new seed, printed, and
// `RANDOM_SEED=<seed> RANDOM_PATH=<path>` replays a failure as fast-check reported it.

import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { SAMPLE_VAULT } from "../../test/sample.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { Scope } from "../privacy/scope.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { CommandError } from "./registry.ts";

const RUNS = Number(process.env.RANDOM_RUNS ?? 0);
if (process.env.RANDOM_SEED && !/^-?\d+$/.test(process.env.RANDOM_SEED))
  throw new Error("RANDOM_SEED must be a whole number");
const SEED = process.env.RANDOM_SEED
  ? Number(process.env.RANDOM_SEED)
  : RUNS
    ? (Date.now() ^ (Math.random() * 0x7fffffff)) | 0
    : 20261019;
if (RUNS) console.log(`commands.random: seed ${SEED}, ${RUNS} runs`);

const h = (s: string) => sha256(Buffer.from(s, "utf8"));

// ---- The vault ----
const NOW = Date.UTC(2026, 9, 6, 9, 0);

/** A private tag the settings name, so a tag typed into a note can make it private. */
const SECRET_TAG = "secret";

/** A temporary vault copied from the sample vault, each note carrying a word of its own. */
class RandomVault {
  readonly dir = mkdtempSync(join(tmpdir(), "pompom-random-"));
  readonly root = join(this.dir, "vault");
  readonly cache = join(this.dir, "cache");
  /** Each note's own word, followed through renames and moves: what a private note must never show. */
  readonly markers = new Map<string, string>();
  #fresh = 0;

  constructor() {
    cpSync(SAMPLE_VAULT, this.root, { recursive: true, verbatimSymlinks: true });
    const yaml = readFileSync(join(this.root, "pompom.yaml"), "utf8");
    writeFileSync(
      join(this.root, "pompom.yaml"),
      yaml.replace(/^private_tags:.*$/m, `private_tags: [${SECRET_TAG}]`),
    );
    for (const [i, path] of this.notes().entries()) {
      const marker = markerOf(i);
      this.markers.set(path, marker);
      const file = join(this.root, path);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, `${text}${text.endsWith("\n") ? "" : "\n"}\n${marker}\n`);
    }
  }

  /** A marker for a note made during the run. */
  nextMarker(): string {
    return markerOf(1000 + this.#fresh++);
  }

  /** Every note on disk, outside hidden folders, sorted. */
  notes(): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && /\.md$/i.test(e.name))
          out.push(relative(this.root, p).split("\\").join("/"));
      }
    };
    walk(this.root);
    return out.sort();
  }

  /** Every note's text as it is on disk now. */
  texts(): Map<string, string> {
    return new Map(this.notes().map((p) => [p, this.read(p)]));
  }

  read(path: string): string {
    return readFileSync(join(this.root, path), "utf8");
  }

  bytes(path: string): Buffer {
    return readFileSync(join(this.root, path));
  }

  /** Whether a note is private (or unknown, which counts as private), judged from its bytes now. */
  isPrivate(path: string): boolean {
    const policy = readPolicy(new Vault(this.root));
    return classifyNote(path, this.read(path), policy) !== "public";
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

  /** What the index this vault keeps says, after catching up with the disk as the CLI does. */
  live(): IndexView {
    const ctx = new Context({ vault: this.root, cacheDir: this.cache, now: NOW });
    try {
      return viewOf(ctx.index());
    } finally {
      ctx.close();
    }
  }

  /** What a fresh index of the same files says. */
  fresh(): IndexView {
    const cache = mkdtempSync(join(this.dir, "fresh-"));
    const index = new SearchIndex(new Vault(this.root), cache);
    try {
      index.sync();
      return viewOf(index);
    } finally {
      index.close();
      rmSync(cache, { recursive: true, force: true });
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

const LETTERS = "bcdfghjklmnpqrstvwxz";
/** A word no generated text can make: "qzx" then letters for the number. */
function markerOf(n: number): string {
  let s = "";
  let k = n;
  do {
    s += LETTERS[k % LETTERS.length];
    k = Math.floor(k / LETTERS.length);
  } while (k > 0);
  return `qzxmark${s}`;
}

interface IndexView {
  notes: { path: string; title: string; aliases: string; tags: string; private: number }[];
  links: {
    src: string;
    raw: string;
    target: string;
    embed: number;
    line: number;
    dest: string | null;
    status: string;
  }[];
  tasks: { path: string; line: number; text: string; done: number }[];
}

function viewOf(index: SearchIndex): IndexView {
  const db = index.db;
  return {
    notes: db
      .prepare("select path, title, aliases, tags, private from notes order by path")
      .all() as IndexView["notes"],
    links: db
      .prepare(
        "select n.path src, l.raw, l.target, l.embed, l.line, l.dest, l.status from links l join notes n on n.id = l.src order by n.path, l.line, l.raw, l.embed",
      )
      .all() as IndexView["links"],
    tasks: db
      .prepare(
        "select n.path, t.line, t.text, t.done from tasks t join notes n on n.id = t.note order by n.path, t.line",
      )
      .all() as IndexView["tasks"],
  };
}

// ---- What a step can be ----

const FOLDERS = ["", "Projects", "Private", "Private/Deep", "Archive/2025", "Inbox", "新文件夹"];
const DAYS = ["2026-10-06", "2026-10-07", "2026-10-09", "2026-10-12", "2026-10-05"];
const TASK_WORDS = ["buy tea", "call 小明 back", "fix the gripper 🤖", "读论文", "send the draft"];

/** Pieces of text that real notes are made of, English, Chinese, emoji and markdown. */
const FRAGMENTS = [
  "robot",
  " arm ",
  "world models",
  "The gripper slips. ",
  "世界模型",
  "机器人很好用。",
  "中文和English混在一起",
  "😀",
  "👩‍👩‍👧",
  "🇬🇧",
  "é",
  "Café",
  "\n",
  "\n\n",
  "- ",
  "- [ ] water the plants\n",
  "1. first\n",
  "## A heading\n",
  "> quoted\n",
  "**bold**",
  "`code`",
  "#idea ",
  ` #${SECRET_TAG} `,
  "\t",
];

const text = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom(...FRAGMENTS) },
      { weight: 1, arbitrary: fc.string({ unit: "grapheme", maxLength: 4 }) },
    ),
    { maxLength: 6 },
  )
  .map((parts) => parts.join(""));

const pick = fc.nat({ max: 1000 });

const action = fc.oneof(
  fc.record({
    kind: fc.constant("create" as const),
    folder: fc.constantFrom(...FOLDERS),
    name: fc.nat({ max: 5 }),
    like: pick,
    text,
  }),
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("edit" as const),
      note: pick,
      edits: fc.array(fc.record({ at: pick, remove: fc.nat({ max: 12 }), insert: text }), {
        minLength: 1,
        maxLength: 3,
      }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("link" as const),
      note: pick,
      to: pick,
      at: pick,
      form: fc.constantFrom("plain", "alias", "heading", "embed", "path", "markdown"),
    }),
  },
  fc.record({ kind: fc.constant("unlink" as const), note: pick, which: pick }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("rename" as const),
      note: pick,
      name: fc.nat({ max: 5 }),
      like: pick,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("move" as const),
      note: pick,
      folder: fc.constantFrom(...FOLDERS),
    }),
  },
  fc.record({
    kind: fc.constant("task add" as const),
    words: fc.constantFrom(...TASK_WORDS),
    on: fc.constantFrom(...DAYS),
  }),
  fc.record({ kind: fc.constant("task tick" as const), which: pick }),
  fc.record({ kind: fc.constant("task move" as const), which: pick, to: fc.constantFrom(...DAYS) }),
  fc.record({ kind: fc.constant("trash" as const), note: pick }),
  // Putting back follows a trash or a save; given more weight so short runs reach it too.
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("restore" as const), which: pick }) },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant("put back" as const), note: pick, which: pick }),
  },
);
type Action = typeof action extends fc.Arbitrary<infer A> ? A : never;

// ---- The rules ----

/** A fault the rules found: thrown, so fast-check shrinks the sequence that led to it. */
class Broken extends Error {
  override name = "Broken";
}
const rule = (ok: boolean, message: string) => {
  if (!ok) throw new Broken(message);
};

/** Text with what is inside links blanked, for notes whose links a rename may rewrite. */
const masked = (s: string) =>
  s.replace(/\[\[[^\]\n]*\]\]/g, "[[]]").replace(/\]\([^)\n]*\)/g, "]()");

const LINK = /!?\[\[[^\]\n]*\]\]/g;
const TASK = /^(\s*[-*+] \[)([ xX])(\] .*)$/;

/** Every line of `before` still in `after`, in order: nothing written was lost. */
function kept(before: string, after: string): boolean {
  const a = after.split("\n");
  let i = 0;
  for (const line of before.split("\n")) {
    if (line.trim() === "") continue;
    while (i < a.length && a[i] !== line) i++;
    if (i === a.length) return false;
    i++;
  }
  return true;
}

const cps = (s: string) => Array.from(s);
const nameOf = (path: string) => (path.split("/").pop() as string).replace(/\.md$/i, "");
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const freshName = (n: number, kind: number) =>
  [`Note ${n}`, `笔记 ${n}`, `Idea ${n} 🌱`, `Café ${n}`][kind % 4] as string;
/** A name in another case: "world models" for "World models". */
const otherCase = (name: string) => {
  const first = name[0] ?? "";
  const swapped = first === first.toUpperCase() ? first.toLowerCase() : first.toUpperCase();
  return swapped + name.slice(1);
};

/** How often each command was done or refused, and why, said at the end of a long run. */
const tally = new Map<string, number>();
const count = (name: string, outcome: string) =>
  tally.set(`${name}: ${outcome}`, (tally.get(`${name}: ${outcome}`) ?? 0) + 1);

/** One run: the actions in order on a fresh vault, every rule checked after every step. */
async function runSequence(actions: Action[]) {
  const v = new RandomVault();
  try {
    let expected = v.texts();
    const first = expected;
    let view = v.fresh();
    rule(JSON.stringify(v.live()) === JSON.stringify(view), "the index matched before any step");
    const trash: { id: string; path: string; text: string }[] = [];
    let named = 0;
    for (const [step, a] of actions.entries()) {
      const at = `step ${step + 1} (${a.kind})`;
      const paths = [...expected.keys()];
      const choose = (n: number) => paths[n % paths.length] as string;
      /** Run a command; a refusal of its own is allowed, anything else thrown is a fault. */
      const attempt = async (name: string, input: Record<string, unknown>) => {
        let answers: Record<string, unknown> = {};
        for (let asked = 0; ; asked++) {
          try {
            const r = await v.run(name, { ...input, ...answers });
            count(name, "done");
            return r;
          } catch (error) {
            if (!(error instanceof CommandError))
              throw new Broken(`${at}: ${name} threw ${(error as Error)?.stack ?? error}`);
            // A question the terminal asks, answered yes, as the user would.
            if (asked < 2 && error.code === "privacy_change")
              answers = { ...answers, privacy: "accept", confirm: error.data?.token };
            else if (asked < 2 && error.code === "daily_change")
              answers = { ...answers, daily: "accept" };
            else {
              count(name, error.code);
              return null;
            }
          }
        }
      };
      const disk = () => v.texts();
      /** Every note not named here exactly as it was. */
      const othersSame = (now: Map<string, string>, except: string[]) => {
        for (const [p, t] of expected)
          if (!except.includes(p))
            rule(now.get(p) === t, `${at}: ${p} changed although the step did not touch it`);
        for (const p of now.keys())
          rule(expected.has(p) || except.includes(p), `${at}: ${p} appeared from nowhere`);
      };
      /** A note's text changed to exactly this. */
      const edited = async (path: string, next: string) => {
        const r = await attempt("note write", {
          note: path,
          text: next,
          expected: h(expected.get(path) as string),
        });
        const now = disk();
        if (r === null) return othersSame(now, []);
        rule(now.get(path) === next, `${at}: ${path} on disk is not what was written`);
        othersSame(now, [path]);
        expected = now;
      };
      let relinked: { from: string; to: string } | null = null;

      switch (a.kind) {
        case "create": {
          // A fresh name, or one another note has already, in another folder.
          const name = a.name >= 4 ? nameOf(choose(a.like)) : freshName(named++, a.name);
          const marker = v.nextMarker();
          const body = `${a.text}\n\n${marker}\n`;
          const r = await attempt("note new", { name, folder: a.folder, text: body });
          const now = disk();
          if (r === null) {
            othersSame(now, []);
            break;
          }
          const path = r.path as string;
          rule(
            /^---\nid: [0-9a-z]+\n---\n\n/.test(now.get(path) ?? "") &&
              (now.get(path) as string).replace(/^---\nid: [0-9a-z]+\n---\n\n/, "") === body,
            `${at}: the new note ${path} is not what was written`,
          );
          othersSame(now, [path]);
          v.markers.set(path, marker);
          expected = now;
          break;
        }
        case "edit": {
          if (!paths.length) break;
          const path = choose(a.note);
          let t = expected.get(path) as string;
          for (const e of a.edits) {
            const c = cps(t);
            const p = e.at % (c.length + 1);
            t = [...c.slice(0, p), e.insert, ...c.slice(p + Math.min(e.remove, c.length - p))].join(
              "",
            );
          }
          await edited(path, t);
          break;
        }
        case "link": {
          if (!paths.length) break;
          const path = choose(a.note);
          const target = choose(a.to);
          const name = nameOf(target);
          const full = target.replace(/\.md$/i, "");
          const link = {
            plain: `[[${name}]]`,
            alias: `[[${name}|shown words]]`,
            heading: `[[${name}#A heading]]`,
            embed: `![[${name}]]`,
            path: `[[${full}]]`,
            markdown: `[${name}](${encodeURI(target)})`,
          }[a.form];
          const c = cps(expected.get(path) as string);
          const p = a.at % (c.length + 1);
          await edited(path, [...c.slice(0, p), ` ${link} `, ...c.slice(p)].join(""));
          break;
        }
        case "unlink": {
          if (!paths.length) break;
          const path = choose(a.note);
          const t = expected.get(path) as string;
          const found = [...t.matchAll(LINK)];
          if (!found.length) break;
          const m = found[a.which % found.length] as RegExpExecArray;
          await edited(path, t.slice(0, m.index) + t.slice(m.index + m[0].length));
          break;
        }
        case "rename":
        case "move": {
          if (!paths.length) break;
          const path = choose(a.note);
          const r =
            a.kind === "rename"
              ? await attempt("note rename", {
                  note: path,
                  // A fresh name, another note's name, or its own in another case.
                  name:
                    a.name === 4
                      ? nameOf(choose(a.like))
                      : a.name === 5
                        ? otherCase(nameOf(path))
                        : freshName(named++, a.name),
                })
              : folderOf(path) === a.folder
                ? null
                : await attempt("note move", { note: path, folder: a.folder });
          const now = disk();
          if (r === null) {
            othersSame(now, []);
            break;
          }
          const to = r.to as string;
          rule(r.from === path, `${at}: moved ${String(r.from)}, not ${path}`);
          rule(
            !now.has(path) || to.toLowerCase() === path.toLowerCase(),
            `${at}: ${path} is still there`,
          );
          const updated = new Set((r.updated as { path: string }[]).map((u) => u.path));
          // The note's own words, and every other note's outside links, as they were.
          rule(
            masked(now.get(to) ?? "") === masked(expected.get(path) as string),
            `${at}: ${to} lost words in the move`,
          );
          for (const [p, t] of expected) {
            if (p === path) continue;
            const n = now.get(p);
            if (updated.has(p))
              rule(
                n !== undefined && masked(n) === masked(t),
                `${at}: ${p} lost words outside its links`,
              );
            else rule(n === t, `${at}: ${p} changed although no link in it was updated`);
          }
          const marker = v.markers.get(path);
          v.markers.delete(path);
          if (marker) v.markers.set(to, marker);
          relinked = { from: path, to };
          expected = now;
          break;
        }
        case "task add": {
          const r = await attempt("task add", { words: a.words, on: a.on });
          const now = disk();
          if (r === null) {
            othersSame(now, []);
            break;
          }
          const path = r.path as string;
          const after = now.get(path) ?? "";
          rule(
            kept(expected.get(path) ?? "", after),
            `${at}: ${path} lost words when a task was added`,
          );
          rule(
            (after.split("\n")[(r.line as number) - 1] ?? "").includes(a.words),
            `${at}: the task is not on the line task add named`,
          );
          othersSame(now, [path]);
          expected = now;
          break;
        }
        case "task tick":
        case "task move": {
          const tasks = [...expected].flatMap(([path, t]) =>
            t
              .split("\n")
              .flatMap((l, i) =>
                TASK.test(l) ? [{ path, line: i + 1, text: l, hash: h(t) }] : [],
              ),
          );
          if (!tasks.length) break;
          const task = tasks[a.which % tasks.length] as (typeof tasks)[number];
          const done = (TASK.exec(task.text) as RegExpExecArray)[2] !== " ";
          const r =
            a.kind === "task tick"
              ? await attempt("task tick", {
                  path: task.path,
                  line: task.line,
                  hash: task.hash,
                  undo: done,
                })
              : await attempt("task move", {
                  path: task.path,
                  line: task.line,
                  hash: task.hash,
                  to: a.to,
                });
          const now = disk();
          if (r === null) {
            othersSame(now, []);
            break;
          }
          const before = (expected.get(task.path) as string).split("\n");
          const after = (now.get(task.path) ?? "").split("\n");
          if (a.kind === "task tick") {
            rule(
              after.length === before.length,
              `${at}: ticking changed how many lines ${task.path} has`,
            );
            for (const [i, l] of before.entries())
              if (i !== task.line - 1)
                rule(after[i] === l, `${at}: ticking changed line ${i + 1} of ${task.path}`);
            const plain = (l: string) =>
              l.replace(TASK, "$1 $3").replace(/ ✅ \d{4}-\d{2}-\d{2}$/, "");
            rule(
              plain(after[task.line - 1] ?? "") === plain(task.text),
              `${at}: ticking changed the task's words: ${JSON.stringify(after[task.line - 1])}`,
            );
            othersSame(now, [task.path]);
          } else {
            const to = r.to as string;
            const rest = [...before.slice(0, task.line - 1), ...before.slice(task.line)].join("\n");
            if (to !== task.path) {
              rule(
                kept(rest, after.join("\n")),
                `${at}: ${task.path} lost words when a task moved out`,
              );
              rule(
                kept(expected.get(to) ?? "", now.get(to) ?? ""),
                `${at}: ${to} lost words when a task moved in`,
              );
            } else
              rule(
                kept(rest, after.join("\n")),
                `${at}: ${task.path} lost words when a task moved`,
              );
            // A task dated by a link is changed in place, and the day's note is made if missing.
            const day = `Daily/${a.to}.md`;
            rule(kept(expected.get(day) ?? "", now.get(day) ?? ""), `${at}: ${day} lost words`);
            othersSame(now, [task.path, to, day]);
          }
          expected = now;
          break;
        }
        case "trash": {
          if (!paths.length) break;
          const path = choose(a.note);
          const r = await attempt("note trash", { note: path });
          const now = disk();
          if (r === null) {
            othersSame(now, []);
            break;
          }
          rule(!now.has(path), `${at}: ${path} is still there after the trash`);
          othersSame(now, [path]);
          trash.push({ id: r.id as string, path, text: expected.get(path) as string });
          expected = now;
          break;
        }
        case "restore": {
          if (!trash.length) break;
          const i = a.which % trash.length;
          const d = trash[i] as (typeof trash)[number];
          const r = await attempt("trash restore", { id: d.id });
          const now = disk();
          if (r === null) {
            othersSame(now, []);
            break;
          }
          rule(r.path === d.path, `${at}: put back ${String(r.path)}, not ${d.path}`);
          rule(now.get(d.path) === d.text, `${at}: ${d.path} put back is not the bytes trashed`);
          othersSame(now, [d.path]);
          trash.splice(i, 1);
          expected = now;
          break;
        }
        case "put back": {
          // A note with recent saves to put back: one written to in this run, if it is still there.
          const saved = paths.filter((p) => v.markers.has(p) && expected.get(p) !== first.get(p));
          if (!saved.length) break;
          const path = saved[a.note % saved.length] as string;
          const list = await attempt("history list", { note: path });
          const versions = (list?.versions ?? []) as { id: number }[];
          if (!versions.length) break;
          const id = (versions[a.which % versions.length] as { id: number }).id;
          const shown = await attempt("history show", { id });
          if (shown === null || shown.path !== path || typeof shown.text !== "string") break;
          const seen = await attempt("history revert", { note: path, id });
          const r = seen && (await attempt("history revert", { note: path, id, base: seen.base }));
          const now = disk();
          if (!r) {
            othersSame(now, []);
            break;
          }
          rule(now.get(path) === shown.text, `${at}: ${path} put back is not the version it named`);
          othersSame(now, [path]);
          expected = now;
          break;
        }
      }

      // The index the vault keeps says what a fresh index of the same files says.
      const fresh = v.fresh();
      const live = v.live();
      for (const part of ["notes", "links", "tasks"] as const)
        rule(
          JSON.stringify(live[part]) === JSON.stringify(fresh[part]),
          `${at}: the index's ${part} differ from a fresh index: ${firstDifference(live[part], fresh[part])}`,
        );

      // Every link that pointed at a renamed or moved note points at it where it is now.
      if (relinked) checkRelinked(view, fresh, relinked, at);
      view = fresh;

      // Nothing private reaches an outside client without the Private grant.
      await checkScope(v, fresh, at);
    }
  } finally {
    v.close();
  }
}

function firstDifference(a: unknown[], b: unknown[]): string {
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i]))
      return `kept ${JSON.stringify(a[i])}, fresh ${JSON.stringify(b[i])}`;
  return "";
}

/** Each note's links, by line and where they lead; a rename may change their order on a line. */
function destinations(view: IndexView): Map<string, { line: number; dest: string | null }[]> {
  const out = new Map<string, { line: number; dest: string | null }[]>();
  for (const l of view.links)
    out.set(l.src, [...(out.get(l.src) ?? []), { line: l.line, dest: l.dest }]);
  return out;
}

function checkRelinked(
  before: IndexView,
  after: IndexView,
  m: { from: string; to: string },
  at: string,
) {
  const was = destinations(before);
  const now = destinations(after);
  const moved = (p: string | null) => (p === m.from ? m.to : p);
  for (const [src, dests] of was) {
    const got = (now.get(moved(src) as string) ?? []).map((l) => `${l.line} ${l.dest}`);
    // Each link that led to the note leads to it where it is now.
    for (const l of dests.filter((l) => l.dest === m.from))
      rule(
        got.includes(`${l.line} ${m.to}`),
        `${at}: a link on line ${l.line} of ${src} no longer leads to ${m.to}: ${JSON.stringify(got)}`,
      );
    // And no link that led elsewhere, or nowhere, is taken over by it.
    const toBefore = dests.filter((l) => l.dest === m.from || l.dest === m.to).length;
    const toAfter = got.filter((l) => l.endsWith(` ${m.to}`)).length;
    rule(
      toAfter <= toBefore,
      `${at}: a link in ${src} that led elsewhere now leads to ${m.to}: ${JSON.stringify(got)}`,
    );
  }
}

async function checkScope(v: RandomVault, view: IndexView, at: string) {
  const texts = v.texts();
  const hidden = new Set([...texts.keys()].filter((p) => v.isPrivate(p)));
  const shown = [...texts].filter(([p]) => !hidden.has(p)).map(([, t]) => t);
  // A private note's own word, unless a public note now holds it too (a task carried it out).
  const words = [...hidden]
    .map((p) => v.markers.get(p))
    .filter((w): w is string => !!w && !shown.some((t) => t.includes(w)));
  const nearPrivate = new Set(
    view.links
      .filter((l) => hidden.has(l.src) !== hidden.has(l.dest ?? l.src))
      .flatMap((l) => [l.src, l.dest as string])
      .filter((p) => !hidden.has(p)),
  );
  const out = await v.scoped([
    ["notes", { limit: 1000 }],
    ["graph", {}],
    ["today", { date: "2026-10-06" }],
    ["today", { date: "2026-10-12" }],
    ["search", { query: "robot" }],
    ...words.map((w): [string, Record<string, unknown>] => ["search", { query: w }]),
    ...[...nearPrivate].map((p): [string, Record<string, unknown>] => ["links", { note: p }]),
  ]);
  for (const [call, result] of out) {
    const leak = findLeak(result, hidden, words, shown);
    rule(leak === null, `${at}: ${call} shows ${leak} to an outside client`);
  }
}

/** Fields that carry a shown note's own words, where a private note's path may be written. */
const WORDS = new Set(["raw", "text", "snippet", "display"]);

/** A private path or word in what an outside client was given, with where it was. */
function findLeak(
  value: unknown,
  paths: Set<string>,
  words: string[],
  shown: string[],
  key = "",
): string | null {
  if (typeof value === "string") {
    // A path is a leak where a path is meant; in a shown note's words only if no shown note has them.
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

describe("random sequences of commands", () => {
  test("every step keeps words, the index, links, put-backs and the Private rule", {
    // Room for a busy Mac: at a load of 20 the ten sequences take about 140 s (24 October 2026).
    // Windows runners take 147-185 s for the same ten (6 and 7 December 2026; the Mac 52 s), so
    // they get more room: the time is the disk's, and what the test checks does not change.
    timeout: RUNS ? 0 : process.platform === "win32" ? 300_000 : 180_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 40 }), runSequence),
      {
        seed: SEED,
        numRuns: RUNS || 10,
        ...(process.env.RANDOM_PATH ? { path: process.env.RANDOM_PATH } : {}),
        // A failing run is shrunk only so far in the short run, so `pnpm test` stays short.
        ...(RUNS ? {} : { endOnFailure: true }),
      },
    );
    // Refusals are allowed, but a run where the commands that matter all refused would pass
    // having tested nothing: each must have succeeded at least once.
    for (const name of ["note rename", "note move", "task tick", "history revert", "note trash"])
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
