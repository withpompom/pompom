// Completion's quality check (docs/completion-plan.md, section 11, step 7), on
// fixtures/realistic-vault. Half the notes, chosen once by a fixed seed, are for tuning and the other
// half for the check, so the rules' numbers are never tuned on what they are judged on.
//
// Each replayed note is typed again paragraph by paragraph through `spell complete`, as the editor
// asks it: the note saved so far is in the vault (so its own words and links count, and the notes
// around it by nearness), the paragraph being typed is not. At every word end followed by a space a
// phrase may show; three letters into every word of three or more, a word, a name or a phrase's
// rest (a ghost on a word that ends there being wrong).
// A ghost is right when what was written next begins with it. Each replayed note goes again after
// it, so no replayed note is evidence for another.
//
// Usage: pnpm quality:completion [--tune] [--show word|name|phrase] [--rule name=value ...]
//   --tune   counts a quarter and replays another quarter, both from the tuning half
//   (default) counts the tuning half and replays the checking half: the check
// Writes only to the system temp folder; never point it at a real vault.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { COMMANDS, Context } from "@pompom/core";
import { Random } from "@pompom/testkit";
import { proseParagraphs } from "../packages/core/src/spell/phrases.ts";
import { COMPLETION_RULES } from "../packages/core/src/spell/rules.ts";

process.env.POMPOM_HOME = mkdtempSync(join(tmpdir(), "pompom-quality-home-"));
const args = process.argv.slice(2);
const tune = args.includes("--tune");
const show = args.includes("--show") ? args[args.indexOf("--show") + 1] : undefined;
// Other numbers for the rules, to try on the tuning half: --rule wordLead=3
for (const [i, a] of args.entries()) {
  if (a !== "--rule") continue;
  const [k, v] = (args[i + 1] ?? "").split("=");
  if (!k || !(k in COMPLETION_RULES) || !Number.isFinite(Number(v))) throw new Error(`no rule ${args[i + 1]}`);
  (COMPLETION_RULES as Record<string, number>)[k] = Number(v);
}
const source = join(import.meta.dirname, "../fixtures/realistic-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-quality-"));

/** The plan's marks (section 11): right at least, and shown at least this share of the places. */
const MARKS = {
  word: { right: 85, shown: 3 },
  name: { right: 85, shown: 0.5 },
  phrase: { right: 90, shown: 1 },
  // Chinese names from Pinyin (15.3): right of all shown, Latin words included (15.7: at least 90%);
  // the plan sets no share shown, so the share of known terms typed back is reported only.
  pinyin: { right: 90, shown: 0 },
} as const;

type Kind = "word" | "name" | "phrase" | "pinyin";
const tally = () => ({ shown: 0, right: 0 });

try {
  const full = new Context({ vault: source, cacheDir: join(work, "cache-full") });
  const notes = (
    full.index().db.prepare("select path from notes where path like '%.md' order by path").all() as {
      path: string;
    }[]
  ).map((r) => r.path);
  full.close();
  // The same halves as step 1's measuring (seed 20261103); the tuning half split again for --tune.
  const halves = new Random(20261103);
  const tuning: string[] = [];
  const checking: string[] = [];
  for (const p of notes) (halves.chance(0.5) ? tuning : checking).push(p);
  let counted = tuning;
  let replayed = checking;
  if (tune) {
    const quarters = new Random(20261104);
    counted = [];
    replayed = [];
    for (const p of tuning) (quarters.chance(0.5) ? counted : replayed).push(p);
  }

  const root = join(work, "vault");
  mkdirSync(root, { recursive: true });
  cpSync(join(source, "pompom.yaml"), join(root, "pompom.yaml"));
  for (const p of counted) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    cpSync(join(source, p), join(root, p));
  }
  const ctx = new Context({ vault: root, cacheDir: join(work, "cache"), client: "cli" });
  const index = ctx.index();
  const complete = COMMANDS.find((c) => c.name === "spell complete");
  if (!complete) throw new Error("no spell complete");
  const ask = async (start: string, note: string, line: number) => {
    // At most 200 characters, from a word's start, as the editor sends.
    let s = start;
    if (s.length > 200) {
      s = s.slice(-200);
      s = s.slice(s.indexOf(" ") + 1);
    }
    return (await complete.run(ctx, complete.input.parse({ start: s, note, next: true, line }))) as {
      rest?: string;
      kind?: Kind;
    };
  };

  const after = { word: tally(), name: tally(), phrase: tally(), pinyin: tally() };
  const letters = { word: tally(), name: tally(), phrase: tally(), pinyin: tally() };
  // Pinyin (15.3): the terms of the counted half, by length, and each one's keys (f full, i initials).
  const terms = new Set(
    (index.db.prepare("select distinct term from zh_terms").all() as { term: string }[]).map((r) => r.term),
  );
  const keysOf = index.db.prepare("select key, kind from zh_keys where term = ? order by kind, key");
  const typedBack = { f: 0, i: 0 };
  const pinyinBy = { f: tally(), i: tally() };
  let latinEnds = 0;
  let wordStarts = 0;
  let wordEnds = 0;
  let wrongShown = 0;
  const t0 = performance.now();
  for (const path of replayed) {
    const text = readFileSync(join(source, path), "utf8").normalize("NFC").replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    mkdirSync(dirname(join(root, path)), { recursive: true });
    for (const { prose, from } of proseParagraphs(text)) {
      // The note as saved before this paragraph was begun.
      writeFileSync(join(root, path), lines.slice(0, from - 1).join("\n"));
      index.syncFile(path);
      const judge = (got: { rest?: string; kind?: Kind }, at: number, into: Record<Kind, ReturnType<typeof tally>>) => {
        if (!got.rest || !got.kind) return;
        // Kinds this check does not judge (abbreviations, sequences, days) are left out.
        const t = into[got.kind];
        if (!t) return;
        t.shown++;
        if (prose.slice(at).toLowerCase().startsWith(got.rest.toLowerCase())) t.right++;
        else if (show === got.kind && wrongShown++ < 60)
          console.error(`[${got.kind}] "${prose.slice(Math.max(0, at - 30), at)}" + "${got.rest}"  but: "${prose.slice(at, at + 30)}"`);
      };
      for (const m of prose.matchAll(/\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]*/gu)) {
        const word = m[0];
        const at = m.index ?? 0;
        // Every word of three letters or more: the editor cannot know how long it will be.
        if ([...word].length >= 3) {
          wordStarts++;
          judge(await ask(prose.slice(0, at + 3), path, from), at + 3, letters);
        }
        const end = at + word.length;
        // Pinyin's place: a whole lowercase word, the caret just after it (a ghost here is wrong).
        if (/^[a-z]{3,16}$/.test(word)) {
          latinEnds++;
          const got = await ask(prose.slice(0, end), path, from);
          if (got.kind === "pinyin") {
            letters.pinyin.shown++;
            if (show === "pinyin" && wrongShown++ < 60)
              console.error(`[pinyin] "${prose.slice(Math.max(0, at - 30), end)}" became "${got.rest}"`);
          }
        }
        if (prose[end] === " " && end + 1 < prose.length) {
          wordEnds++;
          judge(await ask(prose.slice(0, end + 1), path, from), end + 1, after);
        }
      }
      // Each known term in the paragraph, once, typed back as its full Pinyin and its initials.
      const seen = new Set<string>();
      for (const m of prose.matchAll(/\p{Script=Han}+/gu)) {
        const run = [...m[0]];
        const base = m.index ?? 0;
        let off = 0;
        for (let i = 0; i < run.length; i++) {
          for (let n = 4; n >= 2; n--) {
            const term = run.slice(i, i + n).join("");
            if ([...term].length !== n || !terms.has(term) || seen.has(term)) continue;
            seen.add(term);
            const at = base + off;
            const keys = keysOf.all(term) as { key: string; kind: "f" | "i" }[];
            for (const kind of ["f", "i"] as const) {
              const k = keys.find((x) => x.kind === kind);
              if (!k) continue;
              typedBack[kind]++;
              const got = await ask(prose.slice(0, at) + k.key, path, from);
              if (got.kind !== "pinyin") continue;
              pinyinBy[kind].shown++;
              letters.pinyin.shown++;
              if (got.rest === term) {
                pinyinBy[kind].right++;
                letters.pinyin.right++;
              } else if (show === "pinyin" && wrongShown++ < 60)
                console.error(`[pinyin] "${k.key}" for ${term} became "${got.rest}"`);
            }
            break;
          }
          off += run[i]?.length ?? 1;
        }
      }
    }
    unlinkSync(join(root, path));
    index.syncFile(path);
  }
  const pct = (a: number, b: number) => (b ? (100 * a) / b : 0);
  console.log(`\nRules: ${JSON.stringify(COMPLETION_RULES)}`);
  console.log(
    `Completion quality, ${tune ? "tuning (a quarter counted, a quarter replayed)" : "the check (the tuning half counted, the checking half replayed)"}: ${counted.length} counted, ${replayed.length} replayed, ${wordStarts} word starts, ${wordEnds} word ends (${((performance.now() - t0) / 1000).toFixed(0)} s)`,
  );
  const row = (label: string, t: { shown: number; right: number }, at: number, where: string) =>
    console.log(
      `  ${label.padEnd(22)} ${String(t.shown).padStart(6)} shown at ${pct(t.shown, at).toFixed(2).padStart(5)}% of ${where}, right ${t.shown ? pct(t.right, t.shown).toFixed(1) : "-"}%`,
    );
  row("word", letters.word, wordStarts, "word starts");
  row("name", letters.name, wordStarts, "word starts");
  row("phrase, letters typed", letters.phrase, wordStarts, "word starts");
  row("phrase, after a space", after.phrase, wordEnds, "word ends");
  row("name, after a space", after.name, wordEnds, "word ends");
  row("pinyin, full", pinyinBy.f, typedBack.f, "terms typed back");
  row("pinyin, initials", pinyinBy.i, typedBack.i, "terms typed back");
  row("pinyin, Latin words", { shown: letters.pinyin.shown - pinyinBy.f.shown - pinyinBy.i.shown, right: 0 }, latinEnds, "lowercase word ends");
  const verdict = (kind: Kind, t: { shown: number; right: number }, at: number) => {
    const right = t.shown ? pct(t.right, t.shown) : 0;
    const shown = pct(t.shown, at);
    const ok = right >= MARKS[kind].right && shown >= MARKS[kind].shown;
    return `${kind} ${ok ? "meets" : "misses"} its marks (right ${right.toFixed(1)}% of ${MARKS[kind].right}%, shown ${shown.toFixed(2)}% of ${MARKS[kind].shown}%)`;
  };
  const sum = (a: { shown: number; right: number }, b: { shown: number; right: number }) => ({
    shown: a.shown + b.shown,
    right: a.right + b.right,
  });
  console.log(`  ${verdict("word", letters.word, wordStarts)}`);
  console.log(`  ${verdict("name", sum(letters.name, after.name), wordStarts)}`);
  console.log(`  ${verdict("phrase", after.phrase, wordEnds)}`);
  console.log(`  ${verdict("pinyin", letters.pinyin, typedBack.f + typedBack.i)}`);
  ctx.close();
} finally {
  rmSync(work, { recursive: true, force: true });
  rmSync(process.env.POMPOM_HOME as string, { recursive: true, force: true });
}
