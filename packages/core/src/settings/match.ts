// Finding a setting by the words typed (docs/settings-plan.md, section 3). Pure and small: the
// catalogue is about 50 entries, so every key matches all of it well under a millisecond, with no
// index. Shared by the page's search, the command bar and `pompom settings show <words>`; each caller
// passes only the text it may match (the page its live values and the dictionary, the bar and the
// command none of the dictionary).
import { CATALOGUE, GROUPS, type SettingEntry } from "./catalogue.ts";

/** Case, full-width forms and accents folded: é finds e, Ａ finds a. */
export const foldSetting = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .normalize("NFKC")
    .toLowerCase();

const HAN = /\p{Script=Han}/u;
const isHan = (ch: string) => HAN.test(ch);

/** The query's parts: split at spaces, then each run of Chinese apart from the rest ("dark模式"). */
export function queryParts(query: string): string[] {
  const parts: string[] = [];
  for (const word of foldSetting(query).split(/[^\p{L}\p{N}]+/u)) {
    let run = "";
    let han: boolean | undefined;
    for (const ch of word) {
      const h = isHan(ch);
      if (han !== undefined && h !== han && run) {
        parts.push(run);
        run = "";
      }
      han = h;
      run += ch;
    }
    if (run) parts.push(run);
  }
  // Punctuation alone matches nothing useful.
  return parts.filter((p) => /[\p{L}\p{N}]/u.test(p));
}

/** Within one wrong, missing, extra or swapped letter. */
function withinOne(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // one wrong
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swapped
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const latinWords = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A Latin part: the start of a word, or, at five letters or more, within one slip of one. */
function latinMatches(part: string, words: string[], slips: boolean): boolean {
  for (const w of words) if (w.startsWith(part)) return true;
  if (!slips || [...part].length < 5) return false;
  for (const w of words)
    for (let n = part.length - 1; n <= part.length + 1; n++)
      if (n <= w.length && withinOne(part, w.slice(0, n))) return true;
  return false;
}

/** A Chinese part: contained in the text, or containing one of its Chinese words of two or more. */
function hanMatches(part: string, text: string, hanWords: string[]): boolean {
  if (text.includes(part)) return true;
  return hanWords.some((w) => w.length >= 2 && part.includes(w));
}

/** How good a field is to match in: a title before a word people use, before a description. */
export const FIELD_RANK = { title: 0, words: 1, value: 2, buttons: 2, description: 3 } as const;
type Field = keyof typeof FIELD_RANK;

interface Prepared {
  fields: { field: Field; text: string; words: string[] }[];
  hanWords: string[];
}

const prepare = (texts: Partial<Record<Field, string[]>>): Prepared => {
  const fields: Prepared["fields"] = [];
  const hanWords: string[] = [];
  for (const [field, list] of Object.entries(texts) as [Field, string[]][]) {
    for (const raw of list) {
      const text = foldSetting(raw);
      fields.push({ field, text, words: latinWords(text) });
      for (const w of text.split(/[^\p{Script=Han}]+/u)) if (w.length >= 2) hanWords.push(w);
    }
  }
  return { fields, hanWords };
};

// The catalogue's own text is folded once and kept, by its entry (whose words never change; a
// row with its section's id, as a section's words join it): each key matches it again, and folding
// is most of the work (a key took 2.5 ms on a busy Linux runner when every key folded it afresh).
const kept = new WeakMap<object, Map<string, Prepared>>();
const preparedOnce = (
  owner: object,
  which: string,
  texts: () => Partial<Record<Field, string[]>>,
): Prepared => {
  let mine = kept.get(owner);
  if (!mine) {
    mine = new Map();
    kept.set(owner, mine);
  }
  let p = mine.get(which);
  if (!p) {
    p = prepare(texts());
    mine.set(which, p);
  }
  return p;
};

/** The best rank at which every part matches somewhere, or undefined. */
function rankOf(parts: string[], p: Prepared, slips = true): number | undefined {
  let worst = -1;
  for (const part of parts) {
    const han = isHan([...part][0] ?? "");
    let best: number | undefined;
    for (const f of p.fields) {
      const hit = han ? hanMatches(part, f.text, p.hanWords) : latinMatches(part, f.words, slips);
      if (hit && (best === undefined || FIELD_RANK[f.field] < best)) best = FIELD_RANK[f.field];
    }
    if (best === undefined) return undefined;
    worst = Math.max(worst, best);
  }
  return worst;
}

/** What only the page can add to a row's text: values it has loaded, and your dictionary's words. */
export interface Extra {
  values?: string[];
  /** Your dictionary's words: matched on the page only, never by the bar or a command. */
  dictionary?: string[];
}

export interface SettingMatch {
  id: string;
  rank: number;
  /** The words matched in the dictionary, so the page opens the list far enough to show them. */
  dictionary?: string[];
}

export interface SearchResult {
  /** Matching rows, best first (by rank, then the page's order). */
  rows: SettingMatch[];
  /** Sections shown, in the page's order: each holding a match, or matched whole by its title. */
  sections: string[];
  /** Sections whose title matched: all their rows show. */
  whole: string[];
  /** The parts of the query, folded, for marking the matched words. */
  parts: string[];
  /** The words name Needs you (its own kind of entry: in no group, shown while it holds something). */
  needs: boolean;
}

export interface SearchOptions {
  /** Whether an entry is on this computer; absent ones never match. */
  present?: (entry: SettingEntry) => boolean;
  /** Text the caller may match beyond the catalogue's own, by row id. */
  extra?: Record<string, Extra>;
  entries?: readonly SettingEntry[];
}

const entryTexts = (
  e: SettingEntry,
  extra?: Extra,
  sectionWords: string[] = [],
): Partial<Record<Field, string[]>> => ({
  title: [e.title, e.zh],
  // A row is found by its section's words too: "单词" finds the dictionary's list.
  words: [...e.words, ...sectionWords],
  description: [e.description],
  buttons: e.buttons ?? [],
  value: [...(extra?.values ?? [])],
});

/**
 * Every row and section that matches the words typed. An empty query matches nothing. A slip is
 * allowed only when nothing matches as typed: "spell" finds Spelling, never also "shell".
 */
export function searchSettings(query: string, options: SearchOptions = {}): SearchResult {
  const exact = searchWith(query, options, false);
  return exact.rows.length || exact.whole.length || exact.needs
    ? exact
    : searchWith(query, options, true);
}

function searchWith(query: string, options: SearchOptions, slips: boolean): SearchResult {
  const entries = options.entries ?? CATALOGUE;
  const parts = queryParts(query);
  const result: SearchResult = { rows: [], sections: [], whole: [], parts, needs: false };
  if (!parts.length) return result;
  result.needs = entries.some(
    (e) =>
      e.kind === "needs" &&
      rankOf(
        parts,
        preparedOnce(e, "all", () => entryTexts(e)),
        slips,
      ) !== undefined,
  );
  const here = options.present ?? (() => true);
  const order = new Map(entries.map((e, i) => [e.id, i]));
  const sections = new Set<string>();
  // A group's or a section's title shows its sections whole.
  for (const e of entries) {
    if (e.kind !== "section" || !here(e)) continue;
    const group = groupTitle(e.group);
    if (
      rankOf(
        parts,
        preparedOnce(e, "title", () => ({ title: [e.title, e.zh] })),
        slips,
      ) !== undefined ||
      rankOf(
        parts,
        preparedOnce(e, "group", () => ({ title: group })),
        slips,
      ) !== undefined
    ) {
      result.whole.push(e.id);
      sections.add(e.id);
    }
  }
  for (const e of entries) {
    if (e.kind !== "row" || !e.section || !here(e)) continue;
    const parent = entries.find((s) => s.id === e.section);
    if (parent && !here(parent)) continue;
    const extra = options.extra?.[e.id];
    // Values the page has loaded change; the catalogue's own text with its section's words does not.
    const texts = extra?.values?.length
      ? prepare(entryTexts(e, extra, parent?.words))
      : preparedOnce(e, `row ${parent?.id ?? ""}`, () => entryTexts(e, undefined, parent?.words));
    let rank = rankOf(parts, texts, slips);
    let dictionary: string[] | undefined;
    if (extra?.dictionary?.length) {
      const hits = extra.dictionary.filter(
        (w) => rankOf(parts, prepare({ value: [w] }), slips) !== undefined,
      );
      if (hits.length) {
        dictionary = hits;
        rank = Math.min(rank ?? FIELD_RANK.value, FIELD_RANK.value);
      }
    }
    // In a section matched whole, every row stands with its title.
    if (result.whole.includes(e.section)) rank = FIELD_RANK.title;
    if (rank === undefined) continue;
    result.rows.push({ id: e.id, rank, ...(dictionary ? { dictionary } : {}) });
    sections.add(e.section);
  }
  result.rows.sort((a, b) => a.rank - b.rank || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  result.sections = entries.filter((e) => sections.has(e.id)).map((e) => e.id);
  return result;
}

const groupTitle = (id: string): string[] => {
  const g = GROUPS.find((x) => x.id === id);
  return g ? [g.title, g.zh, ...g.words] : [];
};

/**
 * When nothing on this computer matches: what the words name that is not here, if anything
 * ("Spelling is switched off on this computer.").
 */
export function absentMatch(
  query: string,
  present: (entry: SettingEntry) => boolean,
  entries: readonly SettingEntry[] = CATALOGUE,
): string | undefined {
  const parts = queryParts(query);
  if (!parts.length) return undefined;
  for (const e of entries) {
    if (present(e) || !e.absent) continue;
    if (
      rankOf(
        parts,
        preparedOnce(e, "all", () => entryTexts(e)),
      ) !== undefined
    )
      return e.absent;
  }
  return undefined;
}
