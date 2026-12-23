// Plan fixtures/realistic-vault before any note is written: every note's title, language, tags,
// headings, links and privacy. The plan is saved as fixtures/realistic-vault.plan.json and is the
// ground truth for later tests of link and tag suggestions, so the notes are written from it, not
// the other way round.
//
// Titles, summaries and links inside a topic come from Sonnet, one topic at a time; links across
// topics from a second Sonnet pass that sees every title. Everything else (ids, labels, heading
// links, attachments, daily notes) is decided here with a seeded random generator, so a rerun with
// the cached replies gives the same plan.
//
//   pnpm exec tsx scripts/gen/plan-vault.ts
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ask, parseJson, pool, SONNET, spendReport } from "./claude.ts";
import {
  DAILY,
  type Lang,
  PERSON,
  PRIVATE_TAGS,
  PRIVATE_TOPIC,
  TOPICS,
  type Topic,
} from "./vault-topics.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../..");
const CACHE = join(HERE, ".cache/plan");
const PLAN_FILE = join(ROOT, "fixtures/realistic-vault.plan.json");

// ---- seeded randomness, so the plan is the same on every run ----

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261008);
const chance = (p: number) => rand() < p;
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)] as T;
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

// ---- the plan's shape ----

export type PlannedLink = {
  /** The note's title as written inside [[ ]]; for a missing note, the title it would have. */
  target: string;
  /** The vault path of the target, or null when it is deliberately missing. */
  path: string | null;
  label?: string;
  heading?: string;
  kind: "topic" | "cross" | "daily" | "missing";
  /** The exact text that must appear in the note. */
  text: string;
};

export type PlannedNote = {
  path: string;
  title: string;
  topic: string;
  lang: Lang;
  id?: string;
  /** Tags in the YAML properties, and tags written in the text, without the #. */
  tags: { properties: string[]; inline: string[] };
  props: Record<string, unknown>;
  /** Why the note is private, or false. */
  private: false | "folder" | "tag";
  summary: string;
  length: "short" | "medium" | "long";
  /** Whether the note starts with a level-one heading of its title. */
  h1: boolean;
  headings: string[];
  features: string[];
  links: PlannedLink[];
  embeds: string[];
  /** Daily notes only: how many tasks, and how many of them done. */
  tasks?: { open: number; done: number };
};

type DraftNote = {
  title: string;
  lang: Lang;
  tags: string[];
  summary: string;
  length: "short" | "medium" | "long";
  headings: string[];
  features: string[];
  links: string[];
  props?: Record<string, unknown>;
};
type Draft = { notes: DraftNote[]; wanted: Array<{ title: string; from: string }> };

// ---- asking, with every reply cached so a rerun costs nothing ----

async function cachedAsk(name: string, prompt: string, maxTokens: number): Promise<string> {
  mkdirSync(CACHE, { recursive: true });
  const hash = createHash("sha256").update(prompt).digest("hex").slice(0, 12);
  const file = join(CACHE, `${name}-${hash}.txt`);
  if (existsSync(file)) return readFileSync(file, "utf8");
  const text = await ask({ model: SONNET, prompt, maxTokens, system: SYSTEM });
  writeFileSync(file, text);
  return text;
}

const SYSTEM = `You plan the contents of one person's notes vault, used as realistic test data for a
markdown notes app. The notes must feel like real private notes, not marketing copy. Reply with
JSON only, no commentary.`;

/** Split a count into languages by share, so the totals come out right. */
function langSlots(count: number, shares: [number, number, number]): Lang[] {
  const zh = Math.round(count * shares[1]);
  const mixed = Math.round(count * shares[2]);
  const en = count - zh - mixed;
  const slots: Lang[] = [
    ...Array<Lang>(en).fill("en"),
    ...Array<Lang>(zh).fill("zh"),
    ...Array<Lang>(mixed).fill("mixed"),
  ];
  // Shuffle so each chunk of a big topic gets a fair share of each language.
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [slots[i], slots[j]] = [slots[j] as Lang, slots[i] as Lang];
  }
  return slots;
}

const BAD_TITLE = /[/\\:#^[\]|?*"<>]/g;
const cleanTitle = (t: string) => t.replace(BAD_TITLE, " ").replace(/\s+/g, " ").trim();

async function planTopic(topic: Topic, slots: Lang[]): Promise<Draft> {
  const chunkSize = 40;
  const out: Draft = { notes: [], wanted: [] };
  for (let start = 0; start < slots.length; start += chunkSize) {
    const part = slots.slice(start, start + chunkSize);
    const n = { en: 0, zh: 0, mixed: 0 };
    for (const l of part) n[l]++;
    const before = out.notes.map((d) => d.title);
    const prompt = `The person:
${PERSON}

Topic: ${topic.name} (folder ${topic.folder}).
${topic.about}
${topic.extra ?? ""}

Plan ${part.length} notes in this topic${before.length ? ` (more of them: these are already planned, do not repeat them, but you may link to them: ${JSON.stringify(before)})` : ""}.
Languages: exactly ${n.en} notes with lang "en" (English title and text), ${n.zh} with lang "zh" (Simplified Chinese title and text), ${n.mixed} with lang "mixed" (text switches between English and Chinese; the title may be either or both).

Each note is an object:
- "title": as she would name the note file. Varied: some single words, some phrases, some questions without a question mark. No characters / \\ : # ^ [ ] | ? * " < >. Unique.
- "lang": "en", "zh" or "mixed".
- "tags": 1 to 3 tags without #, from ${JSON.stringify(topic.tags)}; you may add one new tag nested under one of these if it fits.
- "summary": one specific sentence saying what the note contains (names, numbers, decisions, feelings), in English.
- "length": "short" (one to four lines), "medium" (a few paragraphs) or "long" (a page or more with sections). About 35% short, 45% medium, 20% long.
- "headings": for medium and long notes, 2 to 5 section headings exactly as they will appear, in the note's language. [] for short notes.
- "features": zero or more of "tasks", "callout", "maths", "code", "table", "quote", only where natural for the note.
- "links": exact titles of 0 to 4 other notes in this topic (from this list or those already planned) that this note would link to. Short notes often have none.
${topic.props ? `- "props": typed properties where they fit: ${topic.props}. Use {} when none fit.` : ""}

Also "wanted": 1 or 2 notes she has not written yet but links to anyway (the link will stay unresolved), each {"title", "from"} where "from" is the title of a note in this list.

Reply as {"notes": [...], "wanted": [...]}.`;
    const reply = await cachedAsk(`${topic.key}-${start}`, prompt, 16000);
    const draft = parseJson<Draft>(reply);
    out.notes.push(...draft.notes);
    out.wanted.push(...(draft.wanted ?? []));
  }
  for (const d of out.notes) d.title = cleanTitle(d.title);
  return out;
}

async function crossLinks(
  topic: Topic,
  notes: PlannedNote[],
  others: Map<string, string[]>,
): Promise<Array<{ from: string; to: string }>> {
  const own = notes.map((n) => `- ${n.title}: ${n.summary}`).join("\n");
  const catalogue = [...others]
    .filter(([key]) => key !== topic.key)
    .map(([key, titles]) => `## ${key}\n${titles.join("\n")}`)
    .join("\n\n");
  const prompt = `The person:
${PERSON}

These are her notes in the topic "${topic.name}":
${own}

These are the titles of her notes in other topics:
${catalogue}

For about a third of the notes in "${topic.name}", choose 1 or 2 notes from other topics that she would
naturally link to from that note (a recipe linking to a tea, a paper linking to a project note, a run
linking to a health note, a meeting linking to a paper). Only real connections. Use exact titles.
Reply as [{"from": "<title in ${topic.name}>", "to": "<title in another topic>"}].`;
  const reply = await cachedAsk(`${topic.key}-cross`, prompt, 6000);
  return parseJson<Array<{ from: string; to: string }>>(reply);
}

// ---- deciding the rest here ----

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const usedIds = new Set<string>();
function newId(): string {
  for (;;) {
    let id = "";
    for (let i = 0; i < 10; i++) id += ALPHABET[Math.floor(rand() * 32)];
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
  }
}

const isPrivateTag = (t: string) => PRIVATE_TAGS.some((p) => t === p || t.startsWith(`${p}/`));

/** A short label for [[note|label]], as she might write it in a sentence. */
function labelFor(title: string): string {
  const t = title.replace(/^\d{4}-\d{2}-\d{2}\s+/, "");
  if (/[a-zA-Z]/.test(t)) {
    // A short title reads well whole; a long one is cut, but never on a word like "the" or "is".
    const words = t.split(/\s+/);
    let take = words.length <= 4 ? words.length : 2 + between(1, 2);
    while (
      take > 1 &&
      /^(a|an|the|is|of|to|for|in|on|and|vs|with|from|my)$/i.test(words[take - 1] ?? "")
    ) {
      take--;
    }
    const label = words.slice(0, take).join(" ");
    // Lower case for the sentence, but leave names like KL, PlaNet and Okafor as they are.
    return /^[A-Z][a-z]/.test(label) && !/^[A-Z][a-z]+[A-Z]/.test(label)
      ? label[0]?.toLowerCase() + label.slice(1)
      : label;
  }
  const chars = [...t];
  return chars.length <= 3 ? `那篇${t}` : chars.slice(0, between(2, 4)).join("");
}

export const ATTACHMENTS: Record<string, string[]> = {
  gripper: ["gripper-v2-sketch.png", "finger-mould.png"],
  photography: ["contact-sheet-roll-12.png"],
  travel: ["kyoto-map.png"],
  cooking: ["麻婆豆腐.png"],
  tea: ["茶汤颜色.png"],
  home: ["balcony-plants.png"],
  "world-models": ["loss-curve.png"],
};

function linkText(l: Omit<PlannedLink, "text">): string {
  const inner = `${l.target}${l.heading ? `#${l.heading}` : ""}${l.label ? `|${l.label}` : ""}`;
  return `[[${inner}]]`;
}

function decorate(link: Omit<PlannedLink, "text">, target?: PlannedNote): PlannedLink {
  const l = { ...link };
  if (target && target.headings.length > 0 && chance(0.12)) l.heading = pick(target.headings);
  else if (l.kind !== "missing" && chance(0.12)) l.label = labelFor(l.target);
  // A label the same as the title says nothing, so it is left off.
  if (l.label === l.target) delete l.label;
  return { ...l, text: linkText(l) };
}

function dailyDates(): string[] {
  const last = new Date(`${DAILY.last}T12:00:00Z`);
  const all: string[] = [];
  for (let i = DAILY.span - 1; i >= 0; i--) {
    all.push(new Date(last.getTime() - i * 86400000).toISOString().slice(0, 10));
  }
  // Skip some days at random, but never the last one.
  const keep = new Set(all);
  while (keep.size > DAILY.count) {
    const d = pick(all.slice(0, -1));
    keep.delete(d);
  }
  return all.filter((d) => keep.has(d));
}

async function main() {
  const topics = [...TOPICS, PRIVATE_TOPIC];
  // Languages are dealt out before any request, so the seeded order never depends on timing.
  const slots = topics.map((t) => langSlots(t.count, t.langs));
  const drafts = await pool(topics, 6, (t, i) => planTopic(t, slots[i] as Lang[]));

  // Titles are unique across the vault: a repeat gets its topic's name after it.
  const notes: PlannedNote[] = [];
  const byTitle = new Map<string, PlannedNote>();
  const renamed = new Map<string, Map<string, string>>();
  topics.forEach((topic, ti) => {
    const draft = drafts[ti] as Draft;
    const names = new Map<string, string>();
    renamed.set(topic.key, names);
    for (const d of draft.notes) {
      let title = d.title;
      if (!title || byTitle.has(title.toLowerCase())) title = `${d.title} (${topic.name})`;
      if (byTitle.has(title.toLowerCase())) continue;
      names.set(d.title, title);
      const tags = [...new Set((d.tags ?? []).map((t) => t.replace(/^#/, "").trim()))].filter(
        Boolean,
      );
      const inlineAll = chance(0.25);
      const note: PlannedNote = {
        path: `${topic.folder}/${title}.md`,
        title,
        topic: topic.key,
        lang: ["en", "zh", "mixed"].includes(d.lang) ? d.lang : "mixed",
        ...(chance(0.5) ? { id: newId() } : {}),
        tags: {
          properties: inlineAll ? [] : tags,
          inline: inlineAll ? tags : chance(0.15) && tags[0] ? [tags[0]] : [],
        },
        props: d.props ?? {},
        private: false,
        summary: d.summary,
        length: ["short", "medium", "long"].includes(d.length) ? d.length : "medium",
        h1: chance(0.45),
        headings: d.length === "short" ? [] : (d.headings ?? []).map(cleanTitle).filter(Boolean),
        features: d.features ?? [],
        links: [],
        embeds: [],
      };
      notes.push(note);
      byTitle.set(title.toLowerCase(), note);
    }
  });

  // Links inside each topic, then the deliberately missing ones.
  const missing: Array<{ title: string; from: string }> = [];
  let dropped = 0;
  topics.forEach((topic, ti) => {
    const draft = drafts[ti] as Draft;
    const names = renamed.get(topic.key) as Map<string, string>;
    for (const d of draft.notes) {
      const from = byTitle.get((names.get(d.title) ?? "").toLowerCase());
      if (!from) continue;
      for (const raw of d.links ?? []) {
        const target = byTitle.get((names.get(cleanTitle(raw)) ?? cleanTitle(raw)).toLowerCase());
        if (!target || target === from || from.links.some((l) => l.path === target.path)) {
          dropped++;
          continue;
        }
        from.links.push(
          decorate({ target: target.title, path: target.path, kind: "topic" }, target),
        );
      }
    }
    for (const w of draft.wanted) {
      const from = byTitle.get((names.get(cleanTitle(w.from)) ?? "").toLowerCase());
      const title = cleanTitle(w.title);
      if (!from || byTitle.has(title.toLowerCase())) continue;
      from.links.push(decorate({ target: title, path: null, kind: "missing" }));
      missing.push({ title, from: from.path });
    }
  });

  // Links across topics.
  const catalogue = new Map<string, string[]>();
  for (const n of notes) catalogue.set(n.topic, [...(catalogue.get(n.topic) ?? []), n.title]);
  const cross = await pool(topics, 6, (t) =>
    crossLinks(
      t,
      notes.filter((n) => n.topic === t.key),
      catalogue,
    ),
  );
  for (const list of cross) {
    for (const { from, to } of list) {
      const a = byTitle.get(cleanTitle(from).toLowerCase());
      const b = byTitle.get(cleanTitle(to).toLowerCase());
      if (!a || !b || a === b || a.topic === b.topic || a.links.some((l) => l.path === b.path)) {
        dropped++;
        continue;
      }
      a.links.push(decorate({ target: b.title, path: b.path, kind: "cross" }, b));
    }
  }

  // Pictures, embedded by name or by path.
  for (const n of notes) {
    const files = ATTACHMENTS[n.topic];
    if (files && chance(0.2)) {
      const f = pick(files);
      n.embeds.push(chance(0.5) ? f : `Attachments/${f}`);
    }
  }

  // Daily notes.
  const dates = dailyDates();
  const dailyLangs = langSlots(dates.length, DAILY.langs);
  const meetingsOn = new Map<string, PlannedNote[]>();
  for (const n of notes) {
    const m = /^(\d{4}-\d{2}-\d{2}) /.exec(n.title);
    if (n.topic === "meetings" && m?.[1]) {
      meetingsOn.set(m[1], [...(meetingsOn.get(m[1]) ?? []), n]);
    }
  }
  // Topics a day is most often about, so the dailies read like a working life.
  const dayTopics = [
    ["world-models", 5],
    ["gripper", 5],
    ["papers", 3],
    ["robot-learning", 2],
    ["running", 3],
    ["cooking", 2],
    ["tea", 2],
    ["chinese", 2],
    ["health", 1],
    ["money", 1],
    ["books", 1],
    ["photography", 1],
    ["code", 2],
    ["lab", 1],
    ["people", 1],
    ["home", 1],
    ["private", 1],
    ["go", 1],
    ["music", 1],
    ["cycling", 1],
  ] as const;
  const weighted = dayTopics.flatMap(([k, w]) => Array<string>(w).fill(k));
  const dailyMissing = ["Gripper v4 ideas", "周末计划"];
  dates.forEach((date, i) => {
    const links: PlannedLink[] = [];
    for (const m of meetingsOn.get(date) ?? []) {
      links.push(decorate({ target: m.title, path: m.path, kind: "daily" }, m));
    }
    const k = between(0, 4);
    for (let j = 0; j < k; j++) {
      const topic = pick(weighted);
      const candidates = notes.filter((n) => n.topic === topic);
      const t = pick(candidates);
      if (!t || links.some((l) => l.path === t.path)) continue;
      links.push(decorate({ target: t.title, path: t.path, kind: "daily" }, t));
    }
    const prev = dates[i - 1];
    if (prev && chance(0.12)) {
      links.push({ target: prev, path: `Daily/${prev}.md`, kind: "daily", text: `[[${prev}]]` });
    }
    if (i === 30 || i === 85) {
      const title = dailyMissing[i === 30 ? 0 : 1] as string;
      links.push({ target: title, path: null, kind: "missing", text: `[[${title}]]` });
      missing.push({ title, from: `Daily/${date}.md` });
    }
    const hasTasks = chance(0.65);
    const total = hasTasks ? between(1, 6) : 0;
    const done = date < "2026-10-05" ? between(0, total) : between(0, Math.min(1, total));
    const inline = chance(0.1) ? [pick(["health", "money", "health/sleep"])] : [];
    notes.push({
      path: `Daily/${date}.md`,
      title: date,
      topic: "daily",
      lang: dailyLangs[i] as Lang,
      ...(chance(0.5) ? { id: newId() } : {}),
      tags: { properties: [], inline },
      props: {},
      private: false,
      summary: "",
      length: pick(["short", "short", "medium", "medium", "long"] as const),
      h1: false,
      headings: [],
      features: total > 0 ? ["tasks"] : [],
      links,
      embeds: [],
      tasks: { open: total - done, done },
    });
  });

  // Some notes point at the daily note of the day they were written.
  const dailyPaths = new Set(dates.map((d) => `Daily/${d}.md`));
  for (const n of notes) {
    if (n.topic === "daily") continue;
    const m = /^(\d{4}-\d{2}-\d{2}) /.exec(n.title);
    const day = m?.[1] ?? (chance(0.03) ? pick(dates) : undefined);
    if (day && dailyPaths.has(`Daily/${day}.md`) && chance(0.6)) {
      n.links.push({ target: day, path: `Daily/${day}.md`, kind: "daily", text: `[[${day}]]` });
    }
  }

  // Privacy: the Private folder, or a private tag anywhere.
  for (const n of notes) {
    const tags = [...n.tags.properties, ...n.tags.inline];
    if (n.topic === "private") n.private = "folder";
    else if (tags.some(isPrivateTag)) n.private = "tag";
  }

  // The planner leant towards English and mixed. Bring Chinese up to about a quarter by moving mixed
  // notes whose titles already have Chinese in them to Chinese (which still allows English terms).
  // No randomness here, so the steps above keep their seeded order.
  const han = /[一-鿿]/;
  const target = Math.round(notes.length * 0.25);
  const movable = notes
    .filter((n) => n.lang === "mixed" && n.topic !== "daily" && han.test(n.title))
    .sort(
      (a, b) =>
        Number(/[a-z]/i.test(a.title)) - Number(/[a-z]/i.test(b.title)) ||
        a.path.localeCompare(b.path),
    );
  let zh = notes.filter((n) => n.lang === "zh").length;
  for (const n of movable) {
    if (zh >= target) break;
    n.lang = "zh";
    zh++;
  }

  const count = (f: (n: PlannedNote) => boolean) => notes.filter(f).length;
  const plan = {
    status: "generated; ground truth for link and tag tests",
    about:
      "The plan behind fixtures/realistic-vault, made by scripts/gen/plan-vault.ts before the notes were written by scripts/gen/write-vault.ts. Links listed here are the intended ones; a note may hold further links the writer added. People, events and paper details are invented, though some papers and books are real.",
    person: PERSON.replace(/\s+/g, " "),
    settings: { version: 1, private_tags: PRIVATE_TAGS },
    totals: {
      notes: notes.length,
      en: count((n) => n.lang === "en"),
      zh: count((n) => n.lang === "zh"),
      mixed: count((n) => n.lang === "mixed"),
      daily: count((n) => n.topic === "daily"),
      privateByFolder: count((n) => n.private === "folder"),
      privateByTag: count((n) => n.private === "tag"),
      withId: count((n) => n.id !== undefined),
      links: notes.reduce((s, n) => s + n.links.length, 0),
      droppedDraftLinks: dropped,
    },
    topics: topics.map((t) => ({ key: t.key, name: t.name, folder: t.folder, tags: t.tags })),
    attachments: [...new Set(Object.values(ATTACHMENTS).flat())].map((f) => `Attachments/${f}`),
    deliberatelyMissing: missing,
    notes,
  };
  writeFileSync(PLAN_FILE, `${JSON.stringify(plan, null, 1)}\n`);
  console.log(JSON.stringify(plan.totals, null, 2));
  console.log(spendReport());
}

await main();
