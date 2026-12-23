// The kept map as Pompom's own screens read it, and the user's names: giving a topic a name, and moving
// names an earlier version kept in pompom.yaml into Private/graph.yaml. The user's names are for Pompom's
// own screens only; every other route names topics from its own scoped graph.

import { CommandError } from "../commands/registry.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import type { VaultWriter } from "../write/writer.ts";
import { parse } from "../yaml-quiet.ts";
import {
  cleanEntries,
  type Entry,
  editsFor,
  matchNames,
  namesOf,
  opsOf,
  PRIVATE_GRAPH,
  readNameFiles,
} from "./own-names.ts";
import { ensureMap } from "./service.ts";
import { FILING_SQL } from "./source.ts";
import { GraphStore } from "./store.ts";
import type { MapSource, NoteInfo } from "./view.ts";

const chunks = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const marks = (n: number) => new Array(n).fill("?").join(",");

/** The paths of notes that are private, or not known to be public. */
export function hiddenPaths(index: SearchIndex): Set<string> {
  const rows = index.db
    .prepare(
      "select path from notes where private != 0 or path in (select path from failed union select path from held)",
    )
    .all() as { path: string }[];
  return new Set(rows.map((r) => r.path));
}

/**
 * Which notes are private or not known to be public, asked one at a time or as a set, and which
 * topics hold one (kept beside the map until a note's privacy or the topics change).
 */
export class Hidden {
  readonly #index: SearchIndex;
  readonly #store: GraphStore;
  #set: Set<string> | undefined;

  constructor(index: SearchIndex, store: GraphStore) {
    this.#index = index;
    this.#store = store;
  }

  get set(): Set<string> {
    this.#set ??= hiddenPaths(this.#index);
    return this.#set;
  }

  has(path: string): boolean {
    if (this.#set) return this.#set.has(path);
    return !!this.#index.db
      .prepare(
        "select 1 from notes where path = ? and (private != 0 or path in (select path from failed union select path from held))",
      )
      .get(path);
  }

  /** Every topic holding such a note. */
  topics(): Set<number> {
    const sig = this.#index.db
      .prepare(
        "select count(*) c, coalesce(sum(id), 0) s, coalesce(sum(id * id), 0) q from notes where private != 0 or path in (select path from failed union select path from held)",
      )
      .get() as { c: number; s: number; q: number };
    const key = `${sig.c}:${sig.s}:${sig.q}:${this.#store.layoutGen}`;
    const cached = this.#store.kept("privtop");
    if (cached) {
      try {
        const v = JSON.parse(cached) as { key: string; ids: number[] };
        if (v.key === key) return new Set(v.ids);
      } catch {
        // Worked out again below.
      }
    }
    const ids = privateTopics(this.#store, this.set);
    this.#store.keep("privtop", JSON.stringify({ key, ids: [...ids] }));
    return ids;
  }
}

/** The kept map, read for Pompom's own screens. */
export class OwnerSource implements MapSource {
  readonly #store: GraphStore;
  readonly #index: SearchIndex;
  readonly #hidden: Hidden;
  readonly #own: Map<number, Entry>;
  #private: Set<number> | undefined;
  readonly total: number;

  constructor(store: GraphStore, index: SearchIndex, hidden: Hidden, names: Entry[]) {
    this.#store = store;
    this.#index = index;
    this.#hidden = hidden;
    this.#own = matchNames(names, (p) => store.topOfPath(p));
    this.total = (
      store.db
        .prepare("select coalesce(sum(notes), 0) n from topics where parent is null")
        .get() as {
        n: number;
      }
    ).n;
  }

  topics(parent: number | null) {
    return this.#store.topics(parent);
  }
  topic(id: number) {
    return this.#store.topic(id);
  }
  links() {
    return this.#store.links();
  }
  notesOf(topic: number, offset: number, limit: number) {
    return this.#store.notesOf(topic, offset, limit);
  }
  keyNotes(top: number, limit: number) {
    return this.#store.keyNotes(top, limit);
  }
  own(top: number) {
    return this.#own.get(top);
  }
  hasPrivate(id: number): boolean {
    if (this.#private === undefined) this.#private = this.#hidden.topics();
    return this.#private.has(id);
  }
  info(paths: string[]) {
    const out = new Map<string, NoteInfo>();
    for (const part of chunks(paths, 500)) {
      const rows = this.#index.db
        .prepare(
          `select path, title, icon, folder from notes where path in (${marks(part.length)})`,
        )
        .all(...part) as { path: string; title: string; icon: string | null; folder: string }[];
      const bl = new Map(
        (
          this.#store.db
            .prepare(`select path, bl from place where path in (${marks(part.length)})`)
            .all(...part) as { path: string; bl: number }[]
        ).map((r) => [r.path, r.bl]),
      );
      for (const r of rows) out.set(r.path, { ...r, backlinks: bl.get(r.path) ?? 0 });
    }
    return out;
  }
  linksAmong(paths: string[], filing = false) {
    const set = new Set(paths);
    const out = new Set<string>();
    for (const part of chunks(paths, 500)) {
      const rows = this.#index.db
        .prepare(
          `select n.path a, d.path b from links l join notes n on n.id = l.src join notes d on d.path = l.dest
           where l.status = 'ok' and n.path in (${marks(part.length)}) and d.path != n.path
           group by n.path, d.path having min(${FILING_SQL}) = ?`,
        )
        .all(...part, filing ? 1 : 0) as { a: string; b: string }[];
      for (const r of rows) if (set.has(r.b)) out.add(`${r.a}\0${r.b}`);
    }
    return [...out].sort().map((k) => k.split("\0") as [string, string]);
  }
  /** Filing edges among these notes: drawn quietly (docs/night-filing-plan.md §6). */
  filingAmong(paths: string[]) {
    return this.linksAmong(paths, true);
  }
  neighbours(path: string) {
    return this.#index.db
      .prepare(
        `select d.path path, 'out' dir from links l join notes n on n.id = l.src join notes d on d.path = l.dest
           where n.path = ? and l.status = 'ok' and d.path != n.path
         union
         select n.path path, 'in' dir from links l join notes n on n.id = l.src join notes d on d.path = l.dest
           where d.path = ? and l.status = 'ok' and n.path != d.path`,
      )
      .all(path, path) as { path: string; dir: "in" | "out" }[];
  }
  placeOf(path: string) {
    return this.#store.placeOf(path);
  }
  isPrivate(path: string) {
    return this.#hidden.has(path);
  }
}

/** Every topic, at any level, that holds a private note or one not known to be public. */
export function privateTopics(store: GraphStore, hidden: Set<string>): Set<number> {
  const parentOf = new Map(store.allTopics().map((t) => [t.id, t.parent]));
  const out = new Set<number>();
  for (const p of hidden) {
    let id: number | null | undefined = store.placeOf(p)?.topic;
    while (id !== null && id !== undefined && !out.has(id)) {
      out.add(id);
      id = parentOf.get(id);
    }
  }
  return out;
}

/** The user's names as the files hold them now, read without a writer: the Private file's, then any still in pompom.yaml. */
export function readOwnNames(vault: Vault): Entry[] {
  const text = (path: string) => {
    try {
      return vault.read(path);
    } catch {
      return null;
    }
  };
  const pub = text("pompom.yaml");
  const priv = text(PRIVATE_GRAPH);
  return namesOf({
    priv: priv ? cleanEntries((safeParse(priv) as { topics?: unknown } | null)?.topics) : [],
    legacy: pub
      ? cleanEntries((safeParse(pub) as { graph?: { topics?: unknown } } | null)?.graph?.topics)
      : [],
  });
}

function safeParse(text: string): unknown {
  try {
    return parse(text);
  } catch {
    return null;
  }
}

/** What an owner command works with: the kept map, brought up to date with the index. */
export class Owner {
  readonly store: GraphStore;
  readonly synced: { added: number; removed: number; built: boolean };
  readonly #index: SearchIndex;
  readonly #vault: Vault;
  #hidden: Hidden | undefined;

  /**
   * `build: false`: a map not made yet is left unmade (Around this note, beside a note opening:
   * making the map of 100,000 notes takes seconds, and is the Graph's own first opening's work).
   */
  constructor(index: SearchIndex, vault: Vault, o: { build?: boolean } = {}) {
    this.#index = index;
    this.#vault = vault;
    this.store = new GraphStore(index.cacheDir);
    this.synced =
      o.build === false && !this.store.built()
        ? { added: 0, removed: 0, built: false }
        : ensureMap({ index, store: this.store });
  }

  get hidden(): Hidden {
    this.#hidden ??= new Hidden(this.#index, this.store);
    return this.#hidden;
  }

  source(): OwnerSource {
    return new OwnerSource(this.store, this.#index, this.hidden, readOwnNames(this.#vault));
  }

  /** Names an earlier version kept in pompom.yaml move to the Private file; a failure leaves them where they are. */
  reconcile(writer: VaultWriter): string[] {
    try {
      return moveOldNames(writer);
    } catch {
      return [];
    }
  }

  close() {
    this.store.close();
  }
}

/**
 * Names an earlier version kept in pompom.yaml under `graph: topics` move to Private/graph.yaml,
 * and the key leaves pompom.yaml, in one change through the safe writes. Returns the names moved.
 */
export function moveOldNames(writer: VaultWriter): string[] {
  const files = readNameFiles(writer);
  if (!files.legacyKey) return [];
  const ops = opsOf(files, editsFor(files, namesOf(files)));
  if (ops.length === 0) return [];
  writer.change({
    kind: "graph topic name",
    author: "pompom",
    reason: `Moved topic names from pompom.yaml to ${PRIVATE_GRAPH}`,
    ops,
  });
  return files.legacy.map((e) => e.name);
}

export const MOVED_NOTICE = (names: string[]) =>
  `${names.length === 1 ? "A name" : "Names"} you gave (${names.join(", ")}) moved from pompom.yaml to ${PRIVATE_GRAPH}, where topic names are kept now. An earlier copy stays in the vault's history; 'pompom forget' removes it if you ask.`;

/** Give a top-level topic the user's name, or take the name away (an empty name). Kept in the Private file only. */
export function renameTopic(
  writer: VaultWriter,
  store: GraphStore,
  o: { topic: number; name: string; author: string },
): { name: string; file: string; anchors: string[]; notice?: string; named: boolean } {
  const t = store.topic(o.topic);
  if (!t || t.notes === 0) throw new CommandError("not_found", `No topic ${o.topic} on the graph.`);
  if (t.kind === "group")
    throw new CommandError("refused", "Loose notes are not a topic; they cannot be named.");
  if (t.parent !== null) {
    const up = store.topic(t.parent);
    throw new CommandError(
      "refused",
      `That is a part of the topic "${up?.name ?? ""}"; name the topic it belongs to (${t.parent}).`,
    );
  }
  const name = o.name.trim();
  if (name.length > 120)
    throw new CommandError("usage", "A topic's name can be at most 120 characters.");
  const files = readNameFiles(writer);
  const names = namesOf(files);
  const existing = matchNames(names, (p) => store.topOfPath(p)).get(o.topic);
  const next = names.filter((n) => n !== existing);
  const anchors = name === "" ? [] : store.keyNotes(o.topic, 5).map((n) => n.path);
  if (name !== "") next.push({ name, notes: anchors });
  const ops = opsOf(files, editsFor(files, next));
  if (ops.length > 0)
    writer.change({
      kind: "graph topic name",
      author: o.author,
      reason: name === "" ? `Cleared the name of a topic` : `Named a topic ${name}`,
      ops,
    });
  const moved = files.legacy.map((e) => e.name);
  return {
    name: name === "" ? t.name : name,
    named: name !== "",
    file: PRIVATE_GRAPH,
    anchors,
    ...(files.legacyKey && moved.length > 0 ? { notice: MOVED_NOTICE(moved) } : {}),
  };
}
