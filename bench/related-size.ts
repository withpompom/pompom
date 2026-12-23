// Related's strictness at size (docs/related-strictness-plan.md, section 3): a vault made by
// `bench:related-filler` read once by bge-m3 by pieces, as Related reads it, and kept, so every
// rule is tried on one reading. Each open note's best candidates are scored once; a rule is then a
// threshold over those scores, tried in no time. Figures are read on the realistic vault's notes
// inside the large one, as well as overall.
//
// Usage: pnpm bench:related-size <bge-m3 folder> <vault> --keep <folder> [--sample 4000]
// The vault must be one made by the filler (never a real vault). The kept folder holds the reading
// (`vectors.db`, `reading.json`, `loners.json`); a reading cut off carries on from where it stopped.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { loadEmbedder } from "@pompom/ai";
import {
  BGE_M3,
  type Embedder,
  LENGTH_PENALTY,
  MAX_PIECES,
  BitTable,
  findRelated,
  type NoteRow,
  parseNote,
  passagesOf,
  piecesOfPassage,
  quantiseRelated,
  readNote,
  type Stats,
  scorePair,
  strictness,
  unquantiseRelated,
  VectorStore,
  weightedMean,
  workOutStats,
} from "@pompom/core";
import { LISTED } from "../packages/core/src/related/find.ts";
import { centred } from "../packages/core/src/related/maths.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { keep: { type: "string" }, sample: { type: "string" }, minutes: { type: "string" } },
});
const [modelDir, vault] = positionals;
if (!modelDir || !vault || !values.keep) throw new Error("Give the model's folder, the vault and --keep.");
const keep = values.keep;
mkdirSync(keep, { recursive: true });
const SAMPLE = Number(values.sample ?? 4000);
/** Read for at most this long, then keep what is read and stop (exit 3), so a shared Mac takes turns. */
const MINUTES = values.minutes ? Number(values.minutes) : Number.POSITIVE_INFINITY;
const started = performance.now();
/** First-pass sizes tried: today's 40, and more in case short notes drop out there (rule C). */
const FIRST_PASS = [40, 80];

// Seeded, as the filler is.
const seeded = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const random = seeded(0x2e1a7ed);

const walk = (root: string) => {
  const out: string[] = [];
  (function go(d: string) {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (!/^(Daily|\.|Trash)/.test(f)) go(p);
      } else if (p.endsWith(".md")) out.push(relative(root, p));
    }
  })(root);
  return out;
};
const realistic = new Set(walk(join(import.meta.dirname, "../fixtures/realistic-vault")));
const texts = new Map<string, string>();
for (const p of walk(vault)) texts.set(p, readFileSync(join(vault, p), "utf8"));
for (const p of realistic)
  if (!texts.has(p)) throw new Error(`${p} is missing: make the vault with bench:related-filler.`);

// The realistic vault's links, which have both ends inside it.
const byName = new Map([...realistic].map((p) => [p.split("/").pop()?.replace(/\.md$/, "").toLowerCase(), p]));
const linksOf = new Map<string, Set<string>>();
for (const p of realistic) {
  const out = new Set<string>();
  for (const m of (texts.get(p) as string).matchAll(/\[\[([^\]|#]+)/g)) {
    const to = byName.get(m[1]?.split("/").pop()?.toLowerCase());
    if (to && to !== p) out.add(to);
  }
  if (out.size) linksOf.set(p, out);
}

// Lone notes: bench/related.ts's twenty, less one Wikipedia surely covers, and a hundred more of
// a spread of lengths (bench/related-loners.json).
const OLD_LONERS = [
  "Marmalade lighthouse keeper paints spirals at dusk on the north rock.",
  "The ferry timetable for the outer islands changes in the winter months.",
  "How to rebind an old leather book with linen thread and wheat paste.",
  "Notes on the migration of eels to the Sargasso Sea and back again.",
  "冬天的渡轮时刻表改了，去外岛要提前一天买票。",
  "用麦芽糖和花生做的糖葱，小时候在庙会上买过。",
  "The rules of a card game my grandfather played: trumps, bids and the joker.",
  "Restoring a cast iron radiator: stripping paint, testing pressure, new valves.",
  "A walk along the canal towpath counting lock gates and herons.",
  "Choosing a font for wedding invitations: serif, script or small caps.",
  "How a church organ's pipes are voiced and tuned before a recital.",
  "Notes from a lecture on Byzantine mosaics and the gold tesserae they used.",
  "Keeping bees on a rooftop: hive frames, smoke, and the first honey harvest.",
  "A recipe for pickled walnuts that takes three months in brine.",
  "外婆教我用蒲公英和金银花煮凉茶，说夏天喝了不上火。",
  "第一次学打太极拳，老师说动作要慢，呼吸要跟着走。",
  "敦煌壁画里的飞天，衣带的线条怎么画出飘起来的感觉。",
  "古籍修复课上学了怎么用糨糊和桑皮纸补书页的虫洞。",
  "养了一缸金鱼，水要先晒三天，换水不能一次换太多。",
];
const NEW_LONERS = JSON.parse(
  readFileSync(join(import.meta.dirname, "related-loners.json"), "utf8"),
) as string[];
// The new ones are on invented subjects: a first set on everyday domestic matters shared the
// realistic vault's Home and People notes (seen on the 2,000-note trial, before any size was
// calibrated) and was replaced.
const loneNotes = [...OLD_LONERS, ...NEW_LONERS].map((t, i) => ({
  path: `Loner ${i}.md`,
  text: `# Loner ${i}\n\n${t}\n`,
}));

// ---- Reading, once, kept ----------------------------------------------------------------------

const store = new VectorStore(keep);
const readingFile = join(keep, "reading.json");
const lonersFile = join(keep, "loners.json");
type Kept = {
  gen: number;
  reader: string;
  done: boolean;
  secs: number;
  pieces: number;
  /** The lone notes read, so a changed set is read again without reading the vault again. */
  loners?: string;
};
const lonersKey = createHash("sha256").update(JSON.stringify(loneNotes)).digest("hex");
let kept: Kept | undefined = existsSync(readingFile)
  ? (JSON.parse(readFileSync(readingFile, "utf8")) as Kept)
  : undefined;

/** By pieces, as search keeps them (each in 8 bits), a passage's vector their mean by tokens. */
async function read() {
  const m3 = await loadEmbedder(
    {
      model: readFileSync(join(modelDir as string, "model_int8.onnx")),
      tokenizer: JSON.parse(readFileSync(join(modelDir as string, "tokenizer.json"), "utf8")),
      tokenizerConfig: JSON.parse(readFileSync(join(modelDir as string, "tokenizer_config.json"), "utf8")),
    },
    { record: BGE_M3 },
  );
  const count = m3.count;
  const reader = `${m3.reader}/pieces-8`;
  if (!kept) {
    kept = { gen: store.readingGen(reader, BGE_M3.dim), reader, done: false, secs: 0, pieces: 0 };
    writeFileSync(readingFile, JSON.stringify(kept));
  }
  const k = kept;
  const roundTrip = (v: Float32Array) => {
    const { q, scale } = quantiseRelated(v);
    return unquantiseRelated(q, scale);
  };
  let piecesOfText = new Map<string, { text: string; tokens: number }[]>();
  const e: Embedder = {
    reader,
    count,
    async embed(want) {
      const need = [...new Set(want.flatMap((t) => (piecesOfText.get(t) ?? []).map((p) => p.text)))];
      const got = new Map<string, Float32Array>();
      for (let i = 0; i < need.length; i += 16) {
        const batch = need.slice(i, i + 16);
        const vecs = await m3.embed(batch);
        k.pieces += batch.length;
        batch.forEach((b, j) => {
          got.set(b, roundTrip(vecs[j] as Float32Array));
        });
      }
      return want.map((t) => {
        const ps = piecesOfText.get(t) ?? [];
        if (ps.length === 0) return new Float32Array(BGE_M3.dim);
        return roundTrip(
          weightedMean(
            ps.map((p) => got.get(p.text) as Float32Array),
            ps.map((p) => p.tokens),
          ),
        );
      });
    },
  };
  const readOne = async (path: string, text: string) => {
    piecesOfText = new Map();
    const uncovered = new Set<string>();
    let n = 0;
    for (const p of passagesOf(parseNote(path, text), count)) {
      const ps = piecesOfPassage(p, count);
      n += ps.length;
      if (ps.length === 0 || n > MAX_PIECES) uncovered.add(p.hash);
      else piecesOfText.set(p.text, ps.map((x) => ({ text: x.text, tokens: count(x.text) })));
    }
    // An uncovered passage is embedded as zeros, and readNote stores what it embeds; those zeros must
    // not stay, or a note holding the same passage within its allowance would reuse them. A vector
    // already stored by another note is kept (Codex rechecks, 17 November 2026).
    const before = uncovered.size ? store.passages(reader, [...uncovered]) : new Map();
    const row = await readNote(store, k.gen, e, path, text);
    if (uncovered.size) {
      const del = store.db.prepare("delete from passages where reader = ? and hash = ?");
      for (const h of uncovered) if (!before.has(h)) del.run(reader, h);
    }
    let out = row;
    if (row && uncovered.size) {
      const covered = row.passages.filter((p) => !uncovered.has(p.hash));
      if (covered.length === 0) {
        store.deleteNote(k.gen, path);
        out = undefined;
      } else {
        const got = store.passages(reader, covered.map((p) => p.hash));
        const { q, scale } = quantiseRelated(
          weightedMean(
            covered.map((p) => got.get(p.hash) as Float32Array),
            covered.map((p) => p.tokens),
          ),
        );
        store.putNote(k.gen, { path, textHash: row.textHash, passages: covered, q, scale });
        out = store.note(k.gen, path);
      }
    }
    return out;
  };

  const have = k.done ? new Map([...texts.keys()].map((p) => [p, ""])) : store.readFrom(k.gen);
  let i = 0;
  let t0 = performance.now();
  for (const [path, text] of texts) {
    i++;
    if (have.has(path)) continue;
    if ((performance.now() - started) / 60000 > MINUTES) {
      k.secs += (performance.now() - t0) / 1000;
      writeFileSync(readingFile, JSON.stringify(k));
      await m3.close();
      console.log(`Stopped after ${MINUTES} min at ${i} of ${texts.size} notes; run again to carry on.`);
      process.exit(3);
    }
    await readOne(path, text);
    if (i % 500 === 0) {
      k.secs += (performance.now() - t0) / 1000;
      t0 = performance.now();
      writeFileSync(readingFile, JSON.stringify(k));
      console.log(`read ${i} of ${texts.size} notes, ${k.pieces} pieces, ${(k.pieces / k.secs).toFixed(1)} a second`);
    }
  }
  k.secs += (performance.now() - t0) / 1000;
  // Each lone note read and asked alone: its passages stay, its row goes, so it is no other's match.
  const loners: object[] = [];
  for (const l of loneNotes) {
    const r = await readOne(l.path, l.text);
    if (r) loners.push({ ...r, q: Array.from(r.q) });
    store.deleteNote(k.gen, l.path);
  }
  writeFileSync(lonersFile, JSON.stringify(loners));
  if (!k.done) store.complete(k.gen);
  k.done = true;
  k.loners = lonersKey;
  writeFileSync(readingFile, JSON.stringify(k));
  await m3.close();
}

if (!kept?.done || kept.loners !== lonersKey) await read();
const { gen, reader, secs, pieces } = kept as Kept;
console.log(`Reading: ${texts.size} notes, ${pieces} pieces in ${(secs / 60).toFixed(0)} min (${(pieces / secs).toFixed(1)} a second)`);
const loners = (JSON.parse(readFileSync(lonersFile, "utf8")) as (NoteRow & { q: number[] })[]).map(
  (r) => ({ ...r, q: Int8Array.from(r.q) }) as NoteRow,
);

// ---- Scores, once -----------------------------------------------------------------------------

const t1 = performance.now();
const stats = workOutStats(store, gen, reader, 1, scorePair) as Stats;
const rows = new Map<string, NoteRow>();
for (const nr of store.notes(gen)) rows.set(nr.path, nr);
// The product's first pass: sign bits, a shortlist of 5% (at least 200) rescored from 8-bit rows.
const table = new BitTable(BGE_M3.dim, { rowsOf: (p) => store.vectorsOf(gen, p), rows: () => [] });
table.centreOn(stats.mu);
for (const nr of rows.values()) table.set(nr.path, nr.q, nr.scale, nr.script);
const vectors = (h: string[]) => store.passages(reader, h);
const n = rows.size;
const filler = [...rows.keys()].filter((p) => !realistic.has(p));
const sampled = filler.filter(() => random() < Math.min(1, SAMPLE / filler.length));
/** A sampled filler note's lists stand for this many filler notes'. */
const fillerWeight = filler.length / Math.max(1, sampled.length);

type Cand = { path: string; score: number; order: number };
const candsOf = (open: NoteRow): Cand[] => {
  const q = centred(unquantiseRelated(open.q, open.scale), stats.mu[open.script] as Float32Array);
  const out: Cand[] = [];
  for (const [order, c] of table
    .nearest(q, Math.max(...FIRST_PASS), (p) => p === open.path)
    .entries()) {
    const other = rows.get(c.path);
    const r = other && scorePair(open, other, vectors, stats);
    if (r) out.push({ path: c.path, score: r.score, order });
  }
  return out;
};
const opens = new Map<string, { cands: Cand[]; weight: number }>();
for (const p of [...realistic].filter((p) => rows.has(p)))
  opens.set(p, { cands: candsOf(rows.get(p) as NoteRow), weight: 1 });
for (const p of sampled) opens.set(p, { cands: candsOf(rows.get(p) as NoteRow), weight: fillerWeight });
const loneCands = loners.map(candsOf);

// The lone notes split once, at random: half set a strictness, the other half judge it. From a seed
// of its own, so the halves are the same at every size (Codex: drawn after the filler's sampling,
// a third of the held-back half at 10,000 and 30,000 notes had set the rule at 1,880).
const split = seeded(0x5e1f);
const order = loners.map((_, i) => ({ i, r: split() })).sort((a, b) => a.r - b.r);
const calib = new Set(order.slice(0, Math.floor(order.length / 2)).map((x) => x.i));

// Random pairs, with each side's band, for the empirical tails.
const band = (nr: NoteRow) => (nr.passages.length <= 1 ? 0 : nr.passages.length <= 3 ? 1 : 2);
const BANDS = ["1", "2-3", "4+"];
const all = [...rows.values()];
const pairs: { s: number; a: number; b: number }[] = [];
for (let i = 0; i < 6000; i++) {
  const a = all[Math.floor(random() * all.length)] as NoteRow;
  const b = all[Math.floor(random() * all.length)] as NoteRow;
  if (a.path === b.path) continue;
  const r = scorePair(a, b, vectors, stats);
  if (r) pairs.push({ s: r.score, a: band(a), b: band(b) });
}
console.log(`Scored ${opens.size} open notes, ${loners.length} lone notes and ${pairs.length} random pairs in ${((performance.now() - t1) / 1000).toFixed(0)} s`);

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? Number.NaN;
};
const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;

console.log(
  `\n== ${n} notes (${realistic.size} realistic, ${filler.length} filler, ${sampled.length} filler sampled); random pairs mean ${stats.mean.toFixed(3)}, sd ${stats.sd.toFixed(3)}; strictness in use ${strictness(n).toFixed(2)}`,
);
console.log("Random pairs' tails: by band of (open, candidate) passages; normal-theory k=3.5 and k=4 beside");
const tail = (xs: number[], label: string) =>
  console.log(
    `  ${label.padEnd(10)} ${String(xs.length).padStart(5)} pairs  mean ${(xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)).toFixed(3)}  99.5% ${quantile(xs, 0.995).toFixed(3)}  99.9% ${quantile(xs, 0.999).toFixed(3)}`,
  );
tail(pairs.map((p) => p.s), "all");
for (let a = 0; a < 3; a++)
  for (let b = 0; b < 3; b++)
    tail(
      pairs.filter((p) => p.a === a && p.b === b).map((p) => p.s),
      `${BANDS[a]} / ${BANDS[b]}`,
    );
console.log(
  `  normal     k 3.5 ${(stats.mean + 3.5 * stats.sd).toFixed(3)}  k 4 ${(stats.mean + 4 * stats.sd).toFixed(3)}`,
);

// ---- Rules ------------------------------------------------------------------------------------

type Threshold = (open: NoteRow, cand: NoteRow) => number;
const listOf = (cands: Cand[], open: NoteRow, t: Threshold, first: number) =>
  cands
    .filter((c) => c.order < first && c.score >= t(open, rows.get(c.path) as NoteRow))
    .sort((a, b) => b.score - a.score)
    .slice(0, LISTED);

function evaluate(name: string, t: Threshold, first = 40) {
  let found = 0;
  let withLinks = 0;
  let listedReal = 0;
  const seen = new Map<string, number>();
  let weightTotal = 0;
  for (const [p, o] of opens) {
    const open = rows.get(p) as NoteRow;
    const got = listOf(o.cands, open, t, first);
    weightTotal += o.weight;
    for (const g of got) seen.set(g.path, (seen.get(g.path) ?? 0) + o.weight);
    if (realistic.has(p)) {
      listedReal += got.length;
      const L = linksOf.get(p);
      if (L) {
        withLinks++;
        if (got.some((g) => L.has(g.path))) found++;
      }
    }
  }
  let calEmpty = 0;
  let holdEmpty = 0;
  for (const [i, c] of loneCands.entries()) {
    const empty = listOf(c, loners[i] as NoteRow, t, first).length === 0;
    if (calib.has(i)) calEmpty += empty ? 1 : 0;
    else holdEmpty += empty ? 1 : 0;
  }
  const top = Math.max(0, ...seen.values());
  const rate = (set: string[]) => set.reduce((a, p) => a + (seen.get(p) ?? 0), 0) / Math.max(1, set.length);
  const real = [...realistic].filter((p) => rows.has(p));
  const long = (p: string) => (rows.get(p) as NoteRow).passages.length >= 8;
  const short = (p: string) => (rows.get(p) as NoteRow).passages.length <= 2;
  const holdN = loners.length - calib.size;
  console.log(
    `${name.padEnd(28)} links ${pct(found, withLinks).padStart(6)}  listed ${(listedReal / Math.max(1, real.length)).toFixed(1)}  lone empty ${calEmpty}/${calib.size} cal, ${holdEmpty}/${holdN} held  most-listed ${pct(top, weightTotal)}  long/short realistic ${rate(real.filter(long)).toFixed(2)}/${rate(real.filter(short)).toFixed(2)}  all ${rate([...rows.keys()].filter(long)).toFixed(2)}/${rate([...rows.keys()].filter(short)).toFixed(2)}`,
  );
}

console.log("\nA. One threshold, mean + k sd:");
for (const k of [...new Set([2.5, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5, strictness(n)])].sort((a, b) => a - b))
  evaluate(`k ${k.toFixed(2)}${k === strictness(n) ? " (in use)" : ""}`, () => stats.mean + k * stats.sd);

console.log("\nB. A threshold by the candidate's band, its random pairs' quantile:");
for (const q of [0.99, 0.995, 0.998, 0.999]) {
  const byBand = [0, 1, 2].map((b) => quantile(pairs.filter((p) => p.b === b).map((p) => p.s), q));
  evaluate(`q ${q} (${byBand.map((x) => x.toFixed(3)).join(", ")})`, (_o, c) => byBand[band(c)] as number);
}
console.log("\nB'. A threshold by both sides' bands:");
for (const q of [0.995, 0.998, 0.999]) {
  const cell = [0, 1, 2].map((a) =>
    [0, 1, 2].map((b) => quantile(pairs.filter((p) => p.a === a && p.b === b).map((p) => p.s), q)),
  );
  evaluate(`q ${q}`, (o, c) => cell[band(o)]?.[band(c)] as number);
}

console.log("\nC. 80 first-pass candidates, one threshold:");
for (const k of [3.5, 4, strictness(n)]) evaluate(`k ${k.toFixed(2)}, 80`, () => stats.mean + k * stats.sd, 80);

// D. Each note against its own neighbourhood: the first 40's scores are mostly chance at any size,
// so a candidate must stand above their median by m of their spread. Self-calibrating with size.
const local = new Map<NoteRow, { med: number; sd: number }>();
const localOf = (open: NoteRow, cands: Cand[]) => {
  const xs = cands.filter((c) => c.order < 40).map((c) => c.score);
  const med = quantile(xs, 0.5);
  const mean = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length));
  local.set(open, { med, sd });
};
for (const [p, o] of opens) localOf(rows.get(p) as NoteRow, o.cands);
for (const [i, c] of loneCands.entries()) localOf(loners[i] as NoteRow, c);
const loc = (o: NoteRow) => local.get(o) as { med: number; sd: number };
console.log("\nD. Above the note's own first 40: median + m of their spread:");
for (const m of [2, 2.5, 3, 3.5, 4]) evaluate(`m ${m}`, (o) => loc(o).med + m * loc(o).sd);
console.log("\nD'. Above the note's own first 40's median by a fixed margin:");
for (const d of [0.08, 0.1, 0.12, 0.15]) evaluate(`median + ${d}`, (o) => loc(o).med + d);
console.log("\nE. One fixed score:");
for (const a of [0.33, 0.35, 0.37, 0.39, 0.41]) evaluate(`score ${a}`, () => a);
console.log("\nE+C. One fixed score, 80 first-pass candidates:");
for (const a of [0.35, 0.37, 0.39]) evaluate(`score ${a}, 80`, () => a, 80);
console.log("\nF. A fixed floor or today's rule, whichever is higher, 80 first-pass candidates:");
for (const a of [0.37, 0.39, 0.41])
  evaluate(`max(${a}, k ${strictness(n).toFixed(2)}), 80`, () => Math.max(a, stats.mean + strictness(n) * stats.sd), 80);
console.log("\nD+E. Both: above a floor and above the note's own first 40:");
for (const [m, a] of [
  [3, 0.3],
  [3, 0.33],
  [2.5, 0.33],
  [3.5, 0.3],
] as const)
  evaluate(`m ${m}, floor ${a}`, (o) => Math.max(a, loc(o).med + m * loc(o).sd));

// Where links to short notes are lost: outside the first pass, or under the threshold in use.
let outside = 0;
let under = 0;
let listedShort = 0;
const tIn = stats.mean + strictness(n) * stats.sd;
for (const [p, L] of linksOf) {
  const o = opens.get(p);
  if (!o) continue;
  for (const to of L) {
    const nr = rows.get(to);
    if (!nr || nr.passages.length > 2) continue;
    const c = o.cands.find((x) => x.path === to && x.order < 40);
    if (!c) outside++;
    else if (c.score < tIn) under++;
    else listedShort++;
  }
}
console.log(
  `\nLinks to short notes (2 passages or fewer), at the strictness in use: ${listedShort} above it, ${under} under it, ${outside} outside the first 40`,
);
console.log(`Lone notes listed at the strictness in use (for the screening by hand):`);
for (const [i, c] of loneCands.entries()) {
  const got = listOf(c, loners[i] as NoteRow, () => tIn, 40);
  if (got.length)
    console.log(`  Loner ${i}: ${got.map((g) => `${g.path} (${g.score.toFixed(3)})`).join("; ")}`);
}
// The whole request as Pompom makes it (findRelated, the rule in use), on the longest realistic
// notes: the first after opening, then warm. The sign-bit pass at 100,000 notes is timed apart
// (bench/related.ts --time-at); the rescoring here does not grow with the vault.
{
  const longest = [...realistic]
    .map((p) => rows.get(p))
    .filter((r): r is NoteRow => !!r)
    .sort((a, b) => b.passages.length - a.passages.length)
    .slice(0, 200);
  const ms: number[] = [];
  for (const open of longest) {
    const t = performance.now();
    findRelated(open, table, (p) => store.note(gen, p), vectors, stats, () => false);
    ms.push(performance.now() - t);
  }
  const first = ms[0] as number;
  const warm = ms.slice(1).sort((a, b) => a - b);
  console.log(
    `\nOne request, the 200 longest realistic notes (${(longest[0] as NoteRow).passages.length} to ${(longest[longest.length - 1] as NoteRow).passages.length} passages), rule in use: first ${first.toFixed(1)} ms, warm median ${quantile(warm, 0.5).toFixed(1)} ms, 95% ${quantile(warm, 0.95).toFixed(1)} ms, worst ${(warm[warm.length - 1] as number).toFixed(1)} ms`,
  );
}
console.log(`\nLength penalty ${LENGTH_PENALTY}.`);
store.close();
