import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import {
  CANDIDATES,
  findRelated,
  LENGTH_PENALTY,
  scorePair,
  thresholdOf,
  WIDE_CANDIDATES,
  WIDE_FLOOR,
} from "./find.ts";
import {
  centred,
  DIM,
  dot,
  NoteTable,
  normalise,
  quantise,
  unquantise,
  weightedMean,
} from "./maths.ts";
import { clearFetchAsked, fetchAsked, markFetchAsked } from "./model.ts";
import { MAX_PASSAGES, passagesOf } from "./passages.ts";
import { readNote, textHash, workOutStats } from "./read.ts";
import { findHere } from "./service.ts";
import { type NoteRow, VectorStore } from "./store.ts";
import { fakeModel, words } from "./testing.ts";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-related-"));
  temps.push(d);
  return d;
};

describe("passages (docs/related-notes-plan.md, section 3)", () => {
  const count = (t: string) => words(t).length;
  it("a heading with the paragraphs under it; code, maths, properties and embeds left out", () => {
    const text = [
      "---",
      "tags: [robots]",
      "---",
      "# Gripper",
      "",
      "The fingers slip on glass.",
      "",
      "- softer pads",
      "- more torque",
      "",
      "```ts",
      "const secret = 1;",
      "```",
      "",
      "![[Diagram]]",
      "",
      "## Tests",
      "",
      "Held a cup for an hour.",
    ].join("\n");
    const ps = passagesOf(parseNote("Gripper.md", text), count);
    expect(ps.map((p) => p.text)).toEqual([
      "Gripper\nThe fingers slip on glass.\nsofter pads\nmore torque",
      "Tests\nHeld a cup for an hour.",
    ]);
    expect(ps.map((p) => p.line)).toEqual([6, 19]);
    expect(ps[0]?.first).toBe("The fingers slip on glass.");
    expect(ps.some((p) => p.text.includes("secret") || p.text.includes("tags"))).toBe(false);
  });

  it("a long section cut at paragraph ends, a long paragraph at sentence ends, English or Chinese", () => {
    const sentence = (i: number) => `Sentence ${i} has exactly seven words here.`;
    const long = Array.from({ length: 60 }, (_, i) => sentence(i)).join(" ");
    const zh = "夹爪的力矩不够时会打滑。".repeat(40);
    const ps = passagesOf(parseNote("Long.md", `${long}\n\n${zh}`), count);
    for (const p of ps) expect(count(p.text)).toBeLessThanOrEqual(200);
    expect(ps.length).toBeGreaterThan(3);
    // Cut at sentence ends: no passage starts mid-sentence.
    for (const p of ps.filter((x) => x.text.startsWith("Sentence")))
      expect(p.text).toMatch(/^Sentence \d+ has/);
    expect(ps.filter((p) => p.text.includes("夹爪")).length).toBeGreaterThan(1);
  });

  it("at most 128 passages a note", () => {
    const text = Array.from({ length: 300 }, (_, i) => `## Part ${i}\n\nWords of part ${i}.`).join(
      "\n\n",
    );
    expect(passagesOf(parseNote("Huge.md", text), count)).toHaveLength(MAX_PASSAGES);
  });
});

describe("the arithmetic", () => {
  it("the scan takes the average away exactly, and leaves out what is skipped before the best are taken", () => {
    const rand = (s: number) => () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff - 0.5;
    };
    const r = rand(7);
    const table = new NoteTable();
    const raw = new Map<string, Float32Array>();
    for (let i = 0; i < 300; i++) {
      const v = normalise(new Float32Array(DIM).map(() => r() + 0.3));
      const { q, scale } = quantise(v);
      table.set(`n${i}.md`, q, scale);
      raw.set(`n${i}.md`, unquantise(q, scale));
    }
    const mu = new Float32Array(DIM);
    for (const v of raw.values())
      for (let d = 0; d < DIM; d++) mu[d] = (mu[d] as number) + (v[d] as number) / 300;
    table.centreOn([mu, mu]);
    const q = centred(raw.get("n0.md") as Float32Array, mu);
    const brute = [...raw]
      .filter(([p]) => p !== "n0.md" && p !== "n1.md")
      .map(([p, v]) => ({ p, s: dot(centred(v, mu), q) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 5);
    const got = table.nearest(q, 5, (p) => p === "n0.md" || p === "n1.md");
    expect(got.map((g) => g.path)).toEqual(brute.map((b) => b.p));
    for (const [i, g] of got.entries())
      expect(g.score).toBeCloseTo((brute[i] as { s: number }).s, 4);
    // A rename keeps the vector; a deletion takes it out.
    table.rename("n2.md", "renamed.md");
    expect(table.has("renamed.md")).toBe(true);
    table.delete("renamed.md");
    expect(table.size).toBe(299);
  });

  it("takes bge-m3's 1024 numbers through the same code: the scan, the averages and the store (step 9b)", () => {
    const M3 = 1024;
    let s = 11;
    const r = () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff - 0.5;
    };
    const table = new NoteTable(M3);
    const raw = new Map<string, Float32Array>();
    for (let i = 0; i < 100; i++) {
      const v = normalise(new Float32Array(M3).map(() => r() + 0.2));
      const { q, scale } = quantise(v);
      expect(q).toHaveLength(M3);
      table.set(`n${i}.md`, q, scale);
      raw.set(`n${i}.md`, unquantise(q, scale));
    }
    expect(table.vector("n3.md")).toHaveLength(M3);
    expect(() => table.set("short.md", new Int8Array(DIM), 1)).toThrow(/wrong length/);
    const mu = weightedMean([...raw.values()], []);
    table.centreOn([mu, mu]);
    const q = centred(raw.get("n0.md") as Float32Array, mu);
    expect(q).toHaveLength(M3);
    const brute = [...raw]
      .filter(([p]) => p !== "n0.md")
      .map(([p, v]) => ({ p, s: dot(centred(v, mu), q) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 5);
    expect(table.nearest(q, 5, (p) => p === "n0.md").map((g) => g.path)).toEqual(
      brute.map((b) => b.p),
    );
    // The store holds passages of the length its generation records, in 8 bits past e5-small's
    // length (part 2), and refuses another length.
    const dir = mkdtempSync(join(tmpdir(), "pompom-related-1024-"));
    const store = new VectorStore(dir);
    store.readingGen("m3", M3);
    const a = raw.get("n1.md") as Float32Array;
    store.putPassages("m3", [{ hash: "a", vec: a }]);
    const back = store.passages("m3", ["a"]).get("a") as Float32Array;
    expect(back).toHaveLength(M3);
    expect(dot(back, a)).toBeGreaterThan(0.999);
    const blob = store.db.prepare("select vec, scale from passages where hash = 'a'").get() as {
      vec: Buffer;
      scale: number;
    };
    expect(blob.vec.byteLength).toBe(M3);
    expect(blob.scale).toBeGreaterThan(0);
    expect(() => store.putPassages("m3", [{ hash: "b", vec: new Float32Array(DIM) }])).toThrow(
      /wrong length/,
    );
    store.close();
    rmSync(dir, { recursive: true, force: true });
    // e5-small's store still refuses 1024.
    const dir2 = mkdtempSync(join(tmpdir(), "pompom-related-384-"));
    const e5 = new VectorStore(dir2);
    e5.readingGen("e5");
    expect(() => e5.putPassages("e5", [{ hash: "c", vec: new Float32Array(M3) }])).toThrow(
      /wrong length/,
    );
    e5.close();
    rmSync(dir2, { recursive: true, force: true });
  });
});

/** The fake model's spread is not the real one's: its strictness is its own. */
const FAKE_K = 2;

const TOPICS: Record<string, string[]> = {
  gripper: ["gripper", "fingers", "torque", "servo", "grip", "slip", "pads", "load"],
  bread: ["sourdough", "flour", "starter", "proof", "oven", "crust", "dough", "bake"],
  hamster: ["hamster", "cage", "bedding", "wheel", "seeds", "burrow", "nocturnal", "vet"],
  graph: ["graph", "nodes", "edges", "layout", "louvain", "clusters", "sigma", "force"],
  tea: ["tea", "oolong", "brew", "leaves", "teapot", "steep", "gongfu", "cup"],
  garden: ["garden", "tomatoes", "soil", "compost", "seedlings", "water", "beds", "weeds"],
};

/** A note on a topic: mostly its words, with a few everyday ones. */
function noteOn(topic: string, i: number): string {
  const w = TOPICS[topic] as string[];
  const pick = (k: number) => w[(i * 3 + k) % w.length];
  return `# ${topic} ${i}\n\nToday the ${pick(0)} and the ${pick(1)} with ${pick(2)} again.\n\nThe ${pick(3)} ${pick(4)} and ${pick(5)} after ${pick(6)}.\n`;
}

describe("strictness at size (docs/related-strictness-plan.md)", () => {
  it("bge-m3's threshold never falls under its floor, however little random pairs spread; e5-small's is the strictness alone", () => {
    // 9,880 real-shaped notes: random pairs' mean 0.009, spread 0.075, strictness 3.90.
    const big = { mean: 0.009, sd: 0.075 };
    expect(thresholdOf(big, 3.9, 1024)).toBe(WIDE_FLOOR);
    expect(thresholdOf(big, 3.9, DIM)).toBeCloseTo(0.009 + 3.9 * 0.075, 9);
    // Another width, not measured, keeps today's rule (Codex review, 17 November 2026).
    expect(thresholdOf(big, 3.9, 768)).toBeCloseTo(0.009 + 3.9 * 0.075, 9);
    // A narrow vault whose random pairs spread widely keeps the stricter of the two.
    const narrow = { mean: 0.1, sd: 0.1 };
    expect(thresholdOf(narrow, 3.5, 1024)).toBeCloseTo(0.45, 9);
  });

  // A whole find on a hand-made vault: one passage a note, so a candidate's score is exactly the
  // cosine of its passage with the open note's (no length penalty at one passage).
  const unit = (n: number, cos: number) => {
    const v = new Float32Array(n);
    v[0] = cos;
    v[1] = Math.sqrt(1 - cos * cos);
    return v;
  };
  const noteOf = (path: string, hash: string, v: Float32Array): NoteRow => {
    const { q, scale } = quantise(v);
    return {
      path,
      textHash: path,
      passages: [{ hash, line: 1, tokens: 10, preview: path, script: 0 }],
      q,
      scale,
      script: 0,
    };
  };
  /** `n` numbers; the candidate at first-pass place `at`, its passage at cosine `cos`. */
  const find = (n: number, at: number, cos: number) => {
    const open = noteOf("open.md", "o", unit(n, 1));
    const cand = noteOf("cand.md", "c", unit(n, cos));
    const zero = () => [0, 1, 2].map(() => new Float32Array(n));
    // 9,880 real-shaped notes: random pairs' mean 0.009, spread 0.075, strictness 3.90.
    const stats = { mu: zero(), muPassage: zero(), mean: 0.009, sd: 0.075 };
    const table = {
      size: 9880,
      has: () => true,
      set() {},
      delete() {},
      rename() {},
      centreOn() {},
      nearest: (_q: Float32Array, k: number) =>
        Array.from({ length: k }, (_, i) => ({
          path: i === at ? "cand.md" : `gone ${i}.md`,
          score: 0,
        })),
    };
    const vecs = new Map([
      ["o", unit(n, 1)],
      ["c", unit(n, cos)],
    ]);
    return findRelated(
      open,
      table,
      (p) => (p === "cand.md" ? cand : undefined),
      (h) => new Map(h.flatMap((x) => (vecs.has(x) ? [[x, vecs.get(x) as Float32Array]] : []))),
      stats as never,
      () => false,
      3.9,
    ).map((r) => r.path);
  };

  it("a whole find: bge-m3's notes drop a candidate under the floor that e5-small's strictness keeps", () => {
    // 0.35 and 0.40 are above the strictness's 0.30 and under the floor's 0.41.
    expect(find(1024, 0, 0.35)).toEqual([]);
    expect(find(1024, 0, 0.4)).toEqual([]);
    expect(find(DIM, 0, 0.35)).toEqual(["cand.md"]);
    expect(find(1024, 0, 0.42)).toEqual(["cand.md"]);
  });

  it("a whole find: bge-m3's first pass reaches a candidate at place 60, e5-small's stops at 40", () => {
    expect(find(1024, 60, 0.5)).toEqual(["cand.md"]);
    expect(find(DIM, 60, 0.5)).toEqual([]);
    expect(find(DIM, 39, 0.5)).toEqual(["cand.md"]);
    expect([WIDE_CANDIDATES, CANDIDATES]).toEqual([80, 40]);
  });
});

describe("reading notes and finding related ones", async () => {
  const cache = tmp();
  const store = new VectorStore(cache);
  const model = fakeModel();
  const gen = store.readingGen(model.reader);
  const notes = new Map<string, string>();
  for (const topic of Object.keys(TOPICS))
    for (let i = 0; i < 8; i++) notes.set(`${topic}-${i}.md`, noteOn(topic, i));
  for (const [path, text] of notes) await readNote(store, gen, model, path, text);
  const stats = workOutStats(store, gen, model.reader, 1, scorePair);
  const table = new NoteTable();
  for (const r of store.notes(gen)) table.set(r.path, r.q, r.scale, r.script);
  if (stats) table.centreOn(stats.mu);
  const row = (p: string) => store.note(gen, p);
  const vectors = (h: string[]) => store.passages(model.reader, h);

  it("scores with the length penalty it is given, Pompom's own by default (the bench of step 9b tries others)", () => {
    const a = row("bread-0.md") as NoteRow;
    const b = row("bread-1.md") as NoteRow;
    const s = stats as NonNullable<typeof stats>;
    const own = scorePair(a, b, vectors, s)?.score as number;
    expect(scorePair(a, b, vectors, s, LENGTH_PENALTY)?.score).toBe(own);
    const none = scorePair(a, b, vectors, s, 0)?.score as number;
    expect(none - own).toBeCloseTo(LENGTH_PENALTY * Math.log(Math.max(1, b.passages.length)), 6);
  });

  it("reads each passage once: a renamed note and an unchanged one cost nothing, one edited paragraph one passage", async () => {
    const before = model.texts;
    await readNote(store, gen, model, "gripper-renamed.md", notes.get("gripper-0.md") as string);
    expect(model.texts).toBe(before);
    const edited = (notes.get("gripper-1.md") as string).replace("again.", "again, twice.");
    await readNote(store, gen, model, "gripper-1.md", edited);
    expect(model.texts).toBe(before + 1);
    expect(store.note(gen, "gripper-1.md")?.textHash).toBe(textHash(edited));
    store.deleteNote(gen, "gripper-renamed.md");
    await readNote(store, gen, model, "gripper-1.md", notes.get("gripper-1.md") as string);
  });

  it("finds notes on the same subject, with the passage that matched as the reason", () => {
    expect(stats).toBeDefined();
    const open = row("gripper-0.md") as NoteRow;
    const got = findRelated(open, table, row, vectors, stats as never, () => false, FAKE_K);
    expect(got.length).toBeGreaterThan(0);
    expect(got.length).toBeLessThanOrEqual(5);
    for (const g of got) expect(g.path).toMatch(/^gripper-/);
    expect(got[0]?.preview).toMatch(/gripper|fingers|torque|servo|grip|slip|pads|load/);
    expect(got[0]?.line).toBeGreaterThan(0);
  });

  it("leaves out what is skipped (linked, mentioned, daily) before taking the best", () => {
    const open = row("bread-0.md") as NoteRow;
    const linked = new Set(["bread-1.md", "bread-2.md", "bread-3.md"]);
    const got = findRelated(
      open,
      table,
      row,
      vectors,
      stats as never,
      (p) => linked.has(p),
      FAKE_K,
    );
    for (const g of got) expect(linked.has(g.path)).toBe(false);
    expect(got.some((g) => g.path.startsWith("bread-"))).toBe(true);
  });

  it("lists nothing for a note on a subject no other note shares", async () => {
    await readNote(
      store,
      gen,
      model,
      "alone.md",
      "# Lighthouse\n\nMarmalade lighthouse keeper paints spirals at dusk.\n",
    );
    const alone = row("alone.md") as NoteRow;
    table.set(alone.path, alone.q, alone.scale, alone.script);
    expect(findRelated(alone, table, row, vectors, stats as never, () => false, FAKE_K)).toEqual(
      [],
    );
    table.delete("alone.md");
    store.deleteNote(gen, "alone.md");
  });

  it("keeps its generations apart, and sweeps passages no note lists", async () => {
    expect(store.activeGen()).toBeUndefined();
    store.complete(gen);
    expect(store.activeGen()?.gen).toBe(gen);
    const other = { ...fakeModel(), reader: "fake-2" };
    const next = store.readingGen(other.reader);
    expect(next).not.toBe(gen);
    await readNote(store, next, other, "tea-0.md", notes.get("tea-0.md") as string);
    // The old generation still answers until the new one is complete.
    expect(store.activeGen()?.gen).toBe(gen);
    store.complete(next);
    expect(store.count(gen)).toBe(0);
    expect(store.sweep()).toBeGreaterThan(0);
    expect(store.passages(model.reader, ["x"]).size).toBe(0);
  });

  it("keeps the stats it worked out", () => {
    const s = stats as NonNullable<typeof stats>;
    expect(s.notes).toBe(48);
    expect(s.sd).toBeGreaterThan(0);
    store.setStats(gen, s);
  });
});

describe("a terminal with no server (Codex, 26 October 2026)", () => {
  it("answers for a note changed since it was read by reading it in memory, writing nothing", async () => {
    const cache = tmp();
    const store = new VectorStore(cache);
    const model = fakeModel();
    const gen = store.readingGen(model.reader);
    const texts = new Map<string, string>();
    for (const topic of Object.keys(TOPICS))
      for (let i = 0; i < 8; i++) texts.set(`${topic}-${i}.md`, noteOn(topic, i));
    for (const [p, t] of texts) await readNote(store, gen, model, p, t);
    const stats = workOutStats(store, gen, model.reader, 1, scorePair);
    if (stats) store.setStats(gen, stats);
    store.complete(gen);
    store.close();
    // tea-0 rewritten as a bread note, while nothing runs.
    const changed = noteOn("bread", 3).replace("# bread 3", "# tea 0");
    const before = model.texts;
    const { related, state } = await findHere(cache, "tea-0.md", [], {
      text: changed,
      embedder: async () => ({ ...model, close: async () => {} }),
    });
    expect(state).toBe("ready");
    expect(model.texts).toBeGreaterThan(before);
    // Its stored row is as it was: nothing was written.
    const again = new VectorStore(cache, { readonly: true });
    expect(again.note(gen, "tea-0.md")?.textHash).toBe(textHash(texts.get("tea-0.md") as string));
    again.close();
    for (const r of related) expect(r.path).not.toBe("tea-0.md");
  });

  it("the switch-on fetch is asked for once, and switching the piece on again asks again", () => {
    const root = tmp();
    expect(fetchAsked(root)).toBe(false);
    markFetchAsked(root);
    expect(fetchAsked(root)).toBe(true);
    clearFetchAsked(root);
    expect(fetchAsked(root)).toBe(false);
  });
});
