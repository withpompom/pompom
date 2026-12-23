// Related notes moved to bge-m3 by search's pieces (docs/search-by-meaning-plan.md, step 9c): the
// passages' facts cut with the pieces, the stores' upgrades keeping what was read, the row made
// from pieces against a note worked by hand, the meaning reader writing Related's rows (a crash
// between the two files mended, notes wanting no row never read again), the switch on Related's own
// coverage, the sign-bit table against the 8-bit one, and the terminal on a vault that has moved.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { parseNote } from "../markdown/parse.ts";
import { cutNote, MAX_PIECES } from "../meaning/pieces.ts";
import { MeaningReader } from "../meaning/reader.ts";
import { MeaningStore } from "../meaning/store.ts";
import { Vault } from "../vault/vault.ts";
import { BitTable, shortlistSize } from "./bits.ts";
import { findRelated, scorePair } from "./find.ts";
import {
  isPiecesReader,
  PiecesWriter,
  passageHash,
  piecesReader,
  rowFromPieces,
  STATS_RECIPE,
} from "./from-pieces.ts";
import { DIM, dot, NoteTable, normalise, quantise, unquantise, weightedMean } from "./maths.ts";
import { SCRIPTS } from "./passages.ts";
import { FIRST_STATS_AT, MIN_PER_SCRIPT, textHash, workOutStats } from "./read.ts";
import { RelatedReader } from "./reader.ts";
import { findHere, statusHere } from "./service.ts";
import type { NoteRow, Stats } from "./store.ts";
import { VectorStore } from "./store.ts";
import { fakeModel } from "./testing.ts";

const M3 = 1024;
const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-pieces-move-${name}-`));
  temps.push(d);
  return d;
};

const TOPICS: Record<string, string[]> = {
  gripper: ["gripper", "fingers", "torque", "servo", "grip", "slip", "pads", "load"],
  bread: ["bread", "flour", "yeast", "dough", "oven", "crust", "knead", "proof"],
  tea: ["tea", "leaves", "steep", "kettle", "oolong", "cup", "brew", "pot"],
  sail: ["sail", "mast", "wind", "keel", "tack", "jib", "boom", "hull"],
};
const filler = ["the", "a", "of", "we", "it", "was", "and", "then"];

/** A note on a topic, a few paragraphs, the same seed giving the same words. */
function note(topic: string, seed: number): string {
  const ws = TOPICS[topic] as string[];
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const sentence = () =>
    `${Array.from({ length: 9 }, () =>
      rand() < 0.6
        ? (ws[Math.floor(rand() * ws.length)] as string)
        : (filler[Math.floor(rand() * filler.length)] as string),
    ).join(" ")}.`;
  return `# ${topic} ${seed}\n\n${sentence()} ${sentence()}\n\n## More\n\n${sentence()} ${sentence()}\n`;
}

function vaultOf(notes: Record<string, string>) {
  const root = tmp("vault");
  const put = (p: string, text: string) => {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  for (const [p, t] of Object.entries(notes)) put(p, t);
  return { root, put, vault: new Vault(root) };
}

/** Forty notes on four topics, a daily note, and a note with no words to cut. */
function manyNotes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [i, t] of Object.keys(TOPICS).entries())
    for (let n = 0; n < 10; n++) out[`${t}/${t}-${n}.md`] = note(t, i * 100 + n + 1);
  out["Daily/2026-11-12.md"] = note("tea", 999);
  out["Empty.md"] = "---\ntags: [x]\n---\n\n```\ncode only\n```\n";
  return out;
}

/** The meaning reader with Related's writer, on one cache. */
function readers(root: string, cache: string, model = fakeModel(M3)) {
  const meaning = new MeaningStore(cache);
  const store = new VectorStore(cache);
  const gen = meaning.readingGen(model.reader);
  const writer = new PiecesWriter({
    store,
    meaning,
    meaningGen: gen,
    model: model.reader,
    dim: M3,
  });
  const reader = new MeaningReader({
    vault: new Vault(root),
    store: meaning,
    embedder: model,
    related: writer,
  });
  return { meaning, store, writer, reader, model };
}

describe("passages cut with the pieces (part 1)", () => {
  it("marks a passage cut off by the 400-piece cap, or with no pieces, as not covered", () => {
    const count = (t: string) => t.split(/\s+/).filter(Boolean).length;
    const sentence = (i: number) =>
      `${Array.from({ length: 45 }, (_, j) => `w${i}x${j}`).join(" ")}.`;
    const text = Array.from(
      { length: 120 },
      (_, i) => `# H${i}\n\n${[0, 1, 2, 3].map((k) => sentence(i * 4 + k)).join(" ")}`,
    ).join("\n\n");
    const { pieces, passages } = cutNote(parseNote("Big.md", text), count);
    expect(pieces).toHaveLength(MAX_PIECES);
    const covered = passages.filter((p) => p.covered).length;
    expect(covered).toBe(MAX_PIECES / 4);
    expect(passages[covered - 1]?.covered).toBe(true);
    expect(passages[covered]?.covered).toBe(false);
    // Each piece names its passage, and every piece of a covered passage made the cut.
    for (const [i, p] of passages.entries())
      if (p.covered) expect(pieces.filter((x) => x.passage === i)).toHaveLength(4);
    // A passage whose words are a single character makes no piece.
    const lone = cutNote(parseNote("One.md", "# H\n\nx"), count);
    expect(lone.pieces).toHaveLength(0);
    expect(lone.passages.map((p) => p.covered)).toEqual([false]);
  });
});

describe("the row made from pieces", () => {
  it("is the token-weighted mean of covered passages, each the mean of its pieces, in 8 bits", async () => {
    const model = fakeModel(M3);
    const text = note("gripper", 7);
    const { pieces, passages } = cutNote(parseNote("G.md", text), model.count);
    const vecs = await model.embed(pieces.map((p) => p.text));
    const eight = vecs.map((v) => quantise(v));
    const made = rowFromPieces("G.md", {
      textHash: textHash(text),
      facts: passages,
      pieces: pieces.map((p, i) => ({
        passage: p.passage,
        tokens: p.tokens,
        hash: p.hash,
        q: (eight[i] as { q: Int8Array }).q,
        scale: (eight[i] as { scale: number }).scale,
      })),
    });
    if (!made || made === "unread") throw new Error("expected a row");
    // By hand: each passage the weighted mean of its pieces, rounded to 8 bits; the note the
    // weighted mean of its passages by their tokens.
    const byHand = passages.map((f, i) => {
      const own = pieces.map((p, j) => ({ p, j })).filter((x) => x.p.passage === i);
      const m = weightedMean(
        own.map((x) => unquantise(eight[x.j]?.q as Int8Array, eight[x.j]?.scale as number)),
        own.map((x) => x.p.tokens),
      );
      const r = quantise(m);
      return { v: unquantise(r.q, r.scale), tokens: f.tokens };
    });
    const noteByHand = weightedMean(
      byHand.map((b) => b.v),
      byHand.map((b) => b.tokens),
    );
    expect(dot(normalise(unquantise(made.row.q, made.row.scale)), noteByHand)).toBeGreaterThan(
      0.9999,
    );
    expect(made.row.passages).toHaveLength(passages.length);
    expect(made.row.passages[0]?.hash).toBe(
      passageHash(pieces.filter((p) => p.passage === 0).map((p) => p.hash)),
    );
    // A piece still unread: the row waits.
    expect(
      rowFromPieces("G.md", {
        textHash: "t",
        facts: passages,
        pieces: pieces.map((p) => ({ ...p, q: null, scale: null })),
      }),
    ).toBe("unread");
  });
});

describe("the stores keep what was read through the update (part 2)", () => {
  it("keeps e5-small's vectors in a vectors.db of the first layout", () => {
    const cache = tmp("old-vectors");
    const db = new Database(join(cache, "vectors.db"));
    db.exec(`
      create table meta (key text primary key, value text not null);
      insert into meta values ('schema', '1');
      create table passages (reader text not null, hash text not null, vec blob not null,
        primary key (reader, hash)) without rowid;
      create table gens (gen integer primary key, reader text not null,
        complete integer not null default 0, stats text, mu blob, mu_passage blob);
      create table notes (gen integer not null, path text not null, text_hash text not null,
        passages text not null, q blob not null, scale real not null,
        primary key (gen, path)) without rowid;
    `);
    const v = new Float32Array(384).fill(0.05);
    db.prepare("insert into gens (gen, reader, complete) values (1, 'e5', 1)").run();
    db.prepare("insert into passages values ('e5', 'h', ?)").run(Buffer.from(v.buffer));
    db.prepare("insert into notes values (1, 'A.md', 't', '[]', ?, 1)").run(
      Buffer.from(new Int8Array(384).buffer),
    );
    db.close();
    const store = new VectorStore(cache);
    expect(store.activeGen()).toEqual({ gen: 1, reader: "e5" });
    expect(store.dimOf("e5")).toBe(384);
    expect(store.passages("e5", ["h"]).get("h")?.[0]).toBeCloseTo(0.05);
    expect(store.count(1)).toBe(1);
    store.close();
  });

  it("cuts again, reading nothing, a note whose pieces were kept before passages were", async () => {
    const { root } = vaultOf({ "A.md": note("tea", 3) });
    const cache = tmp("old-meaning");
    const first = readers(root, cache);
    await first.reader.queueAll();
    const calls = first.model.texts;
    // As the first layout left it: no passage or tokens on the pieces, no facts on the note.
    first.meaning.db.exec("update pieces set passage = null, tokens = null");
    first.meaning.db.exec("update notes set passages = null");
    first.store.dropReaders([first.writer.reader]);
    const again = readers(root, cache, first.model);
    expect(again.meaning.cutBeforePassages(again.writer.o.meaningGen, "A.md")).toBe(true);
    await again.reader.queueAll();
    expect(first.model.texts).toBe(calls);
    expect(again.meaning.cutBeforePassages(again.writer.o.meaningGen, "A.md")).toBe(false);
    expect(again.store.note(again.writer.gen, "A.md")).toBeDefined();
  });
});

describe("the meaning reader writes Related's rows (part 3) and the switch (part 5)", () => {
  it("writes a row per note Related lists, none for daily notes or notes with no words, and switches once covered", async () => {
    const { root } = vaultOf(manyNotes());
    const cache = tmp("cache");
    // e5-small's generation, as today, complete.
    const e5 = fakeModel();
    const old = new VectorStore(cache);
    await new RelatedReader({ vault: new Vault(root), store: old, embedder: e5 }).queueAll();
    const e5gen = old.activeGen()?.gen as number;
    old.close();
    const { store, writer, reader } = readers(root, cache);
    expect(isPiecesReader(writer.reader)).toBe(true);
    expect(store.dimOf(writer.reader)).toBe(M3);
    await reader.queueAll();
    expect(store.count(writer.gen)).toBe(40);
    expect(store.note(writer.gen, "Daily/2026-11-12.md")).toBeUndefined();
    expect(store.note(writer.gen, "Empty.md")).toBeUndefined();
    // Covered: in use, e5-small's generation gone, the stats worked out with their recipe.
    expect(store.activeGen()?.reader).toBe(writer.reader);
    expect(store.readerOf(e5gen)).toBeUndefined();
    expect(store.stats(writer.gen)?.recipe).toBe(STATS_RECIPE);
    // Passages kept in 8 bits.
    const blob = store.db
      .prepare("select vec, scale from passages where reader = ? limit 1")
      .get(writer.reader) as { vec: Buffer; scale: number };
    expect(blob.vec.byteLength).toBe(M3);
    // And the lists find notes of the same topic.
    const stats = store.stats(writer.gen);
    if (!stats) throw new Error("no stats");
    const table = new BitTable(M3, {
      rowsOf: (p) => store.vectorsOf(writer.gen, p),
      rows: () => [],
    });
    table.centreOn(stats.mu);
    for (const r of store.notes(writer.gen)) table.set(r.path, r.q, r.scale, r.script);
    const open = store.note(writer.gen, "tea/tea-0.md");
    if (!open) throw new Error("no row");
    const found = findRelated(
      open,
      table,
      (p) => store.note(writer.gen, p),
      (h) => store.passages(writer.reader, h),
      stats,
      () => false,
      2,
    );
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((f) => f.path.startsWith("tea/"))).toBe(true);
  });

  it("mends a row lost between the two files, and never reads again a note that wants none", async () => {
    const { root } = vaultOf(manyNotes());
    const cache = tmp("crash");
    const { store, writer, reader, model } = readers(root, cache);
    await reader.queueAll();
    const texts = model.texts;
    // A crash after the pieces, before the row.
    store.deleteNote(writer.gen, "bread/bread-3.md");
    const next = readers(root, cache, model);
    await next.reader.queueAll();
    expect(next.store.note(next.writer.gen, "bread/bread-3.md")).toBeDefined();
    // Nothing went through the model: the row was made from the pieces, and the daily note and
    // the empty one were not read again.
    expect(model.texts).toBe(texts);
  });

  it("leaves a note the model failed on out of the coverage, and switches", async () => {
    const { root } = vaultOf(manyNotes());
    const cache = tmp("partial");
    const { store, writer, reader, model } = readers(root, cache);
    let n = 0;
    const embed = model.embed.bind(model);
    model.embed = async (t) => {
      if (++n === 30) throw new Error("the model failed once");
      return embed(t);
    };
    await reader.queueAll();
    // The failed note is left out of the coverage (part 5): the switch still happens.
    expect(store.activeGen()?.reader).toBe(writer.reader);
    expect(store.count(writer.gen)).toBe(39);
  });

  it("starts a new generation when the runner changes", () => {
    expect(piecesReader("bge-m3|native")).not.toBe(piecesReader("bge-m3|wasm"));
    const cache = tmp("runner");
    const store = new VectorStore(cache);
    const meaning = new MeaningStore(cache);
    const a = new PiecesWriter({ store, meaning, meaningGen: 1, model: "m|native", dim: M3 });
    const b = new PiecesWriter({ store, meaning, meaningGen: 1, model: "m|wasm", dim: M3 });
    expect(a.gen).not.toBe(b.gen);
  });
});

describe("the finder at 1024 numbers (part 4)", () => {
  it("finds by sign bits and the rows on disk what the 8-bit table finds, when the shortlist holds them", async () => {
    const { root } = vaultOf(manyNotes());
    const cache = tmp("bits");
    const { store, writer, reader } = readers(root, cache);
    await reader.queueAll();
    const stats = store.stats(writer.gen);
    if (!stats) throw new Error("no stats");
    const rows = [...store.notes(writer.gen)];
    const eight = new NoteTable(M3);
    for (const r of rows) eight.set(r.path, r.q, r.scale, r.script);
    eight.centreOn(stats.mu);
    const bits = new BitTable(M3, {
      rowsOf: (p) => store.vectorsOf(writer.gen, p),
      rows: () => rows,
    });
    for (const r of rows) bits.set(r.path, r.q, r.scale, r.script);
    bits.centreOn(stats.mu);
    expect(shortlistSize(rows.length)).toBeGreaterThanOrEqual(rows.length);
    for (const open of rows.slice(0, 8)) {
      const q = unquantise(open.q, open.scale);
      const mu = stats.mu[open.script] as Float32Array;
      const c = new Float32Array(q.length).map((x, d) => x - (mu[d] as number));
      const len = Math.sqrt(dot(c, c));
      const cq = c.map((x) => x / len);
      const skip = (p: string) => p === open.path;
      const a = eight.nearest(cq, 5, skip).map((x) => x.path);
      const b = bits.nearest(cq, 5, skip).map((x) => x.path);
      expect(b).toEqual(a);
    }
  });

  it("keeps answering while new averages are worked out in steps, and takes a note set meanwhile", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => {
      const v = new Float32Array(M3).map((_, d) => Math.sin(i * 7 + d));
      return { path: `n${i}.md`, ...quantise(v) };
    });
    const rowsOf = (paths: string[]) =>
      new Map(rows.filter((r) => paths.includes(r.path)).map((r) => [r.path, r]));
    const t = new BitTable(M3, { rowsOf, rows: () => rows });
    const zero = [new Float32Array(M3), new Float32Array(M3)];
    t.centreOn(zero);
    for (const r of rows) t.set(r.path, r.q, r.scale, 0);
    const q = unquantise(rows[3]?.q as Int8Array, rows[3]?.scale as number);
    const before = t.nearest(q, 1, () => false);
    expect(before[0]?.path).toBe("n3.md");
    const late = { path: "late.md", ...quantise(q) };
    const steps = t.centreOnInSteps(zero, async function* () {
      yield rows.slice(0, 25);
      // A note set between two steps, then the rest.
      t.set(late.path, late.q, late.scale, 0);
      rows.push(late);
      yield rows.slice(25, 50);
    });
    await steps;
    expect(
      t
        .nearest(q, 2, () => false)
        .map((x) => x.path)
        .sort(),
    ).toEqual(["late.md", "n3.md"]);
  });
});

describe("the terminal on a vault that has moved (part 5)", () => {
  it("answers from stored rows, says a changed note is still being read, and needs no e5-small file", async () => {
    const notes = manyNotes();
    const { root } = vaultOf(notes);
    const cache = tmp("terminal");
    const { reader, store } = readers(root, cache);
    await reader.queueAll();
    store.close();
    let loaded = 0;
    const embedder = async () => {
      loaded++;
      return { ...fakeModel(), close: async () => {} };
    };
    const same = await findHere(cache, "tea/tea-0.md", [], {
      text: notes["tea/tea-0.md"] as string,
      embedder,
    });
    expect(same.state).toBe("ready");
    const changed = await findHere(cache, "tea/tea-0.md", [], { text: "new words", embedder });
    expect(changed.state).toBe("unread");
    expect(loaded).toBe(0);
    expect(statusHere(cache, tmp("no-model")).model).toBe("here");
  });
});

describe("the review's findings", () => {
  it("works out e5-small's stats exactly as before, a page at a time", async () => {
    const notes = manyNotes();
    const zh = ["夹爪", "手指", "力矩", "打滑", "抓取", "负载", "电机", "测试"];
    for (let i = 0; i < 12; i++)
      notes[`中文/${i}.md`] =
        `# 夹爪 ${i}\n\n${zh.slice(i % 4, (i % 4) + 4).join("")}的问题很多。\n\n## 更多\n\n${zh.join("")}。\n`;
    const { root } = vaultOf(notes);
    const store = new VectorStore(tmp("stats"));
    const reader = new RelatedReader({ vault: new Vault(root), store, embedder: fakeModel() });
    await reader.queueAll();
    const gen = store.activeGen()?.gen as number;
    const before = statsBefore9c(store, gen, "fake-1", 7, scorePair);
    const now = workOutStats(store, gen, "fake-1", 7, scorePair);
    expect(before?.mu[1]).not.toEqual(before?.mu[0]);
    expect(now).toEqual(before);
  });

  it("drops another reader's generation when pieces complete, whatever its number", () => {
    const cache = tmp("order");
    const store = new VectorStore(cache);
    const p = store.readingGen(piecesReader("m"), M3);
    const e = store.readingGen("e5");
    expect(e).toBeGreaterThan(p);
    store.putNote(e, {
      path: "A.md",
      textHash: "t",
      passages: [],
      q: new Int8Array(384),
      scale: 1,
    });
    store.complete(p, { otherReaders: true });
    expect(store.activeGen()?.gen).toBe(p);
    expect(store.readerOf(e)).toBeUndefined();
    expect(store.count(e)).toBe(0);
  });

  it("reads a vectors.db of the first layout in the terminal before any writer upgraded it", async () => {
    const cache = tmp("old-readonly");
    const db = new Database(join(cache, "vectors.db"));
    db.exec(`
      create table meta (key text primary key, value text not null);
      insert into meta values ('schema', '1');
      create table passages (reader text not null, hash text not null, vec blob not null,
        primary key (reader, hash)) without rowid;
      create table gens (gen integer primary key, reader text not null,
        complete integer not null default 0, stats text, mu blob, mu_passage blob);
      create table notes (gen integer not null, path text not null, text_hash text not null,
        passages text not null, q blob not null, scale real not null,
        primary key (gen, path)) without rowid;
      insert into gens (gen, reader, complete) values (1, 'e5', 1);
    `);
    db.prepare("insert into passages values ('e5', 'h', ?)").run(
      Buffer.from(new Float32Array(384).fill(0.05).buffer),
    );
    db.close();
    const ro = new VectorStore(cache, { readonly: true });
    expect(ro.dimOf("e5")).toBe(384);
    expect(ro.passages("e5", ["h"]).get("h")?.[0]).toBeCloseTo(0.05);
    ro.close();
    expect((await findHere(cache, "A.md", [])).state).toBe("unread");
    expect(statusHere(cache, tmp("m")).notes).toBe(0);
  });

  it("keeps a second vault on e5-small: its status still follows e5-small's file", () => {
    const cache = tmp("e5-only");
    const store = new VectorStore(cache);
    store.complete(store.readingGen("e5"));
    store.close();
    expect(statusHere(cache, tmp("no-e5")).model).toBe("missing");
  });

  it("the sign-bit table: removals, reused slots and renames, and an older working out giving way", async () => {
    const row = (i: number) => ({
      path: `n${i}.md`,
      ...quantise(new Float32Array(M3).map((_, d) => Math.sin(i * 13 + d * 0.7))),
    });
    const rows = Array.from({ length: 20 }, (_, i) => row(i));
    const byPath = () => new Map(rows.map((r) => [r.path, r]));
    const t = new BitTable(M3, {
      rowsOf: (ps) => new Map([...byPath()].filter(([p]) => ps.includes(p))),
      rows: () => rows,
    });
    const zero = [new Float32Array(M3), new Float32Array(M3)];
    t.centreOn(zero);
    for (const r of rows) t.set(r.path, r.q, r.scale, 0);
    const q5 = unquantise(rows[5]?.q as Int8Array, rows[5]?.scale as number);
    t.delete("n5.md");
    expect(t.size).toBe(19);
    expect(t.nearest(q5, 3, () => false).map((x) => x.path)).not.toContain("n5.md");
    // The freed slot is reused by a new note, found by its own vector.
    const fresh = { ...row(5), path: "fresh.md" };
    rows.push(fresh);
    t.set(fresh.path, fresh.q, fresh.scale, 0);
    expect(t.nearest(q5, 1, () => false)[0]?.path).toBe("fresh.md");
    // A rename keeps the slot.
    t.rename("fresh.md", "moved.md");
    rows[rows.length - 1] = { ...fresh, path: "moved.md" };
    expect(t.nearest(q5, 1, () => false)[0]?.path).toBe("moved.md");
    // Two workings out at once: the older gives way, the newer is taken.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const first = t.centreOnInSteps(zero, async function* () {
      await gate;
      yield rows;
    });
    const second = t.centreOnInSteps(zero, async function* () {
      yield rows;
    });
    expect(await second).toBe(true);
    release();
    expect(await first).toBe(false);
    expect(t.nearest(q5, 1, () => false)[0]?.path).toBe("moved.md");
  });
});

describe("Codex's review of 9c", () => {
  it("removes the old row of a note emptied after a crash between the two files", async () => {
    const { root, put } = vaultOf(manyNotes());
    const cache = tmp("emptied");
    const { store, writer, reader, meaning, model } = readers(root, cache);
    await reader.queueAll();
    expect(store.note(writer.gen, "tea/tea-1.md")).toBeDefined();
    // Emptied, and search took it, but the crash came before Related's row went.
    put("tea/tea-1.md", "---\ntags: [x]\n---\n");
    const cutOnly = new MeaningReader({ vault: new Vault(root), store: meaning, embedder: model });
    await cutOnly.queue(["tea/tea-1.md"]);
    expect(store.note(writer.gen, "tea/tea-1.md")).toBeDefined();
    const next = readers(root, cache, model);
    await next.reader.queueAll();
    expect(next.store.note(next.writer.gen, "tea/tea-1.md")).toBeUndefined();
  });

  it("never lists a note twice in the sign-bit table once slots are freed", () => {
    const row = (i: number) => ({
      path: `n${i}.md`,
      ...quantise(new Float32Array(M3).map((_, d) => Math.sin(i * 7 + d * 0.3))),
    });
    const rows = [row(0), row(1), row(2)];
    const t = new BitTable(M3, {
      rowsOf: (ps) => new Map(rows.filter((r) => ps.includes(r.path)).map((r) => [r.path, r])),
      rows: () => rows,
    });
    t.centreOn([new Float32Array(M3), new Float32Array(M3)]);
    for (const r of rows) t.set(r.path, r.q, r.scale, 0);
    t.delete("n2.md");
    const q = unquantise(rows[0]?.q as Int8Array, rows[0]?.scale as number);
    const found = t.nearest(q, 5, () => false).map((x) => x.path);
    expect(found.sort()).toEqual(["n0.md", "n1.md"]);
  });

  it("in the terminal, a changed note is unread with no e5-small file, and build goes back once bge-m3 is gone", async () => {
    const { root, put } = vaultOf(manyNotes());
    const cache = tmp("terminal-back");
    const first = readers(root, cache);
    await first.reader.queueAll();
    expect(isPiecesReader(first.store.activeGen()?.reader ?? "")).toBe(true);
    first.store.close();
    put("tea/tea-0.md", note("bread", 4242));
    const run = async (name: string, input: Record<string, unknown>) => {
      const ctx = new Context({
        vault: root,
        cacheDir: cache,
        makeEmbedder: async () => ({ ...fakeModel(), close: async () => {} }),
      });
      try {
        const command = COMMANDS.find((c) => c.name === name);
        if (!command) throw new Error(`no command ${name}`);
        // biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name
        return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
      } finally {
        ctx.close();
      }
    };
    // No e5-small file in this home: the changed note is still being read, not its old list.
    const shown = await run("related", { note: "tea/tea-0" });
    expect(shown.state).toBe("unread");
    expect(shown.related).toEqual([]);
    // bge-m3's file is not here either (removed with no server running): build reads with e5-small.
    const built = await run("related build", {});
    expect(built.fromPieces).toBeUndefined();
    const after = new VectorStore(cache);
    expect(after.readers().some(isPiecesReader)).toBe(false);
    expect(after.activeGen()?.reader).toBe(fakeModel().reader);
    after.close();
  });

  it("lets the thread go while a pass cuts notes whose pieces are all read", async () => {
    const notes = manyNotes();
    for (let n = 0; n < 80; n++) notes[`more/sail-${n}.md`] = note("sail", 500 + n);
    const { root } = vaultOf(notes);
    const cache = tmp("yield");
    const first = readers(root, cache);
    await first.reader.queueAll();
    // Kept from before passages: every note is cut again, nothing through the model.
    first.meaning.db.prepare("update notes set passages = null").run();
    const next = readers(root, cache, first.model);
    let ticks = 0;
    const tick = setInterval(() => ticks++, 0);
    try {
      await next.reader.queueAll();
    } finally {
      clearInterval(tick);
    }
    expect(ticks).toBeGreaterThan(0);
  });
});

/** `workOutStats` as it was before step 9c, word for word: the stats must not change. */
function statsBefore9c(
  store: VectorStore,
  gen: number,
  reader: string,
  version: number,
  score: (
    a: NoteRow,
    b: NoteRow,
    vectors: (hashes: string[]) => Map<string, Float32Array>,
    s: Pick<Stats, "mu" | "muPassage">,
  ) => { score: number } | null,
  pairs = 2000,
): Stats | undefined {
  const rows = [...store.notes(gen)];
  if (rows.length < FIRST_STATS_AT) return undefined;
  // Each script's average note; a script with few notes takes the whole vault's.
  const average = (vs: Float32Array[]) => {
    const m = new Float32Array(vs[0]?.length ?? DIM);
    for (const v of vs)
      for (let d = 0; d < m.length; d++) m[d] = (m[d] as number) + (v[d] as number) / vs.length;
    return m;
  };
  const noteVecs = rows.map((r) => ({ script: r.script, v: unquantise(r.q, r.scale) }));
  const whole = average(noteVecs.map((x) => x.v));
  const mu = Array.from({ length: SCRIPTS }, (_, g) => {
    const own = noteVecs.filter((x) => x.script === g).map((x) => x.v);
    return own.length >= MIN_PER_SCRIPT ? average(own) : whole;
  });
  // The average passage of each script, from up to 20,000 of them.
  const listed = rows.flatMap((r) => r.passages).slice(0, 20_000);
  const vecs = store.passages(
    reader,
    listed.map((p) => p.hash),
  );
  const wholeP = average([...vecs.values()]);
  const muPassage = Array.from({ length: SCRIPTS }, (_, g) => {
    const own = listed
      .filter((p) => p.script === g)
      .map((p) => vecs.get(p.hash))
      .filter((v) => v !== undefined);
    return own.length >= MIN_PER_SCRIPT ? average(own) : wholeP;
  });
  let seed = 0x2f6b;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const scores: number[] = [];
  const s = { mu, muPassage };
  const vectors = (hashes: string[]) => store.passages(reader, hashes);
  for (let i = 0; i < pairs; i++) {
    const a = rows[Math.floor(rand() * rows.length)] as NoteRow;
    const b = rows[Math.floor(rand() * rows.length)] as NoteRow;
    if (a.path === b.path) continue;
    const r = score(a, b, vectors, s);
    if (r) scores.push(r.score);
  }
  const mean = scores.reduce((x, y) => x + y, 0) / Math.max(1, scores.length);
  const sd = Math.sqrt(
    scores.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, scores.length),
  );
  return { version, mu, muPassage, mean, sd, notes: rows.length };
}

describe("the Windows suite's findings (13 November 2026)", () => {
  it("lets stats asked for again go quietly when the store closes while they are worked out", async () => {
    const { root } = vaultOf(manyNotes());
    const { store, writer, reader } = readers(root, tmp("cache"));
    await reader.queueAll();
    const loose: unknown[] = [];
    const onLoose = (e: unknown) => loose.push(e);
    process.on("unhandledRejection", onLoose);
    try {
      // Notes going start the stats from the write path, where nothing waits for them; more asks
      // for them again meanwhile; then the store closes under them (as at a shutdown).
      const paths = [...store.readFrom(writer.gen).keys()];
      for (const path of paths.slice(0, 4)) writer.gone(path);
      for (const path of paths.slice(4, 10)) writer.gone(path);
      // The second asking is reached after the close: the writer looks at the store then.
      let lookedAfterClose = 0;
      Object.defineProperty(store, "open", {
        get: () => {
          lookedAfterClose++;
          return false;
        },
      });
      store.close();
      await new Promise((r) => setTimeout(r, 200));
      expect(lookedAfterClose).toBeGreaterThan(0);
      expect(loose).toEqual([]);
    } finally {
      process.off("unhandledRejection", onLoose);
    }
  });
});
