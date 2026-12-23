// Related notes on a real-shaped vault (docs/related-notes-plan.md, sections 3 and 9): reads every
// note with the real model, then, for each strictness, how often a note's list holds a note it
// links to, how often a note with nothing related gets an empty list, whether any note turns up in
// too many lists, and whether long notes are listed more than short ones. Also the reading speed,
// the 8-bit scan against full precision and the time of one request.
//
// With `--m3`, step 9b of docs/search-by-meaning-plan.md: the same vault read by bge-m3 at 1024
// numbers in two more ways, its passages read directly and its passages made from search's pieces
// (the mean of a passage's pieces, each in 8 bits as search keeps them), each with every gate of
// the related-notes plan: the lone notes, the most-listed note, long against short, the 8-bit
// scan's best 40 holding the full-precision best 5, the memory at 100,000 notes, one request's
// time; and a first pass by sign bits of each note's centred vector with its own recall gate, the
// shortlist rescored from 8-bit rows fetched by a narrow query, first and warm.
//
// At size (a 10,000-note messy vault, `--pieces-only` to skip the second reading), the shortlists
// are also taken as 1, 2 and 5% of the vault, so the share that holds the recall can be carried to
// 100,000 notes; `--time-at 100000` times the sign-bit pass, the narrow query and the 8-bit table
// on that many random rows (the time and the memory do not depend on what the vectors say).
//
// Usage: pnpm bench:related <e5-small folder> [vault] [--m3 <bge-m3 folder>] [--penalties a,b]
//          [--pieces-only] [--time-at <notes> [--time-only]]
// Each folder holds model_int8.onnx, tokenizer.json and tokenizer_config.json. The vault defaults
// to fixtures/realistic-vault; never point it at a real vault. Writes only to the system temp
// folder.
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { loadEmbedder } from "@pompom/ai";
import {
  BGE_M3,
  type Embedder,
  findRelated,
  LENGTH_PENALTY,
  MAX_PIECES,
  NoteTable,
  type NoteRow,
  parseNote,
  passagesOf,
  piecesOfPassage,
  quantiseRelated,
  RELATED_CANDIDATES,
  readNote,
  scorePair,
  strictness,
  unquantiseRelated,
  VectorStore,
  weightedMean,
  workOutStats,
} from "@pompom/core";
import Database from "better-sqlite3";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    m3: { type: "string" },
    penalties: { type: "string" },
    "pieces-only": { type: "boolean" },
    "time-at": { type: "string" },
    "time-only": { type: "boolean" },
  },
});
const [modelDir, vaultArg] = positionals;
if (!modelDir) throw new Error("Give the model's folder.");
const vault = vaultArg ?? join(import.meta.dirname, "../fixtures/realistic-vault");
// bge-m3 sets the length penalty again (part 4): a few values around today's.
const penalties = values.penalties
  ? values.penalties.split(",").map(Number)
  : [0.015, LENGTH_PENALTY, 0.04];

const files: string[] = [];
(function walk(d: string) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) {
      if (!/^(Daily|\.|Trash)/.test(f)) walk(p);
    } else if (p.endsWith(".md")) files.push(p);
  }
})(vault);
const texts = new Map<string, string>();
for (const f of files) texts.set(relative(vault, f), readFileSync(f, "utf8"));

const load = (dir: string, record?: typeof BGE_M3) =>
  loadEmbedder(
    {
      model: readFileSync(join(dir, "model_int8.onnx")),
      tokenizer: JSON.parse(readFileSync(join(dir, "tokenizer.json"), "utf8")),
      tokenizerConfig: JSON.parse(readFileSync(join(dir, "tokenizer_config.json"), "utf8")),
    },
    record ? { record } : {},
  );

// Notes on subjects no other note shares, each read and asked alone.
const LONERS = [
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
  "The history of the Hanseatic League's salt trade along the Baltic coast.",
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
const loneNotes = LONERS.map((t, i) => ({ path: `Loner ${i}.md`, text: `# Loner ${i}\n\n${t}\n` }));

/** One way of reading the vault, as Related would hold it, and its full-precision reference. */
interface Reading {
  name: string;
  dim: number;
  store: VectorStore;
  gen: number;
  reader: string;
  loners: NoteRow[];
  /** A note's vector at full precision, not centred: what the 8-bit scan is checked against. */
  full: (row: NoteRow) => Float32Array;
}

// Links each note makes to notes read here, by name.
const byName = new Map(
  [...texts.keys()].map((p) => [p.split("/").pop()?.replace(/\.md$/, "").toLowerCase(), p]),
);
const linksOf = new Map<string, Set<string>>();
for (const [p, t] of texts) {
  const out = new Set<string>();
  for (const m of t.matchAll(/\[\[([^\]|#]+)/g)) {
    const to = byName.get(m[1]?.split("/").pop()?.toLowerCase());
    if (to && to !== p) out.add(to);
  }
  if (out.size) linksOf.set(p, out);
}

const roundTrip = (v: Float32Array) => {
  const { q, scale } = quantiseRelated(v);
  return unquantiseRelated(q, scale);
};
// Kept in 32 bits: the 8-bit ways round their own numbers, so the full-precision twins stay full.
const newStore = () =>
  new VectorStore(mkdtempSync(join(tmpdir(), "pompom-related-bench-")), { keep32: true });
/** A note's vector from the passages a store holds, at the precision it holds them. */
const meanFrom = (store: VectorStore, reader: string) => (row: NoteRow) => {
  const got = store.passages(
    reader,
    row.passages.map((p) => p.hash),
  );
  return weightedMean(
    row.passages.map((p) => got.get(p.hash) as Float32Array),
    row.passages.map((p) => p.tokens),
  );
};

/** e5-small as Pompom reads today: passages straight through the model. */
async function readE5(dir: string): Promise<Reading> {
  const e5 = await load(dir);
  const store = newStore();
  const gen = store.readingGen(e5.reader);
  let tokens = 0;
  const t0 = performance.now();
  for (const [path, text] of texts) {
    const row = await readNote(store, gen, e5, path, text);
    for (const p of row?.passages ?? []) tokens += p.tokens;
  }
  const secs = (performance.now() - t0) / 1000;
  console.log(
    `e5-small: read ${texts.size} notes, ${tokens} tokens, in ${secs.toFixed(0)} s: ${Math.round(tokens / secs)} tokens a second`,
  );
  const loners: NoteRow[] = [];
  for (const l of loneNotes) {
    const r = await readNote(store, gen, e5, l.path, l.text);
    if (r) loners.push(r);
    // Asked alone: its passages stay for the rescoring, its row goes, so it is no other's match.
    store.deleteNote(gen, l.path);
  }
  await e5.close();
  // Its passages are kept at full precision; only the note's vector is in 8 bits.
  return {
    name: "e5-small",
    dim: 384,
    store,
    gen,
    reader: e5.reader,
    loners,
    full: meanFrom(store, e5.reader),
  };
}

/**
 * bge-m3, two ways, each kept as part 2 would keep it (passages in 8 bits) beside a full-precision
 * twin: passages read directly, and passages made from search's pieces (each piece in 8 bits, as
 * the meaning store keeps it, then their mean by tokens). A passage cut off by the 400-piece cap,
 * or with no piece, is left out of the note (part 1), so a note with none gets no row.
 */
async function readM3(dir: string): Promise<Reading[]> {
  const m3 = await load(dir, BGE_M3);
  const count = m3.count;
  const PIECE_BATCH = 16;
  // This note's vectors by passage text, filled by whichever reading asks first.
  let direct = new Map<string, Float32Array>();
  let pieceFull = new Map<string, Float32Array>();
  let piece8 = new Map<string, Float32Array>();
  let piecesOfText = new Map<string, { text: string; tokens: number }[]>();
  const stat = { pieces: 0, pieceSecs: 0, passages: 0, passageSecs: 0, uncovered: 0 };

  const viaDirect = async (want: string[]) => {
    const missing = [...new Set(want.filter((t) => !direct.has(t)))];
    for (let i = 0; i < missing.length; i += 8) {
      const batch = missing.slice(i, i + 8);
      const t = performance.now();
      const vecs = await m3.embed(batch);
      stat.passageSecs += (performance.now() - t) / 1000;
      stat.passages += batch.length;
      batch.forEach((m, j) => {
        direct.set(m, vecs[j] as Float32Array);
      });
    }
  };
  const viaPieces = async (want: string[]) => {
    const todo = want.filter((t) => !pieceFull.has(t));
    const need = [...new Set(todo.flatMap((t) => (piecesOfText.get(t) ?? []).map((p) => p.text)))];
    const got = new Map<string, Float32Array>();
    for (let i = 0; i < need.length; i += PIECE_BATCH) {
      const batch = need.slice(i, i + PIECE_BATCH);
      const t = performance.now();
      const vecs = await m3.embed(batch);
      stat.pieceSecs += (performance.now() - t) / 1000;
      stat.pieces += batch.length;
      batch.forEach((b, j) => {
        got.set(b, vecs[j] as Float32Array);
      });
    }
    for (const t of todo) {
      const ps = piecesOfText.get(t) ?? [];
      if (ps.length === 0) {
        // Not covered: a stand-in, left out of the note below.
        pieceFull.set(t, new Float32Array(BGE_M3.dim));
        piece8.set(t, new Float32Array(BGE_M3.dim));
        continue;
      }
      const vs = ps.map((p) => got.get(p.text) as Float32Array);
      const ws = ps.map((p) => p.tokens);
      pieceFull.set(t, weightedMean(vs, ws));
      piece8.set(t, roundTrip(weightedMean(vs.map(roundTrip), ws)));
    }
  };
  const embedder = (
    reader: string,
    fill: (want: string[]) => Promise<void>,
    take: (t: string) => Float32Array,
  ): Embedder => ({
    reader,
    count,
    async embed(want) {
      await fill(want);
      return want.map(take);
    },
  });
  const ways = [
    {
      name: "bge-m3 direct",
      direct: true,
      e: embedder(`${m3.reader}/direct-8`, viaDirect, (t) =>
        roundTrip(direct.get(t) as Float32Array),
      ),
    },
    {
      name: "bge-m3 direct, full precision",
      direct: true,
      e: embedder(`${m3.reader}/direct-full`, viaDirect, (t) => direct.get(t) as Float32Array),
    },
    {
      name: "bge-m3 pieces-mean",
      direct: false,
      e: embedder(`${m3.reader}/pieces-8`, viaPieces, (t) => piece8.get(t) as Float32Array),
    },
    {
      name: "bge-m3 pieces-mean, full precision",
      direct: false,
      e: embedder(`${m3.reader}/pieces-full`, viaPieces, (t) => pieceFull.get(t) as Float32Array),
    },
  ]
    .filter((w) => !(values["pieces-only"] && w.direct))
    .map((w) => {
    const store = newStore();
    return {
      ...w,
      store,
      gen: store.readingGen(w.e.reader, BGE_M3.dim),
      loners: [] as NoteRow[],
    };
  });

  /** One note through all four ways; by pieces, passages with no covered piece are left out. */
  const readAll = async (path: string, text: string, lone: boolean) => {
    direct = new Map();
    pieceFull = new Map();
    piece8 = new Map();
    piecesOfText = new Map();
    const uncovered = new Set<string>();
    let n = 0;
    for (const p of passagesOf(parseNote(path, text), count)) {
      const ps = piecesOfPassage(p, count);
      n += ps.length;
      if (ps.length === 0 || n > MAX_PIECES) uncovered.add(p.hash);
      else
        piecesOfText.set(
          p.text,
          ps.map((x) => ({ text: x.text, tokens: count(x.text) })),
        );
    }
    stat.uncovered += uncovered.size;
    for (const w of ways) {
      const row = await readNote(w.store, w.gen, w.e, path, text);
      if (!row) continue;
      let kept: NoteRow | undefined = row;
      const covered = row.passages.filter((p) => !uncovered.has(p.hash));
      if (!w.direct && covered.length < row.passages.length) {
        if (covered.length === 0) {
          w.store.deleteNote(w.gen, path);
          kept = undefined;
        } else {
          const { q, scale } = quantiseRelated(
            meanFrom(w.store, w.e.reader)({ ...row, passages: covered }),
          );
          w.store.putNote(w.gen, {
            path,
            textHash: row.textHash,
            passages: covered,
            q,
            scale,
          });
          kept = w.store.note(w.gen, path);
        }
      }
      // A stand-in is never kept: a later note with the same passage covered reads it for real.
      if (!w.direct && uncovered.size) {
        const del = w.store.db.prepare("delete from passages where reader = ? and hash = ?");
        for (const h of uncovered) del.run(w.e.reader, h);
      }
      if (lone && kept) w.loners.push(kept);
      if (lone) w.store.deleteNote(w.gen, path);
    }
  };
  const t0 = performance.now();
  for (const [path, text] of texts) await readAll(path, text, false);
  const secs = (performance.now() - t0) / 1000;
  for (const l of loneNotes) await readAll(l.path, l.text, true);
  console.log(
    `bge-m3: read ${texts.size} notes ${values["pieces-only"] ? "by pieces" : "both ways"} in ${secs.toFixed(0)} s. Directly: ${stat.passages} passages, ${(stat.passages / stat.passageSecs).toFixed(1)} a second (8 at once). By pieces: ${stat.pieces} pieces, ${(stat.pieces / stat.pieceSecs).toFixed(1)} a second (16 at once); ${stat.uncovered} passages with no covered piece, left out`,
  );
  await m3.close();

  const reading = (w: (typeof ways)[number], twin: (typeof ways)[number]): Reading => ({
    name: w.name,
    dim: BGE_M3.dim,
    store: w.store,
    gen: w.gen,
    reader: w.e.reader,
    loners: w.loners,
    full: meanFrom(twin.store, twin.e.reader),
  });
  // Each 8-bit way with its full-precision twin, in the order above.
  const out: Reading[] = [];
  for (let i = 0; i + 1 < ways.length; i += 2)
    out.push(reading(ways[i] as (typeof ways)[number], ways[i + 1] as (typeof ways)[number]));
  return out;
}

const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const sample = <T>(xs: T[], n: number) => {
  const step = Math.max(1, Math.floor(xs.length / n));
  return xs.filter((_, i) => i % step === 0).slice(0, n);
};

/** `v` less `mu`, scaled to length 1, at full precision. */
function centredFull(v: Float32Array, mu: Float32Array) {
  const c = new Float32Array(v.length);
  let s = 0;
  for (let d = 0; d < v.length; d++) {
    c[d] = (v[d] as number) - (mu[d] as number);
    s += (c[d] as number) ** 2;
  }
  const k = s > 0 ? 1 / Math.sqrt(s) : 0;
  for (let d = 0; d < v.length; d++) c[d] = (c[d] as number) * k;
  return c;
}
const dotOf = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let d = 0; d < a.length; d++) s += (a[d] as number) * (b[d] as number);
  return s;
};

function signBits(v: Float32Array, out: Uint32Array, at: number, words: number) {
  for (let w = 0; w < words; w++) {
    let x = 0;
    for (let b = 0; b < 32; b++) if ((v[w * 32 + b] as number) > 0) x |= 1 << b;
    out[at + w] = x >>> 0;
  }
}
function pop(x: number) {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
/** 200, 400 and 800, and 1, 2 and 5% of the vault, below its size. */
function shortlistSizes(n: number) {
  const sizes = [200, 400, 800, ...[0.01, 0.02, 0.05].map((f) => Math.round(f * n))];
  return [...new Set(sizes)].filter((s) => s >= RELATED_CANDIDATES && s < n).sort((a, b) => a - b);
}

/**
 * The sign-bit pass, the narrow query and the 8-bit table timed on `n` random rows of `dim`
 * numbers, with the memory each takes: what 100,000 notes cost, whatever the vectors say.
 */
function timeAt(n: number, dim: number) {
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const vector = () => {
    const v = new Float32Array(dim);
    let s = 0;
    for (let d = 0; d < dim; d++) {
      v[d] = rand() - 0.5;
      s += (v[d] as number) ** 2;
    }
    for (let d = 0; d < dim; d++) v[d] = (v[d] as number) / Math.sqrt(s);
    return v;
  };
  const words = dim / 32;
  const before = process.memoryUsage().arrayBuffers;
  const table = new NoteTable(dim);
  const bits = new Uint32Array(n * words);
  const file = join(mkdtempSync(join(tmpdir(), "pompom-related-bench-size-")), "rows.db");
  const db = new Database(file);
  db.exec("create table r (id integer primary key, q blob, scale real)");
  const ins = db.prepare("insert into r values (?, ?, ?)");
  db.transaction(() => {
    for (let i = 0; i < n; i++) {
      const v = vector();
      const { q, scale } = quantiseRelated(v);
      table.set(`note ${i}.md`, q, scale);
      signBits(v, bits, i * words, words);
      ins.run(i, Buffer.from(q.buffer, q.byteOffset, q.byteLength), scale);
    }
  })();
  db.close();
  const tableMB = (process.memoryUsage().arrayBuffers - before - bits.byteLength) / 1e6;
  const queries = Array.from({ length: 21 }, vector);
  const scan: number[] = [];
  for (const q of queries) {
    const t = performance.now();
    table.nearest(q, RELATED_CANDIDATES, () => false);
    scan.push(performance.now() - t);
  }
  console.log(
    `\n== At ${n.toLocaleString("en-GB")} notes of ${dim} numbers (random rows: time and memory only)\n8-bit table in memory: ${tableMB.toFixed(0)} MB of vectors, paths not counted (gate 50 MB); one scan median ${median(scan).toFixed(1)} ms, worst ${Math.max(...scan).toFixed(1)} ms (gate 50 ms a request)`,
  );
  const read = new Database(file, { readonly: true });
  const get = read.prepare("select id, q, scale from r where id in (select value from json_each(?))");
  const qb = new Uint32Array(words);
  const dist = new Uint16Array(n);
  for (const size of shortlistSizes(n)) {
    const warm: number[] = [];
    let first = 0;
    for (const [j, q] of queries.entries()) {
      const t = performance.now();
      signBits(q, qb, 0, words);
      const hist = new Uint32Array(dim + 1);
      for (let i = 0; i < n; i++) {
        let s = 0;
        const o = i * words;
        for (let w = 0; w < words; w++) s += pop(((bits[o + w] as number) ^ (qb[w] as number)) >>> 0);
        dist[i] = s;
        hist[s] = (hist[s] as number) + 1;
      }
      let cut = 0;
      for (let seen = 0; cut <= dim; cut++) {
        seen += hist[cut] as number;
        if (seen >= size) break;
      }
      const ids: number[] = [];
      for (let i = 0; i < n && ids.length < size; i++) if ((dist[i] as number) <= cut) ids.push(i);
      const got = get.all(JSON.stringify(ids)) as { id: number; q: Buffer; scale: number }[];
      got
        .map((g) => ({
          id: g.id,
          s: dotOf(
            unquantiseRelated(new Int8Array(g.q.buffer, g.q.byteOffset, g.q.byteLength), g.scale),
            q,
          ),
        }))
        .sort((a, b) => b.s - a.s)
        .slice(0, RELATED_CANDIDATES);
      const ms = performance.now() - t;
      if (j === 0) first = ms;
      else warm.push(ms);
    }
    console.log(
      `Sign bits, best ${size} (${pct(size, n)}) rescored from 8-bit rows: ${median(warm).toFixed(1)} ms a request warm, worst ${Math.max(...warm).toFixed(1)} ms, ${first.toFixed(1)} ms the first after opening; the bits ${(bits.byteLength / 1e6).toFixed(0)} MB`,
    );
  }
  read.close();
}

/** Every gate for one reading at one length penalty; the scan's gates only at today's penalty. */
function report(r: Reading, penalty: number) {
  const stats = workOutStats(r.store, r.gen, r.reader, 1, (a, b, v, s) =>
    scorePair(a, b, v, s, penalty),
  );
  if (!stats) throw new Error("Too few notes for stats");
  const table = new NoteTable(r.dim);
  const rows = new Map<string, NoteRow>();
  for (const nr of r.store.notes(r.gen)) {
    rows.set(nr.path, nr);
    table.set(nr.path, nr.q, nr.scale, nr.script);
  }
  table.centreOn(stats.mu);
  const vectors = (h: string[]) => r.store.passages(r.reader, h);
  const row = (p: string) => rows.get(p);
  const k0 = strictness(table.size);
  console.log(
    `\n== ${r.name}, length penalty ${penalty}: ${rows.size} notes; random pairs mean ${stats.mean.toFixed(3)}, spread ${stats.sd.toFixed(3)}; strictness for this size ${k0.toFixed(2)}`,
  );
  console.log("k     link found     listed   loners empty   most-listed note   long/short listed");
  for (const k of [...new Set([1.5, 2, 2.5, 3, 3.5, 4, k0])]) {
    let found = 0;
    let withLinks = 0;
    let listed = 0;
    const seen = new Map<string, number>();
    for (const [p, nr] of rows) {
      const got = findRelated(nr, table, row, vectors, stats, () => false, k, penalty);
      listed += got.length;
      for (const g of got) seen.set(g.path, (seen.get(g.path) ?? 0) + 1);
      const L = linksOf.get(p);
      if (L) {
        withLinks++;
        if (got.some((g) => L.has(g.path))) found++;
      }
    }
    let empty = 0;
    for (const l of r.loners)
      if (findRelated(l, table, row, vectors, stats, () => false, k, penalty).length === 0) empty++;
    const top = Math.max(0, ...seen.values());
    const rate = (pred: (nr: NoteRow) => boolean) => {
      const set = [...rows.values()].filter(pred);
      return set.reduce((a, nr) => a + (seen.get(nr.path) ?? 0), 0) / Math.max(1, set.length);
    };
    console.log(
      `${k.toFixed(2)}  ${pct(found, withLinks).padStart(6)} of ${withLinks}   ${(listed / rows.size).toFixed(1).padStart(4)}     ${empty} of ${r.loners.length}        ${pct(top, rows.size)} of lists      ${rate((nr) => nr.passages.length >= 8).toFixed(2)} / ${rate((nr) => nr.passages.length <= 2).toFixed(2)}${k === k0 ? "   (in use)" : ""}`,
    );
  }
  // The scan's gates do not depend on the penalty: measured once, at today's or the first given.
  if (penalty !== (penalties.includes(LENGTH_PENALTY) || r.dim === 384 ? LENGTH_PENALTY : penalties[0]))
    return;

  // What each lone note is matched with, at the strictness in use: are those matches wrong?
  for (const l of r.loners) {
    const got = findRelated(l, table, row, vectors, stats, () => false, k0, penalty);
    console.log(
      `  ${l.passages[0]?.preview.slice(0, 50)}  →  ${got.map((g) => `${g.path} (${g.preview.slice(0, 40)})`).join("; ") || "nothing"}`,
    );
  }

  // The 8-bit scan against full precision: its best 40 should hold the exact best 5.
  const all = [...rows.values()];
  const fullC = new Map(
    all.map((nr) => [nr.path, centredFull(r.full(nr), stats.mu[nr.script] as Float32Array)]),
  );
  const opens = sample(all, 200);
  const exact = new Map(
    opens.map((o) => {
      const q = fullC.get(o.path) as Float32Array;
      const best = all
        .filter((x) => x.path !== o.path)
        .map((x) => ({ path: x.path, s: dotOf(q, fullC.get(x.path) as Float32Array) }))
        .sort((a, b) => b.s - a.s)
        .slice(0, 5)
        .map((x) => x.path);
      return [o.path, best];
    }),
  );
  const queryOf = (o: NoteRow) =>
    centredFull(unquantiseRelated(o.q, o.scale), stats.mu[o.script] as Float32Array);
  const heldBy = (o: NoteRow, got: Iterable<string>) => {
    const set = new Set(got);
    return (exact.get(o.path) ?? []).filter((p) => set.has(p)).length;
  };
  let held = 0;
  let worst = 5;
  const scan: number[] = [];
  for (const o of opens) {
    const q = queryOf(o);
    const t = performance.now();
    const got = table.nearest(q, RELATED_CANDIDATES, (p) => p === o.path);
    scan.push(performance.now() - t);
    const h = heldBy(
      o,
      got.map((c) => c.path),
    );
    held += h;
    worst = Math.min(worst, h);
  }
  console.log(
    `8-bit scan (${all.length} notes here; recall at this size only): its best ${RELATED_CANDIDATES} hold ${pct(held, opens.length * 5)} of the full-precision best 5 over ${opens.length} notes (worst note ${worst} of 5)`,
  );

  // One request with the 8-bit table in memory, as today, and what it comes to at 100,000 notes.
  const times: number[] = [];
  for (const o of opens) {
    const t = performance.now();
    findRelated(o, table, row, vectors, stats, () => false, k0, penalty);
    times.push(performance.now() - t);
  }
  const at100k = (median(scan) / rows.size) * 100_000;
  console.log(
    `One request, 8-bit table in memory: median ${median(times).toFixed(1)} ms, worst ${Math.max(...times).toFixed(1)} ms; the scan alone ${median(scan).toFixed(2)} ms, about ${at100k.toFixed(0)} ms at 100,000 notes (gate 50 ms a request; a lower bound, scaled from a table in the processor's cache). The table at 100,000 notes: at least ${(((r.dim + 9) * 100_000) / 1e6).toFixed(0)} MB, paths not counted (gate 50 MB)`,
  );
  if (r.dim === 384) return;

  // A first pass by sign bits of each note's centred vector, its shortlist rescored from the 8-bit
  // rows fetched by a narrow query (part 4).
  const words = r.dim / 32;
  const paths = all.map((nr) => nr.path);
  const bitsOf = (v: Float32Array, out: Uint32Array, at: number) => signBits(v, out, at, words);
  const bits = new Uint32Array(all.length * words);
  all.forEach((nr, i) => {
    bitsOf(queryOf(nr), bits, i * words);
  });
  const qb = new Uint32Array(words);
  const dist = new Uint16Array(all.length);
  /** The `n` nearest by bits, in one pass and a count of each distance (no sort of the vault). */
  const shortlist = (q: Float32Array, n: number, self: number) => {
    bitsOf(q, qb, 0);
    const hist = new Uint32Array(r.dim + 1);
    for (let i = 0; i < all.length; i++) {
      let s = 0;
      const o = i * words;
      for (let w = 0; w < words; w++) s += pop(((bits[o + w] as number) ^ (qb[w] as number)) >>> 0);
      dist[i] = s;
      if (i !== self) hist[s] = (hist[s] as number) + 1;
    }
    let cut = 0;
    for (let seen = 0; cut <= r.dim; cut++) {
      seen += hist[cut] as number;
      if (seen >= n) break;
    }
    const out: number[] = [];
    for (let i = 0; i < all.length && out.length < n; i++)
      if (i !== self && (dist[i] as number) < cut) out.push(i);
    for (let i = 0; i < all.length && out.length < n; i++)
      if (i !== self && dist[i] === cut) out.push(i);
    return out;
  };
  const file = join(mkdtempSync(join(tmpdir(), "pompom-related-bench-rows-")), "rows.db");
  const setup = new Database(file);
  setup.exec("create table r (id integer primary key, q blob, scale real, script integer)");
  const ins = setup.prepare("insert into r values (?, ?, ?, ?)");
  setup.transaction(() => {
    all.forEach((nr, i) => {
      ins.run(i, Buffer.from(nr.q.buffer, nr.q.byteOffset, nr.q.byteLength), nr.scale, nr.script);
    });
  })();
  setup.close();
  const index = new Map(paths.map((p, i) => [p, i]));
  for (const n of shortlistSizes(all.length)) {
    const db = new Database(file, { readonly: true });
    const get = db.prepare(
      "select id, q, scale, script from r where id in (select value from json_each(?))",
    );
    let kept = 0;
    let worstB = 5;
    const warm: number[] = [];
    let first = 0;
    for (const [j, o] of opens.entries()) {
      const q = queryOf(o);
      const t = performance.now();
      const ids = shortlist(q, n, index.get(o.path) as number);
      const got = get.all(JSON.stringify(ids)) as {
        id: number;
        q: Buffer;
        scale: number;
        script: number;
      }[];
      const best = got
        .map((g) => {
          const v = unquantiseRelated(
            new Int8Array(g.q.buffer, g.q.byteOffset, g.q.byteLength),
            g.scale,
          );
          return {
            path: paths[g.id] as string,
            s: dotOf(centredFull(v, stats.mu[g.script] as Float32Array), q),
          };
        })
        .sort((a, b) => b.s - a.s)
        .slice(0, RELATED_CANDIDATES)
        .map((x) => x.path);
      const ms = performance.now() - t;
      if (j === 0) first = ms;
      else warm.push(ms);
      const h = heldBy(o, best);
      kept += h;
      worstB = Math.min(worstB, h);
    }
    db.close();
    console.log(
      `Sign bits, best ${n} (${pct(n, all.length)} of the ${all.length} notes here) rescored from 8-bit rows: the best ${RELATED_CANDIDATES} hold ${pct(kept, opens.length * 5)} of the full-precision best 5 (worst note ${worstB} of 5); ${median(warm).toFixed(1)} ms a request warm, ${first.toFixed(1)} ms the first after opening (warm-up included, not a cold disk); the bits at least ${(((words * 4 + 9) * 100_000) / 1e6).toFixed(0)} MB at 100,000 notes`,
    );
  }
}

if (!values["time-only"]) {
  const readings: Reading[] = [await readE5(modelDir)];
  if (values.m3) readings.push(...(await readM3(values.m3)));
  for (const r of readings) for (const p of r.dim === 384 ? [LENGTH_PENALTY] : penalties) report(r, p);
  for (const r of readings) r.store.close();
}
if (values["time-at"]) timeAt(Number(values["time-at"]), values.m3 ? BGE_M3.dim : 384);
// The model's threads can keep the process alive after the last line (12 November 2026: half an
// hour at 90% of a core, holding the Mac's queue): the bench ends here.
process.exit(0);
