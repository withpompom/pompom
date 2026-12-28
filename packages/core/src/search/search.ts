import type Database from "better-sqlite3";
import type { Privacy } from "../privacy/classify.ts";
import { shadowedLinks } from "../privacy/shadow.ts";
import { looksLikeTable, tableLineWords } from "../tables/row-words.ts";
import { macZone } from "../tasks/clock.ts";
import { shownPassage } from "../tasks/shown-words.ts";
import { type DayQuery, dayQuery } from "./day-query.ts";
import { dayWhere, searchDays } from "./day-search.ts";
import { emojiOccurrences, iconText, queryEmoji, withoutEmoji } from "./emoji-index.ts";
import { withoutAskingWords } from "./question.ts";
import { DOC_WEIGHTS, RESTRICTED_PDFS, SearchIndex } from "./store.ts";
import { chineseWords, HAS_CJK, pairs } from "./text.ts";
import { allowedEdits, editDistance, keysFor } from "./typo.ts";

/**
 * What search reads: the vault's index, or another built the same way from the same tokenising
 * (the trash's own index, `files/trash-index.ts`): its `notes`, `paras`, `names`, `links`, `vocab`,
 * `typo_keys` and `doc_fts` tables.
 */
export interface Searchable {
  readonly db: Database.Database;
  /** The emoji piece is on for this index: it has `emoji_fts` (docs/emoji-plan.md, section 7). */
  readonly emoji?: boolean;
  privacyOf(path: string): Privacy | undefined;
}

export interface SearchOptions {
  limit?: number;
  /**
   * An FTS5 expression every text match must also meet, on the ranking table's columns (the trash's
   * `path:` and `#tag`). Exact names and day notes are not held to it: the caller checks those.
   */
  match?: string;
  /**
   * Leave out, before any cut, the rows the index's `held` table names, ranking otherwise as usual:
   * the trash's Private chip, which searches only what was private.
   */
  leaveOut?: boolean;
  /**
   * Only public notes, for an audience that may not see others (step 13). Nothing about another
   * note may change what is shown: notes are filtered before any cut, ranking uses only what is in
   * the notes shown (no index-wide statistics), links count only from public notes, and there is no
   * typo help, whose word list holds every note's words.
   */
  publicOnly?: boolean;
  /** The time recency is measured from, in ms. Tests pass a fixed value so results repeat exactly. */
  now?: number;
  /**
   * Also find words in the pages of the vault's PDFs (docs/capture-step4-1b-plan.md, section 4),
   * as hits of `kind: "pdf"`. Asked for by each caller that shows them and judges them as files;
   * every other caller keeps notes only, so a new route stays closed until it is made ready (rule 8).
   */
  pdfs?: boolean;
  /**
   * Also find words read from the vault's pictures (docs/capture-step5-plan.md, part B item 3), as
   * hits of `kind: "picture"`. Closed unless asked, as `pdfs` is: a caller asks only once it shows
   * such a hit as a picture and never reads its file as text.
   */
  pictures?: boolean;
  /** The zone "today" and "last week" are read in; this Mac's when not given. */
  zone?: string;
}

/** `day`: a daily note on a day the whole query names ("Oct", "Fri", "24 Oct"). */
/** `pdf`: words on a page of a PDF in the vault. `picture`: words read from a picture in it. */
export type MatchReason = "title" | "heading" | "text" | "typo" | "day" | "pdf" | "picture";

export interface SearchResult {
  /** A note, a PDF's page (`page`), or a picture's words; a note when not said. */
  kind?: "note" | "pdf" | "picture";
  /** For a PDF: the page of its best match, counted from 1. */
  page?: number;
  /**
   * For a PDF or a picture: the hash of its bytes as the index read them, which its text belongs
   * to.
   */
  hash?: string;
  path: string;
  title: string;
  icon?: string | null;
  /** Other names the note answers to (its `aliases` property). */
  aliases: string[];
  folder: string;
  score: number;
  /**
   * Whether the note is private, or its privacy is not known (counted as private). Always false
   * for a public-only caller, who is never shown a private note.
   */
  private: boolean;
  /** The best matching passage, and where the query words sit in it. */
  passage: Quote & { headingPath: string[]; line: number };
  /** How many paragraphs in the note match; for a PDF, how many of its pages. */
  matches: number;
  why: MatchReason;
  /**
   * For a picture: a note that shows it (the most recently changed, among the notes this caller may
   * see), and the line of that note it is shown on, so opening the hit opens the note scrolled to
   * the picture (docs/capture-step5-plan.md, part B item 3). None when no such note shows it: the
   * picture opens on its own.
   */
  shownIn?: { path: string; title: string; icon?: string | null; line: number; private: boolean };
  /**
   * For a note: its passage is the text of a picture it shows (a kept screenshot's callout), whose
   * own hit was folded into this one; the picture and the line it is shown on, so the hit reads
   * "in the picture" and opens at the picture.
   */
  picture?: { path: string; line: number };
}

interface Unit {
  /** Lower-case, accents removed, as typed; for an emoji, the code word every tone of it carries. */
  text: string;
  kind: "latin" | "cjk" | "phrase" | "emoji";
  prefix: boolean;
  typos: string[];
  /** An emoji's own code word, tone and all, which ranks a note holding it exactly a little higher. */
  exact?: string;
  /** The emoji piece is on: emoji named by the unit count as occurrences of it (section 7). */
  emoji?: boolean;
}

const CANDIDATES = 200;
const CANDIDATE_MARGIN = 50;
const RERANK = 50;
/**
 * A query word as the index holds it: lower case, and without the accents the index drops from
 * Latin letters (é to e). Other marks stay: a kana's voicing mark makes another sound (ガ is not カ).
 */
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase();
const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;
/** A paragraph with words, numbers or an emoji, not a line of dashes or stars (17 November 2026). */
const worded = (t: string) =>
  /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(t);
const WORD_COLUMNS = "title aliases folder tags h1 h2 h3 body props";
/** Where a word weighs most: the columns a word in most notes is ranked by (`searchText`). */
const STRONG_COLUMNS = "title aliases tags h1 h2 h3";

function parseQuery(query: string, emoji = false): Unit[] {
  const units: Unit[] = [];
  // With the emoji piece on, each emoji is a unit of its own, searched by the code word every tone
  // of it carries, and taken out of the text before the words are read (a keycap's digit is no word).
  if (emoji) {
    const seen = new Set<string>();
    for (const e of queryEmoji(query)) {
      if (seen.has(e.exact)) continue;
      seen.add(e.exact);
      units.push({ text: e.toneless, kind: "emoji", prefix: false, typos: [], exact: e.exact });
    }
    if (units.length > 0) query = withoutEmoji(query);
  }
  const typingLast = /[\p{L}\p{N}]$/u.test(query) && !/"\s*$/.test(query);
  // A word of other letters stops where Chinese starts, so "PyTorch训练", written as notes write it,
  // is the word "pytorch" and the Chinese "训练", as "PyTorch 训练" is.
  const pieces = [
    ...query.matchAll(
      /"([^"]+)"|[\u3400-\u9fff\uf900-\ufaff]+|(?:(?![\u3400-\u9fff\uf900-\ufaff])[\p{L}\p{N}])+/gu,
    ),
  ];
  pieces.forEach((m, i) => {
    if (m[1] !== undefined) {
      // Quotes around nothing but an emoji leave nothing to look for as words.
      if (m[1].trim()) units.push({ text: fold(m[1]), kind: "phrase", prefix: false, typos: [] });
    } else if (HAS_CJK.test(m[0]))
      units.push({ text: m[0], kind: "cjk", prefix: false, typos: [] });
    else
      units.push({
        text: fold(m[0]),
        kind: "latin",
        prefix: typingLast && i === pieces.length - 1,
        typos: [],
      });
  });
  if (emoji) for (const u of units) u.emoji = true;
  return units;
}

function typoCandidates(index: Searchable, word: string): string[] {
  const max = allowedEdits(word.length);
  if (max === 0) return [];
  const db = index.db;
  if (db.prepare("select 1 from vocab where w = ?").get(word)) return [];
  const found = new Set<string>();
  const lookup = db.prepare("select w from typo_keys where k = ? limit 50");
  for (const k of keysFor(word)) {
    for (const { w } of lookup.all(k) as { w: string }[]) {
      if (found.size >= 5) break;
      if (w !== word && editDistance(word, w, max) <= Math.min(max, allowedEdits(w.length)))
        found.add(w);
    }
    if (found.size >= 5) break;
  }
  return [...found];
}

function unitExpr(u: Unit, columns: string, short: boolean): string {
  if (u.kind === "phrase") {
    if (!HAS_CJK.test(u.text)) return `{${columns}} : ${quote(u.text)}`;
    // A quoted phrase with Chinese: each Chinese run as a contiguous run of pairs, each other word as
    // a word. The rerank then checks the phrase appears exactly as written.
    const parts =
      u.text.match(
        /[\u3400-\u9fff\uf900-\ufaff]+|(?:(?![\u3400-\u9fff\uf900-\ufaff])[\p{L}\p{N}])+/gu,
      ) ?? [];
    return parts
      .map((p) => {
        if (!HAS_CJK.test(p)) return `{${columns}} : ${quote(p)}`;
        return [...p].length === 1
          ? `{tchars bchars} : ${quote(p)}`
          : `{tpairs bpairs} : "${pairs(p).join(" ")}"`;
      })
      .join(" AND ");
  }
  if (u.kind === "latin") {
    const options = [`${quote(u.text)}${u.prefix ? "*" : ""}`, ...u.typos.map(quote)];
    return `{${columns}} : (${options.join(" OR ")})`;
  }
  const run = u.text;
  if ([...run].length === 1)
    return short ? `{tchars} : ${quote(run)}` : `{tchars bchars} : ${quote(run)}`;
  const words = chineseWords(run).map(quote).join(" ");
  return `({${columns}} : (${words}) OR {tpairs bpairs} : "${pairs(run).join(" ")}")`;
}

/**
 * A unit's match in `emoji_fts` (docs/emoji-plan.md, section 7): by the names of the emoji a note
 * holds (`emoji`, `echars`, `epairs`), or, for title search, of its title's emoji only (`temoji`).
 */
function emojiExpr(u: Unit, title: boolean): string {
  const words = title ? "temoji" : "emoji";
  const one = title ? "temoji" : "echars";
  const two = title ? "temoji" : "epairs";
  const cjk = (run: string) =>
    [...run].length === 1
      ? `{${one}} : ${quote(run)}`
      : `({${words}} : (${chineseWords(run).map(quote).join(" ")}) OR {${two}} : "${pairs(run).join(" ")}")`;
  if (u.kind === "emoji")
    return `{${words}} : (${[u.text, ...(u.exact && u.exact !== u.text ? [u.exact] : [])].map(quote).join(" OR ")})`;
  if (u.kind === "latin")
    return `{${words}} : (${[`${quote(u.text)}${u.prefix ? "*" : ""}`, ...u.typos.map(quote)].join(" OR ")})`;
  if (u.kind === "cjk") return cjk(u.text);
  const parts =
    u.text.match(
      /[\u3400-\u9fff\uf900-\ufaff]+|(?:(?![\u3400-\u9fff\uf900-\ufaff])[\p{L}\p{N}])+/gu,
    ) ?? [];
  if (parts.length === 0) return `{${words}} : ${quote(u.text)}`;
  // A phrase of Latin words stays a phrase, its words in order and side by side, never words
  // anywhere in the note's emoji names (Codex review): "red heart" is not 🔴 beside 💙.
  if (!parts.some((p) => HAS_CJK.test(p))) return `{${words}} : ${quote(parts.join(" "))}`;
  return parts
    .map((p) => (HAS_CJK.test(p) ? `(${cjk(p)})` : `{${words}} : ${quote(p)}`))
    .join(" AND ");
}

/**
 * The notes a query matches with the help of their emoji's names (docs/emoji-plan.md, section 7):
 * each holds an emoji named by one of the units, and every unit matches either by its emoji or as
 * usual (`docExpr`; an emoji unit only by its emoji). `join` (on `en.id`) keeps a restricted caller to the notes
 * it may see, applied before anything is cut, as are every unit's check and the caller's cursor
 * (`after`), and the cut is by path, never by insertion order, so a hidden note changes nothing a
 * restricted caller is shown and no match is lost to the cut. Scores are below zero, and search
 * keeps these notes after every note matched by its own words, the exact tone a little above the
 * others.
 */
function emojiMatches(
  db: Database.Database,
  units: Unit[],
  o: { title: boolean; join: string; docExpr: (u: Unit) => string; after?: string },
): Map<number, number> {
  const out = new Map<number, number>();
  if (!units.some((u) => u.emoji)) return out;
  try {
    // The whole query is checked in the read itself, each unit by its emoji or as usual, and the
    // caller's cursor too, before the cut, so the cut never drops a note that matches (Codex review).
    const any = units.map((u) => `(${emojiExpr(u, o.title)})`).join(" OR ");
    const inEmoji = "en.id in (select rowid from emoji_fts where emoji_fts match ?)";
    // Title search shows its matches unchecked, so there a phrase must be one emoji's name in the
    // title or aliases (`pompom_emoji_phrase`, the index's own function), or the title's own words,
    // checked in the read too, before the cut (Codex review).
    const phrased = (u: Unit) => o.title && u.kind === "phrase";
    const each = units.map((u) =>
      u.kind === "emoji"
        ? inEmoji
        : `(${phrased(u) ? `(${inEmoji} and pompom_emoji_phrase(en.title || char(10) || en.aliases || char(10) || coalesce(en.icon, '') || char(65039), ?))` : inEmoji} or en.id in (select rowid from doc_fts where doc_fts match ?))`,
    );
    const values = units.flatMap((u) =>
      u.kind === "emoji"
        ? [emojiExpr(u, o.title)]
        : phrased(u)
          ? [emojiExpr(u, o.title), u.text, o.docExpr(u)]
          : [emojiExpr(u, o.title), o.docExpr(u)],
    );
    const rows = db
      .prepare(
        `select en.id from notes en ${o.join} where ${inEmoji} and ${each.join(" and ")}${o.after !== undefined ? " and en.path > ?" : ""} order by en.path limit 2000`,
      )
      .all(any, ...values, ...(o.after !== undefined ? [o.after] : [])) as { id: number }[];
    if (rows.length === 0) return out;
    const among = JSON.stringify(rows.map((r) => r.id));
    const within = (table: "emoji_fts" | "doc_fts", e: string) =>
      new Set(
        (
          db
            .prepare(
              `select rowid id from ${table} where ${table} match ? and rowid in (select value from json_each(?))`,
            )
            .all(e, among) as { id: number }[]
        ).map((r) => r.id),
      );
    const exact = units
      .filter((u) => u.kind === "emoji" && u.exact && u.exact !== u.text)
      .map((u) =>
        within("emoji_fts", `{${o.title ? "temoji" : "emoji"}} : ${quote(u.exact as string)}`),
      );
    for (const r of rows) out.set(r.id, exact.some((e) => e.has(r.id)) ? -0.998 : -0.999);
  } catch {
    // An index made before the emoji table, or a query FTS5 cannot read: no emoji matches.
  }
  return out;
}

/** Where each unit occurs in a text, as [start, end] ranges. */
function occurrences(text: string, u: Unit): [number, number][] {
  if (u.kind === "emoji") return u.emoji ? emojiOccurrences(text, u) : [];
  const named = u.emoji ? emojiOccurrences(text, u) : [];
  const hay = fold(text);
  const out: [number, number][] = [];
  const needles = u.kind === "latin" ? [u.text, ...u.typos] : [u.kind === "cjk" ? u.text : u.text];
  for (const n of needles) {
    if (!n) continue;
    let at = hay.indexOf(n);
    while (at !== -1) {
      const before = hay[at - 1];
      const after = hay[at + n.length];
      const wordy = (c: string | undefined) =>
        c !== undefined && /[\p{Script=Latin}\p{N}_]/u.test(c);
      const ok = u.kind !== "latin" || (!wordy(before) && (u.prefix || !wordy(after)));
      if (ok) out.push([at, at + n.length]);
      at = hay.indexOf(n, at + 1);
    }
  }
  out.push(...named);
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * How many rows the daily notes of a day query may take in a search's results: at most 10, and
 * always room left for text hits (520 Fridays must not hide them).
 */
export function dayRows(limit: number): number {
  if (limit >= 4) return Math.min(10, limit - 2);
  return limit >= 1 ? 1 : 0;
}

/**
 * Search the vault. When the whole query names days (docs/daily-search-plan.md), the daily notes on
 * them come first, newest first, with `why: "day"` and their opening as the passage; the text hits
 * follow without the notes already shown.
 */
export function search(
  index: Searchable,
  query: string,
  options: SearchOptions = {},
): SearchResult[] {
  const limit = options.limit ?? 20;
  const days = dayQuery(query, new Date(options.now ?? Date.now()), options.zone ?? macZone());
  if (!days || limit < 1) return searchText(index, query, options);
  const open = options.publicOnly === true;
  const found = searchDays(index, days, {
    limit: dayRows(limit),
    ...(open ? { publicOnly: true } : options.leaveOut ? { leaveOut: true } : {}),
  });
  const noteRow = index.db.prepare(
    `select path, title, ${index instanceof SearchIndex ? "icon" : "null as icon"}, folder, aliases from notes where path = ?`,
  );
  const firstPara = index.db.prepare(
    "select p.text, p.heading_path, p.line, n.id note from paras p join notes n on n.id = p.note where n.path = ? order by p.pos limit 20",
  );
  const isTable = tableLines(index);
  const shown: SearchResult[] = [];
  for (const path of found.paths) {
    const n = noteRow.get(path) as
      | { path: string; title: string; icon: string | null; folder: string; aliases: string }
      | undefined;
    if (!n) continue;
    // Its opening: the first paragraph with words, not a "--" line (17 November 2026).
    const opening = firstPara.all(path) as {
      text: string;
      heading_path: string;
      line: number;
      note: number;
    }[];
    const p = opening.find((q) => worded(q.text)) ?? opening[0];
    shown.push({
      path: n.path,
      title: n.title,
      ...(n.icon ? { icon: n.icon } : {}),
      aliases: JSON.parse(n.aliases) as string[],
      folder: n.folder,
      private: open ? false : index.privacyOf(n.path) !== "public",
      score: 0,
      // No invented match: the note's opening, nothing highlighted.
      passage: {
        ...quoteOf(p?.text ?? "", 0, [], p ? isTable?.(p.note, p.line) : false),
        headingPath: p ? (JSON.parse(p.heading_path) as string[]) : [],
        line: p?.line ?? 0,
      },
      matches: 0,
      why: "day",
    });
  }
  const seen = new Set(shown.map((r) => r.path));
  // Only the day notes shown leave the text hits: a note on one of the days that did not fit
  // still appears if its words match.
  const text = searchText(index, query, { ...options, limit })
    .filter((r) => !seen.has(r.path))
    .slice(0, limit - shown.length);
  return [...shown, ...text];
}

/**
 * Whether a single Latin word matches more than half the notes, counted by the index itself and
 * stopped as soon as the count passes half, so a narrow word costs only its few matches. (The word
 * counts of the spelling list were tried first and dropped: they hold titles and text only, so a
 * word in most notes' tags or folders looked narrow; Codex, 2 November 2026.) Several words keep
 * the full ranking, since ranking them by their strong places costs as much as ranking every match;
 * other scripts are matched by pairs.
 */
function inMostNotes(db: Database.Database, units: Unit[], expr: string): boolean {
  if (units.length !== 1 || units.some((u) => u.kind !== "latin" || u.typos.length > 0))
    return false;
  const total = (db.prepare("select count(*) n from notes").get() as { n: number }).n;
  if (total < 2000) return false;
  const half = Math.floor(total / 2) + 1;
  const n = (
    db
      .prepare("select count(*) n from (select 1 from doc_fts where doc_fts match ? limit ?)")
      .get(expr, half) as { n: number }
  ).n;
  return n >= half;
}

function searchText(index: Searchable, asked: string, options: SearchOptions = {}): SearchResult[] {
  // A question is searched without its asking words (question.ts).
  const query = withoutAskingWords(asked);
  const limit = options.limit ?? 20;
  const now = options.now ?? Date.now();
  // The trash's own match (`options.match`) reads the ranking table only: no emoji there.
  const units = parseQuery(query, index.emoji === true && !options.match);
  if (units.length === 0) return [];
  const db = index.db;
  // A title is matched by the words as typed ("How to Read a Book" keeps its exact title's place).
  // One or two letters search titles alone, also what is left of a question ("How to c" is "c"),
  // which keeps a broad word's cost in the titles.
  const trimmed = fold(asked.trim().replace(/^"|"$/g, ""));
  const tiny = (t: string) => /^[\p{Script=Latin}\p{N}]{1,2}$/u.test(t);
  const short = tiny(trimmed) || tiny(fold(query.trim()));
  const open = options.publicOnly === true;
  for (const u of units)
    if (!open && u.kind === "latin" && !u.prefix) u.typos = typoCandidates(index, u.text);
  // The word being typed gets typo help only when nothing in the vault starts with it.
  for (const u of open ? [] : units) {
    if (u.kind === "latin" && u.prefix && u.text.length >= 4) {
      const any = db
        .prepare("select 1 from vocab where w >= ? and w < ? limit 1")
        .get(u.text, `${u.text}\u{10FFFF}`);
      if (!any) u.typos = typoCandidates(index, u.text);
    }
  }

  const scores = new Map<number, { score: number; why: MatchReason }>();
  const add = (id: number, score: number, why: MatchReason) => {
    const cur = scores.get(id);
    if (cur) cur.score += score;
    else scores.set(id, { score, why });
  };

  // Public: classified public, and not marked as not current. Applied before every cut.
  const shown = open
    ? "join notes pn on pn.id = {id} and pn.private = 0 and pn.path not in (select path from failed union select path from held)"
    : options.leaveOut
      ? "join notes pn on pn.id = {id} and pn.path not in (select path from held)"
      : "";
  const only = (id: string) => shown.replace("{id}", id);

  // 1. Exact title or alias, then titles that start with the query.
  for (const r of db
    .prepare(`select names.note from names ${only("names.note")} where key = ?`)
    .all(asked.trim().normalize("NFC").toLowerCase()) as { note: number }[])
    add(r.note, 1000, "title");
  if (trimmed.length >= 2) {
    for (const r of db
      .prepare(
        `select distinct names.note from names ${only("names.note")} where key like ? order by names.note limit 50`,
      )
      .all(`${asked.trim().normalize("NFC").toLowerCase().replace(/[%_]/g, "")}%`) as {
      note: number;
    }[])
      add(r.note, 200, "title");
  }

  // 2. The ranking rows. Every unit must match somewhere in the note.
  const columns = short ? "title aliases" : WORD_COLUMNS;
  // A unit that is an emoji matches the emoji table only, never the ranking table: such a query is
  // answered by the emoji matches below alone.
  const byEmojiOnly = units.some((u) => u.kind === "emoji");
  const expr = [
    ...units.map((u) => `(${unitExpr(u, columns, short)})`),
    ...(options.match ? [`(${options.match})`] : []),
  ].join(" AND ");
  let rows: { id: number; s: number }[] = [];
  if (byEmojiOnly) rows = [];
  else if (open) {
    // Every public match, ranked below from the notes themselves: no index-wide statistics.
    try {
      rows = (
        db
          .prepare(
            `select doc_fts.rowid id from doc_fts ${only("doc_fts.rowid")} where doc_fts match ? limit 5000`,
          )
          .all(expr) as { id: number }[]
      ).map((r) => ({ id: r.id, s: 0 }));
    } catch {
      rows = [];
    }
  } else {
    // The best by bm25, with every note tied at the cut fetched too, so which of them survive never
    // depends on insertion order.
    const ranked = (e: string) => {
      const got = db
        .prepare(
          `select doc_fts.rowid id, -rank s from doc_fts ${only("doc_fts.rowid")} where doc_fts match ? order by rank limit ${CANDIDATES + CANDIDATE_MARGIN}`,
        )
        .all(e) as { id: number; s: number }[];
      const last = got[got.length - 1];
      const kept = got[CANDIDATES - 1];
      if (got.length === CANDIDATES + CANDIDATE_MARGIN && last && kept && last.s === kept.s) {
        const weights = DOC_WEIGHTS.map((w) => w.toFixed(1)).join(", ");
        const tied = db
          .prepare(
            `select doc_fts.rowid id, -bm25(doc_fts, ${weights}) s from doc_fts ${only("doc_fts.rowid")} where doc_fts match ? and -bm25(doc_fts, ${weights}) = ? limit 5000`,
          )
          .all(e, kept.s) as { id: number; s: number }[];
        const seen = new Set(got.map((r) => r.id));
        for (const t of tied) if (!seen.has(t.id)) got.push(t);
      }
      return got;
    };
    try {
      if (!short && !options.match && !options.leaveOut && inMostNotes(db, units, expr)) {
        // A word in more than half the notes (a word being typed, "wor", "robot" in a vault about
        // robots): scoring every match by bm25 takes about 50 ms at 100,000 notes, half the budget
        // of a keystroke, and its order then rests on how often and where a note uses the words,
        // since bm25 floors the weight of a word in over half the notes. So bm25 ranks only the
        // matches with a word in a title, alias, heading or tag, where those places weigh most,
        // and the other matches follow in path order (score 0), cut by the same rule as below: by
        // score, then by path. The trade: among notes with the words only in their text, a note
        // that uses them often no longer comes before one that uses them once. Ranked this way,
        // a title match scores in whole units, not the near-zero of a floored word.
        rows = ranked(units.map((u) => `(${unitExpr(u, STRONG_COLUMNS, false)})`).join(" AND "));
        if (rows.length < CANDIDATES + CANDIDATE_MARGIN) {
          const seen = new Set(rows.map((r) => r.id));
          for (const r of db
            .prepare(
              `select n.id from notes n indexed by sqlite_autoindex_notes_1 where n.id in (select rowid from doc_fts where doc_fts match ?) order by n.path limit ${CANDIDATES + CANDIDATE_MARGIN}`,
            )
            .all(expr) as { id: number }[])
            if (!seen.has(r.id)) rows.push({ id: r.id, s: 0 });
        }
      } else rows = ranked(expr);
    } catch {
      // An index without what the shortcut reads still ranks every match.
      try {
        rows = ranked(expr);
      } catch {
        rows = [];
      }
    }
  }
  // Every cut is made by score and then by path, never by the order notes went into the index, so
  // a rebuilt index keeps the same candidates. A margin is fetched so ties at the cut are kept.
  const pathOf = db.prepare("select path from notes where id = ?");
  const byScoreThenPath = (
    a: { id: number; s: number; p: string },
    b: { id: number; s: number; p: string },
  ) => b.s - a.s || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0);
  const ranked = rows
    .map((r) => ({ ...r, p: (pathOf.get(r.id) as { path: string } | undefined)?.path ?? "" }))
    .sort(byScoreThenPath)
    .slice(0, CANDIDATES);
  for (const r of ranked) add(r.id, r.s, "text");
  // Notes matched with the help of their emoji's names (section 7), below every note that matched
  // by its own words, as the emoji's names weigh less than the body: a note that says "rocket"
  // ranks above one that only holds 🚀. Title search reads the title's emoji only.
  // These stay a tier of their own through the final order (Codex review): a title's 🚀 earns the
  // title's bonus, which must not lift it above a note that says "rocket".
  const byEmojiName = new Set<string>();
  if (!options.match)
    for (const [id, s] of emojiMatches(db, units, {
      title: short,
      join: only("en.id"),
      docExpr: (u) => unitExpr(u, columns, short),
    }))
      if (!scores.has(id)) {
        add(id, s, "text");
        byEmojiName.add((pathOf.get(id) as { path: string } | undefined)?.path ?? "");
      }

  // 3. Rerank the best candidates by reading their text.
  const top = [...scores]
    .map(([id, v]) => ({
      id,
      s: v.score,
      p: (pathOf.get(id) as { path: string } | undefined)?.path ?? "",
      v,
    }))
    .sort(byScoreThenPath)
    .slice(0, open ? 5000 : RERANK)
    .map((x) => [x.id, x.v] as const);
  const noteRow = db.prepare(
    `select path, title, ${index instanceof SearchIndex ? "icon" : "null as icon"}, folder, mtime, aliases, headings, props from notes where id = ?`,
  );
  const paraRows = db.prepare(
    "select pos, text, heading_path, line from paras where note = ? order by pos",
  );
  const inlinks = db.prepare(
    open
      ? "select distinct s.path p from links l join notes s on s.id = l.src and s.private = 0 and s.path not in (select path from failed union select path from held) where l.dest = ? and l.status = 'ok'"
      : "select count(distinct src) n from links where dest = ? and status = 'ok'",
  );
  // Public-only: links whose global target is a hidden note count where they reach among public
  // notes, as if the hidden notes did not exist.
  const shadowIn = new Map<string, Set<string>>();
  // Links reach across the vault's own index only; another index built this way has none.
  if (open && index instanceof SearchIndex)
    for (const l of shadowedLinks(index))
      if (l.status === "ok" && l.dest)
        shadowIn.set(l.dest, (shadowIn.get(l.dest) ?? new Set()).add(l.src));
  const isTable = tableLines(index);
  const results: SearchResult[] = [];
  for (const [id, { score, why: firstWhy }] of top) {
    const n = noteRow.get(id) as
      | {
          path: string;
          title: string;
          icon: string | null;
          folder: string;
          mtime: number;
          aliases: string;
          headings: string;
          props: string | null;
        }
      | undefined;
    if (!n) continue;
    const names = [
      n.title,
      ...(JSON.parse(n.aliases) as string[]),
      ...(index.emoji ? [iconText(n.icon)] : []),
    ].join("\n");
    const headingText = (JSON.parse(n.headings) as [number, string][]).map(([, t]) => t).join("\n");
    const paras = (
      paraRows.all(id) as { pos: number; text: string; heading_path: string; line: number }[]
    ).map((p) => ({
      ...p,
      headings: JSON.parse(p.heading_path) as string[],
    }));
    const inNames = units.map((u) => occurrences(names, u).length > 0);
    const perPara = paras.map((p) => units.map((u) => occurrences(p.text, u)));
    // A phrase or a Chinese run must appear as written: in the names, headings, properties or text.
    const verified = units.every(
      (u, i) =>
        u.kind === "latin" ||
        u.kind === "emoji" ||
        inNames[i] ||
        occurrences(headingText, u).length > 0 ||
        occurrences(n.props ?? "", u).length > 0 ||
        perPara.some((ps) => (ps[i] as [number, number][]).length > 0),
    );
    if (!verified && firstWhy !== "title") continue;

    let boost = 0;
    let best = -1;
    let bestHits = 0;
    perPara.forEach((ps, pi) => {
      const hits = ps.filter((o) => o.length > 0).length;
      if (hits > bestHits) {
        bestHits = hits;
        best = pi;
      }
      if (units.length > 1 && hits === units.length) {
        // Closeness: the smallest window holding one occurrence of every unit.
        const all = ps
          .flatMap((o, ui) => o.map(([s]) => [s, ui] as const))
          .sort((a, b) => a[0] - b[0]);
        let span = Number.POSITIVE_INFINITY;
        for (let i = 0; i < all.length; i++) {
          const seen = new Set<number>();
          for (let j = i; j < all.length; j++) {
            seen.add((all[j] as readonly [number, number])[1]);
            if (seen.size === units.length) {
              span = Math.min(
                span,
                (all[j] as readonly [number, number])[0] - (all[i] as readonly [number, number])[0],
              );
              break;
            }
          }
        }
        boost = Math.max(boost, span <= 60 ? 6 : 3);
      }
    });
    if (units.length > 1 && boost === 0) {
      for (let pi = 1; pi < perPara.length; pi++) {
        const a = perPara[pi - 1] as [number, number][][];
        const b = perPara[pi] as [number, number][][];
        if (
          units.every((_, ui) => (a[ui] as unknown[]).length > 0 || (b[ui] as unknown[]).length > 0)
        )
          boost = Math.max(boost, 1.5);
      }
    }
    const typoOnly = units.some(
      (u, ui) =>
        u.typos.length > 0 &&
        !occurrences(names, { ...u, typos: [] }).length &&
        !perPara.some(
          (ps) => occurrences(paras[perPara.indexOf(ps)]?.text ?? "", { ...u, typos: [] }).length,
        ) &&
        (inNames[ui] || perPara.some((ps) => (ps[ui] as unknown[]).length > 0)),
    );
    const titleHit = inNames.every(Boolean);
    // No paragraph holds the words: the heading that does is the passage, under the paragraph it
    // heads, rather than the note's first paragraph, which may be only "--" (17 November 2026: a
    // daily note found by its heading showed "--"). The heading holding the most of the words wins,
    // the first of them on a tie. Failing that, the first paragraph with words. A title hit keeps
    // the note's opening, as before.
    let headingLine: string | undefined;
    if (best < 0 && !titleHit) {
      let most = 0;
      for (const [, t] of JSON.parse(n.headings) as [number, string][]) {
        const k = units.filter((u) => occurrences(t, u).length > 0).length;
        if (k > most) {
          most = k;
          headingLine = t;
          if (k === units.length) break;
        }
      }
    }
    // The paragraph the heading heads. A heading with none of its own (empty, or inside a list) has
    // no place the index knows, so the result opens the note at its words (line 0), never at
    // another paragraph's place.
    const under =
      headingLine !== undefined ? paras.find((q) => q.headings.at(-1) === headingLine) : undefined;
    const p =
      best >= 0
        ? paras[best]
        : headingLine !== undefined
          ? under
          : (paras.find((q) => worded(q.text)) ?? paras[0]);
    const hp =
      best >= 0
        ? (perPara[best] as [number, number][][]).flat().sort((x, y) => x[0] - y[0])
        : headingLine !== undefined
          ? units.flatMap((u) => occurrences(headingLine, u)).sort((x, y) => x[0] - y[0])
          : [];
    const trail = headingLine !== undefined && !under ? [headingLine] : p?.headings;
    const headingHit = trail
      ? units.every((u) => trail.some((h) => occurrences(h, u).length > 0))
      : false;
    const why: MatchReason =
      firstWhy === "title" || titleHit
        ? "title"
        : typoOnly
          ? "typo"
          : headingHit
            ? "heading"
            : "text";

    const links = open
      ? new Set([
          ...(inlinks.all(n.path) as { p: string }[]).map((r) => r.p),
          ...(shadowIn.get(n.path) ?? []),
        ]).size
      : (inlinks.get(n.path) as { n: number }).n;
    const ageDays = Math.max(0, (now - n.mtime) / 86_400_000);
    // For public-only results, how often the words occur in this note stands in for the index's
    // ranking: names count most, then headings, then each matching paragraph.
    const own = open
      ? units.reduce(
          (sum, u, ui) =>
            sum +
            (inNames[ui] ? 5 : 0) +
            Math.min(3, occurrences(headingText, u).length) +
            Math.log1p(perPara.reduce((c, ps) => c + (ps[ui] as unknown[]).length, 0)),
          0,
        )
      : 0;
    const final =
      score + own + boost + (titleHit ? 20 : 0) + 0.5 * Math.log1p(links) + Math.exp(-ageDays / 90);

    // The passage: about 160 characters around the first match.
    const cut =
      headingLine !== undefined
        ? quoteOf(headingLine, hp[0]?.[0] ?? 0, hp, false)
        : quoteOf(p?.text ?? "", hp[0]?.[0] ?? 0, hp, p ? isTable?.(id, p.line) : false);
    results.push({
      path: n.path,
      title: n.title,
      ...(n.icon ? { icon: n.icon } : {}),
      aliases: JSON.parse(n.aliases) as string[],
      folder: n.folder,
      private: open ? false : index.privacyOf(n.path) !== "public",
      score: Math.round(final * 1000) / 1000,
      passage: {
        ...cut,
        headingPath: trail ?? [],
        line: p?.line ?? 0,
      },
      matches: perPara.filter((ps) => ps.some((o) => o.length > 0)).length,
      why,
    });
  }
  const tier = (r: SearchResult) =>
    r.kind !== "pdf" && r.kind !== "picture" && byEmojiName.has(r.path) ? 1 : 0;
  const order = (a: SearchResult, b: SearchResult) =>
    tier(a) - tier(b) || b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (
    (options.pdfs || options.pictures) &&
    !short &&
    !units.some((u) => u.kind === "emoji") &&
    !options.match &&
    !options.leaveOut &&
    index instanceof SearchIndex
  ) {
    const pdf = searchPdfText(index, units, {
      open,
      now,
      notes: results,
      noteBest: ranked.reduce((m, r) => Math.max(m, r.s), 0),
      limit,
      pdfs: options.pdfs === true,
      pictures: options.pictures === true,
    });
    const shown = [...results, ...pdf.hits].sort(order).slice(0, limit);
    // A PDF hit left out for a note that holds its page, where that note is not among those shown
    // after all, comes back (Claude review of 1b, finding 8).
    const paths = new Set(
      shown.filter((r) => r.kind !== "pdf" && r.kind !== "picture").map((r) => r.path),
    );
    const back = pdf.held.filter((h) => !paths.has(h.by)).map((h) => h.hit);
    // A note that took a picture's hit, and whose passage is the paragraph holding that picture's
    // line, says so: its hit is "in the picture", and opens at the picture.
    // Keyed by the note and the paragraph: a note may hold two pictures' lines (Claude review).
    const inPicture = new Map<string, { path: string; line: number }>();
    for (const h of pdf.held) {
      if (!h.picture || !paths.has(h.by)) continue;
      const key = `${h.by}\u0000${h.picture.para}`;
      if (!inPicture.has(key)) inPicture.set(key, { path: h.hit.path, line: h.picture.line });
    }
    const marked = shown.map((r) => {
      const p =
        r.kind === "pdf" || r.kind === "picture"
          ? undefined
          : inPicture.get(`${r.path}\u0000${r.passage.line}`);
      return p ? { ...r, picture: p } : r;
    });
    return back.length ? [...marked, ...back].sort(order).slice(0, limit) : marked;
  }
  return results.sort(order).slice(0, limit);
}

/** A unit's match on the PDF tables' columns: a page's body, its Chinese pairs and characters. */
function pdfUnitExpr(u: Unit): string {
  return unitExpr({ ...u, typos: [] }, "body", false)
    .replaceAll("{tchars bchars}", "{bchars}")
    .replaceAll("{tpairs bpairs}", "{bpairs}");
}

/** The most of a PDF's matching pages a query reads, in turn, to find one that holds its words. */
const PDF_TRIES = 5;

/** The most matching pages a query looks at; a word on more is ranked without bm25. */
const PDF_SCAN = 10_000;

/**
 * Words found in the vault's PDFs, one hit per PDF at its best page (docs/capture-step4-1b-plan.md,
 * section 4). On the user's own screens ranked by bm25 put on the notes' scale (each table's scores
 * divided by its best for this query); for a restricted audience, only PDFs in RESTRICTED_PDFS are
 * matched at all, in the same read, and ranked from their own pages with no table-wide statistics,
 * so a private PDF changes neither a hit, a count, an order nor a score. A PDF hit stays below every
 * note whose title or heading matches, and is left out where a note among the hits links the PDF and
 * holds that page under its "Page N" heading. Typo help stays notes' only.
 */
function searchPdfText(
  index: SearchIndex,
  noteUnits: Unit[],
  o: {
    open: boolean;
    now: number;
    notes: SearchResult[];
    noteBest: number;
    limit: number;
    pdfs: boolean;
    pictures: boolean;
  },
): {
  hits: SearchResult[];
  /** A picture's hold also names the holder's paragraph line and the line the picture is on. */
  held: { hit: SearchResult; by: string; picture?: { para: number; line: number } }[];
} {
  const none = { hits: [], held: [] };
  const store = index.pdfText();
  if (!store) return none;
  const units = noteUnits.map((u) => ({ ...u, typos: [] }));
  const expr = units.map((u) => `(${pdfUnitExpr(u)})`).join(" AND ");
  const db = index.db;
  // One read: the audience's set, the match and the rows it joins to are the same picture. Each
  // PDF's matching pages are counted in SQL and only its first few (by bm25 on the user's own screens,
  // by page for a restricted audience) come back, so no page's text is read until it is shown
  // (docs/capture-step4-1b-plan.md, step 4: reading every matching page cost 170 ms at 116,000).
  type Row = {
    path: string;
    hash: string;
    n: number;
    s: number;
    mtime: number;
    ftype: string;
    c: number;
    top: number;
  };
  // Which kinds this caller shows: only those rows are matched, counted and ranked.
  const kinds = [o.pdfs ? "'pdf'" : "", o.pictures ? "'picture'" : ""].filter(Boolean).join(", ");
  // Words on more than PDF_SCAN pages are matched on the first PDF_SCAN alone, ranked as a
  // restricted audience's are (by each PDF's own pages): bm25 over every page of a word that common
  // cost 70 ms at 116,000 pages and says little. For a restricted audience the cut comes after its
  // set, so it depends on public pages alone.
  let plain = o.open;
  const rows = db.transaction(() => {
    try {
      if (!plain)
        plain =
          (
            db
              .prepare(
                `select count(*) n from (select 1 from pdf_fts join pdf_pages p on p.id = pdf_fts.rowid
                   join files f on f.path = p.path and f.ftype in (${kinds})
                   where pdf_fts match ? limit ${PDF_SCAN + 1})`,
              )
              .get(expr) as { n: number }
          ).n > PDF_SCAN;
      return db
        .prepare(
          `select p.path, p.hash, p.n, ${plain ? "0" : "-pdf_fts.rank"} s, f.mtime, f.ftype
           from pdf_fts join pdf_pages p on p.id = pdf_fts.rowid
             join pdf_docs d on d.path = p.path and d.gen = p.gen and d.epoch = ?
             join files f on f.path = p.path and f.hash = p.hash and f.ftype in (${kinds})
           where pdf_fts match ? ${o.open ? `and p.path in (${RESTRICTED_PDFS})` : ""}
           limit ${PDF_SCAN}`,
        )
        .all(store.epoch, expr) as Omit<Row, "c" | "top">[];
    } catch {
      return [];
    }
  })();
  if (rows.length === 0) return none;
  const best = rows.reduce((m, r) => Math.max(m, r.s), 0) || 1;
  // A note whose title or heading matches stays above every PDF hit.
  const floor = Math.min(
    ...o.notes.filter((r) => r.why === "title" || r.why === "heading").map((r) => r.score),
  );
  // Each PDF's matching pages, counted, and its first few (by bm25 on the user's own screens, by page
  // in plain ranking) kept to be read. Grouped here: SQL's window functions cost 75 ms on 10,000.
  const grouped = new Map<string, Omit<Row, "c" | "top">[]>();
  for (const r of rows) {
    const g = grouped.get(r.path);
    if (g) g.push(r);
    else grouped.set(r.path, [r]);
  }
  const byPdf = new Map<string, Row[]>();
  for (const [path, g] of grouped) {
    g.sort((x, y) => y.s - x.s || x.n - y.n);
    const top = (g[0] as Omit<Row, "c" | "top">).s;
    byPdf.set(
      path,
      g.slice(0, PDF_TRIES).map((r) => ({ ...r, c: g.length, top })),
    );
  }
  const ageOf = (r: Row) => Math.max(0, (o.now - r.mtime) / 86_400_000);
  // The order PDFs are looked at in: by their best page's bm25 on the user's own screens; for a
  // restricted audience by how many of its pages match and how recent it is, its own facts only.
  const order = [...byPdf.values()].sort(
    (a, b) =>
      (b[0] as Row).top - (a[0] as Row).top || ((a[0] as Row).path < (b[0] as Row).path ? -1 : 1),
  );
  if (plain)
    order.sort(
      (a, b) =>
        preOpen(b[0] as Row) - preOpen(a[0] as Row) ||
        ((a[0] as Row).path < (b[0] as Row).path ? -1 : 1),
    );
  function preOpen(r: Row) {
    return 0.5 * Math.log1p(r.c) + Math.exp(-ageOf(r) / 90);
  }
  const shownNotes = o.notes.map((r) => r.path);
  const holdsPage = db.prepare(
    `select n.path from links l join notes n on n.id = l.src join paras p on p.note = n.id
     where l.dest = ? and n.path in (select value from json_each(?)) and p.heading_path like ? escape '\\'
     limit 1`,
  );
  const holdsLine = db.prepare(
    `select n.path, p.line para, l.line from links l join notes n on n.id = l.src join paras p on p.note = n.id
     where l.dest = ? and l.embed = 1 and n.path in (select value from json_each(?))
       and p.text like ? escape '\\'
     order by p.line, abs(l.line - p.line) limit 1`,
  );
  // A note that shows a picture, for opening its hit there: for a restricted audience only a
  // public note it may see (as PUBLIC_PDFS judges notes), the most recently changed first.
  const shownBy = db.prepare(
    `select n.path, n.title, n.icon, n.private, l.line from links l join notes n on n.id = l.src
     where l.dest = ? and l.embed = 1 and l.status = 'ok'
       ${o.open ? "and n.private = 0 and n.path not in (select path from failed union select path from held)" : ""}
     order by n.mtime desc, n.path limit 1`,
  );
  const out: SearchResult[] = [];
  const held: { hit: SearchResult; by: string; picture?: { para: number; line: number } }[] = [];
  for (const pages of order) {
    if (out.length >= o.limit) break;
    const path = (pages[0] as Row).path;
    // Its pages read from the store in turn, the first that holds the words as written (a phrase,
    // a Chinese run) shown: on the user's own screens its best by bm25; for a restricted audience the
    // one with most occurrences among those read, then the earliest.
    const read: (Row & { text: string; hits: [number, number][][] })[] = [];
    for (const r of pages) {
      const text = store.searchText(r.hash, r.n) ?? "";
      const hits = units.map((u) => occurrences(text, u));
      if (
        !text ||
        !units.every(
          (u, i) => u.kind === "latin" || u.kind === "emoji" || (hits[i] ?? []).length > 0,
        )
      )
        continue;
      read.push({ ...r, text, hits });
      if (!plain) break;
    }
    if (read.length === 0) continue;
    const own = (r: (typeof read)[number]) =>
      r.hits.reduce((sum, h) => sum + Math.log1p(h.length), 0);
    const top = read.reduce((a, b) =>
      (plain ? own(b) > own(a) : b.s > a.s) ||
      ((plain ? own(b) === own(a) : b.s === a.s) && b.n < a.n)
        ? b
        : a,
    );
    const picture = top.ftype === "picture";
    const marks = top.hits.flat().sort((x, y) => x[0] - y[0]);
    const passage = sentenceAround(top.text, marks);
    // No double hit: a note among the hits that links this PDF and holds the page, or that shows
    // this picture and still holds the line of its first match (a kept screenshot's callout). Kept
    // aside, in case that note is not among those shown in the end.
    // A line too short to say it is the same words (a lone "1") never folds a hit away.
    const line = picture ? lineAt(top.text, marks) : "";
    const holder =
      shownNotes.length > 0 && (!picture || [...line].length >= 8)
        ? ((picture
            ? holdsLine.get(path, JSON.stringify(shownNotes), `%${likeEscape(line)}%`)
            : holdsPage.get(path, JSON.stringify(shownNotes), `%"Page ${top.n}"%`)) as
            | { path: string; para?: number; line?: number }
            | undefined)
        : undefined;
    let score =
      (plain
        ? o.open
          ? own(top) + 0.5 * Math.log1p(top.c)
          : // On the notes' scale, below their best, rising with the PDF's own matches.
            (1 - 1 / (1 + own(top) + 0.5 * Math.log1p(top.c))) * (o.noteBest || 1)
        : (top.s / best) * (o.noteBest || 1)) + Math.exp(-ageOf(top) / 90);
    if (Number.isFinite(floor)) score = Math.min(score, floor - 0.001);
    const name = path.slice(path.lastIndexOf("/") + 1);
    const hit: SearchResult = {
      ...(picture ? { kind: "picture" as const } : { kind: "pdf" as const, page: top.n }),
      hash: top.hash,
      path,
      title: name.replace(/\.[^.]+$/, ""),
      aliases: [],
      folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
      score: Math.round(score * 1000) / 1000,
      private: o.open ? false : index.attachmentPrivacy(path) !== "public",
      passage: { ...passage, headingPath: [], line: 0 },
      matches: top.c,
      why: picture ? "picture" : "pdf",
    };
    if (picture) {
      const by = shownBy.get(path) as
        | { path: string; title: string; icon: string | null; private: number; line: number }
        | undefined;
      if (by)
        hit.shownIn = {
          path: by.path,
          title: by.title,
          ...(by.icon ? { icon: by.icon } : {}),
          line: by.line,
          private: o.open ? false : by.private !== 0,
        };
    }
    if (holder)
      held.push({
        hit,
        by: holder.path,
        ...(picture && holder.para !== undefined && holder.line !== undefined
          ? { picture: { para: holder.para, line: holder.line } }
          : {}),
      });
    else out.push(hit);
  }
  return { hits: out, held };
}

/**
 * The sentence around a PDF page's first match, with its highlights; cut to about 160 characters
 * around the match, as a note's passage is, when the sentence is longer.
 */
export function sentenceAround(
  text: string,
  marks: [number, number][],
): { text: string; highlights: [number, number][] } {
  const first = marks[0]?.[0] ?? 0;
  const ends = /[.!?。！？]["'”’)]?(?=\s|$)|\n\s*\n/gu;
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(ends)) {
    const after = (m.index ?? 0) + m[0].length;
    if (after <= first) start = after;
    else {
      end = after;
      break;
    }
  }
  while (start < end && /\s/.test(text[start] ?? "")) start++;
  const sentence = text.slice(start, end).trimEnd();
  if (sentence.length > 200) return around(text, first, marks);
  return {
    text: sentence,
    highlights: marks
      .filter(([s, e]) => s >= start && e <= start + sentence.length)
      .map(([s, e]) => [s - start, e - start]),
  };
}

/**
 * Notes whose ranking row matches the query, best first, with no rerank: a fast list of candidates
 * for callers that check the text themselves, such as unlinked mentions.
 */
export function matchingNotes(
  index: SearchIndex,
  query: string,
  limit: number,
  o: { publicOnly?: boolean } = {},
): number[] {
  const units = parseQuery(query);
  if (units.length === 0) return [];
  const expr = units.map((u) => `(${unitExpr(u, WORD_COLUMNS, false)})`).join(" AND ");
  try {
    // Public-only: filtered before the cut, and in a fixed order that hidden notes cannot change.
    const sql = o.publicOnly
      ? "select doc_fts.rowid id from doc_fts join notes pn on pn.id = doc_fts.rowid and pn.private = 0 and pn.path not in (select path from failed union select path from held) where doc_fts match ? order by pn.path limit ?"
      : "select rowid id from doc_fts where doc_fts match ? order by rank limit ?";
    return (index.db.prepare(sql).all(expr, limit) as { id: number }[]).map((r) => r.id);
  } catch {
    return [];
  }
}

/** The paths of every note the query matches, as `matchingNotes` finds them, in no set order. */
export function matchingPaths(
  index: SearchIndex,
  query: string,
  limit: number,
  o: { publicOnly?: boolean } = {},
): string[] {
  const units = parseQuery(query);
  if (units.length === 0) return [];
  const expr = units.map((u) => `(${unitExpr(u, WORD_COLUMNS, false)})`).join(" AND ");
  try {
    const sql = o.publicOnly
      ? "select pn.path path from doc_fts join notes pn on pn.id = doc_fts.rowid and pn.private = 0 and pn.path not in (select path from failed union select path from held) where doc_fts match ? limit ?"
      : "select n.path path from doc_fts join notes n on n.id = doc_fts.rowid where doc_fts match ? limit ?";
    return (index.db.prepare(sql).all(expr, limit) as { path: string }[]).map((r) => r.path);
  } catch {
    return [];
  }
}

/** One matching paragraph inside a note. */
export interface NoteMatch extends Quote {
  headingPath: string[];
  line: number;
}

/**
 * Every paragraph of one note that the query matches, in the note's order, each cut to about 160
 * characters around its first match: the command bar's "inside this note".
 */
export function matchesInNote(
  index: SearchIndex,
  query: string,
  path: string,
  limit = 50,
  o: { publicOnly?: boolean } = {},
): { matches: NoteMatch[]; total: number } {
  const units = parseQuery(withoutAskingWords(query), index.emoji);
  if (units.length === 0) return { matches: [], total: 0 };
  // No typo help for a public-only caller: the word list holds every note's words.
  for (const u of units)
    if (!o.publicOnly && u.kind === "latin" && !u.prefix) u.typos = typoCandidates(index, u.text);
  const note = index.db.prepare("select id from notes where path = ?").get(path) as
    | { id: number }
    | undefined;
  if (!note) return { matches: [], total: 0 };
  const paras = index.db
    .prepare("select text, heading_path, line from paras where note = ? order by pos")
    .all(note.id) as { text: string; heading_path: string; line: number }[];
  const isTable = tableLines(index);
  const found: NoteMatch[] = [];
  for (const p of paras) {
    const hits = units.flatMap((u) => occurrences(p.text, u)).sort((a, b) => a[0] - b[0]);
    if (hits.length === 0) continue;
    found.push({
      ...quoteOf(p.text, hits[0]?.[0] ?? 0, hits, isTable?.(note.id, p.line)),
      headingPath: JSON.parse(p.heading_path) as string[],
      line: p.line,
    });
  }
  return { matches: found.slice(0, limit), total: found.length };
}

/**
 * Whether the paragraph on `line` of note `note` is a table, from the index's own tables (a table
 * whose rows do not line up, or with no rows, is still one); undefined for an index without them
 * (the trash's), where the text's shape alone says so.
 */
function tableLines(index: Searchable): ((note: number, line: number) => boolean) | undefined {
  if (!(index instanceof SearchIndex)) return undefined;
  const q = index.db.prepare("select 1 from note_tables where note = ? and line = ? limit 1");
  return (note, line) => q.get(note, line) !== undefined;
}

/** Some words of a note: as it has them, and as a person reads them where that differs. */
export interface Quote {
  /** The note's own words: what is sent, and the words marked in the note, are found by them. */
  text: string;
  highlights: [number, number][];
  /**
   * For a screen or the terminal: a table's row as its pairs, no repeat's id, no notice's bracket,
   * a daily note by its day (tasks/shown-words.ts).
   */
  shown?: { text: string; highlights: [number, number][] } | undefined;
}

/**
 * A paragraph's passage: about 160 characters around `first`, and how it is shown: for a table's
 * paragraph, the row holding the match as its label and value pairs, never its pipes (whole-kind
 * check K6). Cleaned before it is cut, so no code is left half shown at its edge.
 */
function quoteOf(
  text: string,
  first: number,
  highlights: [number, number][],
  table = false,
): Quote {
  const inTable = table || looksLikeTable(text);
  const row = inTable ? tableLineWords(text, first, highlights) : undefined;
  // A match in the header and one in a row: around the row, which is what is shown.
  const under = inTable ? text.indexOf("\n") : -1;
  const at = under > 0 ? (highlights.find(([s]) => s > under)?.[0] ?? first) : first;
  const written = around(text, at, highlights);
  const clean = row
    ? shownPassage(row.text, row.highlights, row.highlights[0]?.[0] ?? 0)
    : shownPassage(text, highlights, first);
  const shown = around(clean.text, clean.first, clean.highlights);
  return shown.text === written.text ? written : { ...written, shown };
}

/**
 * About 160 characters of `text` around `first`, cut at word boundaries where the text has spaces,
 * with "…" where it was cut, and the highlights that fall inside, moved to match.
 */
export function around(
  text: string,
  first: number,
  highlights: [number, number][],
): { text: string; highlights: [number, number][] } {
  let start = Math.max(0, Math.min(first - 40, text.length - 160));
  let end = Math.min(text.length, start + 160);
  // Not in the middle of a word: forward to the next space, back to the last one, if near.
  if (start > 0 && /\S/.test(text[start - 1] ?? "")) {
    const space = text.slice(start, Math.min(first, start + 20)).search(/\s/);
    if (space >= 0) start += space + 1;
  }
  if (end < text.length && /\S/.test(text[end] ?? "")) {
    const back = text.slice(Math.max(start, end - 20), end).search(/\s\S*$/);
    if (back >= 0) end = Math.max(start, end - 20) + back;
  }
  const lead = start > 0 ? "…" : "";
  const tail = end < text.length ? "…" : "";
  return {
    text: `${lead}${text.slice(start, end)}${tail}`,
    highlights: highlights
      .filter(([s, e]) => s >= start && e <= end)
      .map(([s, e]) => [s - start + lead.length, e - start + lead.length]),
  };
}

/** Where the Files filter's next page starts: in the daily notes a day names, or in the rest. */
export type FilterCursor = { ph: "day" | "text"; a: string };

/**
 * Notes whose title, aliases or folder match what was typed, one page at a time: the Files panel's
 * filter. When the whole of what was typed names days ("Oct", "Fri", "24 Oct", docs/daily-search-
 * plan.md), the daily notes on those days come first, newest first, then the other matches in path
 * order without them. Only those columns are searched, never a note's text, so what the filter
 * finds is what the panel shows. Chinese goes by words and character pairs, as in search; typos
 * are forgiven only for a reader who may see every note. `after` is where the page before ended (a
 * bare path is a cursor of the text phase). A note's path may also match as typed, in part.
 * `peek` is the first row of the next page, so a caller checking rows against the files can check
 * the row `more` stands for too.
 */
export function filterNotes(
  index: SearchIndex,
  query: string,
  o: {
    limit: number;
    after?: string | FilterCursor;
    publicOnly?: boolean;
    now?: number;
    zone?: string;
  },
): { paths: string[]; why: ("day" | "text")[]; more: boolean; next?: FilterCursor; peek?: string } {
  const cursor: FilterCursor | undefined =
    typeof o.after === "string" ? { ph: "text", a: o.after } : o.after;
  const days = dayQuery(query, new Date(o.now ?? Date.now()), o.zone ?? macZone());
  const paths: string[] = [];
  const why: ("day" | "text")[] = [];
  if (days && cursor?.ph !== "text") {
    const d = searchDays(index, days, {
      limit: o.limit,
      ...(cursor ? { before: cursor.a } : {}),
      ...(o.publicOnly ? { publicOnly: true } : {}),
    });
    paths.push(...d.paths);
    why.push(...d.paths.map(() => "day" as const));
    const last = d.paths.at(-1);
    if (d.more && last)
      return {
        paths,
        why,
        more: true,
        next: { ph: "day", a: last },
        ...(d.peek ? { peek: d.peek } : {}),
      };
  }
  const left = o.limit - paths.length;
  const text = filterText(index, query, {
    limit: left,
    after: cursor?.ph === "text" ? cursor.a : "",
    ...(o.publicOnly ? { publicOnly: true } : {}),
    ...(days ? { days } : {}),
  });
  paths.push(...text.paths);
  why.push(...text.paths.map(() => "text" as const));
  const last = text.paths.at(-1);
  // A page the day phase filled: the text phase starts from the beginning on the next one.
  const next: FilterCursor | undefined = text.more
    ? { ph: "text", a: last ?? (cursor?.ph === "text" ? cursor.a : "") }
    : undefined;
  return {
    paths,
    why,
    more: text.more,
    ...(next ? { next } : {}),
    ...(text.peek ? { peek: text.peek } : {}),
  };
}

/** The filter's matches by title, aliases, folder or path, in path order, without a day's notes. */
function filterText(
  index: SearchIndex,
  query: string,
  o: { limit: number; after: string; publicOnly?: boolean; days?: DayQuery },
): { paths: string[]; more: boolean; peek?: string } {
  const units = parseQuery(query, index.emoji);
  if (units.length === 0) return { paths: [], more: false };
  if (!o.publicOnly)
    for (const u of units)
      if (u.kind === "latin" && !u.prefix) u.typos = typoCandidates(index, u.text);
  const titleExpr = (u: Unit) =>
    unitExpr(u, "title aliases folder", false)
      .replaceAll("{tpairs bpairs}", "{tpairs}")
      .replaceAll("{tchars bchars}", "{tchars}");
  // An emoji unit matches the title's emoji only (section 7): no ranking-table expression then.
  const expr = units.some((u) => u.kind === "emoji")
    ? ""
    : units
        .map(titleExpr)
        .map((e) => `(${e})`)
        .join(" AND ");
  const titled = [
    ...emojiMatches(index.db, units, {
      title: true,
      join: o.publicOnly
        ? "join notes v on v.id = en.id and v.private = 0 and v.path not in (select path from failed union select path from held)"
        : "",
      docExpr: titleExpr,
      after: o.after,
    }).keys(),
  ];
  const text = query
    .trim()
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\\%_]/g, (c) => `\\${c}`);
  // The day phase's notes are left out here, in the same read, so no page keeps a set of them.
  const day = o.days ? dayWhere(o.days) : { where: [], values: [] };
  const notDay = day.where.length
    ? `and not (n.day is not null and ${day.where.join(" and ")})`
    : "";
  // Visibility and the cursor are part of the read of the matches: a hidden match is dropped by its
  // own row as it is read, before anything is kept, sorted or paged, and what is left is cut to the
  // page. (A match is never looked up by a note's row one at a time: that runs the match again for
  // every note.)
  const seen = o.publicOnly
    ? "join notes v on v.id = d.rowid and v.private = 0 and v.path not in (select path from failed union select path from held)"
    : "join notes v on v.id = d.rowid";
  const sql = `select n.path from notes n
    where (${expr ? `n.id in (select d.rowid from doc_fts d ${seen} where doc_fts match ? and v.path > ?) or ` : ""}n.id in (select value from json_each(?))
           or (length(?) >= 2 and n.path_key like ? escape '\\'))
      ${o.publicOnly ? "and n.private = 0 and n.path not in (select path from failed union select path from held)" : ""} and n.path > ? ${notDay}
    order by n.path limit ?`;
  try {
    const rows = index.db
      .prepare(sql)
      .all(
        ...(expr ? [expr, o.after] : []),
        JSON.stringify(titled),
        text,
        `%${text}%`,
        o.after,
        ...day.values,
        o.limit + 1,
      ) as {
      path: string;
    }[];
    const peek = rows[o.limit]?.path;
    return {
      paths: rows.slice(0, o.limit).map((r) => r.path),
      more: peek !== undefined,
      ...(peek ? { peek } : {}),
    };
  } catch {
    return { paths: [], more: false };
  }
}

/** Text as a literal inside a LIKE pattern escaped with a backslash. */
function likeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** The line of a picture's words holding its first match, trimmed. */
function lineAt(text: string, marks: [number, number][]): string {
  const at = marks[0]?.[0] ?? 0;
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const end = text.indexOf("\n", at);
  return text.slice(start, end === -1 ? text.length : end).trim();
}
