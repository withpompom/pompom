// Search by meaning on a real-shaped vault (docs/search-by-meaning-plan.md, step 10), through the
// production code: the fixture vault and each of the 150 cases' Chinese and English notes are read
// by `MeaningReader` into `meaning.db` with bge-m3, then each case's searches are asked as the
// server asks them (`cutToTokens` to the search's limit, one embedding, `finderFrom(store).finder`).
//
// Counted as step 1 counted: whether the case's note is in the top 5, its twin in the other
// language left out (so it never pushes the note down); the 90 cases written first and the 60 held
// back are given apart too. Gates (section 12): English short search to the Chinese note at least
// 44 of 150, Chinese short search to the English note at least 38. Also the reading speed, one
// search's time (median and p95, embedding and finder together, and the finder alone) and the
// process's peak memory.
//
// Usage: pnpm bench:meaning <bge-m3 folder> [vault]
// The folder holds model_int8.onnx, tokenizer.json and tokenizer_config.json. The vault defaults
// to fixtures/realistic-vault; never point it at a real vault. It is copied to the system temp
// folder with the cases' notes added; nothing else is written.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEmbedder } from "@pompom/ai";
import {
  BGE_M3,
  cutToTokens,
  finderFrom,
  MeaningReader,
  MeaningStore,
  SEARCH_TOKENS,
  Vault,
} from "@pompom/core";

const [modelDir, vaultArg] = process.argv.slice(2);
if (!modelDir) throw new Error("Give bge-m3's folder.");
const source = vaultArg ?? join(import.meta.dirname, "../fixtures/realistic-vault");

interface Case {
  id: number;
  en_short: string;
  zh_short: string;
  en_sentence: string;
  zh_passage: string;
  en_passage: string;
  heldOut?: boolean;
}
const cases = JSON.parse(
  readFileSync(join(import.meta.dirname, "meaning-cases.json"), "utf8"),
) as Case[];

const dir = mkdtempSync(join(tmpdir(), "pompom-meaning-bench-"));
const root = join(dir, "vault");
const cache = join(dir, "cache");
cpSync(source, root, { recursive: true });
mkdirSync(join(root, "cases"), { recursive: true });
mkdirSync(cache);
const noteOf = (c: Case, lang: "zh" | "en") => `cases/case-${c.id}-${lang}.md`;
for (const c of cases) {
  writeFileSync(join(root, noteOf(c, "zh")), `${c.zh_passage}\n`);
  writeFileSync(join(root, noteOf(c, "en")), `${c.en_passage}\n`);
}

const load = () =>
  loadEmbedder(
    {
      model: readFileSync(join(modelDir, "model_int8.onnx")),
      tokenizer: JSON.parse(readFileSync(join(modelDir, "tokenizer.json"), "utf8")),
      tokenizerConfig: JSON.parse(readFileSync(join(modelDir, "tokenizer_config.json"), "utf8")),
    },
    { record: BGE_M3 },
  );

const t0 = performance.now();
const embedder = await load();
console.log(`model loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s (${embedder.reader})`);

const store = new MeaningStore(cache);
let pieces = 0;
let notes = 0;
// Counted at the model: every piece the reader asks it for.
const counted = {
  reader: embedder.reader,
  count: embedder.count,
  embed: (texts: string[]) => {
    pieces += texts.length;
    return embedder.embed(texts);
  },
};
const reader = new MeaningReader({
  vault: new Vault(root),
  store,
  embedder: counted,
  post: (e) => {
    if (e.type === "progress") notes = e.read;
  },
});
const r0 = performance.now();
await reader.queueAll();
await reader.idle();
const readSecs = (performance.now() - r0) / 1000;
const answering = finderFrom(store);
const finder = answering.finder;
if (!finder || !answering.complete) throw new Error("The reading did not complete.");
console.log(
  `read ${store.paths(answering.gen).length} notes (${notes || "?"} by the reader's count), ${pieces} pieces, in ${readSecs.toFixed(0)} s: ${(pieces / readSecs).toFixed(1)} pieces a second; ${reader.failed} failed`,
);

const search = async (text: string) => {
  const [v] = await embedder.embed([cutToTokens(embedder.count, text, SEARCH_TOKENS)]);
  if (!v) throw new Error("No vector.");
  return v;
};

const times: number[] = [];
const findTimes: number[] = [];
type Task = { name: string; query: (c: Case) => string; want: "zh" | "en"; gate?: number };
const TASKS: Task[] = [
  { name: "English short search, Chinese note", query: (c) => c.en_short, want: "zh", gate: 44 },
  { name: "Chinese short search, English note", query: (c) => c.zh_short, want: "en", gate: 38 },
  { name: "English sentence, Chinese note", query: (c) => c.en_sentence, want: "zh" },
  { name: "Chinese short search, Chinese note", query: (c) => c.zh_short, want: "zh" },
  { name: "English short search, English note", query: (c) => c.en_short, want: "en" },
];
const STEP1: Record<string, number> = {
  "English short search, Chinese note": 55,
  "Chinese short search, English note": 45,
  "English sentence, Chinese note": 107,
  "Chinese short search, Chinese note": 105,
  "English short search, English note": 53,
};
const rows: string[] = [];
let failedGate = false;
for (const t of TASKS) {
  let top5 = 0;
  let held5 = 0;
  for (const c of cases) {
    const s = performance.now();
    const v = await search(t.query(c));
    const f = performance.now();
    const twin = noteOf(c, t.want === "zh" ? "en" : "zh");
    const found = finder.find(v, 5, [twin]);
    const e = performance.now();
    times.push(e - s);
    findTimes.push(e - f);
    if (found.some((x) => x.path === noteOf(c, t.want))) {
      top5++;
      if (c.heldOut) held5++;
    }
  }
  const held = cases.filter((c) => c.heldOut).length;
  const pass = t.gate === undefined ? "" : top5 >= t.gate ? " pass" : " FAIL";
  if (pass === " FAIL") failedGate = true;
  rows.push(
    `| ${t.name} | ${top5} | ${top5 - held5} of ${cases.length - held} | ${held5} of ${held} | ${STEP1[t.name] ?? ""} | ${t.gate ?? ""}${pass} |`,
  );
}
const at = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
};
console.log("\n| Found in the top 5 (of 150) | Here | First 90 | Held back | Step 1 | Gate |");
console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
for (const r of rows) console.log(r);
console.log(
  `\none search (embedding and finder): median ${at(times, 0.5).toFixed(0)} ms, p95 ${at(times, 0.95).toFixed(0)} ms, over ${times.length}`,
);
console.log(
  `the finder alone: median ${at(findTimes, 0.5).toFixed(1)} ms, p95 ${at(findTimes, 0.95).toFixed(1)} ms, over ${finder.size} pieces`,
);
console.log(`peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`);

reader.stop();
store.close();
await embedder.close();
rmSync(dir, { recursive: true, force: true });
if (failedGate) process.exitCode = 1;
