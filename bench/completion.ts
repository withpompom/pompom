// Completion, step 1 (docs/completion-plan.md, section 13): measures the prototype of phrases per
// paragraph (packages/core/src/spell/phrases.ts) before the rest is built on it.
//
// On generated vaults: counting a note's phrases (ms per note, rows per note, heap per note); a
// context's counts for 200 notes (the note, its links both ways, the last 14 daily notes, to the
// 60,000-word cap), cold (files read and counted) and warm (each note's counts already held), with
// the heap a context holds; the next words over 1,000 lookups; and words weighted by nearness as
// the index's spellPrefix gives them (step 4), over 1,000 starts.
//
// On fixtures/realistic-vault: how many ghosts of each kind (word, name, phrase) the real rules can
// reach, half the notes (by a fixed seed) for counting and the other half replayed as if typed.
//
// Usage: pnpm bench:completion [1000,10000,100000] [--no-realistic]
// Writes only to the system temp folder; never point it at a real vault.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { COMMANDS, Context, type SearchIndex } from "@pompom/core";
import { generateVault, Random } from "@pompom/testkit";
import {
  addParagraph,
  type ContextCounts,
  contextCounts,
  nextWords,
  notePhrases,
  type ParagraphPhrases,
  paragraphPhrases,
  proseParagraphs,
  runsOf,
} from "../packages/core/src/spell/phrases.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const heap = () => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};

process.env.POMPOM_HOME = mkdtempSync(join(tmpdir(), "pompom-completion-home-"));
const args = process.argv.slice(2);
const sizes = (args.find((a) => /^\d/.test(a)) ?? "1000,10000,100000").split(",").map(Number);
const realistic = !args.includes("--no-realistic");
const CONTEXTS = 200;
const LOOKUPS = 1000;
const SAMPLE = 2000;
const CAP = 60_000;

const q = (xs: number[], p: number) =>
  xs.length ? ([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] as number) : 0;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const ms = (xs: number[]) =>
  `avg ${avg(xs).toFixed(2)}  p50 ${q(xs, 0.5).toFixed(2)}  p95 ${q(xs, 0.95).toFixed(2)}  max ${Math.max(0, ...xs).toFixed(2)} ms`;
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const rowsOf = (ps: ParagraphPhrases[]) => ps.reduce((a, p) => a + p.counts.size, 0);
const wordsOf = (ps: ParagraphPhrases[]) => ps.reduce((a, p) => a + p.words, 0);

/** The notes of a note's context, nearest first, by section 3: ids and paths, no duplicates. */
function contextPaths(index: SearchIndex, path: string): string[] {
  const db = index.db;
  const row = db.prepare("select id, day from notes where path = ?").get(path) as
    | { id: number; day: string | null }
    | undefined;
  if (!row) return [];
  const out = [path];
  const add = (p: string) => {
    if (!out.includes(p)) out.push(p);
  };
  const linked = (id: number) =>
    (
      db
        .prepare(
          `select path from (
             select l.dest path from links l where l.src = ? and l.dest like '%.md'
             union select n.path from links l join notes n on n.id = l.src where l.dest = (select path from notes where id = ?)
           ) join notes using (path) order by path`,
        )
        .all(id, id) as { path: string }[]
    ).map((r) => r.path);
  const days = (
    db
      .prepare("select id, path from notes where day is not null and path != ? order by day desc limit 14")
      .all(path) as { id: number; path: string }[]
  );
  if (row.day) {
    // A daily note: the last 14 days and the notes they link to (section 3).
    for (const p of linked(row.id)) add(p);
    for (const d of days) add(d.path);
    for (const d of days) for (const p of linked(d.id)) add(p);
  } else {
    for (const p of linked(row.id)) add(p);
    for (const d of days) add(d.path);
  }
  return out;
}

/** Each path's phrases, read and counted, until the cap: the cold path. */
function* coldNotes(root: string, paths: string[], bytes: { n: number }) {
  for (const p of paths) {
    const text = readFileSync(join(root, p), "utf8");
    bytes.n += Buffer.byteLength(text);
    yield notePhrases(text);
  }
}

async function generated(n: number) {
  const work = mkdtempSync(join(tmpdir(), `pompom-completion-${n}-`));
  const root = join(work, "vault");
  try {
    generateVault({ out: root, notes: n, seed: 1 });
    const ctx = new Context({ vault: root, cacheDir: join(work, "cache") });
    const t0 = performance.now();
    const index = ctx.index();
    console.error(`[bench] ${n}: vault and index ready (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
    const all = (index.db.prepare("select path from notes where path like '%.md' order by path").all() as {
      path: string;
    }[]).map((r) => r.path);
    const rng = new Random(7);

    // 1. A note's phrases: read, parsed and counted, on a sample.
    const sample = all.length <= SAMPLE ? all : Array.from({ length: SAMPLE }, () => rng.pick(all));
    const per: number[] = [];
    const rows: number[] = [];
    const words: number[] = [];
    const held: ParagraphPhrases[][] = [];
    const before = heap();
    for (const p of sample) {
      const text = readFileSync(join(root, p), "utf8");
      const t = performance.now();
      const ps = notePhrases(text);
      per.push(performance.now() - t);
      rows.push(rowsOf(ps));
      words.push(wordsOf(ps));
      held.push(ps);
    }
    const heldBytes = heap() - before;
    console.log(`\n${n} notes`);
    console.log(`  notePhrases per note      ${ms(per)}`);
    console.log(
      `  rows per note             avg ${avg(rows).toFixed(0)}  p95 ${q(rows, 0.95)}  max ${Math.max(...rows)}; words avg ${avg(words).toFixed(0)}`,
    );
    console.log(
      `  heap per note held        ${(heldBytes / sample.length / 1024).toFixed(1)} KB (${sample.length} notes: ${mb(heldBytes)}); all ${all.length}: ~${mb((heldBytes / sample.length) * all.length)}`,
    );
    held.length = 0;

    // 2. Contexts, cold then warm, for 200 notes.
    const chosen = Array.from({ length: Math.min(CONTEXTS, all.length) }, () => rng.pick(all));
    const cold: number[] = [];
    const warm: number[] = [];
    const sizesOf: { words: number; notes: number; bytes: number; contexts: number }[] = [];
    const cache = new Map<string, ParagraphPhrases[]>();
    const built: { path: string; counts: ContextCounts }[] = [];
    for (const path of chosen) {
      const t = performance.now();
      const paths = contextPaths(index, path);
      const bytes = { n: 0 };
      contextCounts(coldNotes(root, paths, bytes), CAP);
      cold.push(performance.now() - t);
      // Each note's counts held, as the worker would hold them, for the warm path.
      for (const p of paths) if (!cache.has(p)) cache.set(p, notePhrases(readFileSync(join(root, p), "utf8")));
      const w = performance.now();
      const paths2 = contextPaths(index, path);
      const counts2 = contextCounts(
        paths2.map((p) => cache.get(p) as ParagraphPhrases[]),
        CAP,
      );
      warm.push(performance.now() - w);
      sizesOf.push({ words: counts2.words, notes: counts2.notes, bytes: bytes.n, contexts: counts2.byContext.size });
      if (built.length < 50) built.push({ path, counts: counts2 });
    }
    console.log(`  context cold (read+count) ${ms(cold)}`);
    console.log(`  context warm (sum held)   ${ms(warm)}`);
    const cw = sizesOf.map((s) => s.words);
    const cn = sizesOf.map((s) => s.notes);
    const cb = sizesOf.map((s) => s.bytes);
    console.log(
      `  context size              words avg ${avg(cw).toFixed(0)} max ${Math.max(...cw)}; notes avg ${avg(cn).toFixed(1)} max ${Math.max(...cn)}; Markdown read avg ${(avg(cb) / 1024).toFixed(0)} KB max ${(Math.max(...cb) / 1024).toFixed(0)} KB`,
    );
    // The heap one context holds: a few built again and kept, measured together.
    const h0 = heap();
    const kept = built.slice(0, 20).map((b) => contextCounts(contextPaths(index, b.path).map((p) => cache.get(p) as ParagraphPhrases[]), CAP));
    const perContext = (heap() - h0) / kept.length;
    kept.length = 0;
    const cacheRows = [...cache.values()].reduce((a, ps) => a + rowsOf(ps), 0);
    console.log(
      `  heap per context          ${mb(perContext)}; the ${cache.size} notes' counts behind ${chosen.length} contexts: ${cacheRows} rows`,
    );

    // 3. The next words, over 1,000 lookups at word ends of the contexts' own notes.
    const look: number[] = [];
    let shown = 0;
    for (let i = 0; i < LOOKUPS; i++) {
      const b = rng.pick(built);
      const runs = runsOf(readFileSync(join(root, b.path), "utf8").replace(/^---[\s\S]*?---/, ""));
      const run = runs.length ? rng.pick(runs) : [];
      const k = rng.int(1, Math.max(1, run.length));
      const t = performance.now();
      const got = nextWords(b.counts, run.slice(0, k));
      look.push(performance.now() - t);
      if (got.length) shown++;
    }
    console.log(`  nextWords                 ${ms(look)}  (${shown} of ${LOOKUPS} showed a ghost)`);

    // 4. Words weighted by nearness, as a pause asks for them: the note's context (phraseContext)
    // and the index's spellPrefix (each word's totals, then the context's and the note's rows by
    // their key), over 1,000 three-letter starts drawn as often as notes use them, so "the" and
    // "tha" come up as they do in writing.
    const near: number[] = [];
    const starts = (
      index.db
        .prepare("select wk from spell_words where length(wk) >= 3 order by random() limit 5000")
        .all() as { wk: string }[]
    ).map((r) => r.wk.slice(0, 3));
    for (let i = 0; i < LOOKUPS && starts.length; i++) {
      const b = rng.pick(built);
      const t = performance.now();
      const context = index.phraseContext(b.path, false).map((m) => m.path);
      index.spellPrefix(rng.pick(starts), false, 30, { note: b.path, context });
      near.push(performance.now() - t);
    }
    console.log(`  words by nearness         ${ms(near)}`);

    // 5. Schema 21 to 22 once, on this index: each word's totals worked out from its rows.
    for (const t of ["ins", "del", "upd"]) index.db.exec(`drop trigger if exists spell_total_${t}`);
    index.db.exec("drop table spell_total; drop table spell_total_pub");
    index.db.prepare("update meta set v = '21' where k = 'schema'").run();
    ctx.close();
    const m0 = performance.now();
    const again = new Context({ vault: root, cacheDir: join(work, "cache") });
    again.index();
    const migrated = performance.now() - m0;
    console.log(`  21 to 22 on opening       ${migrated.toFixed(0)} ms (with the open and a sync)`);
    again.close();
    // The same open and sync at 22, so the migration's own share is the difference (step 7).
    const o0 = performance.now();
    const plain = new Context({ vault: root, cacheDir: join(work, "cache") });
    plain.index();
    const opened = performance.now() - o0;
    plain.close();
    console.log(
      `  opening at 22             ${opened.toFixed(0)} ms (warm); the migration's own share at most ${(migrated - opened).toFixed(0)} ms`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Reachable ghosts on the realistic vault: half counted, half replayed as typed. */
async function reachable() {
  const source = join(import.meta.dirname, "../fixtures/realistic-vault");
  const work = mkdtempSync(join(tmpdir(), "pompom-completion-real-"));
  try {
    // The whole vault indexed once, to list notes, days and links.
    const full = new Context({ vault: source, cacheDir: join(work, "cache-full") });
    const fi = full.index();
    const notes = (fi.db.prepare("select path from notes where path like '%.md' order by path").all() as {
      path: string;
    }[]).map((r) => r.path);
    const rng = new Random(20261103);
    const tune = new Set<string>();
    const check: string[] = [];
    for (const p of notes) (rng.chance(0.5) ? tune.add(p) : check.push(p));
    // The counted half as a vault of its own, for the word and name tables.
    const half = join(work, "tune");
    mkdirSync(half, { recursive: true });
    cpSync(join(source, "pompom.yaml"), join(half, "pompom.yaml"));
    for (const p of tune) {
      mkdirSync(dirname(join(half, p)), { recursive: true });
      cpSync(join(source, p), join(half, p));
    }
    const tctx = new Context({ vault: half, cacheDir: join(work, "cache-tune") });
    const ti = tctx.index();
    const complete = COMMANDS.find((c) => c.name === "spell complete");
    if (!complete) throw new Error("no spell complete");
    const ask = async (start: string) =>
      ((await complete.run(tctx, complete.input.parse({ start }))) as { rest?: string }).rest;
    const phrases = new Map<string, ParagraphPhrases[]>();
    const of = (p: string) => {
      let got = phrases.get(p);
      if (!got) {
        got = notePhrases(readFileSync(join(source, p), "utf8"));
        phrases.set(p, got);
      }
      return got;
    };
    const tally = {
      word: { shown: 0, right: 0, at: 0 },
      name: { shown: 0, right: 0, at: 0 },
      phrase: { shown: 0, right: 0, at: 0 },
    };
    const t0 = performance.now();
    let shownWrong = 0;
    for (const path of check) {
      // Phrases: the context from the counted half (the note's links both ways, the last 14 days),
      // then the note's own paragraphs added as each is finished; the caret's paragraph never.
      const around = contextPaths(fi, path).filter((p) => tune.has(p));
      const counts = contextCounts(around.map(of), CAP);
      const text = readFileSync(join(source, path), "utf8");
      for (const { prose: para, hash } of proseParagraphs(text)) {
        for (const run of runsOf(para)) {
          for (let k = 0; k < run.length; k++) {
            // A word end: a phrase ghost after the space?
            if (k < run.length - 1) {
              tally.phrase.at++;
              const got = nextWords(counts, run.slice(0, k + 1));
              if (got.length) {
                tally.phrase.shown++;
                if (got.every((w, j) => run[k + 1 + j] === w)) tally.phrase.right++;
              }
            }
          }
        }
        // Words and names, three letters into each word long enough to complete.
        for (const m of para.matchAll(/\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]*/gu)) {
          const word = m[0];
          if ([...word].length < 6) continue;
          const at = m.index ?? 0;
          const before = para.slice(Math.max(0, at - 40), at).match(/(?:[\p{Script=Latin}\p{M}\p{N}]+ ){0,3}$/u)?.[0] ?? "";
          const start = before + word.slice(0, 3);
          const rest = await ask(start);
          const alone = before ? await ask(word.slice(0, 3)) : rest;
          const kind = before && rest !== undefined && rest !== alone ? "name" : "word";
          // Both kinds are judged over every word start, as the plan's thresholds are.
          tally.word.at++;
          tally.name.at++;
          if (rest !== undefined) {
            tally[kind].shown++;
            const after = para.slice(at + 3);
            if (after.startsWith(rest)) tally[kind].right++;
            else if (process.env.COMPLETION_SHOW === kind && shownWrong++ < 40)
              console.error(`[${kind}] "${start}" + "${rest}"  but: "${para.slice(at, at + 40)}"`);
          }
        }
        // The paragraph, once finished, joins the note's counts (section 2: the caret's own never).
        const p = paragraphPhrases(para, hash);
        if (p) addParagraph(counts, p);
      }
    }
    console.log(
      `\nRealistic vault: ${notes.length} notes, ${tune.size} counted, ${check.length} replayed (${((performance.now() - t0) / 1000).toFixed(0)} s)`,
    );
    for (const [kind, t] of Object.entries(tally))
      console.log(
        `  ${kind.padEnd(7)} ghosts ${String(t.shown).padStart(6)}  right ${t.shown ? ((100 * t.right) / t.shown).toFixed(1) : "-"}%  shown at ${t.at ? ((100 * t.shown) / t.at).toFixed(2) : "-"}% of ${t.at} ${kind === "phrase" ? "word ends" : "word starts"}`,
      );
    full.close();
    tctx.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

for (const n of sizes) await generated(n);
if (realistic) await reachable();
rmSync(process.env.POMPOM_HOME, { recursive: true, force: true });
