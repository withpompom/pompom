// Completion, step 8 (docs/completion-plan.md, sections 15.7 and 15.8): measures the facts' tables
// (tags, properties, Chinese terms and their Pinyin keys, words in capitals, abbreviations) and
// the background fill that works them out for an index made before they existed.
//
// On generated vaults: the full build with the facts and its share; the tables' rows and bytes;
// the fill from empty (total time, the longest single request, which is what a save may wait);
// an interrupted fill taken up again and checked against a count from scratch; a tag menu's
// lookup by one and two letters; and a change of `private_tags` putting a tag in most notes private.
//
// On fixtures/realistic-vault: the Chinese terms that qualify (three uses in two notes, or a note's
// name), how often two of them share a key (and so how often the winner test stays silent), a
// sample of names with their readings for a person to look at, and the abbreviations found.
//
// Usage: pnpm bench:facts [1000,10000,100000] [--no-realistic]
// Writes only to the system temp folder; never point it at a real vault.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, type SearchIndex } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
import Database from "better-sqlite3";
import { parseNote } from "../packages/core/src/markdown/parse.ts";
import { noteFacts } from "../packages/core/src/search/facts.ts";
import { pinyinKeys } from "../packages/core/src/spell/pinyin.ts";

process.env.POMPOM_HOME = mkdtempSync(join(tmpdir(), "pompom-facts-home-"));
const args = process.argv.slice(2);
const sizes = (args.find((a) => /^\d/.test(a)) ?? "1000,10000,100000").split(",").map(Number);
const realistic = !args.includes("--no-realistic");

const q = (xs: number[], p: number) =>
  xs.length
    ? ([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] as number)
    : 0;
const ms = (xs: number[]) =>
  `p50 ${q(xs, 0.5).toFixed(2)}  p95 ${q(xs, 0.95).toFixed(2)}  max ${Math.max(0, ...xs).toFixed(2)} ms`;
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const TABLES = [
  "note_tags",
  "tag_totals",
  "note_props",
  "prop_totals",
  "zh_terms",
  "zh_totals",
  "zh_keys",
  "zh_block",
  "abbrevs",
  "abbrev_totals",
  "facts_filled",
];

function sizes_(db: Database.Database) {
  let bytes: Map<string, number> | undefined;
  try {
    bytes = new Map(
      (
        db.prepare("select name, sum(pgsize) b from dbstat group by name").all() as {
          name: string;
          b: number;
        }[]
      ).map((r) => [r.name, r.b]),
    );
  } catch {
    bytes = undefined;
  }
  let total = 0;
  const all = bytes ? [...bytes.values()].reduce((a, b) => a + b, 0) : 0;
  for (const t of TABLES) {
    const n = (db.prepare(`select count(*) n from ${t}`).get() as { n: number }).n;
    const idx = bytes
      ? [...bytes].filter(([k]) => k === t || k.startsWith(`${t}_`) || k.startsWith(`sqlite_autoindex_${t}`))
      : [];
    const b = idx.reduce((a, [, v]) => a + v, 0);
    total += b;
    console.log(`    ${t.padEnd(14)} ${String(n).padStart(9)} rows  ${bytes ? mb(b) : "?"}`);
  }
  if (bytes) console.log(`    facts in all   ${mb(total)} of the index's ${mb(all)}`);
}

/** As an index made before the facts' tables: drop them and their version. */
function forget(file: string) {
  const w = new Database(file);
  for (const t of TABLES) w.exec(`drop table if exists ${t}`);
  w.exec("delete from meta where k = 'facts'");
  w.close();
}

function fillAll(index: SearchIndex, stopAfter = Number.POSITIVE_INFINITY) {
  const each: number[] = [];
  let left = 1;
  let filled = 0;
  const t0 = performance.now();
  while (left > 0 && filled < stopAfter) {
    const t = performance.now();
    const r = index.fillFacts({ ms: 40 });
    each.push(performance.now() - t);
    left = r.left;
    filled += r.filled;
    if (r.swept && r.filled === 0) break;
  }
  return { total: performance.now() - t0, each, filled, left };
}

function scratchAgrees(db: Database.Database): boolean {
  const a = db
    .prepare(
      "select part, tag, count(*) n, sum(pub) p from note_tags group by part, tag order by part, tag",
    )
    .all();
  const b = db.prepare("select part, tag, notes n, pub_notes p from tag_totals order by part, tag").all();
  const c = db
    .prepare(
      "select term, count(*) n, sum(pub) p, sum(uses) u from zh_terms group by term order by term",
    )
    .all();
  const d = db.prepare("select term, notes n, pub_notes p, uses u from zh_totals order by term").all();
  return JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(c) === JSON.stringify(d);
}

async function generated(n: number) {
  const work = mkdtempSync(join(tmpdir(), `pompom-facts-${n}-`));
  const root = join(work, "vault");
  try {
    generateVault({ out: root, notes: n, seed: 1 });
    const cache = join(work, "cache");
    const file = join(cache, "index.db");
    let t0 = performance.now();
    let ctx = new Context({ vault: root, cacheDir: cache });
    let index = ctx.index();
    console.log(`\n${n} notes`);
    console.log(`  full build with the facts: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    sizes_(index.db);
    // The facts' share of indexing one note: parsing alone, then the facts from the parsed note.
    const paths = (index.db.prepare("select path from notes order by id limit 2000").all() as { path: string }[]).map(
      (r) => r.path,
    );
    const parse: number[] = [];
    const fact: number[] = [];
    for (const p of paths) {
      const text = readFileSync(join(root, p), "utf8");
      let t = performance.now();
      const note = parseNote(p, text);
      parse.push(performance.now() - t);
      t = performance.now();
      noteFacts(note);
      fact.push(performance.now() - t);
    }
    console.log(`  per note: parsing ${ms(parse)}; the facts ${ms(fact)}`);
    ctx.close();

    // The fill from empty, as the first open of an older index would start it.
    forget(file);
    ctx = new Context({ vault: root, cacheDir: cache });
    index = ctx.index();
    const f = fillAll(index);
    console.log(
      `  fill from empty: ${(f.total / 1000).toFixed(1)} s, ${f.filled} notes, ${f.each.length} requests; each request ${ms(f.each)}`,
    );

    // Interrupted at half, taken up by a new connection, then checked against a count from scratch.
    ctx.close();
    forget(file);
    ctx = new Context({ vault: root, cacheDir: cache });
    index = ctx.index();
    const half = fillAll(index, Math.floor(n / 2));
    ctx.close();
    ctx = new Context({ vault: root, cacheDir: cache });
    index = ctx.index();
    const rest = fillAll(index);
    const p = index.factsProgress();
    console.log(
      `  interrupted at ${half.filled}, taken up: ${rest.filled} more, ${p.filled} of ${p.notes} filled; totals agree with a count from scratch: ${scratchAgrees(index.db)}`,
    );

    // A tag menu's lookup by prefix, as step 10 will ask it: the most used first, eight at most.
    const look = index.db.prepare(
      "select tag, notes from tag_totals where part >= ? and part < ? order by notes desc limit 8",
    );
    const lookPub = index.db.prepare(
      "select tag, pub_notes from tag_totals where part >= ? and part < ? and pub_notes > 0 order by pub_notes desc limit 8",
    );
    const starts = [..."abcdefghijklmnopqrstuvwxyz"].flatMap((a) => [a, `${a}e`, `${a}o`]);
    const t1: number[] = [];
    const t2: number[] = [];
    for (let r = 0; r < 5; r++)
      for (const s of starts) {
        const end = s.slice(0, -1) + String.fromCharCode(s.charCodeAt(s.length - 1) + 1);
        let t = performance.now();
        look.all(s, end);
        t1.push(performance.now() - t);
        t = performance.now();
        lookPub.all(s, end);
        t2.push(performance.now() - t);
      }
    const top = index.db.prepare("select part, notes from tag_totals order by notes desc limit 1").get() as
      | { part: string; notes: number }
      | undefined;
    console.log(`  tag menu by prefix: ${ms(t1)}; public only ${ms(t2)}; most used tag ${top?.part} in ${top?.notes} notes`);

    // That tag made private in settings: every note holding it changes side at once.
    if (top) {
      writeFileSync(join(root, "pompom.yaml"), `version: 1\nprivate_tags: [${top.part.split("/")[0]}]\n`);
      t0 = performance.now();
      index.sync();
      console.log(
        `  private_tags gains "${top.part.split("/")[0]}": sync ${((performance.now() - t0) / 1000).toFixed(2)} s; totals agree: ${scratchAgrees(index.db)}`,
      );
    }
    ctx.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function realisticVault() {
  const work = mkdtempSync(join(tmpdir(), "pompom-facts-real-"));
  try {
    const source = join(import.meta.dirname, "../fixtures/realistic-vault");
    const ctx = new Context({ vault: source, cacheDir: join(work, "cache") });
    const t0 = performance.now();
    const index = ctx.index();
    const db = index.db;
    console.log(`\nrealistic vault: ${index.noteCount()} notes, built in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    sizes_(db);
    const terms = db
      .prepare("select term, uses, notes, named from zh_totals where (uses >= 3 and notes >= 2) or named > 0")
      .all() as { term: string; uses: number; notes: number; named: number }[];
    const all = (db.prepare("select count(*) n from zh_totals").get() as { n: number }).n;
    console.log(`  Chinese terms: ${all} seen, ${terms.length} qualify (three uses in two notes, or a note's name)`);
    const ok = new Set(terms.map((t) => t.term));
    const keys = db.prepare("select key, kind, term from zh_keys").all() as {
      key: string;
      kind: string;
      term: string;
    }[];
    const byKey = new Map<string, Set<string>>();
    for (const k of keys)
      if (ok.has(k.term)) {
        const id = `${k.kind}:${k.key}`;
        const s = byKey.get(id) ?? new Set();
        s.add(k.term);
        byKey.set(id, s);
      }
    for (const kind of ["i", "f"]) {
      const ks = [...byKey].filter(([id]) => id.startsWith(`${kind}:`));
      const shared = ks.filter(([, s]) => s.size > 1);
      // A term is silent by a key when another qualifying term has that key too.
      const silent = new Set<string>();
      for (const [, s] of shared) for (const t of s) silent.add(t);
      const termsWith = new Set(ks.flatMap(([, s]) => [...s]));
      console.log(
        `  ${kind === "i" ? "initials" : "full Pinyin"}: ${ks.length} keys, ${shared.length} shared by two or more terms; ${silent.size} of ${termsWith.size} terms share at least one such key`,
      );
      for (const [id, s] of shared.slice(0, 8)) console.log(`      ${id}  ${[...s].join(" ")}`);
    }
    console.log("  a sample of terms, most used first, with their keys:");
    for (const t of [...terms].sort((a, b) => b.uses - a.uses).slice(0, 25))
      console.log(
        `      ${t.term} (${t.uses} uses, ${t.notes} notes${t.named ? ", a name" : ""}): ${pinyinKeys(t.term, { person: true })
          .map((k) => k.key)
          .join(" ")}`,
      );
    const abbrevs = db
      .prepare("select short, long, uses, notes from abbrev_totals order by uses desc")
      .all() as { short: string; long: string; uses: number; notes: number }[];
    console.log(`  abbreviations found: ${abbrevs.length} (short and long pairs); for a person to read in step 12:`);
    for (const a of abbrevs.slice(0, 40)) console.log(`      ${a.short} = ${a.long} (${a.uses} uses, ${a.notes} notes)`);
    ctx.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

for (const n of sizes) await generated(n);
if (realistic) await realisticVault();
