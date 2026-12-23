// Emoji for Pompom (docs/emoji-plan.md): the bundled table of names, and plain functions over it,
// shared by core (indexing, commands) and the web app (the `:` menu, the picker). No Node and no
// browser code. The table loads on first use (`loadEmoji`); the quick test and the code words need
// no table.
import type { Row, Table } from "./types.ts";

export type { Row, Table } from "./types.ts";

export interface Emoji {
  /** The character, as the file holds it (fully qualified). */
  emoji: string;
  /** The category's key (`smileys-emotion`, `people-body` and so on). */
  group: string;
  /** Unicode's order, the picker's. */
  order: number;
  /** The Unicode Emoji version it came in. */
  version: number;
  /** English name and search words, from Unicode CLDR. */
  name: string;
  words: string[];
  /** Simplified Chinese name and search words, from Unicode CLDR. */
  zhName: string;
  zhWords: string[];
  /** GitHub's short names, without the colons (`+1`, `tada`). */
  shortNames: string[];
  /** The five tones, light to dark, when it takes one. */
  tones?: string[];
}

export interface Group {
  key: string;
  name: string;
}

/** Emoji presentation selector, dropped when comparing and in code words. */
const VS16 = /️/g;
/** The five skin tone modifiers. */
const TONE = /[\u{1F3FB}-\u{1F3FF}]/gu;

// biome-ignore lint/complexity/useRegexLiterals: Node 24 supports v; the shared TypeScript target is ES2023.
const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/** One note icon, trimmed but otherwise kept as written, without loading the name table. */
export function iconOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const icon = value.trim();
  if (ONE_EMOJI.test(icon)) return icon;
  if ([...icon].length === 1 && ONE_EMOJI.test(`${icon}\uFE0F`)) return icon;
  return undefined;
}

/**
 * Whether text may hold an emoji: one quick test, conservative so it never misses one (a false yes
 * costs only the full scan). Pictographs, regional indicators (flags), the keycap mark and the
 * emoji selector (section 7).
 */
export function mayHoldEmoji(text: string): boolean {
  return /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}⃣️]/u.test(text);
}

/**
 * The search code word for one emoji: `emo` and its code points in hexadecimal, joined by `x`,
 * without the presentation selector (so 🚀 and its spelling with U+FE0F are one word): 🚀 is
 * `emo1f680`. Only letters and digits, so every tokeniser keeps it whole.
 */
export function codeWord(emoji: string): string {
  const points = [...emoji.replace(VS16, "")].map((c) => (c.codePointAt(0) as number).toString(16));
  return `emo${points.join("x")}`;
}

/** The code word with any tone taken out: every tone of an emoji carries it (👍🏽 and 👍). */
export function tonelessCodeWord(emoji: string): string {
  return codeWord(withoutTone(emoji));
}

/** The emoji with its skin tones taken out. */
export function withoutTone(emoji: string): string {
  return emoji.replace(TONE, "");
}

/** Lower case, NFKC, with spaces, underscores, hyphens and colons counting alike (as nothing). */
export function fold(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_\-:]+/g, "");
}

/** The words of a name or a search word: `thumbs up` is `thumbs` and `up`. */
export function wordsOf(s: string): string[] {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .split(/[\s_\-:,.()“”"']+/)
    .filter(Boolean);
}

const HAN = /\p{Script=Han}/u;

interface Indexed {
  e: Emoji;
  /** Exact names: short names, the English and the Chinese name, folded. */
  exact: string[];
  /** Words of the names and search words, for "starts with". */
  starts: string[];
  /** Search words, folded, for "contains". */
  contains: string[];
  /** Chinese names and words, for a Chinese query. */
  han: string[];
}

export interface SearchOptions {
  /** At most this many (default 20). */
  limit?: number;
  /** Your own use of an emoji, higher first, within a tier (section 4). Unicode's order after it. */
  use?: (emoji: string) => number;
  /** Leave out emoji newer than this Unicode version (one this machine cannot draw). */
  upTo?: number;
}

export class EmojiData {
  readonly source: string;
  readonly emojiVersion: number;
  readonly all: readonly Emoji[];
  readonly groups: readonly Group[];
  readonly #indexed: Indexed[];
  readonly #byChar = new Map<string, Emoji>();

  constructor(table: Table) {
    this.source = table.source;
    this.emojiVersion = table.emojiVersion;
    const keys = new Map(table.groups.map(([order, key]) => [order, key]));
    this.groups = table.groups.map(([, key, name]) => ({ key, name }));
    this.all = table.rows.map((r: Row) => {
      const e: Emoji = {
        emoji: r[0],
        group: keys.get(r[1]) ?? "",
        order: r[2],
        version: r[3],
        name: r[4],
        words: r[5],
        zhName: r[6],
        zhWords: r[7],
        shortNames: r[8],
      };
      if (r[9]) e.tones = r[9];
      return e;
    });
    this.#indexed = this.all.map((e) => {
      const names = [e.name, ...e.words];
      return {
        e,
        exact: [...e.shortNames, e.name, e.zhName].filter(Boolean).map(fold),
        starts: [
          ...e.shortNames.map(fold),
          fold(e.name),
          ...names.flatMap(wordsOf),
          ...e.shortNames.flatMap(wordsOf),
        ],
        contains: e.words.map(fold),
        han: [e.zhName, ...e.zhWords].filter(Boolean).map(fold),
      };
    });
    for (const e of this.all) {
      this.#byChar.set(key(e.emoji), e);
      for (const t of e.tones ?? []) this.#byChar.set(key(t), e);
    }
  }

  /** The emoji a character is, with any tone or presentation selector: 👍🏽 is thumbs up. */
  byChar(s: string): Emoji | undefined {
    return this.#byChar.get(key(s)) ?? this.#byChar.get(key(withoutTone(s)));
  }

  /** One category's emoji in Unicode's order, or undefined for an unknown key. */
  inGroup(group: string): Emoji[] | undefined {
    if (!this.groups.some((g) => g.key === group)) return undefined;
    return this.all.filter((e) => e.group === group);
  }

  /** The emoji in a tone (1 light to 5 dark), or as it is for 0 or one that takes none. */
  withTone(e: Emoji, tone: number): string {
    return (tone >= 1 && tone <= 5 && e.tones?.[tone - 1]) || e.emoji;
  }

  /**
   * Emoji for words, a short name or an emoji itself, in tiers (section 3): exactly a name; a name
   * starts with it; a word of a name or a search word starts with it; a search word contains it
   * (three characters or more). Within a tier by `use`, then Unicode's order.
   */
  search(query: string, o: SearchOptions = {}): Emoji[] {
    const limit = o.limit ?? 20;
    const q = fold(query);
    if (!q) return [];
    const own = this.byChar(query.trim());
    if (own && (o.upTo === undefined || own.version <= o.upTo)) return [own];
    const han = HAN.test(q);
    const found: { e: Emoji; tier: number }[] = [];
    for (const x of this.#indexed) {
      if (o.upTo !== undefined && x.e.version > o.upTo) continue;
      let tier = 0;
      if (x.exact.includes(q)) tier = 1;
      else if (han) {
        // Chinese has no spaces between words: a name or word that starts with it, then one that
        // holds it (笑 finds 笑脸, then 哭笑不得).
        if (x.han.some((w) => w.startsWith(q))) tier = 2;
        else if (x.han.some((w) => w.includes(q))) tier = 3;
      } else if (x.exact.some((w) => w.startsWith(q))) tier = 2;
      else if (x.starts.some((w) => w.startsWith(q))) tier = 3;
      else if (q.length >= 3 && x.contains.some((w) => w.includes(q))) tier = 4;
      if (tier) found.push({ e: x.e, tier });
    }
    const use = o.use;
    found.sort(
      (a, b) =>
        a.tier - b.tier || (use ? use(b.e.emoji) - use(a.e.emoji) : 0) || a.e.order - b.e.order,
    );
    return found.slice(0, limit).map((f) => f.e);
  }

  /**
   * The emoji in text, one per place: a family or a flag is one emoji, not its parts. A character
   * drawn as text unless it has the emoji selector (©, ™, ↔) counts only with the selector, so a
   * note's © is not an emoji; characters that are no emoji of the table are passed over.
   */
  *scan(text: string): Generator<{ emoji: Emoji; at: number; text: string }> {
    if (!mayHoldEmoji(text)) return;
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    for (const s of seg.segment(text)) {
      if (!mayHoldEmoji(s.segment)) continue;
      const e = this.byChar(s.segment);
      if (!e) continue;
      if (
        e.emoji.includes("\uFE0F") &&
        !s.segment.includes("\uFE0F") &&
        [...s.segment].length === 1
      )
        continue;
      yield { emoji: e, at: s.index, text: s.segment };
    }
  }
}

function key(s: string): string {
  return s.replace(VS16, "");
}

let loading: Promise<EmojiData> | undefined;

/** The table, loaded once on first use and kept: a dynamic import, so no screen waits for it. */
export function loadEmoji(): Promise<EmojiData> {
  loading ??= import("./now.ts")
    .then((m) => m.emojiNow())
    .catch((e: unknown) => {
      // Not fetched or not built (a network blip, a reload under way, or an update under the
      // page): not kept here. A second import() of the same module is answered by the browser from
      // its kept failure, with no request (Chromium and WebKit; test 9d5), so the web app says to
      // reload (apps/web/src/live/emoji.ts, emojiTable; emojiUnfetched.ts).
      loading = undefined;
      throw e;
    });
  return loading;
}
