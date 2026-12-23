// A real-shaped vault at size for Related's strictness (docs/related-strictness-plan.md, section 2):
// fixtures/realistic-vault copied in untouched, surrounded by notes made from sections of Wikipedia
// articles in English and Chinese, each note's length drawn from the realistic vault's own notes,
// an article's notes kept together in one folder as a person's notes on a subject are.
//
// Usage: pnpm bench:related-filler <en.parquet[,more]> <zh.parquet[,more]> <notes> <out folder>
// Several shards of a language are read in turn, an equal share from each. The Parquet files are the `wikimedia/wikipedia` dataset's (20231101.en and 20231101.zh). Their
// text is CC BY-SA: the vault is made in a temporary folder for the bench, never committed or
// shipped. Seeded, so the same files give the same vault.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects } from "hyparquet";

const [enFile, zhFile, notesArg, out] = process.argv.slice(2);
if (!enFile || !zhFile || !notesArg || !out) {
  throw new Error("Usage: related-filler <en.parquet[,more]> <zh.parquet[,more]> <notes> <out folder>");
}
const target = Number(notesArg);
if (!Number.isInteger(target) || target < 2000) throw new Error("Give at least 2,000 notes.");
if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty.`);

const realistic = join(import.meta.dirname, "../fixtures/realistic-vault");
/** Share of filler notes in Chinese, near the realistic vault's own. */
const ZH_SHARE = 0.2;
/** An article gives at most this many notes, so no one subject fills the vault. */
const MOST_PER_ARTICLE = 4;
/** Share of filler notes given a messy note's shape: properties, a clipping's header, a to-do list. */
const MESSY_SHARE = 0.2;
/** Articles to a folder: a subject's notes sit together, as a person files them. */
const ARTICLES_PER_FOLDER = 40;

// Mulberry32: small, seeded, the same vault every time.
let seed = 0x5eed2026;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// The realistic vault's note lengths in characters, left out daily notes as Related does.
const lengths: number[] = [];
let copied = 0;
// Every note name in use, lower-cased: a filler note never shares one, so the realistic vault's
// links resolve as they do alone.
const used = new Set<string>();
(function walk(d: string) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".md")) {
      copied++;
      used.add(f.slice(0, -3).toLowerCase());
      if (!/\/Daily\//.test(p)) lengths.push(readFileSync(p, "utf8").length);
    }
  }
})(realistic);
const drawLength = () => lengths[Math.floor(random() * lengths.length)] as number;

cpSync(realistic, out, { recursive: true });

/** A line alone, short and without a sentence's end, is taken for a section's heading. */
const isHeading = (line: string) =>
  line.length > 0 && line.length < 60 && !/[.。!！?？:：;；,，)）"”]$/.test(line);

/** An article's sections: a heading (none for the lead) and its paragraphs. */
function sections(text: string): { heading: string | null; paras: string[] }[] {
  const out: { heading: string | null; paras: string[] }[] = [{ heading: null, paras: [] }];
  for (const block of text.split(/\n+/)) {
    const line = block.trim();
    if (!line) continue;
    if (isHeading(line)) out.push({ heading: line, paras: [] });
    else (out[out.length - 1] as { paras: string[] }).paras.push(line);
  }
  // References, see-also and the like carry no prose worth a note.
  return out.filter(
    (s) =>
      s.paras.length > 0 &&
      !/^(References|External links|See also|Notes|Further reading|Bibliography|参考文献|参考资料|外部链接|外部連結|参见|參見|注释|註釋)$/.test(
        s.heading ?? "",
      ),
  );
}

/** Notes from one article: consecutive sections cut to drawn lengths. */
function notesOf(title: string, text: string): string[] {
  const notes: string[] = [];
  for (const s of sections(text)) {
    if (notes.length >= MOST_PER_ARTICLE) break;
    const want = drawLength();
    let body = "";
    for (const p of s.paras) {
      if (body.length > 0 && body.length + p.length > want * 1.3) break;
      body += `${p}\n\n`;
    }
    if (body.length < 40) continue;
    const head = s.heading ? `# ${title}: ${s.heading}` : `# ${title}`;
    notes.push(`${head}\n\n${body.trimEnd()}\n`);
  }
  return notes;
}

const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)] as T;
const day = () =>
  `2025-${String(1 + Math.floor(random() * 12)).padStart(2, "0")}-${String(1 + Math.floor(random() * 28)).padStart(2, "0")}`;

/** One of the messy vault's shapes around real prose: what raises chance scores in real vaults. */
function messy(note: string, title: string, lang: "en" | "zh"): string {
  const [head, ...rest] = note.split("\n\n");
  const body = rest.join("\n\n");
  const paras = body.split("\n\n");
  switch (Math.floor(random() * 4)) {
    case 0:
      return `---\ncreated: ${day()}\ntags: [${pick(["reading", "wiki", "later", "ref"])}]\nstatus: ${pick(["draft", "done", "todo"])}\n---\n${head}\n\n${body}\n`;
    case 1:
      return `${head}\n\nSource: https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}\nClipped: ${day()}\n\n> ${paras.join("\n>\n> ")}\n\n---\n${lang === "zh" ? "内容按 CC BY-SA 许可提供。" : "Text is available under the Creative Commons Attribution-ShareAlike License."}\n`;
    case 2:
      return `${head}\n\n- [ ] ${lang === "zh" ? "读完这一节" : "Finish reading this"}\n- [ ] ${lang === "zh" ? "整理笔记" : "Tidy these notes"}\n- [x] ${lang === "zh" ? "找到来源" : "Find the source"}\n\n${paras.map((p) => `- ${p}`).join("\n")}\n`;
    default:
      return `${head}\n\n## ${day()}\n\n${paras.slice(0, Math.ceil(paras.length / 2)).join("\n\n")}\n\n## ${day()}\n\n${paras.slice(Math.ceil(paras.length / 2)).join("\n\n") || "..."}\n`;
  }
}

const safe = (name: string) => name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

async function* articles(file: string): AsyncGenerator<{ title: string; text: string }> {
  const buf = await asyncBufferFromFile(file);
  const meta = await parquetMetadataAsync(buf);
  const rows = Number(meta.num_rows);
  // Start at a seeded place, so English and Chinese do not both begin at "A".
  let at = Math.floor(random() * Math.max(rows - 1, 1));
  for (let read = 0; read < rows; ) {
    const end = Math.min(at + 500, rows);
    const got = (await parquetReadObjects({
      file: buf,
      metadata: meta,
      columns: ["title", "text"],
      rowStart: at,
      rowEnd: end,
    })) as { title: string; text: string }[];
    for (const r of got) yield r;
    read += end - at;
    at = end >= rows ? 0 : end;
  }
}

const need = target - copied;
const zhNeed = Math.round(need * ZH_SHARE);
let made = 0;
for (const [lang, files, total] of [
  ["zh", zhFile.split(","), zhNeed],
  ["en", enFile.split(","), need - zhNeed],
] as const) {
  let done = 0;
  let article = 0;
  for (const [f, file] of files.entries()) {
  const count = Math.round((total * (f + 1)) / files.length);
  for await (const a of articles(file)) {
    if (done >= count) break;
    // Stubs (a line on an asteroid or a village, thousands alike) are not what a person keeps.
    if (a.text.length < 1500) continue;
    // Lists and disambiguation pages are not notes.
    if (/^(List of|Lists of|.*\(disambiguation\)$)|列表$|消歧义/.test(a.title)) continue;
    const notes = notesOf(a.title, a.text);
    if (notes.length === 0) continue;
    const folder = join(out, "Reading", lang, `${f}-` + String(Math.floor(article / ARTICLES_PER_FOLDER)));
    mkdirSync(folder, { recursive: true });
    article++;
    const base = safe(a.title) || `Article ${article}`;
    for (const [i, n] of notes.entries()) {
      if (done >= count) break;
      let name = i === 0 ? base : `${base} ${i + 1}`;
      while (used.has(name.toLowerCase())) name += " _";
      used.add(name.toLowerCase());
      writeFileSync(join(folder, `${name}.md`), random() < MESSY_SHARE ? messy(n, a.title, lang) : n);
      done++;
    }
  }
  if (done < count) throw new Error(`Only ${done} ${lang} notes from ${file}; ${count} wanted.`);
  }
  made += done;
}
console.log(`${copied} realistic notes and ${made} filler notes in ${out}`);
