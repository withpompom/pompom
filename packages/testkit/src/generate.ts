import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { Random } from "./random.ts";
import { EN_WORDS, longTailVocabulary, TAG_ROOTS, ZH_WORDS } from "./words.ts";

const VOCAB = longTailVocabulary(new Random(99));

export interface GenerateOptions {
  /** Where to write. Must be an empty or missing folder inside the system temp folder. */
  out: string;
  notes: number;
  seed?: number;
}

export interface GeneratedVault {
  out: string;
  notes: number;
  links: number;
  brokenLinks: number;
  bytes: number;
}

interface PlannedNote {
  path: string;
  title: string;
  chinese: boolean;
  headings: string[];
}

const FOLDERS = [
  "",
  "Inbox",
  "Daily",
  "Research",
  "Research/Robotics",
  "Research/World models",
  "Research/Robotics/Grasping",
  "Reading",
  "Projects",
  "Projects/Arm",
  "Cooking",
  "Travel",
  "Archive",
  "Archive/2024",
  "Archive/2025",
  "研究",
  "生活",
  "Private",
];

/** Real path of `path`, resolving through its nearest existing ancestor, without creating anything. */
function realPathOf(path: string): string {
  const parent = dirname(path);
  if (existsSync(path)) return realpathSync(path);
  if (parent === path) return path;
  return join(realPathOf(parent), path.slice(parent.length + 1));
}

/** Refuse anything outside the temp folder, so a generator run can never touch a real vault. */
/** Where a generated vault may go: inside the temp folder, empty. Checked before anything is made. */
export function checkOut(out: string): string {
  const real = realPathOf(resolve(out));
  const temp = realpathSync(tmpdir());
  if (!(real + sep).startsWith(temp + sep)) {
    throw new Error(`Refusing to write outside the temp folder (${temp}): ${real}`);
  }
  mkdirSync(real, { recursive: true });
  if (readdirSync(real).length > 0) throw new Error(`Folder is not empty: ${real}`);
  return real;
}

/** Body words follow a long tail: a few words are everywhere, most are rare. */
const enWord = (rng: Random) => VOCAB.en[rng.skewed(VOCAB.en.length, 4)] as string;
const zhWord = (rng: Random) => VOCAB.zh[rng.skewed(VOCAB.zh.length, 4)] as string;

/** Emoji the generated notes hold: plain, toned, a flag, a keycap, a family, one with its selector. */
const EMOJI = ["🚀", "😄", "👍🏽", "🇬🇧", "1️⃣", "👨‍👩‍👧", "❤️", "🌱", "🎉", "🤖"];

function sentence(rng: Random, chinese: boolean): string {
  if (chinese) {
    const n = rng.int(6, 14);
    let s = "";
    for (let i = 0; i < n; i++) {
      // Mixed-language notes drop English words into Chinese text with no space, as people write.
      s += rng.chance(0.08) ? enWord(rng) : zhWord(rng);
      if (i > 2 && i < n - 1 && rng.chance(0.12)) s += "，";
    }
    return `${s}。`;
  }
  const n = rng.int(6, 18);
  const words: string[] = [];
  for (let i = 0; i < n; i++) words.push(rng.chance(0.03) ? zhWord(rng) : enWord(rng));
  const first = words[0] ?? "note";
  words[0] = first.charAt(0).toUpperCase() + first.slice(1);
  return `${words.join(" ")}.`;
}

function title(rng: Random, chinese: boolean, used: Set<string>): string {
  for (let attempt = 0; ; attempt++) {
    let t: string;
    if (chinese) {
      t = Array.from({ length: rng.int(1, 3) }, () => rng.pick(ZH_WORDS)).join("");
    } else {
      const words = Array.from({ length: rng.int(1, 4) }, () => rng.pick(EN_WORDS));
      const first = words[0] ?? "note";
      words[0] = first.charAt(0).toUpperCase() + first.slice(1);
      t = words.join(" ");
    }
    if (attempt > 3) t = `${t} ${attempt}`;
    const key = t.toLowerCase();
    // About one title in a hundred is allowed to repeat, in another folder, as happens in real vaults.
    if (!used.has(key) || (attempt === 0 && rng.chance(0.01))) {
      used.add(key);
      return t;
    }
  }
}

function plan(rng: Random, count: number): PlannedNote[] {
  const used = new Set<string>();
  const notes: PlannedNote[] = [];
  const paths = new Set<string>();
  const start = Date.UTC(2020, 0, 1);
  for (let i = 0; i < count; i++) {
    const daily = rng.chance(0.15);
    let folder: string;
    let t: string;
    let chinese = rng.chance(0.25);
    if (daily) {
      folder = "Daily";
      t = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
      chinese = rng.chance(0.3);
    } else {
      folder = rng.pick(FOLDERS.filter((f) => f !== "Daily"));
      t = title(rng, chinese, used);
    }
    let path = folder ? `${folder}/${t}.md` : `${t}.md`;
    if (paths.has(path.toLowerCase())) path = path.replace(/\.md$/, ` ${i}.md`);
    paths.add(path.toLowerCase());
    const headings = Array.from({ length: rng.int(0, 4) }, () =>
      chinese
        ? rng.pick(ZH_WORDS) + rng.pick(ZH_WORDS)
        : `${rng.pick(EN_WORDS)} ${rng.pick(EN_WORDS)}`,
    );
    notes.push({ path, title: path.slice(path.lastIndexOf("/") + 1, -3), chinese, headings });
  }
  return notes;
}

/** Write a vault of `notes` markdown files. The same seed always gives the same vault. */
export function generateVault(options: GenerateOptions): GeneratedVault {
  const out = checkOut(options.out);
  const rng = new Random(options.seed ?? 1);
  const notes = plan(rng, options.notes);
  // Popularity order: link targets are drawn from this shuffled list with a heavy head.
  const popular = [...notes];
  for (let i = popular.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [popular[i], popular[j]] = [popular[j] as PlannedNote, popular[i] as PlannedNote];
  }
  const titleCount = new Map<string, number>();
  for (const n of notes)
    titleCount.set(n.title.toLowerCase(), (titleCount.get(n.title.toLowerCase()) ?? 0) + 1);
  let links = 0;
  let brokenLinks = 0;
  let bytes = 0;
  const made = new Set<string>();

  for (const [i, note] of notes.entries()) {
    const lines: string[] = ["---", `id: g${i.toString(36)}`];
    const tagCount = rng.int(0, 3);
    if (tagCount > 0) {
      const tags = Array.from({ length: tagCount }, () => {
        const root = rng.pick(TAG_ROOTS);
        return rng.chance(0.4) ? `${root}/${rng.pick(EN_WORDS)}` : root;
      });
      lines.push(`tags: [${[...new Set(tags)].join(", ")}]`);
    }
    if (rng.chance(0.05)) lines.push(`aliases: [${note.title} alias]`);
    lines.push("---", "", `# ${note.title}`, "");

    const link = (): string => {
      links++;
      if (rng.chance(0.01)) {
        brokenLinks++;
        return `[[Missing ${rng.pick(EN_WORDS)} ${i}]]`;
      }
      const target = popular[rng.skewed(popular.length)] as PlannedNote;
      const anchor =
        target.headings.length > 0 && rng.chance(0.1) ? `#${rng.pick(target.headings)}` : "";
      const display = rng.chance(0.1) ? `|${rng.pick(EN_WORDS)}` : "";
      // A bare title when it is unique, as people write; the full path when it is shared.
      const shared = (titleCount.get(target.title.toLowerCase()) ?? 0) > 1;
      const name = shared || rng.chance(0.1) ? target.path.slice(0, -3) : target.title;
      return `[[${name}${anchor}${display}]]`;
    };

    const sections = [null, ...note.headings];
    const paragraphs = rng.logNormal(4, 0.8, 120);
    for (let p = 0; p < paragraphs; p++) {
      const section = sections[Math.floor((p * sections.length) / paragraphs)];
      if (section && !lines.includes(`## ${section}`)) lines.push(`## ${section}`, "");
      const parts: string[] = [];
      for (let s = rng.int(1, 4); s > 0; s--) parts.push(sentence(rng, note.chinese));
      if (rng.chance(0.4)) parts.push(link());
      if (rng.chance(0.1)) parts.push(`#${rng.pick(TAG_ROOTS)}`);
      // Emoji now and then (docs/emoji-plan.md, section 9), in English and Chinese lines, flags and
      // tones too: chosen from the note's place, not the random stream, so the rest is as before.
      if ((i + p) % 17 === 5) parts.push(EMOJI[(i * 7 + p) % EMOJI.length] as string);
      lines.push(parts.join(note.chinese ? "" : " "), "");
      if (rng.chance(0.03))
        lines.push(
          `![[${(popular[rng.skewed(popular.length)] as PlannedNote).path.slice(0, -3)}]]`,
          "",
        );
    }

    const file = join(out, note.path);
    const dir = dirname(file);
    if (!made.has(dir)) {
      mkdirSync(dir, { recursive: true });
      made.add(dir);
    }
    const text = lines.join("\n");
    bytes += Buffer.byteLength(text);
    writeFileSync(file, text);
  }
  return { out, notes: notes.length, links, brokenLinks, bytes };
}
