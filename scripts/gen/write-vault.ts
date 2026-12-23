// Write fixtures/realistic-vault from fixtures/realistic-vault.plan.json, one note per Haiku call.
//
// The plan decides what each note must hold (links, headings, tags, pictures); the model only
// writes the words around them. Each reply is checked: a missing link or heading gets one more try,
// and is then added by hand at the end, so the plan stays true. Links and tags the model adds on its
// own are taken out again, so the plan is the whole truth about links and tags.
//
// A note whose file already exists is skipped, so an interrupted run picks up where it stopped.
//
//   pnpm exec tsx scripts/gen/write-vault.ts [--limit N] [--parallel N]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { ask, HAIKU, pool, spendReport } from "./claude.ts";
import type { PlannedLink, PlannedNote } from "./plan-vault.ts";
import { PERSON } from "./vault-topics.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../..");
const VAULT = join(ROOT, "fixtures/realistic-vault");
const PLAN_FILE = join(ROOT, "fixtures/realistic-vault.plan.json");
const LOG_FILE = join(HERE, ".cache/write-log.json");

type Plan = {
  settings: { version: number; private_tags: string[] };
  topics: Array<{ key: string; name: string }>;
  attachments: string[];
  notes: PlannedNote[];
};

const SYSTEM = `You write one note in the personal notes vault of this person, as her, for herself.

${PERSON}

Rules:
- Write like real private notes: specific, plain, sometimes terse or fragmentary, first person. No
  introduction or conclusion, no "In this note", no marketing tone, no emoji.
- English is British English. Never use em dashes.
- Chinese is Simplified Chinese, as a Chinese researcher writes her own notes; English technical
  terms inside Chinese text are fine.
- Markdown as in Obsidian. Output only the note's markdown: no YAML front matter, and no code fence
  around the whole note.
- Write [[ ]] links only exactly as listed for this note, and no other [[ ]] links. Write no #tags
  except those listed.
- Details about real papers, books and places may be loose, and invented details are fine, but keep
  them plausible.`;

const LANGUAGE = {
  en: "English only (a Chinese name or dish may appear in characters).",
  zh: "Simplified Chinese (简体字, never Traditional characters); English only for technical terms and names.",
  mixed:
    "Mix English and Simplified Chinese (简体字, never Traditional) as bilingual people do in private notes: about half the text in each, switching within paragraphs and often within sentences (今天跑了一个 ablation，结果 surprisingly bad，可能是 lr 太大). Not English with a few Chinese words.",
};
const LENGTH = {
  short: "Short: one to four lines, maybe a single short list.",
  medium: "Medium: about 150 to 350 words, or 250 to 600 Chinese characters.",
  long: "Long: about 500 to 900 words, or 800 to 1,400 Chinese characters, in sections.",
};
const MAX_TOKENS = { short: 700, medium: 1800, long: 3500 };
const FEATURES: Record<string, string> = {
  tasks: "a few task lines (- [ ] and - [x])",
  callout: 'one Obsidian callout, such as "> [!note]", "> [!tip]" or "> [!warning]"',
  maths: "some LaTeX maths, inline $...$ and a $$ display block",
  code: "a fenced code block with a language",
  table: "a markdown table",
  quote: "a quotation as a > blockquote",
};

function describeLink(l: PlannedLink, byPath: Map<string, PlannedNote>): string {
  if (l.path === null) return `${l.text} (a note she has not written yet)`;
  const t = byPath.get(l.path);
  if (t?.topic === "daily") return `${l.text} (her daily note for that day)`;
  const what = t?.summary ? `: ${t.summary}` : "";
  return `${l.text} (the note "${t?.title ?? l.target}"${what})`;
}

function prompt(n: PlannedNote, byPath: Map<string, PlannedNote>, topicName: string): string {
  const lines: string[] = [];
  if (n.topic === "daily") {
    const day = new Date(`${n.title}T12:00:00Z`).toLocaleDateString("en-GB", {
      weekday: "long",
      timeZone: "UTC",
    });
    lines.push(
      `Her daily note for ${day} ${n.title}: what happened, what she worked on, small things from her life that day.`,
    );
    lines.push("Do not start with a title heading.");
  } else {
    lines.push(`Title: ${n.title}`, `Topic: ${topicName}`, `What it contains: ${n.summary}`);
    lines.push(n.h1 ? `Start with the line "# ${n.title}".` : "Do not start with a title heading.");
  }
  lines.push(`Language: ${LANGUAGE[n.lang]}`, `Length: ${LENGTH[n.length]}`);
  if (n.headings.length > 0) {
    lines.push(
      `Use exactly these section headings, as "## " headings, in this order:\n${n.headings.map((h) => `- ${h}`).join("\n")}`,
    );
  }
  if (n.links.length > 0) {
    lines.push(
      `Include each of these links, written exactly as shown, where it fits naturally in the text:\n${n.links.map((l) => `- ${describeLink(l, byPath)}`).join("\n")}`,
    );
  } else lines.push("Write no [[ ]] links in this note.");
  if (n.tags.inline.length > 0) {
    lines.push(
      `Write these tags somewhere in the text, exactly as shown: ${n.tags.inline.map((t) => `#${t}`).join(" ")}`,
    );
  } else lines.push("Write no #tags in this note.");
  for (const e of n.embeds)
    lines.push(`Embed this picture on a line of its own, exactly as shown: ![[${e}]]`);
  if (n.tasks && n.tasks.open + n.tasks.done > 0) {
    lines.push(
      `Include exactly ${n.tasks.open} open tasks ("- [ ] ...") and ${n.tasks.done} done tasks ("- [x] ..."): things she has to do, short and concrete.`,
    );
  } else {
    const wanted = n.features.map((f) => FEATURES[f]).filter(Boolean);
    if (wanted.length > 0) lines.push(`Include, where natural: ${wanted.join("; ")}.`);
  }
  return lines.join("\n\n");
}

const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;

/** Parts of the text that are code, where links and tags are not links and tags. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const m of text.matchAll(/```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$/g)) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}
const inside = (i: number, ranges: Array<[number, number]>) =>
  ranges.some(([a, b]) => i >= a && i < b);

/** Take out links and embeds the plan does not have, keeping their words. */
function stripExtraLinks(body: string, n: PlannedNote): string {
  const allowed = new Set([...n.links.map((l) => l.text), ...n.embeds.map((e) => `![[${e}]]`)]);
  const code = codeRanges(body);
  return body.replace(WIKILINK, (all, bang: string, inner: string, offset: number) => {
    if (allowed.has(all) || inside(offset, code)) return all;
    if (bang) return "";
    const [target, label] = inner.split("|");
    return (label ?? target ?? "").replace(/#.*/, "").trim();
  });
}

const TAG = /(^|[\s(（，。,])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

/** Take out #tags the plan does not have: the word stays, the # goes. */
function stripExtraTags(body: string, n: PlannedNote): string {
  const allowed = new Set(n.tags.inline);
  const code = codeRanges(body);
  return body.replace(TAG, (all, before: string, tag: string, offset: number) =>
    allowed.has(tag) || inside(offset, code) ? all : `${before}${tag}`,
  );
}

function clean(reply: string): string {
  let body = reply.trim();
  const fence = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/.exec(body);
  if (fence?.[1]) body = fence[1].trim();
  // Front matter is ours to write.
  if (body.startsWith("---\n")) {
    const end = body.indexOf("\n---", 4);
    if (end > 0) body = body.slice(end + 4).trim();
  }
  return body.replaceAll("—", ", ");
}

function missingParts(body: string, n: PlannedNote): string[] {
  const out: string[] = [];
  for (const l of n.links) if (!body.includes(l.text)) out.push(l.text);
  for (const h of n.headings) {
    if (!new RegExp(`^#{2,3} ${escapeRe(h)}\\s*$`, "m").test(body)) out.push(`## ${h}`);
  }
  for (const e of n.embeds) if (!body.includes(`![[${e}]]`)) out.push(`![[${e}]]`);
  for (const t of n.tags.inline)
    if (!new RegExp(`(^|\\s)#${escapeRe(t)}(?![\\p{L}\\p{N}_/-])`, "u").test(body))
      out.push(`#${t}`);
  return out;
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Put back by hand whatever the model left out, so every planned part is in the note. */
function patch(body: string, n: PlannedNote): string {
  let out = body;
  for (const h of n.headings) {
    if (new RegExp(`^#{2,3} ${escapeRe(h)}\\s*$`, "m").test(out)) continue;
    // Sometimes the heading is there as a plain line or in bold; make it a heading where it stands.
    const plain = new RegExp(`^(?:\\*\\*)?${escapeRe(h)}(?:\\*\\*)?:?\\s*$`, "m");
    if (plain.test(out)) out = out.replace(plain, `## ${h}`);
    else out += `\n\n## ${h}\n\n…`;
  }
  const links = n.links.filter((l) => !out.includes(l.text)).map((l) => l.text);
  if (links.length > 0)
    out += `\n\n${n.lang === "zh" ? "相关：" : "See also: "}${links.join(n.lang === "zh" ? "、" : ", ")}`;
  for (const e of n.embeds) if (!out.includes(`![[${e}]]`)) out += `\n\n![[${e}]]`;
  const tags = n.tags.inline.filter(
    (t) => !new RegExp(`(^|\\s)#${escapeRe(t)}(?![\\p{L}\\p{N}_/-])`, "u").test(out),
  );
  if (tags.length > 0) out += `\n\n${tags.map((t) => `#${t}`).join(" ")}`;
  return out;
}

// ---- front matter ----

const PLAIN = /^[\p{L}\p{N}][\p{L}\p{N} ._()'/-]*$/u;
const RESERVED = /^(true|false|yes|no|on|off|null|~)$/i;
function scalar(v: unknown, flow = false): string {
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = String(v ?? "");
  if (PLAIN.test(s) && !RESERVED.test(s) && !(flow && /[,[\]{}]/.test(s))) return s;
  return JSON.stringify(s);
}
function frontMatter(n: PlannedNote): string {
  const lines: string[] = [];
  if (n.id) lines.push(`id: ${n.id}`);
  if (n.tags.properties.length > 0) {
    lines.push("tags:", ...n.tags.properties.map((t) => `  - ${scalar(t)}`));
  }
  for (const [k, v] of Object.entries(n.props)) {
    if (v === null || v === undefined || v === "") continue;
    if (!/^[a-z_]+$/.test(k)) continue;
    if (Array.isArray(v)) lines.push(`${k}: [${v.map((x) => scalar(x, true)).join(", ")}]`);
    else if (typeof v === "object") continue;
    else lines.push(`${k}: ${scalar(v)}`);
  }
  return lines.length > 0 ? `---\n${lines.join("\n")}\n---\n\n` : "";
}

// ---- pictures ----

/** A tiny PNG of one colour with a stripe, so each picture is a real, distinct image. */
function png(name: string): Buffer {
  const [r, g, b] = createHash("md5").update(name).digest();
  const w = 24;
  const h = 16;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const stripe = (x + y) % 8 < 2;
      raw[o] = stripe ? 255 - (r ?? 0) : (r ?? 0);
      raw[o + 1] = stripe ? 255 - (g ?? 0) : (g ?? 0);
      raw[o + 2] = stripe ? 255 - (b ?? 0) : (b ?? 0);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function main() {
  const { values } = parseArgs({
    options: { limit: { type: "string" }, parallel: { type: "string" } },
  });
  const plan = JSON.parse(readFileSync(PLAN_FILE, "utf8")) as Plan;
  const byPath = new Map(plan.notes.map((n) => [n.path, n]));
  const topicName = new Map(plan.topics.map((t) => [t.key, t.name]));

  mkdirSync(VAULT, { recursive: true });
  writeFileSync(
    join(VAULT, "pompom.yaml"),
    `version: ${plan.settings.version}\nprivate_tags: [${plan.settings.private_tags.join(", ")}]\n`,
  );
  for (const a of plan.attachments) {
    mkdirSync(dirname(join(VAULT, a)), { recursive: true });
    writeFileSync(join(VAULT, a), png(a));
  }

  const log: Record<string, { retried: boolean; patched: string[] }> = existsSync(LOG_FILE)
    ? JSON.parse(readFileSync(LOG_FILE, "utf8"))
    : {};
  const todo = plan.notes.filter((n) => !existsSync(join(VAULT, n.path)));
  const limit = values.limit ? Number(values.limit) : todo.length;
  console.log(`${todo.length} notes to write, writing ${Math.min(limit, todo.length)}`);
  let done = 0;
  await pool(todo.slice(0, limit), Number(values.parallel ?? 10), async (n) => {
    const base = prompt(n, byPath, topicName.get(n.topic) ?? n.topic);
    const write = async (extra: string) =>
      stripExtraTags(
        stripExtraLinks(
          clean(
            await ask({
              model: HAIKU,
              system: SYSTEM,
              prompt: base + extra,
              maxTokens: MAX_TOKENS[n.length] + (n.topic === "daily" ? 300 : 0),
              temperature: 1,
            }),
          ),
          n,
        ),
        n,
      );
    let body = await write("");
    let missing = missingParts(body, n);
    let retried = false;
    if (missing.length > 0) {
      retried = true;
      body = await write(`\n\nBe sure to include, exactly as written: ${missing.join(" ; ")}`);
      missing = missingParts(body, n);
    }
    if (missing.length > 0) body = patch(body, n);
    const file = join(VAULT, n.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${frontMatter(n)}${body.trim()}\n`);
    log[n.path] = { retried, patched: missing };
    done++;
    if (done % 50 === 0) {
      writeFileSync(LOG_FILE, JSON.stringify(log, null, 1));
      console.log(`${done} written`);
    }
  }).finally(() => writeFileSync(LOG_FILE, JSON.stringify(log, null, 1)));

  const entries = Object.values(log);
  console.log(
    `Retried ${entries.filter((e) => e.retried).length}, patched by hand ${entries.filter((e) => e.patched.length > 0).length}`,
  );
  console.log(spendReport());
}

await main();
