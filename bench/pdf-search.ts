// Search with the vault's PDFs (docs/capture-step4-1b-plan.md, section 6, step 4): a generated vault
// (100,000 notes by default) with 2,000 PDFs of up to 500 pages, about one in ten private, each
// embedded by a note. The PDFs' text goes through the real job, store and index, with a stand-in
// reader that gives each page about 2.5 KB of the vault's own sentences, English and Chinese, so
// the words typed find notes and pages alike. Timed, one keystroke at a time:
//   1. search with PDFs on the user's own screens (bm25 over the PDF tables), warm;
//   2. the same for a restricted audience (public PDFs only, matched before ranking), warm;
//   3. cold: the first search after the index is opened again, for each phrase.
// Each is held to the search budget (100 ms) at the 95th percentile. Writes only to the system temp
// folder. Usage: pnpm bench:pdf-search [100000] [2000]
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PdfStore, pdfJobStep, SearchIndex, search, Vault } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
import type { PdfRead } from "../packages/core/src/capture/pdf/pdf-reader.ts";

const NOTES = Number(process.argv[2] ?? 100_000);
const PDFS = Number(process.argv[3] ?? 2000);
const BUDGET = 100;

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1), n: s.length };
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
let failed = false;
const line = (label: string, xs: number[]) => {
  const s = stats(xs);
  if (s.p95 > BUDGET) failed = true;
  console.log(
    `${label.padEnd(44)} p50 ${fmt(s.p50).padStart(5)} ms  p95 ${fmt(s.p95).padStart(5)} ms  max ${fmt(s.max).padStart(5)} ms  (${s.n})  ${s.p95 <= BUDGET ? "ok" : "OVER"}`,
  );
};

/** A small deterministic generator, so a run repeats. */
let seed = 7;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

/** Pages per PDF: one in twenty of 500 pages, the rest 5 to 64. */
const pagesOf = (i: number) => (i % 20 === 0 ? 500 : 5 + ((i * 37) % 60));

/**
 * BENCH_PDF_DIR=<folder>: the vault and cache are kept there, and a later run with the same folder
 * times search again without making them anew (about 20 minutes at 100,000 notes).
 */
const KEEP = process.env.BENCH_PDF_DIR;
const again = KEEP !== undefined && existsSync(join(KEEP, "vault"));
const work = KEEP ?? mkdtempSync(join(tmpdir(), `pompom-bench-pdf-${NOTES}-`));
try {
  const root = join(work, "vault");
  const cache = join(work, "cache");
  let t = performance.now();
  if (!again) generateVault({ out: root, notes: NOTES, seed: 1 });

  // Sentences from the vault's own notes, for the pages, and phrases to type, half Chinese.
  const mds: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (mds.length >= 3000) return;
      if (e.isDirectory() && !e.name.startsWith(".")) walk(join(d, e.name));
      else if (e.name.endsWith(".md")) mds.push(join(d, e.name));
    }
  };
  walk(root);
  const sentences: string[] = [];
  const phrases: string[] = [];
  for (const f of mds) {
    const body = readFileSync(f, "utf8").split("---")[2] ?? "";
    for (const s of body.split(/(?<=[.。!?！？])\s*|\n+/)) {
      const v = s.replace(/[#*>[\]`-]/g, "").trim();
      if (v.length >= 20) sentences.push(v);
    }
  }
  // Phrases to type, half English and half Chinese, from sentences spread over the pool.
  const step = Math.max(1, Math.floor(sentences.length / 400));
  for (const want of ["en", "zh"] as const)
    for (let i = want === "en" ? 0 : 1; i < sentences.length; i += step) {
      if (phrases.filter((p) => /[一-鿿]/.test(p) === (want === "zh")).length >= 8) break;
      const v = sentences[i] as string;
      const m = want === "en" ? v.match(/\b[a-zA-Z]{4,} [a-zA-Z]{4,}\b/) : v.match(/[一-鿿]{4}/);
      if (m && !phrases.includes(m[0].toLowerCase())) phrases.push(m[0].toLowerCase());
    }
  console.log(`${sentences.length} sentences; phrases: ${phrases.join(" | ")}`);
  const keys = phrases.flatMap((p) =>
    [...p].map((_, i) => p.slice(0, i + 1)).filter((q) => !q.endsWith(" ") && q.length >= 2),
  );

  // The PDFs, each embedded by one note; one in ten in the Private folder.
  const pdfPaths: string[] = [];
  mkdirSync(join(root, "PDFs"), { recursive: true });
  mkdirSync(join(root, "Private", "PDFs"), { recursive: true });
  for (let i = 0; i < (again ? 0 : PDFS); i++) {
    const path = i % 10 === 3 ? `Private/PDFs/doc-${i}.pdf` : `PDFs/doc-${i}.pdf`;
    writeFileSync(join(root, path), `%PDF-1.7\n${i} ${pagesOf(i)}\n`);
    pdfPaths.push(path);
    const note = mds[i % mds.length] as string;
    writeFileSync(note, `${readFileSync(note, "utf8")}\n![[${path}]]\n`);
  }
  console.log(`vault: ${NOTES} notes, ${PDFS} PDFs, made in ${fmt((performance.now() - t) / 1000)} s`);

  t = performance.now();
  const vault = new Vault(root);
  let index = new SearchIndex(vault, cache);
  index.sync();
  console.log(`index built in ${fmt((performance.now() - t) / 1000)} s`);

  // The stand-in reader: each page about 2.5 KB of the vault's sentences, in lines.
  const read = async (file: string): Promise<PdfRead> => {
    const [, n] = (readFileSync(file, "utf8").split("\n")[1] ?? "0 1").split(" ").map(Number);
    const pages = n ?? 1;
    const read = Array.from({ length: pages }, (_, k) => {
      const lines: { text: string; y: number; size: number }[] = [];
      let bytes = 0;
      for (let y = 760; bytes < 2500; y -= 14) {
        const text = sentences[Math.floor(rnd() * sentences.length)] as string;
        lines.push({ text, y, size: 10 });
        bytes += Buffer.byteLength(text);
      }
      return { n: k + 1, lines, check: "", state: "read" as const };
    });
    return { pages, title: "", check: "", embedded: false, xfa: false, read, unreached: [] };
  };

  t = performance.now();
  const store = PdfStore.open(cache);
  const skip = new Set<string>();
  let done = 0;
  while (
    await pdfJobStep({
      index,
      store,
      vaultRoot: root,
      tmp: join(work, "tmp"),
      read,
      skip,
      refused: new Map(),
    })
  ) {
    if (++done % 200 === 0)
      console.log(`  ${done} PDFs read in ${fmt((performance.now() - t) / 1000)} s`);
  }
  const pages = (index.db.prepare("select count(*) n from pdf_pages").get() as { n: number }).n;
  console.log(
    `${done} PDFs, ${pages} pages, read and copied in ${fmt((performance.now() - t) / 1000)} s; store ${fmt(store.bytes() / 1e6)} MB`,
  );

  const one = (q: string, publicOnly: boolean) =>
    search(index, q, { limit: 20, pdfs: true, ...(publicOnly ? { publicOnly: true } : {}) });
  // Each phrase found something among the PDFs, else the bench would time nothing.
  const found = phrases.filter((p) => one(p, false).some((r) => r.kind === "pdf")).length;
  const foundOpen = phrases.filter((p) => one(p, true).some((r) => r.kind === "pdf")).length;
  console.log(
    `phrases with a PDF hit: ${found} of ${phrases.length} (restricted audience: ${foundOpen})`,
  );

  const notesOnly: number[] = [];
  for (let rep = 0; rep < 2; rep++)
    for (const q of keys) {
      const s = performance.now();
      search(index, q, { limit: 20 });
      notesOnly.push(performance.now() - s);
    }
  line("search, notes only (for comparison), warm", notesOnly);
  for (const [label, open] of [
    ["search with PDFs, the user's screens, warm", false],
    ["search with PDFs, restricted audience, warm", true],
  ] as const) {
    const xs: number[] = [];
    for (let rep = 0; rep < 2; rep++)
      for (const q of keys) {
        const s = performance.now();
        one(q, open);
        xs.push(performance.now() - s);
      }
    line(label, xs);
  }

  // Cold: the index opened again before each phrase's first keystrokes.
  const cold: number[] = [];
  for (const p of phrases) {
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    for (const q of [p.slice(0, 2), p.slice(0, 3)]) {
      const s = performance.now();
      one(q, false);
      cold.push(performance.now() - s);
    }
  }
  line("search with PDFs, first after opening (cold)", cold);
  index.close();
  store.close();
} finally {
  if (!KEEP) rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
