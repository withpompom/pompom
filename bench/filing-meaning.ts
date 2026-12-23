// Filing by meaning's bench (docs/filing-meaning-plan.md, section 4): where bge-m3 alone would
// send each written daily passage, and the cut-off and margin that keep it right often enough.
//
// The passages (bench/filing-meaning/cases.json) are written into daily notes of a copy of the
// fixture vault, each passage's labels (the notes it could rightly go into, or none) settled before
// anything here is measured. The vault is read by `MeaningReader` into `meaning.db` with bge-m3, as
// the server reads it. For each passage: signals 1 to 3 first (`destinationsOf`, as the planner
// asks them), and a passage they place gets no meaning verdict; otherwise its pieces (at most 80
// tokens each, as search's) are embedded and the finder asked for the nearest notes, skipping every
// note that cannot receive (`receivers`). A note's score is the passage's best match among its
// pieces ("best") or the average over the passage's pieces ("avg"); the margin is the lead over the
// second note. The shortlist's top two are compared with an exhaustive scoring of every note.
//
// The cut-off and margin are set on one half and judged on the other (a day's passages, and a
// note's passages, on the same side), for each passage language. The bar (section 4): at least 8 in
// 10 Maybes right and at least 9 in 10 passages that belong nowhere left alone, with at least 30
// Maybes offered; fewer offered and that language stays off.
//
// Usage: pnpm bench:filing-meaning <bge-m3 folder> [vault] [--small] [--work <folder>]
//   [--cuts en>en:0.70:0.030,mixed>en:0.70:0.020]
// The vault defaults to fixtures/realistic-vault; never point it at a real vault. It is copied to
// the system temp folder; nothing else is written. `--small` keeps 30 notes: the labelled homes
// with the most passages; a passage whose homes are gone belongs nowhere there. With 3,000 passages
// "every labelled home" was most of the vault, so the small end was not checked (fourth run).
// `--cuts` judges given cut-offs and margins on every passage instead of tuning them: the fixture
// vault's own, checked at the small end. `--work` keeps
// the copy and its cache in that folder between runs, so the model reads only what changed (the
// whole fixture vault takes about 25 minutes on this Mac).
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { loadEmbedder } from "@pompom/ai";
import {
  BGE_M3,
  finderFrom,
  MeaningReader,
  MeaningStore,
  piecesOfPassage,
  SearchIndex,
  Vault,
} from "@pompom/core";
import { parseNoteAlone } from "../packages/core/src/markdown/parse.ts";
import { judge as judgeMeaning, meaningEligible } from "../packages/core/src/filing/meaning.ts";
import { passagesOf } from "../packages/core/src/filing/passages.ts";
import { receivers, topicsOf } from "../packages/core/src/filing/plan.ts";
import { destinationsOf } from "../packages/core/src/filing/signals.ts";

const args = process.argv.slice(2);
const small = args.includes("--small");
const workAt = args.indexOf("--work");
const work = workAt >= 0 ? args[workAt + 1] : undefined;
const cutsAt = args.indexOf("--cuts");
const cuts = cutsAt >= 0 ? (args[cutsAt + 1] ?? "").split(",").filter(Boolean) : undefined;
// Each as direction:cut-off:margin, such as en>en:0.70:0.030; anything else is refused.
if (cuts && (cuts.length === 0 || cuts.some((c) => !/^(en|zh|mixed)>(en|zh):[\d.]+:[\d.]+$/.test(c))))
  throw new Error("Give --cuts as en>en:0.70:0.030,mixed>en:0.70:0.020");
const [modelDir, vaultArg] = args.filter(
  (a, i) =>
    !a.startsWith("--") && (workAt < 0 || i !== workAt + 1) && (cutsAt < 0 || i !== cutsAt + 1),
);
if (!modelDir) throw new Error("Give bge-m3's folder.");
const source = vaultArg ?? join(import.meta.dirname, "../fixtures/realistic-vault");

interface Case {
  id: string;
  lang: "en" | "zh" | "mixed";
  text: string;
  /** The notes it could rightly go into; empty when it belongs nowhere. */
  labels: string[];
}
let cases = JSON.parse(
  readFileSync(join(import.meta.dirname, "filing-meaning/cases.json"), "utf8"),
) as Case[];

const h = (s: string) => createHash("sha256").update(s).digest()[0] as number;
// Held out: a labelled note's passages on one side, a passage that belongs nowhere by its id.
const halfOf = (c: Case) => (h(c.labels[0] ?? c.id) & 1 ? "tune" : "held");

const dir = work ?? mkdtempSync(join(tmpdir(), "pompom-filing-meaning-bench-"));
const root = join(dir, "vault");
const cache = join(dir, "cache");
rmSync(root, { recursive: true, force: true });
cpSync(source, root, { recursive: true });
mkdirSync(cache, { recursive: true });

if (small) {
  // 30 notes: the labelled homes with the most passages (then by path), Daily kept for the days.
  const count = new Map<string, number>();
  for (const c of cases) for (const l of c.labels) count.set(l, (count.get(l) ?? 0) + 1);
  const keep = new Set(
    [...count]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, 30)
      .map(([path]) => path),
  );
  cases = cases.map((c) => ({ ...c, labels: c.labels.filter((l) => keep.has(l)) }));
  const all: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith(".md")) all.push(relative(root, p));
    }
  };
  walk(root);
  const others = all.filter((p) => !keep.has(p) && !p.startsWith("Daily/")).sort();
  const want = Math.max(0, 30 - keep.size);
  for (const p of others.slice(0, want)) keep.add(p);
  for (const p of all) if (!keep.has(p) && !p.startsWith("Daily/")) rmSync(join(root, p));
}

// Days far from the fixture's own, ten passages a day, each half on days of its own.
const DAYS: Record<string, Case[]> = {};
for (const half of ["tune", "held"] as const) {
  const mine = cases.filter((c) => halfOf(c) === half);
  for (let i = 0; i < mine.length; i += 10) {
    const n = Object.keys(DAYS).length;
    const day = new Date(Date.UTC(2030, 0, 1 + n)).toISOString().slice(0, 10);
    DAYS[day] = mine.slice(i, i + 10);
  }
}
for (const [day, list] of Object.entries(DAYS))
  writeFileSync(join(root, `Daily/${day}.md`), `${list.map((c) => c.text).join("\n\n")}\n`);

const vault = new Vault(root);
const index = new SearchIndex(vault, cache);
index.sync();

const embedder = await loadEmbedder(
  {
    model: readFileSync(join(modelDir, "model_int8.onnx")),
    tokenizer: JSON.parse(readFileSync(join(modelDir, "tokenizer.json"), "utf8")),
    tokenizerConfig: JSON.parse(readFileSync(join(modelDir, "tokenizer_config.json"), "utf8")),
  },
  { record: BGE_M3 },
);
const store = new MeaningStore(cache);
const reader = new MeaningReader({ vault, store, embedder, post: () => {} });
const r0 = performance.now();
await reader.queueAll();
await reader.idle();
const answering = finderFrom(store);
const finder = answering.finder;
if (!finder || !answering.complete) throw new Error("The reading did not complete.");
console.log(
  `read ${store.paths(answering.gen).length} notes in ${((performance.now() - r0) / 1000).toFixed(0)} s`,
);

const propsOf = (path: string) => {
  try {
    return parseNoteAlone(path, readFileSync(join(root, path), "utf8")).properties ?? {};
  } catch {
    return undefined;
  }
};
const receives = receivers(index, propsOf);
const topics = topicsOf(index, (path) => {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return undefined;
  }
});
const skip = store
  .paths(answering.gen)
  .filter((p) => !receives(p).ok || p.startsWith("Daily/"));
// Every piece's vector, for an exhaustive scoring of every note: the finder's own second pass scores
// exactly only its first pass's shortlist, so asking it for more results checks nothing.
const skipSet = new Set(skip);
const everyPiece = (
  store.db
    .prepare(
      "select p.path as path, v.q as q, v.scale as scale from pieces p join vecs v on v.hash = p.hash and v.model = ? where p.gen = ?",
    )
    .all(answering.model, answering.gen) as { path: string; q: Buffer; scale: number }[]
)
  .filter((r) => !skipSet.has(r.path))
  .map((r) => ({
    path: r.path,
    q: new Int8Array(r.q.buffer.slice(r.q.byteOffset, r.q.byteOffset + r.q.byteLength)),
    scale: r.scale,
  }));
const exhaustive = (v: Float32Array) => {
  const best = new Map<string, number>();
  for (const x of everyPiece) {
    let s = 0;
    for (let d = 0; d < v.length; d++) s += (x.q[d] as number) * (v[d] as number);
    s *= x.scale;
    if (s > (best.get(x.path) ?? Number.NEGATIVE_INFINITY)) best.set(x.path, s);
  }
  return [...best].map(([path, score]) => ({ path, score })).sort((a, b) => b.score - a.score);
};
const cjk = (s: string) => (s.match(/[一-鿿]/g) ?? []).length;
const noteLang = new Map<string, "zh" | "en">();
const langOfNote = (p: string) => {
  let l = noteLang.get(p);
  if (!l) {
    const t = readFileSync(join(root, p), "utf8");
    l = cjk(t) * 2 > t.replace(/\s/g, "").length * 0.3 ? "zh" : "en";
    noteLang.set(p, l);
  }
  return l;
};

interface Row {
  c: Case;
  half: "tune" | "held";
  placed: boolean;
  short: boolean;
  /** Candidates, best first, by each way of scoring. */
  best: Array<{ path: string; score: number }>;
  avg: Array<{ path: string; score: number }>;
  exhaustiveSame: boolean;
}
const rows: Row[] = [];
const times: number[] = [];
const byText = new Map(cases.map((c) => [c.text.trim(), c]));
for (const day of Object.keys(DAYS)) {
  const from = `Daily/${day}.md`;
  const text = readFileSync(join(root, from), "utf8");
  const note = parseNoteAlone(from, text);
  for (const p of passagesOf(note, text).passages) {
    const c = byText.get(p.text.trim());
    if (!c) continue;
    const half = halfOf(c);
    const d = destinationsOf(p, from, topics, (x) => receives(x).ok);
    const placed = Boolean(d.to) || d.tied.length > 0;
    // The feature's own length rule (20 words or 40 Chinese characters), not search's.
    const short = !meaningEligible(p.text);
    if (placed || short) {
      rows.push({ c, half, placed, short, best: [], avg: [], exhaustiveSame: true });
      continue;
    }
    const s0 = performance.now();
    const pieces = piecesOfPassage(
      { text: p.text, heading: "", hash: "", line: p.line } as never,
      embedder.count,
    );
    const vecs = await embedder.embed(pieces.map((x) => x.text));
    // Timed: only what the card's path does, the embedding and the finder's shortlist.
    const shortlists = vecs.map((v) => finder.find(v, 20, skip));
    times.push(performance.now() - s0);
    const per = new Map<string, number[]>();
    let same = true;
    // The finder's top two against a true scoring of every piece: the same notes, the same
    // scores, so the margin it reports is the real one (Codex recheck, #5).
    const close = (a?: number, b?: number) =>
      a === undefined ? b === undefined : b !== undefined && Math.abs(a - b) <= 1e-4;
    for (const [i, v] of vecs.entries()) {
      const found = shortlists[i] ?? [];
      const every = exhaustive(v);
      for (const k of [0, 1])
        if (found[k]?.path !== every[k]?.path || !close(found[k]?.score, every[k]?.score))
          same = false;
      for (const f of finder.find(v, 100_000, skip)) {
        const list = per.get(f.path) ?? [];
        list.push(f.score);
        per.set(f.path, list);
      }
    }
    const rank = (fn: (xs: number[]) => number) =>
      [...per]
        .map(([path, xs]) => ({ path, score: fn(xs) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
    rows.push({
      c,
      half,
      placed,
      short,
      best: rank((xs) => Math.max(...xs)),
      avg: rank((xs) => xs.reduce((a, b) => a + b, 0) / vecs.length),
      exhaustiveSame: same,
    });
  }
}

const langs = ["en", "zh", "mixed"] as const;
type Way = "best" | "avg";
// One direction (decision 3): the passages of its language whose best candidate is a note of its
// note language; every other passage is another direction's to offer or leave.
const judge = (rs: Row[], way: Way, cut: number, margin: number, into?: "en" | "zh") => {
  let offered = 0;
  let right = 0;
  let nowhere = 0;
  let left = 0;
  let homes = 0;
  const dirs: Record<string, { offered: number; right: number }> = {};
  for (const r of rs) {
    if (r.placed || r.short) continue;
    const top = r[way][0];
    if (into && (!top || langOfNote(top.path) !== into)) continue;
    // Core's own verdict (filing/meaning.ts), so the bench measures the code that offers.
    const v = judgeMeaning(r[way], { version: "bench", cutoff: cut, margin }, true);
    const offer = v.kind === "home" ? v.path : undefined;
    if (r.c.labels.length === 0) {
      nowhere++;
      if (!offer) left++;
    } else homes++;
    if (offer) {
      offered++;
      const ok = r.c.labels.includes(offer);
      if (ok) right++;
      const dirKey = `${r.c.lang}→${langOfNote(offer)}`;
      const dd = (dirs[dirKey] ??= { offered: 0, right: 0 });
      dd.offered++;
      if (ok) dd.right++;
    }
  }
  return { offered, right, nowhere, left, homes, dirs };
};

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)}%` : "-");
const out: string[] = [];
if (cuts) {
  // Given cut-offs, judged on every passage (both halves): nothing here is tuned.
  out.push("\n## Given cut-offs, every passage, scored by best\n");
  out.push("| Direction | Cut-off | Margin | Offered | Right | Left alone | Homes found | Bar |");
  out.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const spec of cuts) {
    const [d = "", c = "", m = ""] = spec.split(":");
    const [lang, into] = d.split(">") as [(typeof langs)[number], "en" | "zh"];
    const j = judge(
      rows.filter((r) => r.c.lang === lang),
      "best",
      Number(c),
      Number(m),
      into,
    );
    const ok = j.right >= 0.8 * j.offered && j.left >= 0.9 * j.nowhere;
    out.push(
      `| ${d} | ${c} | ${m} | ${j.offered} | ${j.right} (${pct(j.right, j.offered)}) | ${j.left} of ${j.nowhere} (${pct(j.left, j.nowhere)}) | ${j.right} of ${j.homes} | ${ok ? "holds" : "fails"}${j.offered < 30 ? ` (${j.offered} offered, under 30)` : ""} |`,
    );
  }
}
for (const way of cuts ? [] : (["best", "avg"] as Way[])) {
  out.push(`\n## Scored by ${way}\n`);
  out.push("| Direction | Cut-off | Margin | Offered | Right | Left alone | Homes found | Bar |");
  out.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const [lang, into] of langs.flatMap((l) => (["en", "zh"] as const).map((n) => [l, n] as const))) {
    const tune = rows.filter((r) => r.half === "tune" && r.c.lang === lang);
    const held = rows.filter((r) => r.half === "held" && r.c.lang === lang);
    let pick: { cut: number; margin: number; right: number } | undefined;
    for (let cut = 0.3; cut <= 0.9; cut += 0.01)
      for (let margin = 0; margin <= 0.15; margin += 0.005) {
        const j = judge(tune, way, cut, margin, into);
        if (j.offered === 0 || j.right < 0.8 * j.offered || j.left < 0.9 * j.nowhere) continue;
        if (!pick || j.right > pick.right) pick = { cut, margin, right: j.right };
      }
    if (!pick) {
      out.push(`| ${lang}>${into} | - | - | - | - | - | - | none meets the bar on the tuning half |`);
      continue;
    }
    const j = judge(held, way, pick.cut, pick.margin, into);
    const bar =
      j.offered < 30
        ? `stays off (${j.offered} offered, under 30)`
        : j.right >= 0.8 * j.offered && j.left >= 0.9 * j.nowhere
          ? "pass"
          : "fail";
    out.push(
      `| ${lang}>${into} | ${pick.cut.toFixed(2)} | ${pick.margin.toFixed(3)} | ${j.offered} | ${j.right} (${pct(j.right, j.offered)}) | ${j.left} of ${j.nowhere} (${pct(j.left, j.nowhere)}) | ${j.right} of ${j.homes} | ${bar} |`,
    );
  }
}
const placed = rows.filter((r) => r.placed).length;
const short = rows.filter((r) => r.short).length;
const asked = rows.filter((r) => !r.placed && !r.short);
const differ = asked.filter((r) => !r.exhaustiveSame).length;
const at = (xs: number[], q: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))] ?? 0;
console.log(
  `\n${cases.length} passages (${small ? "small vault" : "fixture vault"}): ${placed} placed by links, tags or names, ${short} too short, ${asked.length} asked of meaning`,
);
console.log(
  `shortlist and exhaustive scoring differ on the top two for ${differ} of ${asked.length}`,
);
console.log(
  `one passage (embedding and finder): median ${at(times, 0.5).toFixed(0)} ms, p95 ${at(times, 0.95).toFixed(0)} ms`,
);
console.log(out.join("\n"));
writeFileSync(
  join(import.meta.dirname, `filing-meaning/last-run${small ? "-small" : ""}.json`),
  JSON.stringify(
    rows.map((r) => ({
      id: r.c.id,
      half: r.half,
      placed: r.placed,
      short: r.short,
      labels: r.c.labels,
      best: r.best.slice(0, 3),
      avg: r.avg.slice(0, 3),
    })),
    null,
    1,
  ),
);

reader.stop();
store.close();
await embedder.close();
if (!work) rmSync(dir, { recursive: true, force: true });
