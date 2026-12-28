import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { mayHoldEmoji } from "@pompom/emoji";
import Database from "better-sqlite3";
import { PDF_STORE_FILE, PdfStore } from "../capture/pdf/pdf-store.ts";
import { featuresAtStart } from "../features.ts";
import { zonedTime } from "../graph/period.ts";
import { LinkResolver, linkKeyOf, type NoteNames, type PublicNames } from "../links/resolve.ts";
import { type ParsedNote, parseNote, privacyTags } from "../markdown/parse.ts";
import { DamagedDatabase, isDamage } from "../platform/damaged-database.ts";
import { privateDatabase, readableDatabase } from "../platform/private.ts";
import { answerOf } from "../privacy/answers.ts";
import {
  classifyTags,
  inPrivateFolder,
  PRIVACY_CODE,
  PRIVACY_OF_CODE,
  type Privacy,
  type PrivacyPolicy,
  readPolicy,
  storedPrivacyTags,
  stricter,
} from "../privacy/classify.ts";
import { drawnFiles } from "../render/render.ts";
import { pinyinKeys } from "../spell/pinyin.ts";
import { COMPLETION_RULES, NOTE_WEIGHT } from "../spell/rules.ts";
import { noteEmoji, noteWords } from "../spell/words.ts";
import { tableRecords } from "../tables/records.ts";
import { macZone } from "../tasks/clock.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { decodeUrlPath, isStagingPath, pathKey } from "../vault/paths.ts";
import type { Vault, VaultFile } from "../vault/vault.ts";
import { isCaseMove, viaOf } from "../write/journal.ts";
import { emojiColumns, emojiOccurrences } from "./emoji-index.ts";
import { FACTS_VERSION, noteFacts } from "./facts.ts";
import { fileType, staysHere } from "./file-type.ts";
import { endSearchThread } from "./search-thread.ts";
import { chars, forIndex, HAS_CJK, pairs, typoWords } from "./text.ts";
import { keysFor } from "./typo.ts";

/** Bump when the schema or what is stored changes; migrate known versions, otherwise rebuild. */
// 11: the Private folder test ignores case (9 October 2026), so every note is classified again.
// 12: Files panel (14 October 2026): folder and type columns on files, the folders table, a name key
// and the last human change on notes, and the origins table.
// 13: folders keep whether a file a public reader may see lies below them, so a public page of
// folders is read from partial indexes and costs what it shows, not what is hidden beside it.
// 14: each note keeps a hash of the words it was read as, so a public page can be checked against
// the file itself and not by size and time alone. Origins are kept through a rebuild.
// 15: a partial index of the notes a public reader may see, in path order, so a filter for them
// reads visible notes only.
/** One of the vault's tables as the index keeps it (`SearchIndex.tables`). */
export interface IndexedTable {
  path: string;
  title: string;
  /** Its place in the note, counted from 1, as the table commands' `--table`. */
  table: number;
  line: number;
  heading?: string;
  columns: string[];
  rows: number;
}

/** A word in lower case without accents: how search's typo table keeps words. */
const plainKey = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every word one edit from a plain word: a letter missing, extra, wrong, or two swapped. */
function oneEdit(w: string): Set<string> {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const out = new Set<string>([w]);
  for (let i = 0; i <= w.length; i++) {
    const a = w.slice(0, i);
    const b = w.slice(i);
    if (b) out.add(a + b.slice(1));
    if (b.length > 1) out.add(a + b[1] + b[0] + b.slice(2));
    for (const c of letters) {
      out.add(a + c + b);
      if (b) out.add(a + c + b.slice(1));
    }
  }
  return out;
}

// 21: the day named by a daily note's path, filled from the existing paths when migrating from 20.
// 23: a PDF's hash on its files row, and its text's pages copied in from the PDF text store
// (docs/capture-step4-1b-plan.md, section 4), added in place from 22.
// 24: `notes.link_key` and `link_pub`, and `note_aliases`, a restricted reader's names
// (docs/scoped-names-plan.md), filled in place from 23.
// 25: `emoji_fts`, the names and code words of each note's emoji (docs/emoji-plan.md, section 7),
// a table of its own beside the ranking table, so it is added in place and filled in the background.
// 26: the note icon, read beside its title. Added in place: only the notes with an `icon` property
// are marked to be read again by the next sync, so cost follows the notes that have one.
// 27: `note_tables`, each note's tables (heading, columns, row count) for `tables list` and the bar's
// Add to … (docs/smart-table-plan.md, step 6). Added in place: the notes whose paragraphs hold a
// table row are marked to be read again by the next sync, so cost follows the notes with tables.
// 28: a saved answer's privacy derived from its sources (docs/answer-privacy-plan.md): `notes.own`,
// `notes.answer`, `files.path_key` and `answer_cites`. Added in place: the notes that may be
// answers are marked to be read again by the next sync.
// 30: `notes.held`, the `#` words that read as no tag (markdown/tag-word.ts), kept for privacy
// alone so a word marked private still marks its note (`privacyTags`). Comes with parser "7",
// whose change rebuilds every index; the in-place step below serves only a cache already at "7".
// 31: a note in `Agents/` never counts as a file's referring note (the security review, area 3,
// finding 1). In place: every saved answer is marked to be read again by the next sync, so its
// privacy is worked out again under the new rule, and the folders' numbers and file marks are
// worked out again from the rows (Codex, 26 November 2026).
// 32: a saved answer citing a PDF or picture stays on this computer, as the file does (`staysHere`,
// docs/decisions.md, 12 December 2026): the same step as 31's works every answer out again.
export const SCHEMA_VERSION = "32";

/**
 * A saved answer's cites (docs/answer-privacy-plan.md, section 2): for each cite, the `pathKey` of
 * the path written and of that path with `.md`; empty keys for a cite that names no exact path.
 * `cite` as written. `broken` once the file under its key has gone, until the cite is written again
 * (a write that keeps the cite as it was keeps the mark).
 */
const ANSWER_TABLE = `
  create table if not exists answer_cites(note integer not null, pos integer not null, k text not null,
    k_md text not null, broken integer not null default 0, cite text not null default '',
    primary key (note, pos)) without rowid;
  create index if not exists answer_cites_k on answer_cites(k);
  create index if not exists answer_cites_k_md on answer_cites(k_md);
  create index if not exists notes_answer on notes(path_key) where answer is not null;
  create index if not exists files_path_key on files(path_key);
`;

/**
 * Cites marked broken before this index was built again, owed to their answers until each is read.
 * Made only by a build from nothing, so an index that never had one has none to owe.
 */
const OWED_CITES =
  "create table owed_cites(path text not null, cite text not null, primary key (path, cite)) without rowid;";

/**
 * The emoji names table (docs/emoji-plan.md, section 7): for each note holding emoji, `emoji` (every
 * emoji's English names, short names, Chinese name and code words), `echars` and `epairs` (the
 * Chinese names by character and pair), and `temoji` (the title's and aliases' emoji only, for title
 * search). A search key only, never shown. Rows go by their note's id, deleted by id alone. Beside
 * it, `emoji_uses`: each emoji in your own prose per note and how often, for the picker's recent and
 * frequent row (section 4), its `pub` kept as spelling's is.
 */
const EMOJI_TABLE = `create virtual table if not exists emoji_fts using fts5(emoji, echars, epairs, temoji,
    content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
  create table if not exists emoji_uses(note integer, e text, uses integer, pub integer not null default 0, primary key (note, e)) without rowid;
  create index if not exists emoji_uses_e on emoji_uses(e);`;

/**
 * Each note's tables (docs/smart-table-plan.md, step 6): its place in the note from 0, the line it
 * starts on, the heading above it, its header names as JSON and how many rows it has, written per
 * changed note with the rest of the note and deleted with it.
 */
const NOTE_TABLES = `create table if not exists note_tables(note integer, idx integer, line integer,
    heading text, columns text, rows integer, primary key (note, idx)) without rowid;`;

/** A table's delimiter row, perhaps inside a quote or a list: a cheap test before the tables are read. */
const TABLE_DELIMITER =
  /^(?=[^\n]*\|)[ \t>]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/m;

/** The PDF pages' full-text table's definition, shared by its mending (choice 21). */
const PDF_FTS_COLUMNS = `body, bpairs, bchars, content = '', contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3'`;

/** The PDF text tables, made in a fresh index and added in place from schema 22. */
const PDF_TABLES = `
  create table if not exists pdf_docs(path text primary key, hash text not null, reader integer not null,
    epoch text not null, gen integer not null) without rowid;
  create table if not exists pdf_pages(id integer primary key autoincrement, path text not null,
    hash text not null, gen integer not null, n integer not null);
  create index if not exists pdf_pages_path on pdf_pages(path, gen);
  create virtual table if not exists pdf_fts using fts5(${PDF_FTS_COLUMNS});`;

/**
 * Not a note in `Agents/`, where outside apps write their own notes (`note add`). In any case, as
 * the Private folder is matched: this index's `like` is case-sensitive, and a folder renamed to
 * `agents/` by Finder or a sync still holds app notes (Codex, 26 November 2026).
 */
export const NOT_AGENTS = "lower(n.path) not like 'agents/%'";
/** `NOT_AGENTS` for a path in hand: whether it is a note in `Agents/`, in any case. */
export const inAgentsFolder = (path: string): boolean => path.toLowerCase().startsWith("agents/");
/** How many notes linking one file a check for a reader without the grant reads, at most (`referrersCurrent`). */
export const REFERRERS_READ = 200;
/**
 * As a condition on a file row `f`: no more notes link it than a check reads. A file more notes link
 * is never given to a reader without the grant, in any of the sets that reader's answers are chosen
 * from, so it is never ranked, counted or named for them (docs/decisions.md, 6 December 2026). At most
 * `REFERRERS_READ + 1` links are looked at, through `links_dest`.
 */
export const withinRead = (f: string): string =>
  `(select count(*) from (select distinct l.src from links l where l.dest = ${f}.path limit ${REFERRERS_READ + 1})) <= ${REFERRERS_READ}`;
/**
 * A note that counts as a file's referrer, when the question is whether any note refers to it or
 * how private its referrers are: every note but an app's own note in `Agents/` known to be public.
 * An app's note is never evidence that a file is public, but a private, failed or held one still
 * keeps the file private, as any private referrer does (Claude review of c-sec-confirm, round 3):
 * leaving it out would make a file only private app notes link have no referrer, so public.
 */
export const COUNTS_AS_REFERRER = `(${NOT_AGENTS} or coalesce(n.private, 2) <> 0 or n.path in (select path from failed union select path from held))`;

/**
 * As a condition on a file row `f`: no saved answer linking it is set aside (failed, or held for
 * the user). Such an answer may be an ordinary note now, which the index has not read, so a check for a
 * reader without the grant could never pass: the file is left out of that reader's sets before
 * ranking, rather than holding every search it would rank in (Codex recheck of design (a'),
 * finding 6). It comes back once the index has read the note.
 */
export const noAnswerAside = (f: string): string =>
  `not exists (select 1 from links l join notes n on n.id = l.src
     where l.dest = ${f}.path and n.answer is not null
       and (exists (select 1 from failed x where x.path = n.path) or exists (select 1 from held x where x.path = n.path)))`;

/**
 * The PDFs and pictures the index judges public, by the notes linking them, for Pompom's own work
 * (which pictures are read first); a reader without the grant gets `RESTRICTED_PDFS`. Exactly
 * `attachmentPrivacy(path) === "public"`: not in the Private folder; no `held` row for the file; a
 * referring note known to be public (not held, not failed) puts it in; with no referring note at
 * all, it is in only while the index is complete. A note in `Agents/` (an outside app's own notes,
 * written by note add) never counts as a referring note: an app linking a file by a guessed name
 * must not make it public (the security review, area 3, finding 1, 26 November 2026).
 */
export const PUBLIC_PDFS = `select f.path from files f
  where f.kind = 'file' and f.ftype in ('pdf', 'picture') and pompom_private_folder(f.path) = 0
    and f.path not in (select path from held)
    and (exists (select 1 from links l join notes n on n.id = l.src
                 where l.dest = f.path and n.private = 0 and n.answer is null
                   and ${NOT_AGENTS}
                   and n.path not in (select path from failed union select path from held))
         or (not exists (select 1 from links l join notes n on n.id = l.src
                         where l.dest = f.path and n.answer is null and ${COUNTS_AS_REFERRER})
             and (select v from meta where k = 'complete') = '1'
             and not exists (select 1 from failed)))`;

/**
 * `PUBLIC_PDFS` as a reader without the grant may be given them: none in 0.1 (`staysHere`). Were they
 * to go, none more notes link than a check reads (`withinRead`), and none a set-aside saved answer
 * links (`noAnswerAside`; docs/decisions.md, 6 December 2026).
 */
export const RESTRICTED_PDFS = `${PUBLIC_PDFS}
    and pompom_stays_here(f.path) = 0
    and ${withinRead("f")}
    and ${noAnswerAside("f")}`;

/**
 * The pictures whose words the index has not copied at a version (first `?`) and store epoch
 * (second `?`), as a condition on `files f`.
 */
const PICTURES_WANTING = `f.kind = 'file' and f.ftype = 'picture' and lower(f.path) not like '%.svg'
  and (f.hash is null or not exists (
    select 1 from pdf_docs d where d.path = f.path and d.hash = f.hash and d.reader >= ? and d.epoch = ?))`;

/** Pages copied into the index in one transaction, so no write holds it long while the user types. */
const PDF_BATCH = 20;
/** bm25's counted PDF pages may pass the real ones by this many before they are mended. */
const PDF_MEND_SLACK = 1000;

/** A page's columns in `pdf_fts`: its words, and for Chinese its pairs and characters. */
function pdfFtsColumns(text: string): [string, string, string] {
  const cjk = HAS_CJK.test(text);
  return [forIndex(text), cjk ? pairs(text).join(" ") : "", cjk ? chars(text).join(" ") : ""];
}

/** An SQLite varint (FTS5's averages record starts with the row count as one). */
function readVarint(b: Uint8Array): number {
  let v = 0;
  for (let i = 0; i < 9 && i < b.length; i++) {
    const c = b[i] as number;
    if (i === 8) return v * 256 + c;
    v = v * 128 + (c & 0x7f);
    if (!(c & 0x80)) return v;
  }
  return v;
}

/**
 * Each word's uses over the whole vault, kept by triggers as `spell_words` changes, so completing a
 * word reads one row per word and not one per note (docs/completion-plan.md, step 4: the sum over
 * every note's rows took 172 ms at the 95th percentile at 100,000 notes). Public uses are a table of
 * their own, holding only words public notes use, so a restricted caller's lookup never touches a
 * word only private notes hold. A word's written forms are indexed with it, so its form is one seek
 * (the index on the word alone made `max(w)` visit every note's row: Claude review, 4 November 2026).
 */
/**
 * At most so many linked notes from one note in a context, by path: a note linked from 100,000 others
 * costs no more than this to gather (Codex, 4 November 2026). The context's own caps are lower.
 */
const CONTEXT_LINKS = 1000;

const SPELL_TOTALS = `
      create index if not exists spell_words_wkw on spell_words(wk, w);
      create index if not exists spell_pub_wkw on spell_words(wk, w) where pub = 1;
      drop index if exists spell_words_wk;
      drop index if exists spell_pub_wk;
      create table if not exists spell_total(wk text primary key, uses integer not null) without rowid;
      create table if not exists spell_total_pub(wk text primary key, uses integer not null) without rowid;
      create trigger if not exists spell_total_ins after insert on spell_words begin
        insert into spell_total(wk, uses) values (new.wk, new.uses)
          on conflict(wk) do update set uses = uses + excluded.uses;
        insert into spell_total_pub(wk, uses) select new.wk, new.uses where new.pub = 1
          on conflict(wk) do update set uses = uses + excluded.uses;
      end;
      create trigger if not exists spell_total_del after delete on spell_words begin
        update spell_total set uses = uses - old.uses where wk = old.wk;
        delete from spell_total where wk = old.wk and uses <= 0;
        update spell_total_pub set uses = uses - old.uses where wk = old.wk and old.pub = 1;
        delete from spell_total_pub where wk = old.wk and uses <= 0;
      end;
      create trigger if not exists spell_total_upd after update of wk, uses, pub on spell_words
        when old.wk is not new.wk or old.uses is not new.uses or old.pub is not new.pub begin
        update spell_total set uses = uses - old.uses where wk = old.wk;
        delete from spell_total where wk = old.wk and uses <= 0;
        update spell_total_pub set uses = uses - old.uses where wk = old.wk and old.pub = 1;
        delete from spell_total_pub where wk = old.wk and uses <= 0;
        insert into spell_total(wk, uses) values (new.wk, new.uses)
          on conflict(wk) do update set uses = uses + excluded.uses;
        insert into spell_total_pub(wk, uses) select new.wk, new.uses where new.pub = 1
          on conflict(wk) do update set uses = uses + excluded.uses;
      end;`;

/**
 * Running totals for one of the facts' tables (docs/completion-plan.md, section 15.2, "At any size"):
 * per key, how many notes hold it and how many of those are public, and the sums of `sums` for
 * each, kept by triggers so a prefix lookup reads one row per answer, not one per note. A note's
 * rows are only ever inserted, deleted, or have `pub` changed when its privacy changes.
 */
function factTotals(src: string, dst: string, keys: string[], sums: string[] = []): string {
  const cols = [...keys, "notes", "pub_notes", ...sums.flatMap((s) => [s, `pub_${s}`])];
  const nv = [
    ...keys.map((k) => `new.${k}`),
    "1",
    "new.pub",
    ...sums.flatMap((s) => [`new.${s}`, `new.${s} * new.pub`]),
  ];
  const add = [
    "notes = notes + 1",
    "pub_notes = pub_notes + excluded.pub_notes",
    ...sums.flatMap((s) => [
      `${s} = ${s} + excluded.${s}`,
      `pub_${s} = pub_${s} + excluded.pub_${s}`,
    ]),
  ];
  const sub = [
    "notes = notes - 1",
    "pub_notes = pub_notes - old.pub",
    ...sums.flatMap((s) => [`${s} = ${s} - old.${s}`, `pub_${s} = pub_${s} - old.${s} * old.pub`]),
  ];
  const flip = [
    "pub_notes = pub_notes + new.pub - old.pub",
    ...sums.map((s) => `pub_${s} = pub_${s} + (new.pub - old.pub) * new.${s}`),
  ];
  const at = (row: "old" | "new") => keys.map((k) => `${k} = ${row}.${k}`).join(" and ");
  return `
      create table if not exists ${dst}(${keys.map((k) => `${k} text not null`).join(", ")}, ${cols
        .slice(keys.length)
        .map((c) => `${c} integer not null`)
        .join(", ")}, primary key (${keys.join(", ")})) without rowid;
      create trigger if not exists ${dst}_ins after insert on ${src} begin
        insert into ${dst}(${cols.join(", ")}) values (${nv.join(", ")})
          on conflict(${keys.join(", ")}) do update set ${add.join(", ")};
      end;
      create trigger if not exists ${dst}_del after delete on ${src} begin
        update ${dst} set ${sub.join(", ")} where ${at("old")};
        delete from ${dst} where ${at("old")} and notes <= 0;
      end;
      create trigger if not exists ${dst}_pub after update of pub on ${src}
        when old.pub is not new.pub begin
        update ${dst} set ${flip.join(", ")} where ${at("new")};
      end;`;
}

/**
 * The facts' tables (docs/completion-plan.md, section 15.7): added beside the others with no change
 * of the index's version, so search is served as before while they fill in the background. Each
 * note's rows carry `pub`, set by the same path as `spell_words.pub`. `facts_filled` lists the notes
 * whose rows are there at the rules' version (`FACTS_VERSION`, in meta as `facts`).
 */
const FACTS_SCHEMA = `
      create index if not exists notes_mtime on notes(mtime, id);
      create table if not exists facts_filled(note integer primary key) without rowid;
      create table if not exists note_tags(note integer not null, tag text not null, part text not null, pub integer not null, primary key (note, tag, part)) without rowid;
      create index if not exists note_tags_part on note_tags(part, tag);
      ${factTotals("note_tags", "tag_totals", ["part", "tag"])}
      create table if not exists note_props(note integer not null, key text not null, kind text not null, value text not null, pub integer not null, primary key (note, key, kind, value)) without rowid;
      ${factTotals("note_props", "prop_totals", ["key", "kind", "value"])}
      create index if not exists tag_totals_pub on tag_totals(part, tag) where pub_notes > 0;
      create index if not exists prop_totals_keys on prop_totals(kind, key collate nocase);
      create index if not exists prop_totals_keys_pub on prop_totals(kind, key collate nocase) where pub_notes > 0;
      create index if not exists prop_totals_values on prop_totals(key, value collate nocase);
      create index if not exists prop_totals_values_pub on prop_totals(key, value collate nocase) where pub_notes > 0;
      create index if not exists prop_totals_used on prop_totals(key, notes);
      create index if not exists prop_totals_used_pub on prop_totals(key, pub_notes) where pub_notes > 0;
      create table if not exists zh_terms(note integer not null, term text not null, uses integer not null, named integer not null, found integer not null, pub integer not null, primary key (note, term)) without rowid;
      ${factTotals("zh_terms", "zh_totals", ["term"], ["uses", "named"])}
      create table if not exists zh_keys(key text not null, term text not null, kind text not null, last integer not null, primary key (key, kind, term)) without rowid;
      create index if not exists zh_keys_term on zh_keys(term);
      create index if not exists zh_terms_term on zh_terms(term, found, pub);
      create trigger if not exists zh_keys_gone after delete on zh_totals begin
        delete from zh_keys where term = old.term;
      end;
      create table if not exists zh_block(note integer not null, word text not null, uses integer not null, pub integer not null, primary key (note, word)) without rowid;
      drop index if exists zh_block_word;
      create index if not exists zh_block_word_pub on zh_block(word, pub);
      create table if not exists abbrevs(note integer not null, short text not null, long text not null, uses integer not null, zh integer not null, pub integer not null, primary key (note, short, long)) without rowid;
      ${factTotals("abbrevs", "abbrev_totals", ["short", "long"], ["uses"])}
      create index if not exists abbrevs_short_pub on abbrevs(short, pub, note);
      create index if not exists abbrev_totals_long on abbrev_totals(long collate nocase);
      create index if not exists abbrev_totals_long_pub on abbrev_totals(long collate nocase) where pub_notes > 0;
      create index if not exists abbrev_totals_pub on abbrev_totals(short) where pub_notes > 0;`;
/** The note in front of you and its context, for weighing the tag and property menus. */
export type FactNear = {
  note?: string | undefined;
  context?: readonly string[];
  /** Rows the note in front of you holds as saved but no longer as written: not counted for it. */
  gone?: ReadonlySet<string>;
};
/** A property value's kind, as the parser read it. */
export type FactKind = "text" | "number" | "bool" | "date";
/** At most this many of the vault's rows are read for one menu, so a start shared by many stays quick. */
const FACT_SCAN = 2000;
/** The facts' tables, for dropping them when the rules' version changes. */
const FACTS_TABLES = [
  "facts_filled",
  "note_tags",
  "tag_totals",
  "note_props",
  "prop_totals",
  "zh_terms",
  "zh_totals",
  "zh_keys",
  "zh_block",
  "abbrevs",
  "abbrev_totals",
];
/**
 * In SQL, that a note's path is neither failed nor held: two lookups by key, not the whole of
 * either list (during a full sync every changed note is failed until it is read: Codex).
 */
const KNOWN = (path: string) =>
  `not exists (select 1 from failed where path = ${path}) and not exists (select 1 from held where path = ${path})`;
/** A note's aliases as the resolver keys them (`#byAlias`): NFC, lower-cased, not trimmed, once each. */
const aliasKeys = (aliases: readonly string[]) =>
  new Set(aliases.map((a) => a.normalize("NFC").toLowerCase()));
/**
 * A restricted reader's names (docs/scoped-names-plan.md): notes by file name and by alias, each
 * through an index of known-public rows alone, `pub` kept by `#notePub` as the facts' tables are.
 */
const LINK_NAMES = `
  create index if not exists notes_public_link on notes(link_key, path) where link_pub = 1;
  create table if not exists note_aliases(note integer, key text, pub integer not null default 0, primary key (note, key)) without rowid;
  create index if not exists note_aliases_public on note_aliases(key, note) where pub = 1;`;
/** The facts' tables whose rows carry `pub`. */
const FACTS_PUB = ["note_tags", "note_props", "zh_terms", "zh_block", "abbrevs"];
/** Every table whose rows carry `pub`, kept in step with their note by `#notePub`. */
const PUB_TABLES = ["spell_words", "note_aliases", "emoji_uses", ...FACTS_PUB];
/** `spell_words`' two public-only indexes, as the schema makes them. */
const SPELL_PUB_INDEXES = `
  create index if not exists spell_pub_wp on spell_words(wp) where pub = 1;
  create index if not exists spell_pub_wkw on spell_words(wk, w) where pub = 1;`;
/**
 * A change of the private tags that moves many notes from one side to another (settings first
 * written after the index was built, a widely used tag made private, settings that stop reading):
 * from `manyFrom` notes that are also a tenth of the vault's, their rows are brought in step at
 * once (`#notePubMany`) rather than one note at a time. `atOnce` counts those passes. Tests set
 * `manyFrom`.
 */
export const reclassify = { manyFrom: 1000, atOnce: 0 };

/**
 * In SQL, a folder row a reader without the Private grant may see: it holds a public note, or a
 * file a public note refers to. Once the whole vault is read, a file nothing refers to counts too.
 * Written out in full, as the partial indexes above are matched by these very terms.
 */
export const FOLDER_SEEN = "(pub_notes > 0 or pub_files > 0)";
export const FOLDER_SEEN_COMPLETE = "(pub_notes > 0 or pub_files > 0 or free_files > 0)";
/** Bump when the parser's output changes in a way the index stores. */
// "2" (hunt P, 12 November 2026): the tags property in any capitals, both names, words parted by
// spaces; every note is read again once, so one tagged private that way stops being public.
// "3" (the same day): files a note shows by raw HTML or by a reference count as referred to by it.
// "7" (the same day): parser "6" was only ever on an unmerged branch without `held`; "7" makes any
// such cache rebuild, so every note's held words are read (Codex recheck).
// "6" (20 November 2026): a colour's code (#2aa198, #fff), a numbered word (#3rd, #4k) and a word with
// no letter (#️⃣) are no tags (markdown/tag-word.ts); every note is read again once, so the false tags
// go from Tags, search and the graph.
// "8" (12 December 2026): a note an earlier version damaged (its own properties left among the words by
// a block put before them) is private by the tags of that block (markdown/parse.ts, hiddenBlocks), so
// every note is read again once and none stays public from before.
// "9" (19 December 2026): a bare address ends at Chinese punctuation (markdown/address-end.ts), so a
// link, a tag (after （ or “) or words straight after one are read, a private tag among them; every
// note is read again once.
// "10" (25 December 2026): a file a note draws is kept though another link there has the same last
// name, so a private note's file is not public for want of its row; every note is read again once.
export const PARSER_VERSION = "10";

/** Column order of the ranking table, and the weight of each. */
export const DOC_COLUMNS = [
  "title",
  "aliases",
  "folder",
  "tags",
  "h1",
  "h2",
  "h3",
  "body",
  "tpairs",
  "tchars",
  "bpairs",
  "bchars",
  "props",
] as const;
export const DOC_WEIGHTS = [10, 10, 7, 2, 6, 5, 4, 1, 10, 10, 1, 0.5, 1];

/** The folder a path is in; "" for the top. */
export const folderOfPath = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/** A folder and every folder above it, the top first: "A/B" gives "", "A", "A/B". */
export function folderChain(folder: string): string[] {
  const out = [""];
  if (!folder) return out;
  const parts = folder.split("/");
  for (let i = 1; i <= parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

export { fileType };

/** How a note's title sorts: case and Unicode form folded. */
export const nameKey = (title: string) => title.normalize("NFC").toLowerCase();
/** A file's name key, from its name without the folders: a folder's files are read in this order. */
export const fileNameKey = (path: string) => nameKey(path.slice(path.lastIndexOf("/") + 1));
/** A folder's own files by name, then path: each page of the folder page's grid is read in order. */
const FILES_BY_NAME =
  "create index if not exists files_folder_name on files(folder, name_key, path) where kind = 'file';";

export interface SyncResult {
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  /** Files that could not be read this time; they are tried again on the next sync. */
  failed: string[];
  /** Folders that could not be read; their notes are kept as they were. */
  unreadable: string[];
  /** Notes moved or renamed outside Pompom, recognised as the same note. */
  moved?: number;
  /** The paths that were added, changed or removed, unless there were more than `CHANGED_LIST_LIMIT`. */
  changedPaths?: string[];
  seconds: number;
}

/** Past this many changes, a sync reports the counts only. */
export const CHANGED_LIST_LIMIT = 2000;

export interface SyncOptions {
  onProgress?: (done: number, total: number) => void;
  /** Stop between batches when this says so; the next sync carries on from there. */
  shouldStop?: () => boolean;
}

/**
 * The longest one slice of a whole check reads (Part D), beside its 500 notes. A slice ends sooner,
 * after the note it is reading, once a save is waiting or the server is closing (`syncSlice`'s
 * `yieldNow`), so this bounds only a check nobody waits on, and is set well past 500 notes' reading
 * on a slow disk: a first build is never cut into more transactions than one call made, each
 * committed and merged into the full-text index on its own (the 10,000-note build took 763 s on
 * Linux in slices of 200 ms, against 134 s in one call; slices of 2 s still held only about 30
 * notes each late in a 100,000-note build there; Stream C, 18 and 19 November 2026).
 */
export const SLICE_MS = 30_000;

/**
 * How long a slice reads at the least before it gives way to a waiting save (Part D), so a steady
 * stream of saves still lets a first build move on, a tenth of a second at a time, instead of one
 * note a save.
 */
export const SLICE_MIN_MS = 100;

/**
 * A whole check under way between `syncBegin` and `syncEnd`: what it found, what is left to read
 * and where it is (docs/save-wait-step3-plan.md, Part D). Kept by the caller between slices.
 */
export interface SyncRun {
  readonly started: number;
  readonly options: SyncOptions;
  readonly result: SyncResult;
  readonly changedPaths: string[] | undefined;
  /** The paths the index knew when the check began, to count added and changed. */
  readonly known: Set<string>;
  /** A first build: folders, answers and visibility are worked out once at the end. */
  readonly bulk: boolean;
  readonly answersOwed: boolean;
  readonly foldersOwed: boolean;
  readonly visOwed: boolean;
  /** The notes left to read after the moves, and how many of them are read. */
  todo: VaultFile[];
  at: number;
  /** Every note this check reads, the moves included, and how many are read, for progress. */
  readonly total: number;
  done?: number;
  /** The notes the moves continued, worked out in begin. */
  moved?: number;
  stopped: boolean;
}

/** What a note's ranking row is made from. Stored, so the same text can be rebuilt to delete it. */
export interface DocSource {
  title: string;
  icon?: string | null;
  aliases: string[];
  folder: string;
  tags: string[];
  headings: [number, string][];
  paragraphs: string[];
  props: string;
}

/** The text of each ranking column for a note, in `DOC_COLUMNS` order. Used to insert and to delete. */
export function docValues(d: DocSource): string[] {
  const byLevel = [1, 2, 3].map((level) =>
    d.headings
      .filter(([l, t]) => l === level && t !== d.title)
      .map(([, t]) => t)
      .join("\n"),
  );
  const body = d.paragraphs.join("\n");
  const titles = [d.title, ...d.aliases].join("\n");
  // Chinese in properties is matched by characters and pairs, as in the body.
  const cjk = d.props ? `${body}\n${d.props}` : body;
  return [
    forIndex(d.title),
    forIndex(d.aliases.join("\n")),
    forIndex(d.folder.replaceAll("/", " ")),
    forIndex(d.tags.map((t) => t.replaceAll("/", " ")).join(" ")),
    forIndex(byLevel[0] as string),
    forIndex(byLevel[1] as string),
    forIndex(byLevel[2] as string),
    forIndex(body),
    HAS_CJK.test(titles) ? pairs(titles).join(" ") : "",
    HAS_CJK.test(titles) ? chars(titles).join(" ") : "",
    HAS_CJK.test(cjk) ? pairs(cjk).join(" ") : "",
    HAS_CJK.test(cjk) ? chars(cjk).join(" ") : "",
    forIndex(d.props),
  ];
}

const CREATED_KEYS = new Set(["created", "date created", "created at", "creation date", "date"]);
const MODIFIED_KEYS = new Set([
  "modified",
  "updated",
  "last modified",
  "date modified",
  "modified at",
  "updated at",
  "lastmod",
]);

/**
 * A property value as a time: a date, or text that starts with one (2025-03-01, 2025-03-01T10:00,
 * 2025-03-01T10:00+08:00). With no offset it is read on the Mac's own clock, as a daily note's day is.
 */
function propertyTime(v: unknown): number | undefined {
  if (v instanceof Date) {
    if (!Number.isFinite(v.getTime())) return undefined;
    // YAML reads a bare date as midnight UTC: it means that day on the Mac's clock.
    const d = v;
    return d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0
      ? zonedTime(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0, macZone())
      : d.getTime();
  }
  if (typeof v !== "string") return undefined;
  const text = v.trim();
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?/.exec(
      text,
    );
  if (!m) return undefined;
  if (m[6]) {
    const t = Date.parse(text.slice(0, m[0].length).replace(" ", "T"));
    return Number.isFinite(t) ? t : undefined;
  }
  const t = zonedTime(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4] ?? 0),
    Number(m[5] ?? 0),
    macZone(),
  );
  return Number.isFinite(t) ? t : undefined;
}

/**
 * When the note's own properties say it was made and last changed (`created`, `modified` and the
 * names other apps give them), as JSON `{"c": ms, "m": ms}`, for a vault whose history begins after
 * its notes did.
 */
export function propertyDates(properties: Record<string, unknown>): string {
  const out: { c?: number; m?: number } = {};
  for (const [k, v] of Object.entries(properties)) {
    const key = k.toLowerCase().replace(/[_-]+/g, " ").trim();
    const t = propertyTime(v);
    if (t === undefined) continue;
    if (CREATED_KEYS.has(key) && (out.c === undefined || key !== "date")) out.c = t;
    else if (MODIFIED_KEYS.has(key)) out.m = Math.max(out.m ?? t, t);
  }
  return JSON.stringify(out);
}

/** The search index for one vault: SQLite on disk, in the cache folder, rebuildable from the vault. */
export class SearchIndex {
  readonly db: Database.Database;
  readonly vault: Vault;
  #resolver: LinkResolver | undefined;
  /** The database's change counter when `#resolver` was built. */
  #resolverAt = 0;
  readonly #statements = new Map<string, Database.Statement>();

  /** A prepared statement, prepared once. */
  #sql(sql: string): Database.Statement {
    let st = this.#statements.get(sql);
    if (!st) {
      st = this.db.prepare(sql);
      this.#statements.set(sql, st);
    }
    return st;
  }

  readonly #cacheDir: string;
  /** Pompom's records, read-only, to tell its own upkeep from changes by you or an agent. */
  #records: Database.Database | null = null;
  /** A full build in progress: folders are counted once at the end, not note by note. */
  #bulk = false;
  /** Folders whose numbers are worked out again from their notes at the end of the transaction. */
  readonly #dirty = new Set<string>();
  /** Files a public reader's view of may have changed: the folders above them are looked at again. */
  readonly #visDirty = new Set<string>();
  /** Folders just built from nothing, before links were resolved: their file marks are due. */
  #visDue = false;
  /**
   * Path keys whose file, privacy or referrers changed in this transaction: the saved answers that
   * cite them, or are them, are worked out again before it commits (docs/answer-privacy-plan.md).
   */
  readonly #citeDirty = new Set<string>();

  /** The PDF text store, read by search for a hit's passage; reopened if it was made again. */
  #pdfStore: PdfStore | undefined;
  #pdfStoreIno = 0;

  /**
   * The emoji piece (docs/emoji-plan.md, section 7): while on, each note's emoji go into `emoji_fts`
   * and search reads them; while off, nothing of emoji is written or read, and the next start with
   * it on clears the table and fills it afresh.
   */
  readonly emoji: boolean;

  /**
   * Whether the index was built by this version's rules: one only looked at (`lookOnly`) is not
   * brought up to date, and what an older version called public is not trusted (Codex, 12 December
   * 2026).
   */
  get current(): boolean {
    const rows = this.db.prepare("select k, v from meta where k in ('schema', 'parser')").all() as {
      k: string;
      v: string;
    }[];
    const v = Object.fromEntries(rows.map((r) => [r.k, r.v]));
    return v.schema === SCHEMA_VERSION && v.parser === PARSER_VERSION;
  }

  /** The folder the cache lives in, for Pompom's other cache files (the Graph's map). */
  get cacheDir(): string {
    return this.#cacheDir;
  }

  /**
   * With `lookOnly`, the index is opened to be read and nothing else, as `doctor` reads it: it must
   * be there already, nothing in it or around it is changed, and it is not brought up to date.
   */
  constructor(
    vault: Vault,
    cacheDir: string,
    o: { lookOnly?: boolean; emoji?: boolean | undefined } = {},
  ) {
    this.vault = vault;
    this.emoji = o.emoji ?? featuresAtStart().emoji;
    this.#cacheDir = cacheDir;
    const file = join(cacheDir, "index.db");
    if (o.lookOnly) {
      // The same guard as a private open, changing nothing: no link, no folder others can change.
      this.db = new Database(readableDatabase(file), { readonly: true, fileMustExist: true });
      this.db.pragma("busy_timeout = 5000");
      this.db.pragma("case_sensitive_like = ON");
      this.#functions();
      this.#readThirdColumn();
      return;
    }
    this.db = new Database(privateDatabase(file));
    // A damaged index (not a database, or cut short) is said in plain words naming it, and its
    // handle closed, rather than "Something went wrong" (v0.1.0).
    try {
      this.#functions();
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = NORMAL");
      this.db.pragma("busy_timeout = 5000");
      this.db.pragma("case_sensitive_like = ON");
      this.#ensureSchema();
      // Again: an older Pompom opening the same new cache may have made the table a moment before.
      this.#readThirdColumn();
      this.#emojiState();
      this.#ensureFacts();
      // Notes by their id: the privacy checks of Ask's follow-ups look up every note a thread used by
      // its id, and without this each lookup read the whole table (bench/ask.ts). Made on any open,
      // at any schema, so an index built before it gains it without a rebuild.
      this.db.exec(
        "create index if not exists notes_note_id on notes(note_id) where note_id is not null",
      );
      // A note's names by the note: each note read again deletes its names, and without this each
      // delete read the whole table, a cost that grew with the vault (Part C2). Made on any open too.
      this.db.exec("create index if not exists names_note on names(note)");
      // Notes whose authorship could not be read from Pompom's records when indexed (`#recordsMissed`).
      this.db.exec(
        "create table if not exists records_missed(path text primary key) without rowid",
      );
    } catch (error) {
      // Only a damaged file's handle is closed here: on any other error the handle stays as it
      // was before (a migration cut short is looked at through it).
      if (!isDamage(error)) throw error;
      try {
        this.db.close();
      } catch {
        // Closing a damaged handle can fail too; the damage is the one to say.
      }
      throw new DamagedDatabase(file, "cache", { cause: error });
    }
  }

  /**
   * Whether `emoji_fts` is whole (`1`), being filled (`filling`, up to the note id in `emoji_at`), or
   * left from a time the piece was off (`0`, or no row: written by a Pompom without the piece). On,
   * anything but whole is cleared and filled again by the next sync; off, it is marked `0`.
   */
  #emojiState() {
    const read = () =>
      (this.db.prepare("select v from meta where k = 'emoji'").get() as { v: string } | undefined)
        ?.v;
    const state = read();
    // Taking the write lock first, and asking again under it: two processes opening together wait
    // their turn instead of failing, and the second leaves a fill the first began.
    if (this.emoji && state !== "1" && state !== "filling")
      this.db
        .transaction(() => {
          const now = read();
          if (now === "1" || now === "filling") return;
          this.db.exec("delete from emoji_fts; delete from emoji_uses");
          this.db
            .prepare("insert or replace into meta values ('emoji', 'filling'), ('emoji_at', '0')")
            .run();
        })
        .immediate();
    else if (!this.emoji && state !== "0")
      this.db.prepare("insert or replace into meta values ('emoji', '0')").run();
  }

  /**
   * The piece is off here and a note that may hold emoji was written, so `emoji_fts` lacks its row:
   * marked `0`, and a process with the piece on clears and fills it again at its next sync.
   */
  #emojiIncomplete() {
    const state = this.#sql("select v from meta where k = 'emoji'").get() as
      | { v: string }
      | undefined;
    if (state?.v !== "0") this.#sql("insert or replace into meta values ('emoji', '0')").run();
  }

  /** A note's rows of `emoji_uses`: each emoji in your own prose, as written, and how often. */
  #putEmojiUses(id: number, note: ParsedNote, source: string, pub: boolean) {
    const ins = this.#sql("insert into emoji_uses(note, e, uses, pub) values (?, ?, ?, ?)");
    for (const [e, uses] of noteEmoji(note, source)) ins.run(id, e, uses, pub ? 1 : 0);
  }

  /**
   * Your recent and frequent emoji (docs/emoji-plan.md, section 4): recent, the emoji in the notes
   * you changed last, newest first; frequent, by how often each is in your own prose. Pompom's own
   * screens see every note; a restricted caller reads only rows marked public, a held or failed
   * note's left out, as spelling's are. Nothing while the piece is off.
   */
  emojiUses(
    publicOnly: boolean,
    limit = 24,
  ): { recent: string[]; frequent: { emoji: string; uses: number }[] } {
    if (!this.emoji) return { recent: [], frequent: [] };
    const rows = publicOnly
      ? "emoji_uses u where u.pub = 1 and u.note not in (select id from notes where path in (select path from failed union select path from held))"
      : "emoji_uses u where 1";
    const recent = (
      this.db
        .prepare(
          `select u.e, max(coalesce(nullif(n.human_mtime, 0), n.mtime)) t from ${rows.replace("emoji_uses u where", "emoji_uses u join notes n on n.id = u.note where")}
           group by u.e order by t desc, u.e limit ?`,
        )
        .all(limit) as { e: string }[]
    ).map((r) => r.e);
    const frequent = (
      this.db
        .prepare(
          `select u.e, sum(u.uses) uses from ${rows} group by u.e order by uses desc, u.e limit ?`,
        )
        .all(limit) as { e: string; uses: number }[]
    ).map((r) => ({ emoji: r.e, uses: r.uses }));
    return { recent, frequent };
  }

  /** A note's row of `emoji_fts`, written while the piece is on, for a note holding emoji only. */
  #putEmoji(id: number, d: DocSource) {
    const cols = emojiColumns(
      [d.title, ...d.aliases],
      [...d.headings.map(([, t]) => t), ...d.paragraphs],
      d.icon,
    );
    if (cols.every((c) => c === "")) return;
    this.#sql(
      "insert into emoji_fts(rowid, emoji, echars, epairs, temoji) values (?, ?, ?, ?, ?)",
    ).run(id, ...cols);
  }

  /**
   * With the piece switched on since the table was last whole: the notes that may hold emoji (one
   * quick test of the stored text, no file read or parsed) get their rows, a window of 1,000 ids at
   * a time, stopping between them when asked and carrying on from there next time. Not a re-index.
   * Returns how many notes were looked at in full.
   */
  fillEmoji(shouldStop?: () => boolean): number {
    if (!this.emoji) return 0;
    const may =
      "(n.icon is not null or pompom_may_emoji(n.title) or pompom_may_emoji(n.aliases) or pompom_may_emoji(n.headings) or exists (select 1 from paras p where p.note = n.id and pompom_may_emoji(p.text)))";
    const pick = this.#sql(
      `select n.id, n.path, n.private, n.hash, n.title, n.icon, n.aliases, n.headings from notes n where n.id > ? and n.id <= ? and ${may} order by n.id`,
    );
    const texts = this.#sql("select text from paras where note = ? order by pos");
    let done = 0;
    for (;;) {
      const more = this.db
        .transaction(() => {
          const st = Object.fromEntries(
            (
              this.db.prepare("select k, v from meta where k in ('emoji', 'emoji_at')").all() as {
                k: string;
                v: string;
              }[]
            ).map((r) => [r.k, r.v]),
          );
          if (st.emoji !== "filling") return false;
          // A window of 1,000 ids a batch, so one batch reads a bounded share of the notes however
          // few of them hold emoji, and the worker is never held for long.
          const from = Number(st.emoji_at ?? 0);
          const top =
            (this.#sql("select max(id) m from notes").get() as { m: number | null }).m ?? 0;
          if (from >= top) {
            this.#sql("insert or replace into meta values ('emoji', '1')").run();
            return false;
          }
          const rows = pick.all(from, from + 1000) as {
            id: number;
            path: string;
            private: number;
            hash: string | null;
            title: string;
            icon: string | null;
            aliases: string;
            headings: string;
          }[];
          for (const r of rows) {
            this.#sql("delete from emoji_fts where rowid = ?").run(r.id);
            this.#putEmoji(r.id, {
              title: r.title,
              ...(r.icon ? { icon: r.icon } : {}),
              aliases: JSON.parse(r.aliases),
              folder: "",
              tags: [],
              headings: JSON.parse(r.headings),
              paragraphs: (texts.all(r.id) as { text: string }[]).map((p) => p.text),
              props: "",
            });
            // Counting your emoji needs the note's own prose, so a note holding emoji is read here
            // (only those, a small share); one that cannot be read now is counted at its next change.
            this.#sql("delete from emoji_uses where note = ?").run(r.id);
            try {
              const bytes = this.vault.readExact(r.path);
              // Only the version the index judged: a note changed since (made private, perhaps)
              // is counted when the sync reads it again, never with the old judgement.
              if (createHash("sha256").update(bytes).digest("hex") !== r.hash) continue;
              const source = bytes.toString("utf8");
              this.#putEmojiUses(
                r.id,
                parseNote(r.path, source),
                source,
                r.private === PRIVACY_CODE.public,
              );
            } catch {}
          }
          done += rows.length;
          this.#sql("insert or replace into meta values ('emoji_at', ?)").run(String(from + 1000));
          return true;
        })
        .immediate();
      if (!more || shouldStop?.()) break;
    }
    return done;
  }

  /** SQL functions the index's own queries use: the Private folder judged as the vault judges it. */
  #functions() {
    this.db.function("pompom_may_emoji", { deterministic: true }, (t: unknown) =>
      typeof t === "string" && mayHoldEmoji(t) ? 1 : 0,
    );
    // Title search's check of a quoted phrase: one emoji's name in the text holds it (search.ts).
    this.db.function("pompom_emoji_phrase", { deterministic: true }, (t: unknown, q: unknown) =>
      typeof t === "string" &&
      typeof q === "string" &&
      emojiOccurrences(t, { text: q, kind: "phrase", prefix: false, typos: [] }).length > 0
        ? 1
        : 0,
    );
    this.db.function("pompom_private_folder", { deterministic: true }, (p: unknown) =>
      typeof p === "string" && inPrivateFolder(p) ? 1 : 0,
    );
    this.db.function("pompom_stays_here", { deterministic: true }, (p: unknown) =>
      typeof p === "string" && staysHere(p) ? 1 : 0,
    );
  }

  /**
   * The PDF text store as it is now, for search to read a hit's page, or undefined when there is
   * none yet. A store deleted and made again is opened afresh.
   */
  pdfText(): PdfStore | undefined {
    const inoNow = () => {
      try {
        return statSync(join(this.#cacheDir, PDF_STORE_FILE)).ino;
      } catch {
        return 0; // None yet.
      }
    };
    const ino = inoNow();
    if (this.#pdfStore && ino === this.#pdfStoreIno && this.#pdfStore.epochHolds())
      return this.#pdfStore;
    this.#pdfStore?.close();
    this.#pdfStore = ino ? PdfStore.openExisting(this.#cacheDir) : undefined;
    // Replaced while it was being opened: not recorded under the new one's inode, so the next look
    // opens it again (Codex recheck of merge 1b, finding 7).
    this.#pdfStoreIno = this.#pdfStore && inoNow() === ino ? ino : 0;
    return this.#pdfStore;
  }

  /** The PDFs a restricted audience may see now (RESTRICTED_PDFS), for tests. */
  publicPdfPaths(): Set<string> {
    return new Set((this.#sql(RESTRICTED_PDFS).all() as { path: string }[]).map((r) => r.path));
  }

  /** How many notes the index holds. */
  noteCount(): number {
    return (this.#sql("select count(*) as n from notes").get() as { n: number }).n;
  }

  close() {
    endSearchThread(this);
    this.#records?.close();
    this.#records = null;
    this.#pdfStore?.close();
    this.#pdfStore = undefined;
    this.db.close();
  }

  /** Open Pompom's records for reading, once they exist. Never throws. */
  #openRecords() {
    if (this.#records) return;
    const path = join(this.#cacheDir, "records.db");
    if (!existsSync(path)) return;
    try {
      this.#records = new Database(privateDatabase(path), { readonly: true });
      this.#records.pragma("busy_timeout = 2000");
    } catch {
      this.#records = null;
    }
  }

  /** Who made the last recorded save of a file; null when Pompom holds no record of one. */
  #lastAuthor(path: string): string | null {
    if (!this.#records) {
      this.#recordsUnread(path);
      return null;
    }
    try {
      const r = this.#records
        .prepare("select author from versions where path = ? order by id desc limit 1")
        .get(path) as { author: string } | undefined;
      return r?.author ?? null;
    } catch {
      this.#recordsMissed(path);
      return null;
    }
  }

  /**
   * Notes indexed while Pompom's records were there but could not be read (busy, or failing to
   * open): their authorship and last human change may be missing, so they are read again when
   * named, and by the next whole check, even when their words are unchanged, as `syncPaths` did
   * for every note before Part C2 (Codex review of c-savewait-c2). Kept in the cache's
   * `records_missed` table, so a restart keeps them; cleared as each note is indexed again.
   */
  #recordsMissed(path: string) {
    this.#sql("insert or ignore into records_missed(path) values (?)").run(path);
  }

  #recordsUnread(path: string) {
    if (existsSync(join(this.#cacheDir, "records.db"))) this.#recordsMissed(path);
  }

  /**
   * Schema 28 before its cites were kept as written (only ever on the branch that made it, Codex
   * recheck #12): the column added, and every answer counted not current, what a restricted reader
   * trusts with it, until the next sync reads it again. Run at the current schema and before 28's
   * step to 29, so such a cache is repaired on its way up too (Codex, 16 November 2026).
   */
  #repairCites() {
    const lacksCite = () => {
      const cites = this.db.prepare("pragma table_info(answer_cites)").all() as {
        name: string;
      }[];
      return cites.length > 0 && !cites.some((c) => c.name === "cite");
    };
    if (lacksCite())
      this.db
        .transaction(() => {
          // Asked again under the write lock: another opener may have added it meanwhile (Codex).
          if (!lacksCite()) return;
          this.db.exec("alter table answer_cites add column cite text not null default ''");
          const ids = (
            this.db.prepare("select id from notes where answer is not null").all() as {
              id: number;
            }[]
          ).map((r) => r.id);
          this.db.exec(
            "insert or ignore into failed(path) select path from notes where answer is not null",
          );
          if (ids.length > 0) {
            this.#notePubMany(ids);
            this.#rebuildFolders();
          }
        })
        .immediate();
  }

  /** The origins table as an older index holds it; none if it is missing or not as expected. */
  #readOrigins(): { path: string; creator: string | null; byYou: number }[] {
    try {
      return this.db
        .prepare(`select path, creator, ${this.#byYou} as byYou from origins`)
        .all() as {
        path: string;
        creator: string | null;
        byYou: number;
      }[];
    } catch {
      return [];
    }
  }

  /**
   * Whether a change touching one of these files is not finished: under way, or set aside for
   * you after a crash. What those files say may then not match the notes, so a reader without the
   * Private grant is shown none of what they list. Pompom's records that cannot be read count as yes.
   */
  changeHeldOn(paths: string[]): boolean {
    this.#openRecords();
    if (!this.#records) return existsSync(join(this.#cacheDir, "records.db"));
    try {
      const marks = paths.map(() => "?").join(", ");
      return (
        this.#records
          .prepare(
            `select 1 from changes c where c.state in ('open', 'reversing', 'needs-you')
             and exists (select 1 from change_ops o where o.change_id = c.id and (o.path in (${marks}) or o.to_path in (${marks})))`,
          )
          .get(...paths, ...paths) !== undefined
      );
    } catch {
      return true;
    }
  }

  /**
   * The files of changes a crash left set aside, as the records hold them now. Until the change
   * is settled they count as unknown, so a reader without the Private grant is shown none of
   * them, whichever side of a half-made move they stand on (the design's recovery rule).
   */
  /** The temporary folders of case changes the journal has open or set aside. */
  #staging = new Set<string>();

  /** Whether a path is inside one of the journal's temporary case folders, by the records. */
  #isStaging(path: string): boolean {
    if (!this.#staging.size || !isStagingPath(path)) return false;
    for (const dir of this.#staging) if (path === dir || path.startsWith(`${dir}/`)) return true;
    return false;
  }

  syncHeld(): void {
    this.#openRecords();
    if (!this.#records) return;
    let paths: Set<string>;
    try {
      const rows = this.#records
        .prepare(
          `select o.change_id, o.op, o.path, o.to_path, c.state from change_ops o join changes c on c.id = o.change_id
           where c.state in ('needs-you', 'open', 'reversing')`,
        )
        .all() as {
        change_id: number;
        op: string;
        path: string;
        to_path: string | null;
        state: string;
      }[];
      // The temporary folders of case changes still under way or set aside: only these are kept
      // out of the index, never a folder of the user's that merely has a name like one (Codex).
      this.#staging = new Set(
        rows
          .filter((r) => r.op === "move" && r.to_path && isCaseMove(r.path, r.to_path))
          .map((r) => {
            const via = viaOf(r.path, r.to_path as string, r.change_id).split("/");
            const at = via.findIndex((part) => part.endsWith(`.pompom-case-${r.change_id}`));
            return via.slice(0, at + 1).join("/");
          }),
      );
      // A folder's change of case passes through a temporary name: held too, not just both ends.
      paths = new Set(
        rows
          .filter((r) => r.state === "needs-you")
          .flatMap((r) =>
            r.to_path
              ? [
                  r.path,
                  r.to_path,
                  ...(r.op === "move" && isCaseMove(r.path, r.to_path)
                    ? [viaOf(r.path, r.to_path, r.change_id)]
                    : []),
                ]
              : [r.path],
          ),
      );
    } catch {
      return;
    }
    const now = new Set(
      (this.#sql("select path from held").all() as { path: string }[]).map((r) => r.path),
    );
    const differs = paths.size !== now.size || [...paths].some((p) => !now.has(p));
    if (!differs) return;
    this.db.transaction(() => {
      for (const p of new Set([...paths, ...now]))
        if (paths.has(p) !== now.has(p)) {
          this.#dirtyOf(p);
          // A file held (or let go) changes whether the folders above it show a file to anyone.
          if (!/\.md$/i.test(p) && !this.#bulk) this.#visDirty.add(p);
        }
      this.#sql("delete from held").run();
      for (const p of paths) this.#sql("insert into held values (?)").run(p);
      // The spelling rows of a note held or let go, now that the table says which.
      for (const p of new Set([...paths, ...now]))
        if (paths.has(p) !== now.has(p)) this.#notePub("path = ?", p);
      this.#flushDirty();
      this.#bumpRev();
    })();
  }

  /**
   * What the origins' third column (whether you have written in the note since) is called. An index an
   * earlier Pompom made calls it otherwise, and keeps its word, through a rebuild too: an update
   * put back, or an older Pompom still running, reads the same table and loses no one's authorship.
   */
  #byYou = "by_you";

  #readThirdColumn() {
    const third = (this.db.prepare("pragma table_info(origins)").all() as { name: string }[])[2]
      ?.name;
    if (third !== undefined && /^[a-z_]+$/.test(third)) this.#byYou = third;
  }

  /**
   * The saved answers' cites marked broken, by path, with those an earlier build still owes. The vault
   * cannot say them again: a note made later where a source was would stand in for it, and an answer
   * quoting a private note could read as public.
   */
  #readBrokenCites(): { path: string; cite: string }[] {
    // Asked of the tables themselves, never of a failed read: a mark that could not be read stops
    // the build, and the index stays as it was. A table from before cites were kept as written
    // (`#repairCites`) has nothing to name them by, so it is not read.
    const rows = (table: string, columns: string[], sql: string) => {
      const there = new Set(
        (this.db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map(
          (c) => c.name,
        ),
      );
      return columns.every((c) => there.has(c))
        ? (this.db.prepare(sql).all() as { path: string; cite: string }[])
        : [];
    };
    return [
      ...rows(
        "answer_cites",
        ["broken", "cite"],
        "select n.path, c.cite from answer_cites c join notes n on n.id = c.note where c.broken = 1 and c.cite <> ''",
      ),
      ...rows("owed_cites", ["cite"], "select path, cite from owed_cites"),
    ];
  }

  #ensureSchema() {
    this.#readThirdColumn();
    const meta = this.db
      .prepare("select name from sqlite_master where type = 'table' and name = 'meta'")
      .get();
    if (meta) {
      const v = Object.fromEntries(
        (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map((r) => [
          r.k,
          r.v,
        ]),
      );
      if (v.schema === SCHEMA_VERSION && v.parser === PARSER_VERSION) {
        // Schema 23 before its rows had `seen` (only ever on the branch that made it): added here.
        const cols = this.db.prepare("pragma table_info(files)").all() as { name: string }[];
        if (!cols.some((c) => c.name === "seen"))
          this.db.exec("alter table files add column seen integer");
        this.#repairCites();
        return;
      }
      if (v.schema === "20" && v.parser === PARSER_VERSION) {
        // Derived from paths alone: keep ids, FTS and all other rows without rereading notes.
        // A failed fill rolls back the column too, so the next open can retry from schema 20.
        // Immediate: the write lock is taken first and the version read again under it, so a
        // second Pompom opening the same cache at once finds it migrated and does nothing (Codex).
        this.db
          .transaction(() => {
            const now = Object.fromEntries(
              (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
                (r) => [r.k, r.v],
              ),
            );
            if (now.schema !== "20" || now.parser !== PARSER_VERSION) return;
            const cols = this.db.prepare("pragma table_info(notes)").all() as { name: string }[];
            if (!cols.some((c) => c.name === "day"))
              this.db.exec("alter table notes add column day text");
            const put = this.db.prepare("update notes set day = ? where id = ?");
            const rows = this.db
              .prepare("select id, path from notes where path like 'Daily/%'")
              .all() as { id: number; path: string }[];
            for (const row of rows) put.run(dayOfPath(row.path) ?? null, row.id);
            this.db.exec(
              "create index if not exists notes_day on notes(day) where day is not null",
            );
            this.db.prepare("update meta set v = '21' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "21" && v.parser === PARSER_VERSION) {
        // Each word's totals, worked out once from the rows already there; nothing is read again.
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "21") return;
            this.db.exec(SPELL_TOTALS);
            this.db.exec(`
              delete from spell_total;
              delete from spell_total_pub;
              insert into spell_total(wk, uses) select wk, sum(uses) from spell_words group by wk;
              insert into spell_total_pub(wk, uses)
                select wk, sum(uses) from spell_words where pub = 1 group by wk;`);
            // Its own destination, never SCHEMA_VERSION: the steps after it run next (Codex).
            this.db.prepare("update meta set v = '22' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "22" && v.parser === PARSER_VERSION) {
        // A PDF's hash and its text's tables: nothing is read again; the job fills them.
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "22") return;
            const cols = this.db.prepare("pragma table_info(files)").all() as { name: string }[];
            if (!cols.some((c) => c.name === "hash"))
              this.db.exec("alter table files add column hash text");
            if (!cols.some((c) => c.name === "seen"))
              this.db.exec("alter table files add column seen integer");
            this.db.exec(PDF_TABLES);
            this.db.prepare("update meta set v = '23' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "23" && v.parser === PARSER_VERSION) {
        // A restricted reader's names, derived from paths and aliases already there: nothing is
        // read again. The key comes from the resolver's own function, never SQLite's lower().
        this.db.function("pompom_link_key", { deterministic: true }, (path: unknown) =>
          typeof path === "string" ? linkKeyOf(path) : null,
        );
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "23") return;
            // Schema 23 before its rows had `seen` (only ever on the branch that made it).
            const files = this.db.prepare("pragma table_info(files)").all() as { name: string }[];
            if (!files.some((c) => c.name === "seen"))
              this.db.exec("alter table files add column seen integer");
            const cols = this.db.prepare("pragma table_info(notes)").all() as { name: string }[];
            if (!cols.some((c) => c.name === "link_key"))
              this.db.exec("alter table notes add column link_key text");
            if (!cols.some((c) => c.name === "link_pub"))
              this.db.exec("alter table notes add column link_pub integer not null default 0");
            this.db.exec("update notes set link_key = pompom_link_key(path)");
            this.db.exec(LINK_NAMES);
            const put = this.db.prepare(
              "insert or ignore into note_aliases(note, key) values (?, ?)",
            );
            const rows = this.db.prepare("select id, aliases from notes").all() as {
              id: number;
              aliases: string;
            }[];
            for (const r of rows)
              for (const k of aliasKeys(JSON.parse(r.aliases) as string[])) put.run(r.id, k);
            this.db.exec(`update notes set link_pub = (private = 0 and ${KNOWN("notes.path")});
              update note_aliases set pub = coalesce((select n.link_pub from notes n where n.id = note_aliases.note), 0);`);
            this.db.prepare("update meta set v = '24' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "24" && v.parser === PARSER_VERSION) {
        // The emoji table, empty, and marked to be filled by the next sync while the piece is on:
        // nothing is read again here, and the ranking table is left as it is.
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "24") return;
            this.db.exec(EMOJI_TABLE);
            this.db.prepare("insert or replace into meta values ('emoji', '0')").run();
            this.db.prepare("update meta set v = '25' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "25" && v.parser === PARSER_VERSION) {
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "25") return;
            const cols = this.db.prepare("pragma table_info(notes)").all() as { name: string }[];
            if (!cols.some((c) => c.name === "icon"))
              this.db.exec("alter table notes add column icon text");
            // A cache made at schema 25 before the use counts were added to it (the emoji branch
            // only): the table, empty, filled by the next fill while the piece is on.
            const hasUses = this.db
              .prepare("select 1 from sqlite_master where type = 'table' and name = 'emoji_uses'")
              .get();
            if (!hasUses) {
              this.db.exec(EMOJI_TABLE);
              this.db.prepare("insert or replace into meta values ('emoji', '0')").run();
            }
            // Closed meanwhile: a note in `failed` counts as not public until it is read again.
            this.db.exec(
              "insert or ignore into failed(path) select n.path from notes n where exists (select 1 from note_props p where p.note = n.id and p.key = 'icon')",
            );
            this.db.prepare("update meta set v = '26' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "26" && v.parser === PARSER_VERSION) {
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "26") return;
            this.db.exec(NOTE_TABLES);
            // A table's paragraph joins its cells with " | " (markdown/parse.ts): only those notes
            // are read again, by the next sync. A table of one column has no such paragraph and is
            // listed once its note next changes. Meanwhile a note in `failed` counts as not public.
            this.db.exec(
              "insert or ignore into failed(path) select n.path from notes n where exists (select 1 from paras p where p.note = n.id and instr(p.text, ' | ') > 0)",
            );
            this.db.prepare("update meta set v = '27' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "27" && v.parser === PARSER_VERSION) {
        // A saved answer's privacy from its sources (docs/answer-privacy-plan.md). Every note's own
        // code is its code until now; the notes whose property values could say `kind: answer`
        // (the stored text holds values only, cut at 4,000 UTF-16 units: measured in bytes, never
        // fewer than those units, as SQLite's length() counts characters; Codex, 15 November 2026) are marked not current,
        // so they count as unknown until the next sync reads them again and records their cites.
        this.db.function("pompom_path_key", { deterministic: true }, (path: unknown) =>
          typeof path === "string" ? pathKey(path) : null,
        );
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "27") return;
            const notes = this.db.prepare("pragma table_info(notes)").all() as { name: string }[];
            if (!notes.some((c) => c.name === "own"))
              this.db.exec("alter table notes add column own integer");
            if (!notes.some((c) => c.name === "answer"))
              this.db.exec("alter table notes add column answer integer");
            const files = this.db.prepare("pragma table_info(files)").all() as { name: string }[];
            if (!files.some((c) => c.name === "path_key"))
              this.db.exec("alter table files add column path_key text");
            this.db.exec(`update notes set own = private;
              update files set path_key = pompom_path_key(path);`);
            this.db.exec(ANSWER_TABLE);
            const candidates = this.db
              .prepare(
                "select id, folder from notes where props like '%answer%' or length(cast(props as blob)) >= 3900",
              )
              .all() as { id: number; folder: string }[];
            this.db.exec(
              "insert or ignore into failed(path) select path from notes where props like '%answer%' or length(cast(props as blob)) >= 3900",
            );
            // What a restricted reader trusts follows at once, in this transaction: the names,
            // aliases, facts and their totals, and the folders' numbers count the candidates as
            // unknown, never public until the sync reads them (Codex #8, 13 November 2026).
            if (candidates.length > 0) {
              this.#notePubMany(candidates.map((c) => c.id));
              const folders = new Set<string>();
              for (const c of candidates) for (const p of folderChain(c.folder)) folders.add(p);
              for (const p of folders) this.#recount(p);
            }
            this.db.prepare("update meta set v = '28' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "28" && v.parser === PARSER_VERSION) {
        // A folder's files in the order a person reads names (docs/note-files-plan.md, 13.2): each
        // file row's name key, and the index its pages are read by. One transaction taken at once,
        // the version checked again under its lock, so two servers opening one cache never both do it.
        this.#repairCites();
        this.db.function("pompom_file_name_key", { deterministic: true }, (path: unknown) =>
          typeof path === "string" ? fileNameKey(path) : null,
        );
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "28") return;
            const files = this.db.prepare("pragma table_info(files)").all() as { name: string }[];
            if (!files.some((c) => c.name === "name_key"))
              this.db.exec("alter table files add column name_key text");
            this.db.exec("update files set name_key = pompom_file_name_key(path)");
            this.db.exec(FILES_BY_NAME);
            this.db.prepare("update meta set v = '29' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if (v.schema === "29" && v.parser === PARSER_VERSION) {
        // The held `#` words' column, empty: only a cache already read by parser "7" comes here, and
        // parser "7" came with this column, so no note has words to fill it with.
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "29") return;
            const notes = this.db.prepare("pragma table_info(notes)").all() as { name: string }[];
            if (!notes.some((c) => c.name === "held"))
              this.db.exec("alter table notes add column held text");
            this.db.prepare("update meta set v = '30' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
        v.schema = after.schema ?? "";
      }
      if ((v.schema === "30" || v.schema === "31") && v.parser === PARSER_VERSION) {
        // Notes in `Agents/` stop counting as a file's referring note. What was stored under the old
        // rule is worked out again: every saved answer counts as unknown until the next sync reads
        // it again (as #repairCites does), and the folders' numbers and file marks follow at once,
        // in this transaction, so a restricted reader never trusts an old value meanwhile.
        this.#repairCites();
        this.db
          .transaction(() => {
            const now = this.db.prepare("select v from meta where k = 'schema'").get() as
              | { v: string }
              | undefined;
            if (now?.v !== "30" && now?.v !== "31") return;
            const ids = (
              this.db.prepare("select id from notes where answer is not null").all() as {
                id: number;
              }[]
            ).map((r) => r.id);
            this.db.exec(
              "insert or ignore into failed(path) select path from notes where answer is not null",
            );
            if (ids.length > 0) this.#notePubMany(ids);
            this.#rebuildFolders();
            this.#recomputeVis();
            this.db.prepare("update meta set v = '32' where k = 'schema'").run();
          })
          .immediate();
        const after = Object.fromEntries(
          (this.db.prepare("select k, v from meta").all() as { k: string; v: string }[]).map(
            (r) => [r.k, r.v],
          ),
        );
        if (after.schema === SCHEMA_VERSION && after.parser === PARSER_VERSION) return;
      }
    }
    // One transaction: the old tables go, the new ones come and the origins return together, so
    // an interruption leaves the old index as it was, to be rebuilt next time (Codex, 14 October 2026).
    // Under the write lock from its start: what another connection marks meanwhile is read too.
    const rebuild = this.db.transaction(() => {
      // Who made a note and whether you wrote in it is kept past the records' seven days, and is
      // not rebuilt from the vault: it goes through a rebuild of the index.
      const kept = meta ? this.#readOrigins() : [];
      const brokenCites = meta ? this.#readBrokenCites() : [];
      if (meta) this.#dropAll();
      const cols = DOC_COLUMNS.join(", ");
      this.db.exec(`
      create table meta(k text primary key, v text);
      create table files(path text primary key, size integer, mtime real, kind text, folder text, ftype text, hash text, seen integer, path_key text, name_key text);
      create index files_folder on files(folder, ftype);
      ${FILES_BY_NAME}
      create table notes(
        id integer primary key autoincrement, path text unique, title text, icon text, folder text, mtime real, size integer,
        fingerprint text, note_id text, private integer, tags_sure integer, aliases text, headings text, block_ids text, tags text, props text,
        path_key text, name_key text, human_mtime real, hash text, dates text, day text,
        link_key text, link_pub integer not null default 0, own integer, answer integer, held text);
      create index notes_day on notes(day) where day is not null;
      create index notes_path_key on notes(path_key);
      create index notes_public_path on notes(path) where private = 0;
      create index notes_folder on notes(folder);
      create index notes_folder_name on notes(folder, name_key, path);
      create index notes_folder_recent on notes(folder, mtime, path);
      create table folders(
        path text primary key, parent text, name_key text, entries integer not null default 0,
        pub_notes integer not null default 0, priv_notes integer not null default 0,
        pub_tasks integer not null default 0, priv_tasks integer not null default 0,
        pub_last real not null default 0, priv_last real not null default 0,
        pub_files integer not null default 0, free_files integer not null default 0);
      create index folders_parent on folders(parent, name_key, path);
      create index folders_pub_name on folders(parent, name_key, path) where ${FOLDER_SEEN};
      create index folders_pub_recent on folders(parent, pub_last desc, path) where ${FOLDER_SEEN};
      create index folders_seen_name on folders(parent, name_key, path) where ${FOLDER_SEEN_COMPLETE};
      create index folders_seen_recent on folders(parent, pub_last desc, path) where ${FOLDER_SEEN_COMPLETE};
      create table origins(path text primary key, creator text, ${this.#byYou} integer not null default 0) without rowid;
      create table names(key text, note integer);
      create index names_key on names(key);
      ${LINK_NAMES}
      create table paras(note integer, pos integer, text text, heading_path text, line integer, hash text, block_id text, primary key (note, pos)) without rowid;
      create table links(src integer, raw text, target text, anchor text, display text, embed integer, source text, line integer, key text, dest text, status text, reason text);
      create index links_src on links(src);
      create index links_key on links(key);
      create index links_dest on links(dest);
      create table tasks(note integer, line integer, text text, done integer);
      create index tasks_note on tasks(note);
      create table vocab(w text primary key, notes integer not null) without rowid;
      create table pending_relink(key text primary key) without rowid;
      create table failed(path text primary key) without rowid;
      create table held(path text primary key) without rowid;
      create table typo_keys(k text, w text, primary key (k, w)) without rowid;
      create table spell_words(note integer, wk text, wp text, w text, uses integer, mid integer, named integer, pub integer, primary key (note, wk)) without rowid;
      create index spell_words_wp on spell_words(wp);
      create index spell_pub_wp on spell_words(wp) where pub = 1;
      ${SPELL_TOTALS}
      create virtual table doc_fts using fts5(${cols}, content = '',
        tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
      insert into doc_fts(doc_fts, rank) values ('rank', 'bm25(${DOC_WEIGHTS.map((w) => w.toFixed(1)).join(", ")})');
      ${PDF_TABLES}
      ${EMOJI_TABLE}
      ${NOTE_TABLES}
      ${ANSWER_TABLE}
      ${OWED_CITES}
    `);
      this.db
        .prepare("insert into meta values ('schema', ?), ('parser', ?), ('emoji', ?)")
        .run(SCHEMA_VERSION, PARSER_VERSION, this.emoji ? "1" : "0");
      const put = this.db.prepare("insert or replace into origins values (?, ?, ?)");
      for (const o of kept) put.run(o.path, o.creator, o.byYou);
      const owe = this.db.prepare("insert or ignore into owed_cites values (?, ?)");
      for (const c of brokenCites) owe.run(c.path, c.cite);
    });
    rebuild.immediate();
  }

  /**
   * The facts' tables, made on any open at any schema (section 15.7 of the completion plan): when
   * the rules' version differs, they are dropped and made again empty, and the background fill
   * works them out again, newest note first. Under the write lock, and checked again under it, so
   * two connections opening at once do it once.
   */
  #ensureFacts() {
    const version = () =>
      (this.db.prepare("select v from meta where k = 'facts'").get() as { v: string } | undefined)
        ?.v;
    if (version() === String(FACTS_VERSION)) {
      this.db.exec(FACTS_SCHEMA);
      return;
    }
    this.db
      .transaction(() => {
        if (version() === String(FACTS_VERSION)) return;
        for (const t of FACTS_TABLES) this.db.exec(`drop table if exists ${t}`);
        this.db.exec(FACTS_SCHEMA);
        this.db
          .prepare("insert or replace into meta(k, v) values ('facts', ?)")
          .run(String(FACTS_VERSION));
      })
      .immediate();
  }

  /** A note's facts written afresh: its rows go, and come back from what the note gives now. */
  #writeFacts(id: number, note: ParsedNote) {
    const f = noteFacts(note);
    for (const t of ["note_tags", "note_props", "zh_terms", "zh_block", "abbrevs"])
      this.#sql(`delete from ${t} where note = ?`).run(id);
    // Written public exactly when the note counts as public now, so each row passes the triggers
    // once; `#notePub` keeps it so when the note's privacy changes later.
    const pub =
      (
        this.#sql(`select (private = 0 and ${KNOWN("notes.path")}) p from notes where id = ?`).get(
          id,
        ) as { p: number } | undefined
      )?.p ?? 0;
    const tagIns = this.#sql("insert into note_tags(note, tag, part, pub) values (?, ?, ?, ?)");
    for (const t of f.tags) tagIns.run(id, t.tag, t.part, pub);
    const propIns = this.#sql(
      "insert into note_props(note, key, kind, value, pub) values (?, ?, ?, ?, ?)",
    );
    for (const p of f.props) propIns.run(id, p.key, p.kind, p.value ?? "", pub);
    const termIns = this.#sql(
      "insert into zh_terms(note, term, uses, named, found, pub) values (?, ?, ?, ?, ?, ?)",
    );
    const hasKeys = this.#sql("select 1 from zh_keys where term = ? limit 1");
    const keyIns = this.#sql(
      "insert or ignore into zh_keys(key, kind, term, last) values (?, ?, ?, ?)",
    );
    for (const z of f.zh) {
      termIns.run(id, z.term, z.uses, z.named ? 1 : 0, z.found ? 1 : 0, pub);
      // A term's readings are worked out once, when it first enters the tables.
      if (!hasKeys.get(z.term))
        for (const k of pinyinKeys(z.term, { person: z.person }))
          keyIns.run(k.key, k.kind, z.term, k.last);
    }
    const blockIns = this.#sql("insert into zh_block(note, word, uses, pub) values (?, ?, ?, ?)");
    for (const c of f.caps) blockIns.run(id, c.word, c.uses, pub);
    const abbrevIns = this.#sql(
      "insert into abbrevs(note, short, long, uses, zh, pub) values (?, ?, ?, ?, ?, ?)",
    );
    for (const a of f.abbrevs) abbrevIns.run(id, a.short, a.long, a.uses, a.zh ? 1 : 0, pub);
    this.#sql("insert or ignore into facts_filled(note) values (?)").run(id);
  }

  /**
   * Tags whose name, or a part after a `/`, begins with `start`, for the tag menu
   * (docs/completion-plan.md, 15.2): "pro" finds `project/pompom` and `pro-tips`. Weighed as words
   * are (section 3): the notes using it in the vault, twice those among the context's other notes,
   * four times the note in front of you; each with how many notes use it, for this audience. For
   * a public audience the rows are read through an index of public rows alone, so how long it
   * takes does not follow how many private tags share the start.
   */
  factTags(
    start: string,
    publicOnly: boolean,
    limit = 8,
    near: FactNear = {},
  ): { tag: string; notes: number }[] {
    const lo = start.normalize("NFC").toLowerCase();
    const hi = `${lo}￿`;
    const col = publicOnly ? "pub_notes" : "notes";
    return this.db.transaction(() => {
      const vault = new Map<string, number>();
      for (const r of this.#sql(
        `select tag, max(n) n from (select tag, ${col} n from tag_totals
           ${publicOnly ? "indexed by tag_totals_pub" : ""}
           where part >= ? and part < ? ${publicOnly ? "and pub_notes > 0" : ""} limit ${FACT_SCAN})
         group by tag`,
      ).all(lo, hi) as { tag: string; n: number }[])
        vault.set(r.tag, r.n);
      const one = this.#sql(`select ${col} n from tag_totals where part = ? and tag = ?`);
      return this.#weighed(
        vault,
        near,
        (paths) =>
          this.db
            .prepare(
              `select t.tag name, count(distinct t.note) n from note_tags t
               join notes n on n.id = t.note
               where n.path in (${paths.map(() => "?").join(", ")}) and t.part >= ? and t.part < ?
               ${publicOnly ? "and t.pub = 1" : ""} group by t.tag`,
            )
            .all(...paths, lo, hi) as { name: string; n: number }[],
        (tag) => (one.get(tag.toLowerCase(), tag) as { n: number } | undefined)?.n,
        limit,
      ).map((r) => ({ tag: r.name, notes: r.notes }));
    })();
  }

  /**
   * One note's tags, as last saved and indexed, whose name or a part after `/` begins with `start`:
   * for the tag menu to leave out what the note being written no longer says (a tag half typed
   * and saved meanwhile is not a tag offered back to its writer).
   */
  noteTagsFrom(path: string, start: string, publicOnly: boolean): string[] {
    const lo = start.normalize("NFC").toLowerCase();
    return (
      this.#sql(
        `select distinct t.tag tag from note_tags t join notes n on n.id = t.note
         where n.path = ? and t.part >= ? and t.part < ? ${publicOnly ? "and t.pub = 1" : ""}`,
      ).all(path, lo, `${lo}\uffff`) as { tag: string }[]
    ).map((r) => r.tag);
  }

  /**
   * The properties' keys used before that begin with `start` (letters' case aside), weighed as
   * tags are, each with how many notes use it, for the properties' menu (15.2).
   */
  factKeys(
    start: string,
    publicOnly: boolean,
    limit = 8,
    near: FactNear = {},
  ): { key: string; notes: number }[] {
    const lo = start.normalize("NFC");
    const hi = `${lo}￿`;
    const col = publicOnly ? "pub_notes" : "notes";
    return this.db.transaction(() => {
      const vault = new Map<string, number>();
      for (const r of this.#sql(
        `select key, ${col} n from prop_totals
         indexed by ${publicOnly ? "prop_totals_keys_pub" : "prop_totals_keys"}
         where kind = 'key' and key collate nocase >= ? and key collate nocase < ?
         ${publicOnly ? "and pub_notes > 0" : ""} limit ${FACT_SCAN}`,
      ).all(lo, hi) as { key: string; n: number }[])
        vault.set(r.key, r.n);
      const one = this.#sql(
        `select ${col} n from prop_totals where key = ? and kind = 'key' and value = ''`,
      );
      return this.#weighed(
        vault,
        near,
        (paths) =>
          this.db
            .prepare(
              `select p.key name, count(*) n from note_props p join notes n on n.id = p.note
               where n.path in (${paths.map(() => "?").join(", ")}) and p.kind = 'key'
               and p.key collate nocase >= ? and p.key collate nocase < ?
               ${publicOnly ? "and p.pub = 1" : ""} group by p.key`,
            )
            .all(...paths, lo, hi) as { name: string; n: number }[],
        (key) => (one.get(key) as { n: number } | undefined)?.n,
        limit,
      ).map((r) => ({ key: r.name, notes: r.notes }));
    })();
  }

  /**
   * The plain values used before for a property's key that begin with `start` (letters' case
   * aside), weighed as tags are, each with its kind (text, number, bool, date), as the parser read
   * it, and how many notes use it (15.2). With no start, the most used, read in that order.
   */
  factValues(
    key: string,
    start: string,
    publicOnly: boolean,
    limit = 8,
    near: FactNear = {},
  ): { value: string; kind: FactKind; notes: number }[] {
    const k = key.normalize("NFC");
    const lo = start.normalize("NFC");
    const hi = `${lo}￿`;
    const col = publicOnly ? "pub_notes" : "notes";
    const sep = "\u0000";
    return this.db.transaction(() => {
      const vault = new Map<string, number>();
      const rows = (
        lo === ""
          ? this.#sql(
              `select kind, value, ${col} n from prop_totals
               indexed by ${publicOnly ? "prop_totals_used_pub" : "prop_totals_used"}
               where key = ? and kind <> 'key' ${publicOnly ? "and pub_notes > 0" : ""}
               order by ${col} desc limit ${FACT_SCAN}`,
            ).all(k)
          : this.#sql(
              `select kind, value, ${col} n from prop_totals
               indexed by ${publicOnly ? "prop_totals_values_pub" : "prop_totals_values"}
               where key = ? and value collate nocase >= ? and value collate nocase < ?
               and kind <> 'key' ${publicOnly ? "and pub_notes > 0" : ""} limit ${FACT_SCAN}`,
            ).all(k, lo, hi)
      ) as { kind: string; value: string; n: number }[];
      for (const r of rows) vault.set(`${r.kind}${sep}${r.value}`, r.n);
      const one = this.#sql(
        `select ${col} n from prop_totals where key = ? and kind = ? and value = ?`,
      );
      return this.#weighed(
        vault,
        near,
        (paths) =>
          (
            this.db
              .prepare(
                `select p.kind, p.value, count(*) n from note_props p join notes n on n.id = p.note
                 where n.path in (${paths.map(() => "?").join(", ")}) and p.key = ?
                 and p.kind <> 'key' and p.value collate nocase >= ? and p.value collate nocase < ?
                 ${publicOnly ? "and p.pub = 1" : ""} group by p.kind, p.value`,
              )
              .all(...paths, k, lo, hi) as { kind: string; value: string; n: number }[]
          ).map((r) => ({ name: `${r.kind}${sep}${r.value}`, n: r.n })),
        (name) => {
          const [kind, value] = name.split(sep) as [string, string];
          return (one.get(k, kind, value) as { n: number } | undefined)?.n;
        },
        limit,
      ).map((r) => {
        const at = r.name.indexOf(sep);
        return {
          kind: r.name.slice(0, at) as FactKind,
          value: r.name.slice(at + 1),
          notes: r.notes,
        };
      });
    })();
  }

  /**
   * The vault's rows weighed by nearness (docs/completion-plan.md, section 3): each row's notes in
   * the vault, plus twice its notes among the context's other notes, plus four times the note in
   * front of you; the heaviest first, ties by name. A row the context finds that the vault's scan
   * left out is looked up alone, and dropped if this audience has none.
   */
  #weighed(
    vault: Map<string, number>,
    near: FactNear,
    layer: (paths: string[]) => { name: string; n: number }[],
    vaultOf: (name: string) => number | undefined,
    limit: number,
  ): { name: string; notes: number }[] {
    if (limit <= 0) return [];
    const gone: ReadonlySet<string> = (near.note && near.gone) || new Set();
    const count = new Map(vault);
    for (const name of gone) {
      const n = count.get(name);
      if (n !== undefined) count.set(name, n - 1);
    }
    const weight = new Map(count);
    const add = (
      paths: readonly string[],
      times: number,
      skip: ReadonlySet<string> = new Set(),
    ) => {
      for (let i = 0; i < paths.length; i += 400)
        for (const r of layer(paths.slice(i, i + 400))) {
          if (skip.has(r.name)) continue;
          let base = weight.get(r.name);
          if (base === undefined) {
            // A row past the scan, looked up alone: the note's gone tags one note fewer here too.
            const v = (vaultOf(r.name) ?? 0) - (gone.has(r.name) ? 1 : 0);
            if (v <= 0) continue;
            count.set(r.name, v);
            base = v;
          }
          weight.set(r.name, base + times * r.n);
        }
    };
    add(
      (near.context ?? []).filter((p) => p !== near.note),
      2,
    );
    if (near.note) add([near.note], 4, gone);
    return [...weight]
      .filter(([name]) => (count.get(name) ?? 0) > 0)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, limit)
      .map(([name]) => ({ name, notes: count.get(name) ?? 0 }));
  }

  /**
   * Abbreviations' definitions (docs/completion-plan.md, 15.5), one row per note and long form, for
   * this audience: every definition of the short forms asked (`shorts`), of the short forms with a
   * long form beginning with `long` (letters' case aside), or of those beginning with `short`; with
   * none of these, of every short form. Read through the running totals, so only the short forms
   * that answer are looked at, at most 200 of them and 2,000 rows. How they read (one meaning, the
   * Chinese long forms, the common-word test) is `readAbbrevs`'s.
   */
  factAbbrevs(
    q: { shorts?: readonly string[]; long?: string; short?: string },
    publicOnly: boolean,
  ): { path: string; short: string; long: string; uses: number; zh: boolean; pub: boolean }[] {
    // A public audience reads through indexes of public rows alone, so how long it takes does not
    // follow how many private definitions share the start (Codex review).
    const pub = publicOnly ? "and pub_notes > 0" : "";
    const col = publicOnly ? "pub_notes" : "notes";
    return this.db.transaction(() => {
      let shorts: string[];
      if (q.shorts) shorts = [...new Set(q.shorts)].slice(0, 200);
      else {
        const found = new Set<string>();
        if (q.long !== undefined) {
          const lo = q.long.normalize("NFC");
          for (const r of this.#sql(
            `select short from abbrev_totals
             indexed by ${publicOnly ? "abbrev_totals_long_pub" : "abbrev_totals_long"}
             where long collate nocase >= ? and long collate nocase < ? ${pub} limit 200`,
          ).all(lo, `${lo}￿`) as { short: string }[])
            found.add(r.short);
        }
        if (q.short !== undefined) {
          const lo = q.short.normalize("NFC").toUpperCase();
          for (const r of this.#sql(
            `select short from abbrev_totals ${publicOnly ? "indexed by abbrev_totals_pub" : ""}
             where short >= ? and short < ? ${pub} limit 200`,
          ).all(lo, `${lo}￿`) as { short: string }[])
            found.add(r.short);
        }
        if (q.long === undefined && q.short === undefined)
          for (const r of this.#sql(
            `select short from abbrev_totals
             ${publicOnly ? "indexed by abbrev_totals_pub where pub_notes > 0" : ""} limit 400`,
          ).all() as { short: string }[])
            found.add(r.short);
        shorts = [...found].slice(0, 200);
      }
      if (!shorts.length) return [];
      const marks = shorts.map(() => "?").join(", ");
      // In the index's order, so the limit stops the reading early; sorted by path afterwards.
      const rows = this.db
        .prepare(
          `select n.path, a.short, a.long, a.uses, a.zh, a.pub from abbrevs a
           indexed by abbrevs_short_pub join notes n on n.id = a.note
           where a.short in (${marks}) ${publicOnly ? "and a.pub = 1" : ""}
           limit ${FACT_SCAN + 1}`,
        )
        .all(...shorts) as {
        path: string;
        short: string;
        long: string;
        uses: number;
        zh: number;
        pub: number;
      }[];
      // A short form whose definitions were not all read is left out: the rows read could make one
      // meaning look clear that all of them would not (Codex review).
      const held = new Map<string, number>();
      for (const r of rows) held.set(r.short, (held.get(r.short) ?? 0) + 1);
      const whole = new Set<string>();
      for (const r of this.db
        .prepare(
          `select short, sum(${col}) n from abbrev_totals
           ${publicOnly ? "indexed by abbrev_totals_pub" : ""}
           where short in (${marks}) ${pub} group by short`,
        )
        .all(...shorts) as { short: string; n: number }[])
        if ((held.get(r.short) ?? 0) >= r.n) whole.add(r.short);
      return rows
        .filter((r) => whole.has(r.short))
        .sort((x, y) => (x.short < y.short ? -1 : x.short > y.short ? 1 : x.path < y.path ? -1 : 1))
        .map((r) => ({ ...r, zh: r.zh === 1, pub: r.pub === 1 }));
    })();
  }

  /**
   * Of these short forms (in capitals, without a plural "s"), the ones defined: in any note with an
   * English long form, or in two notes with a Chinese one (15.5), for spell check to spare.
   */
  abbrevShorts(shorts: readonly string[], publicOnly: boolean): Set<string> {
    const out = new Set<string>();
    const list = [...new Set(shorts)];
    for (let i = 0; i < list.length; i += 400) {
      const part = list.slice(i, i + 400);
      for (const r of this.db
        .prepare(
          `select short from abbrevs indexed by abbrevs_short_pub
           where short in (${part.map(() => "?").join(", ")}) ${publicOnly ? "and pub = 1" : ""}
           group by short having max(zh = 0) = 1 or count(distinct note) >= 2`,
        )
        .all(...part) as { short: string }[])
        out.add(r.short);
    }
    return out;
  }

  /**
   * Chinese terms of your own that Pinyin letters find (docs/completion-plan.md, 15.3): by their
   * initials or full Pinyin exactly, or by full Pinyin whose last syllable the letters have begun
   * ("yewenj"); only full Pinyin when `onlyFull` (an apostrophe was typed). A term counts when a
   * note is named by it, or it is used at least `pinyinUses` times in at least `pinyinNotes`
   * notes, for this audience; with `pinyinFound` 0, a word only jieba put together does not. Each
   * is weighed as words are (section 3): its uses and names, plus twice its uses among the
   * context's other notes and four times those in the note in front of you, gathered only when a
   * term was found. More terms than 64 answer nothing: the letters say too little.
   */
  factPinyin(
    letters: string,
    publicOnly: boolean,
    near: () => FactNear,
    onlyFull = false,
  ): { term: string; weight: number; named: boolean }[] {
    const p = publicOnly ? "pub_" : "";
    const rules = COMPLETION_RULES;
    return this.db.transaction(() => {
      const pass = `join zh_totals t on t.term = k.term
        where ${publicOnly ? "t.pub_notes > 0 and " : ""}
          (t.${p}named > 0 or (t.${p}uses >= ${rules.pinyinUses} and t.${p}notes >= ${rules.pinyinNotes}))
          ${
            rules.pinyinFound
              ? ""
              : `and (t.${p}named > 0 or exists (select 1 from zh_terms z indexed by zh_terms_term
                   where z.term = k.term and z.found = 0 ${publicOnly ? "and z.pub = 1" : ""}))`
          }`;
      const cols = `k.term term, t.${p}uses + t.${p}named weight, t.${p}named named`;
      const found = new Map<string, { term: string; weight: number; named: number }>();
      // Too many readings to choose among is no answer: counted in rows read, before terms are
      // merged and before the totals are joined, so a busy prefix never scans the whole range
      // (Codex r3, 10 November 2026). Raw rows are counted first, of every kind and audience, so
      // what each query below reads is bounded too (Codex r4).
      const raw = (sql: string, ...args: string[]) =>
        (
          this.#sql(`select count(*) n from (select 1 from zh_keys where ${sql} limit 257)`).get(
            ...args,
          ) as { n: number }
        ).n;
      if (raw("key = ?", letters) > 256) return [];
      const exact = this.#sql(
        `select ${cols} from zh_keys k ${pass.replace("where", `where k.key = ? ${onlyFull ? "and k.kind = 'f'" : ""} and`)} limit 65`,
      ).all(letters) as { term: string; weight: number; named: number }[];
      if (exact.length > 64) return [];
      const longer = raw("key > ? and key < ?", letters, `${letters}{`);
      if (longer > 256) return [];
      const ahead = longer
        ? (this.#sql(
            `select ${cols} from zh_keys k ${pass.replace("where", "where k.key > ? and k.key < ? and k.kind = 'f' and k.last < ? and")} limit 65`,
          ).all(letters, `${letters}{`, letters.length) as {
            term: string;
            weight: number;
            named: number;
          }[])
        : [];
      if (ahead.length > 64) return [];
      for (const r of [...exact, ...ahead]) found.set(r.term, r);
      if (!found.size || found.size > 64) return [];
      const weight = new Map([...found.values()].map((r) => [r.term, r.weight]));
      const terms = [...weight.keys()];
      const marks = terms.map(() => "?").join(", ");
      const add = (paths: readonly string[], times: number) => {
        for (let i = 0; i < paths.length; i += 400) {
          const part = paths.slice(i, i + 400);
          for (const r of this.db
            .prepare(
              `select z.term term, sum(z.uses) n from zh_terms z join notes n on n.id = z.note
               where n.path in (${part.map(() => "?").join(", ")}) and z.term in (${marks})
               ${publicOnly ? "and z.pub = 1" : ""} group by z.term`,
            )
            .all(...part, ...terms) as { term: string; n: number }[])
            weight.set(r.term, (weight.get(r.term) ?? 0) + times * r.n);
        }
      };
      const n = near();
      add(
        (n.context ?? []).filter((x) => x !== n.note),
        2,
      );
      if (n.note) add([n.note], 4);
      return terms.map((term) => ({
        term,
        weight: weight.get(term) ?? 0,
        named: (found.get(term)?.named ?? 0) > 0,
      }));
    })();
  }

  /**
   * Whether these letters are a short Latin word of yours (15.3): written at least twice in the
   * notes this audience sees, in the spelling tables or, written in capitals, in `zh_block`, not counting
   * the one copy the note being written may hold of the letters just typed.
   */
  pinyinBlocked(word: string, note: string | undefined, publicOnly: boolean): boolean {
    const wk = word.toLowerCase();
    const total =
      (
        this.#sql(
          `select uses from ${publicOnly ? "spell_total_pub" : "spell_total"} where wk = ?`,
        ).get(wk) as { uses: number } | undefined
      )?.uses ?? 0;
    const caps =
      (
        this.#sql(
          // Three rows settle it whatever the note being written holds: never a sum over the vault.
          `select coalesce(sum(uses), 0) n from (select uses from zh_block where word = ? ${publicOnly ? "and pub = 1" : ""} limit 3)`,
        ).get(wk) as { n: number }
      ).n ?? 0;
    let own = 0;
    if (note) {
      const id = (
        this.#sql("select id from notes where path = ?").get(note) as { id: number } | undefined
      )?.id;
      if (id !== undefined) {
        const mine =
          ((
            this.#sql("select uses from spell_words where note = ? and wk = ?").get(id, wk) as
              | { uses: number }
              | undefined
          )?.uses ?? 0) +
          ((
            this.#sql("select uses from zh_block where note = ? and word = ?").get(id, wk) as
              | { uses: number }
              | undefined
          )?.uses ?? 0);
        own = mine > 0 ? 1 : 0;
      }
    }
    return total + caps - own >= 2;
  }

  /** Up to `limit` public notes that hold a term, to check they are still public (15.3, section 8). */
  pinyinNotes(term: string, limit = 8): string[] {
    return (
      this.#sql(
        `select n.path from zh_terms z indexed by zh_terms_term join notes n on n.id = z.note
         where z.term = ? and z.found in (0, 1) and z.pub = 1 limit ?`,
      ).all(term, limit) as { path: string }[]
    ).map((r) => r.path);
  }

  /** Where the background fill has got to: notes whose facts are there, and all notes. */
  factsProgress(): { filled: number; notes: number } {
    const filled = (this.#sql("select count(*) n from facts_filled").get() as { n: number }).n;
    return { filled, notes: this.noteCount() };
  }

  #fillCursor: { mtime: number; id: number } | undefined;

  /**
   * Fill the facts of notes indexed before their tables existed, newest first, for about `ms`
   * milliseconds, one note at a time in its own savepoint, so a save waits for one note at most past
   * the time given. A note whose file cannot be read or changed since it was indexed, or whose facts
   * fail, is passed over for this sweep and stays unfilled, so a later fill tries it again; `swept`
   * says a sweep reached the oldest note, so a caller that filled nothing in a whole sweep can stop
   * until the next sync. `left` is read from the index itself, so another connection filling or
   * reindexing notes never makes it wrong (Codex, 4 November 2026). Interrupted, it takes up where
   * it stopped.
   */
  fillFacts(o: { ms?: number; batch?: number } = {}): {
    filled: number;
    left: number;
    swept: boolean;
  } {
    const until = performance.now() + (o.ms ?? 50);
    const batch = o.batch ?? 16;
    let filled = 0;
    let swept = false;
    const left = () => {
      const p = this.factsProgress();
      return Math.max(0, p.notes - p.filled);
    };
    // Nothing left: no scan at all, so a fill asked for after every sync costs two counts.
    if (left() === 0) {
      this.#fillCursor = undefined;
      return { filled: 0, left: 0, swept: true };
    }
    const cols = "select n.id, n.path, n.hash, n.mtime from notes n indexed by notes_mtime";
    const todo = "not exists (select 1 from facts_filled f where f.note = n.id)";
    const order = "order by n.mtime desc, n.id desc limit ?";
    const first = this.#sql(`${cols} where ${todo} ${order}`);
    const after = this.#sql(`${cols} where (n.mtime, n.id) < (?, ?) and ${todo} ${order}`);
    type Row = { id: number; path: string; hash: string; mtime: number };
    const one = this.db.transaction((r: Row, source: string) => {
      const parsed = parseNote(r.path, source);
      this.#writeFacts(r.id, parsed);
      // A cache from before schema 26 learns a note's icon here too (the migration marks only
      // the notes whose facts say they have one).
      this.#sql("update notes set icon = ? where id = ?").run(parsed.icon ?? null, r.id);
      this.#notePub("id = ?", r.id);
    });
    let done = false;
    while (!done) {
      const c = this.#fillCursor;
      const rows = (c ? after.all(c.mtime, c.id, batch) : first.all(batch)) as Row[];
      if (!rows.length) {
        this.#fillCursor = undefined;
        swept = true;
        break;
      }
      this.db.transaction(() => {
        for (const r of rows) {
          this.#fillCursor = { mtime: r.mtime, id: r.id };
          let source: string | undefined;
          try {
            source = this.vault.read(r.path);
          } catch {
            source = undefined;
          }
          if (source !== undefined && createHash("sha256").update(source).digest("hex") === r.hash)
            try {
              one(r, source);
              filled++;
            } catch {
              // Left unfilled: the next sweep tries it again.
            }
          if (performance.now() >= until) {
            done = true;
            return;
          }
        }
      })();
    }
    return { filled, left: left(), swept };
  }

  /**
   * Counts every write to the index (notes, links, what is held or failed, the privacy settings), kept
   * in the index itself so another process sees it. Anything worked out from the whole index can
   * be kept until this changes.
   */
  /**
   * What PDF search reads that the change counter does not always mark: the PDF tables, whose own
   * revision every batch of a PDF being read, every removal and the mend's swap raise (the ranking's
   * statistics move with them), and the text store's identity and revision. Two
   * equal reads around a search mean PDF hits rank and read as they did (the bar's worker lane,
   * docs/ask-followups-plan.md, section 6).
   */
  pdfSearchState(): string {
    const rev = (
      this.#sql("select v from meta where k = 'pdf_rev'").get() as { v: string } | undefined
    )?.v;
    const store = this.pdfText();
    return JSON.stringify([rev ?? "0", store ? this.#pdfStoreIno : 0, store?.revision() ?? 0]);
  }

  /** Raised in every transaction that changes what PDF search reads or how it ranks. */
  #bumpPdfRev() {
    const rev = Number(
      (this.#sql("select v from meta where k = 'pdf_rev'").get() as { v: string } | undefined)?.v ??
        0,
    );
    this.#sql("insert or replace into meta values ('pdf_rev', ?)").run(String(rev + 1));
  }

  changeCounter(): number {
    return Number(
      (this.#sql("select v from meta where k = 'rev'").get() as { v: string } | undefined)?.v ?? 0,
    );
  }

  #bumpRev() {
    this.#sql(
      "insert into meta values ('rev', '1') on conflict(k) do update set v = cast(v as integer) + 1",
    ).run();
  }

  /** The private tags in force when notes were last classified. */
  #policy: PrivacyPolicy = { tags: null, revision: "unknown", screenshots: false };

  /**
   * Read the private tags; if they changed since the notes were classified, classify every note
   * again from its stored tags, in one transaction, so no note is ever judged by old settings.
   */
  #refreshPolicy() {
    this.#policy = readPolicy(this.vault);
    if (this.policyRevision() === this.#policy.revision) return;
    // The write lock before the settings and the notes are read: another index of this vault may
    // take in a tag just made private meanwhile, and must not be put back to the older one (Codex,
    // 22 December 2026).
    this.db
      .transaction(() => {
        const policy = readPolicy(this.vault);
        this.#policy = policy;
        if (this.policyRevision() === policy.revision) return;
        const rows = this.#sql(
          "select id, path, tags, held, tags_sure, own as private from notes",
        ).all() as {
          id: number;
          path: string;
          tags: string;
          held: string | null;
          tags_sure: number;
          private: number;
        }[];
        // Each note's code under the new tags, worked out first: it depends on the note's own tags
        // and path alone, never on another note's code, so the order the notes are moved in is free.
        const codes = rows.map((r) => {
          return this.#privacyCode(r.path, storedPrivacyTags(r), policy);
        });
        const moving = rows.filter((r, i) => r.private !== codes[i]).length;
        if (moving < reclassify.manyFrom || moving * 10 < rows.length)
          for (const [i, r] of rows.entries()) this.#setOwn(r.id, codes[i] as number);
        else {
          // Many notes: each note's own row and folders as ever, then every moved note's `pub` rows
          // in one pass. Moved one at a time, the two public-only spelling indexes were written at a
          // random place for every word of every note, which grew faster than the vault: over
          // twenty minutes at 100,000 notes (10 November 2026).
          const moved: number[] = [];
          for (const [i, r] of rows.entries())
            if (this.#setOwn(r.id, codes[i] as number, false)) moved.push(r.id);
          this.#notePubMany(moved);
        }
        // The folders of the notes that changed side are counted again, from their notes.
        this.#flushDirty();
        this.#sql("insert or replace into meta values ('privacy', ?)").run(policy.revision);
        this.#bumpRev();
      })
      .immediate();
  }

  /**
   * The vault's PDFs whose text the store has not given the index yet (docs/capture-step4-1b-plan.md,
   * section 3): no hash, or no text copied at this reader and store epoch. Each with its hash
   * when known and its privacy now, so private ones are read first.
   */
  pdfsWanting(
    reader: number,
    epoch: string,
  ): {
    path: string;
    size: number;
    mtime: number;
    hash: string | null;
    seen: number | null;
    privacy: Privacy;
  }[] {
    const rows = this.#sql(
      `select f.path, f.size, f.mtime, f.hash, f.seen from files f
       where f.kind = 'file' and f.ftype = 'pdf' and (f.hash is null or not exists (
         select 1 from pdf_docs d where d.path = f.path and d.hash = f.hash and d.reader >= ? and d.epoch = ?))
       order by f.mtime desc`,
    ).all(reader, epoch) as {
      path: string;
      size: number;
      mtime: number;
      hash: string | null;
      seen: number | null;
    }[];
    return rows.map((r) => ({ ...r, privacy: this.attachmentPrivacy(r.path) }));
  }

  /**
   * The vault's pictures whose words the store has not given the index yet (docs/capture-step5-plan.md,
   * part B item 2): private ones (any not in PUBLIC_PDFS, judged in the same read) first, then
   * newest first, at most `limit`. Privacy is judged in SQL, never picture by picture, so a step
   * of the job costs one query however many pictures wait (a vault of 10,000 pasted pictures). An
   * SVG is drawn, not a picture of text, and is never read.
   */
  picturesWanting(
    version: number,
    epoch: string,
    limit = -1,
  ): {
    path: string;
    size: number;
    mtime: number;
    hash: string | null;
    seen: number | null;
    privacy: Privacy;
  }[] {
    const rows = this.#sql(
      `select f.path, f.size, f.mtime, f.hash, f.seen, f.path in (${PUBLIC_PDFS}) pub
       from files f where ${PICTURES_WANTING}
       order by pub, f.mtime desc limit ?`,
    ).all(version, epoch, limit) as {
      path: string;
      size: number;
      mtime: number;
      hash: string | null;
      seen: number | null;
      pub: number;
    }[];
    return rows.map(({ pub, ...r }) => ({
      ...r,
      privacy: pub ? "public" : inPrivateFolder(r.path) ? "private" : "unknown",
    }));
  }

  /** How many pictures picturesWanting would give, and how many of them are not public. */
  picturesWantingCount(version: number, epoch: string): { left: number; privateLeft: number } {
    const r = this.#sql(
      `select count(*) n, coalesce(sum(f.path not in (${PUBLIC_PDFS})), 0) p
       from files f where ${PICTURES_WANTING}`,
    ).get(version, epoch) as { n: number; p: number };
    return { left: r.n, privateLeft: r.p };
  }

  /** A PDF's hash as the index holds it, or null (not a PDF the index has, or not hashed yet). */
  pdfHashOf(path: string): string | null {
    const r = this.#sql(
      "select hash from files where path = ? and kind = 'file' and ftype in ('pdf', 'picture')",
    ).get(path) as { hash: string | null } | undefined;
    return r?.hash ?? null;
  }

  /** Read again: these PDFs' hashes cleared, so the job takes them once more. How many rows. */
  forgetPdfHashes(hashes: string[]): number {
    const clear = this.#sql("update files set hash = null where hash = ? and kind = 'file'");
    // Their copied text no longer counts as current, so the new reading is copied in, not kept.
    const stale = this.#sql("delete from pdf_docs where hash = ?");
    let n = 0;
    this.db.transaction(() => {
      for (const h of hashes) {
        n += clear.run(h).changes;
        stale.run(h);
      }
      this.#bumpPdfRev();
    })();
    return n;
  }

  /**
   * Record a PDF's hash, only where its row's size and mtime are still those the hash was taken
   * at, and, given `seen`, only where the row is still the one pdfsWanting gave: a row the index
   * took in again meanwhile has another `seen`, even with its size and mtime put back (Codex
   * recheck of merge 1b, finding 2). A PDF changed meanwhile keeps no hash and is taken again.
   * False if it changed.
   */
  setPdfHash(
    path: string,
    size: number,
    mtime: number,
    hash: string,
    seen?: number | null,
  ): boolean {
    if (seen !== undefined)
      return (
        this.#sql(
          "update files set hash = ? where path = ? and size = ? and mtime = ? and kind = 'file' and seen is ?",
        ).run(hash, path, size, mtime, seen).changes === 1
      );
    return (
      this.#sql(
        "update files set hash = ? where path = ? and size = ? and mtime = ? and kind = 'file'",
      ).run(hash, path, size, mtime).changes === 1
    );
  }

  /**
   * Copy a PDF's pages from the store in under its path, as a new generation, PDF_BATCH pages a
   * transaction; each batch checks the path still has that hash, and the last makes the new
   * generation the one searched and removes the old in one transaction. So an older copy can never
   * fill a path whose PDF was replaced or removed. False, with nothing left behind, if it changed.
   */
  putPdfText(
    path: string,
    hash: string,
    reader: number,
    epoch: string,
    pages: { n: number; text: string }[],
    /** For tests: called after each batch but the last, as another process could run meanwhile. */
    afterBatch?: () => void,
  ): boolean {
    const still = () =>
      this.#sql("select 1 from files where path = ? and hash = ?").get(path, hash) !== undefined;
    const old = this.#sql("select gen, hash, reader, epoch from pdf_docs where path = ?").get(
      path,
    ) as { gen: number; hash: string; reader: number; epoch: string } | undefined;
    // The path's text is already these bytes' at this reader and store (a PDF hashed again after
    // its row was seen again unchanged): nothing to copy (Codex review of merge 1b, finding 2).
    if (old && old.hash === hash && old.reader >= reader && old.epoch === epoch) {
      if (!still()) return false;
      this.#bumpRev();
      return true;
    }
    const topOf = () =>
      (
        this.#sql("select max(gen) g from pdf_pages where path = ?").get(path) as {
          g: number | null;
        }
      ).g ?? 0;
    const page = this.#sql("insert into pdf_pages(path, hash, gen, n) values (?, ?, ?, ?)");
    const fts = this.#sql("insert into pdf_fts(rowid, body, bpairs, bchars) values (?, ?, ?, ?)");
    const dropGen = (g: number, op: "=" | "!=") => {
      const ids = this.#sql(`select id from pdf_pages where path = ? and gen ${op} ?`).all(
        path,
        g,
      ) as { id: number }[];
      const del = this.#sql("delete from pdf_fts where rowid = ?");
      for (const { id } of ids) del.run(id);
      this.#sql(`delete from pdf_pages where path = ? and gen ${op} ?`).run(path, g);
      this.#bumpPdfRev();
    };
    // Its generation is taken in the first batch's transaction, by writing that batch's rows, so two
    // copies of one path (two processes) never share one; a copy that finds a newer generation
    // begun is overtaken: it removes its own rows and stops, and never removes another copy's
    // (Codex review of merge 1b, finding 5). The newest copy alone makes its generation searched.
    let gen = 0;
    for (let i = 0; i < pages.length || i === 0; i += PDF_BATCH) {
      const batch = pages.slice(i, i + PDF_BATCH);
      const last = i + PDF_BATCH >= pages.length;
      const ok = this.db
        .transaction((): boolean => {
          if (gen === 0) {
            // From one counter for the whole index that never goes back, so a generation is never
            // used twice, even after a path's rows were all removed (Codex recheck, finding 5).
            const docGen = (
              this.#sql("select gen from pdf_docs where path = ?").get(path) as
                | { gen: number }
                | undefined
            )?.gen;
            const counted = Number(
              (
                this.#sql("select v from meta where k = 'pdf_gen'").get() as
                  | { v: string }
                  | undefined
              )?.v ?? 0,
            );
            gen = Math.max(counted, docGen ?? 0, topOf()) + 1;
            this.#sql("insert or replace into meta values ('pdf_gen', ?)").run(String(gen));
          } else if (topOf() !== gen) {
            dropGen(gen, "=");
            return false;
          }
          if (!still()) {
            dropGen(gen, "=");
            return false;
          }
          for (const p of batch) {
            const id = Number(page.run(path, hash, gen, p.n).lastInsertRowid);
            fts.run(id, ...pdfFtsColumns(p.text));
          }
          this.#bumpPdfRev();
          if (last) {
            this.#sql(
              "insert or replace into pdf_docs(path, hash, reader, epoch, gen) values (?, ?, ?, ?, ?)",
            ).run(path, hash, reader, epoch, gen);
            dropGen(gen, "!=");
            this.#bumpRev();
          }
          return true;
        })
        .immediate();
      if (!ok) return false;
      if (!last) afterBatch?.();
    }
    return true;
  }

  /**
   * bm25's row count for `pdf_fts` (its averages record), against the rows really there. A
   * contentless_delete table takes a deleted row out of matching but not out of these totals
   * (docs/capture-step4-1b-plan.md, choice 21).
   */
  pdfFtsCounts(): { counted: number; real: number } {
    const avg = this.#sql("select block from pdf_fts_data where id = 1").get() as
      | { block: Uint8Array }
      | undefined;
    const real = (this.#sql("select count(*) n from pdf_pages").get() as { n: number }).n;
    return { counted: avg ? readVarint(avg.block) : 0, real };
  }

  /**
   * Mend bm25's totals for the PDF tables (choice 21), one step: when the counted rows pass the
   * real ones by a quarter and at least PDF_MEND_SLACK, a new table is filled from `pdf_pages` and
   * the store, `batch` pages a transaction, and swapped in for `pdf_fts` in one transaction at the
   * end. Pages copied in or removed between steps are taken in at the swap. True while there is more
   * to do; the caller (the PDF job) steps it only while the user is not writing.
   */
  mendPdfFts(batch = PDF_BATCH, slack = PDF_MEND_SLACK): boolean {
    const upto = this.#sql("select v from meta where k = 'pdf_mend'").get() as
      | { v: string }
      | undefined;
    if (!upto) {
      const { counted, real } = this.pdfFtsCounts();
      if (counted - real < Math.max(slack, real / 4) || counted === real) return false;
      const store = this.pdfText();
      if (!store) return false;
      this.db.transaction(() => {
        this.db.exec(`drop table if exists pdf_fts_mend; drop table if exists pdf_fts_mend_ids;
          create virtual table pdf_fts_mend using fts5(${PDF_FTS_COLUMNS});
          create table pdf_fts_mend_ids(id integer primary key);`);
        this.#sql("insert or replace into meta values ('pdf_mend', '0')").run();
      })();
      return true;
    }
    const store = this.pdfText();
    if (!store) {
      // The store went: its text goes from the index too (dropPdfTextNotFrom); start again later.
      this.#endPdfMend();
      return false;
    }
    const next = this.#sql("select id, hash, n from pdf_pages where id > ? order by id limit ?");
    const put = this.#sql(
      "insert into pdf_fts_mend(rowid, body, bpairs, bchars) values (?, ?, ?, ?)",
    );
    const took = this.#sql("insert or ignore into pdf_fts_mend_ids values (?)");
    const copy = (rows: { id: number; hash: string; n: number }[]) => {
      for (const r of rows) {
        put.run(r.id, ...pdfFtsColumns(store.searchText(r.hash, r.n) ?? ""));
        took.run(r.id);
      }
    };
    return this.db
      .transaction((): boolean => {
        let from = Number(upto.v);
        const rows = next.all(from, batch) as { id: number; hash: string; n: number }[];
        copy(rows);
        from = rows.at(-1)?.id ?? from;
        if (rows.length === batch) {
          this.#sql("update meta set v = ? where k = 'pdf_mend'").run(String(from));
          return true;
        }
        // The end: rows removed since they were copied go, and the new table takes the old's place.
        const gone = this.#sql(
          "select id from pdf_fts_mend_ids where id not in (select id from pdf_pages)",
        ).all() as { id: number }[];
        const del = this.#sql("delete from pdf_fts_mend where rowid = ?");
        for (const { id } of gone) del.run(id);
        this.db.exec(`drop table pdf_fts; alter table pdf_fts_mend rename to pdf_fts;
          drop table pdf_fts_mend_ids;`);
        this.#bumpPdfRev();
        this.#sql("delete from meta where k = 'pdf_mend'").run();
        return false;
      })
      .immediate();
  }

  #endPdfMend() {
    this.db.exec("drop table if exists pdf_fts_mend; drop table if exists pdf_fts_mend_ids;");
    this.#sql("delete from meta where k = 'pdf_mend'").run();
  }

  /** Every PDF's text copied from another store (one deleted and made again) goes. */
  dropPdfTextNotFrom(epoch: string): number {
    const paths = this.#sql("select path from pdf_docs where epoch != ?").all(epoch) as {
      path: string;
    }[];
    if (paths.length === 0) return 0;
    this.db.transaction(() => {
      for (const { path } of paths) this.#dropPdfText(path);
      this.#bumpRev();
    })();
    return paths.length;
  }

  /**
   * An attachment's privacy. In the Private folder: private. Otherwise from every note that refers
   * to it: public if a note known to be public does, private if every one is private, public if
   * none does. Unknown if a referring note is unknown, or if some note failed to index, since the
   * notes referring to it may then be incomplete.
   */
  /**
   * For a reader without the grant, before a picture or PDF, or its words, leaves (docs/decisions.md,
   * 6 December 2026): whether every note linking `path` is still the note this index read, so that
   * its own judgement of the file (`attachmentPrivacy`) can be trusted. It only reads: the index's one
   * writer brings it up to date, and the caller holds, leaves out or asks for that meanwhile.
   * Each linking note, of any privacy, saved answers and apps' notes in `Agents/` included, is read
   * against its indexed hash (its text decoded as UTF-8, as the index hashes it), once per `seen`
   * pass. A failed or held note is not read, as the index already counts it as not public, unless
   * it was a saved answer, whose links the index does not count: it may be an ordinary note now.
   * "stale": one differs, cannot be read, or is such an answer (the paths in `stale`); "over": more
   * than `REFERRERS_READ` notes link it, and it is never given to such a reader (`withinRead`).
   */
  referrersCurrent(
    path: string,
    seen: Map<string, boolean> = new Map(),
  ): { state: "current" | "stale" | "over"; stale: string[] } {
    const rows = this.#sql(
      `select n.path as path, n.hash as hash, n.answer is not null as answer,
         (exists (select 1 from failed x where x.path = n.path) or exists (select 1 from held x where x.path = n.path)) as aside
       from (select distinct l.src from links l where l.dest = ? limit ${REFERRERS_READ + 1}) s
       join notes n on n.id = s.src`,
    ).all(path) as { path: string; hash: string | null; answer: number; aside: number }[];
    if (rows.length > REFERRERS_READ) return { state: "over", stale: [] };
    const stale: string[] = [];
    for (const r of rows) {
      if (r.aside) {
        if (r.answer) stale.push(r.path);
        continue;
      }
      let ok = seen.get(r.path);
      if (ok === undefined) {
        try {
          const text = this.vault.readExact(r.path).toString("utf8");
          ok = !!r.hash && r.hash === createHash("sha256").update(Buffer.from(text)).digest("hex");
        } catch {
          ok = false;
        }
        seen.set(r.path, ok);
      }
      if (!ok) stale.push(r.path);
    }
    return { state: stale.length === 0 ? "current" : "stale", stale };
  }

  attachmentPrivacy(path: string): Privacy {
    if (inPrivateFolder(path)) return "private";
    if (this.#sql("select 1 from held where path = ?").get(path)) return "unknown";
    // A note that failed to index counts as unknown, whatever its row from before says.
    const refs = this.#sql(
      `select distinct case when f.path is null then n.private else 2 end as p
       from links l join notes n on n.id = l.src
         left join (select path from failed union select path from held) f on f.path = n.path
       where l.dest = ? and n.answer is null and ${COUNTS_AS_REFERRER}`,
    ).all(path) as { p: number }[];
    const kinds = new Set(refs.map((r) => PRIVACY_OF_CODE[r.p] ?? "unknown"));
    // A note known to be public shows it already: nothing more is given away.
    if (kinds.has("public")) return "public";
    if (kinds.has("unknown") || !this.complete()) return "unknown";
    return kinds.has("private") ? "private" : "public";
  }

  /**
   * An attachment's privacy for whatever leaves Pompom's own screens: a PDF or picture never goes in
   * 0.1 (`staysHere`); another file as `attachmentPrivacy` says.
   */
  attachmentLeaving(path: string): Privacy {
    if (!staysHere(path)) return this.attachmentPrivacy(path);
    return inPrivateFolder(path) ? "private" : "unknown";
  }

  /**
   * Spelling (docs/spelling-plan.md, section 6): your words, added up over the notes the caller may
   * see. Pompom's own screens see every note. A restricted caller reads only rows marked public,
   * through indexes that hold nothing else, so neither the answer nor the work done to find it
   * depends on what private notes hold (Codex review, 24 October 2026); a held or failed note's rows
   * are left out too.
   */
  #spellRows(publicOnly: boolean): string {
    return publicOnly
      ? "spell_words s where s.pub = 1 and s.note not in (select id from notes where path in (select path from failed union select path from held))"
      : "spell_words s where 1";
  }

  /**
   * Of these words (in lower case), the ones you use: in a title, an alias or a tag; written with a
   * capital mid-sentence in two notes or more; or in three notes or more.
   */
  spellKnown(keys: readonly string[], publicOnly: boolean): Set<string> {
    const out = new Set<string>();
    const unique = [...new Set(keys)];
    for (let i = 0; i < unique.length; i += 400) {
      const part = unique.slice(i, i + 400);
      const rows = this.db
        .prepare(
          `select s.wk from ${this.#spellRows(publicOnly)} and s.wk in (${part.map(() => "?").join(", ")})
           group by s.wk having max(s.named) = 1 or sum(s.mid > 0) >= 2 or count(*) >= 3`,
        )
        .all(...part) as { wk: string }[];
      for (const r of rows) out.add(r.wk);
    }
    return out;
  }

  /**
   * Your words near a typo, as written, with how often you use each. For a restricted caller only
   * words one edit away, looked up among public rows alone; for Pompom's own screens also two away,
   * through search's table of words with letters taken out.
   */
  spellNear(word: string, publicOnly: boolean): Map<string, number> {
    const plain = plainKey(word);
    const variants = [...oneEdit(plain)];
    const out = new Map<string, number>();
    const collect = (sql: string, args: string[]) => {
      for (const r of this.db.prepare(sql).all(...args) as { w: string; uses: number }[])
        out.set(r.w, (out.get(r.w) ?? 0) + r.uses);
    };
    for (let i = 0; i < variants.length; i += 400) {
      const part = variants.slice(i, i + 400);
      collect(
        `select max(s.w) w, sum(s.uses) uses from ${this.#spellRows(publicOnly)}
         and s.wp in (${part.map(() => "?").join(", ")}) group by s.wk`,
        part,
      );
    }
    if (!publicOnly) {
      const keys = [...new Set([plain, ...keysFor(plain)])];
      const seen = new Set([...out.keys()].map((w) => w.toLowerCase()));
      for (const r of this.db
        .prepare(
          `select s.wk, max(s.w) w, sum(s.uses) uses from spell_words s
           where s.wp in (select t.w from typo_keys t where t.k in (${keys.map(() => "?").join(", ")}))
           group by s.wk order by uses desc limit 200`,
        )
        .all(...keys) as { wk: string; w: string; uses: number }[])
        if (!seen.has(r.wk)) out.set(r.w, r.uses);
    }
    return out;
  }

  /**
   * Note titles and aliases starting with `prefix` (lower case), as written, with their note's path,
   * for completing a name whole (docs/spelling-plan.md, section 3); with `publicOnly`, of public
   * notes only (none failed or held), so what comes back never depends on a private name. Paths are
   * not names here. At most `limit * 4` keys are read; `more` when there may be names not returned.
   */
  spellNames(
    prefix: string,
    publicOnly: boolean,
    limit = 8,
  ): { found: { name: string; path: string }[]; more: boolean } {
    const cap = limit * 4;
    const pub = publicOnly
      ? "and t.private = 0 and t.path not in (select path from failed union select path from held)"
      : "";
    const rows = this.db
      .prepare(
        `select n.key key, t.title title, t.icon icon, t.aliases aliases, t.path path from names n
         join notes t on t.id = n.note where n.key >= ? and n.key < ? and instr(n.key, '/') = 0
         ${pub} order by n.key limit ?`,
      )
      .all(prefix, `${prefix}\uffff`, cap + 1) as {
      key: string;
      title: string;
      icon: string | null;
      aliases: string;
      path: string;
    }[];
    const out: { name: string; path: string }[] = [];
    for (const r of rows.slice(0, cap)) {
      const name = [r.title, ...(JSON.parse(r.aliases) as string[])].find(
        (x) => x.normalize("NFC").toLowerCase() === r.key,
      );
      if (name) out.push({ name, path: r.path });
    }
    return { found: out.slice(0, limit), more: rows.length > cap || out.length > limit };
  }

  /**
   * Your words starting with `prefix` (lower case), the likeliest first, for completing a word,
   * weighted by nearness (docs/completion-plan.md, section 3): a word's uses in the whole vault, plus
   * twice its uses in the context's notes, plus four times its uses in the note in front of you.
   * The vault's uses come from each word's totals, one row per word; the context's and the note's
   * from their own rows, by their key. With `publicOnly`, public rows alone at every layer, and the
   * caller gives a context of public notes only.
   */
  spellPrefix(
    prefix: string,
    publicOnly: boolean,
    limit = 3,
    near: { note?: string | undefined; context?: readonly string[] } = {},
  ): { word: string; uses: number }[] {
    // One read, so the weights and the forms come from the same state of the index, even while
    // another Pompom process writes it (Codex, 4 November 2026).
    return this.db.transaction(() => this.#spellPrefixIn(prefix, publicOnly, limit, near))();
  }

  #spellPrefixIn(
    prefix: string,
    publicOnly: boolean,
    limit: number,
    near: { note?: string | undefined; context?: readonly string[] },
  ): { word: string; uses: number }[] {
    if (limit <= 0) return [];
    const hi = `${prefix}\uffff`;
    const totals = publicOnly ? "spell_total_pub" : "spell_total";
    const weight = new Map<string, number>();
    for (const r of this.#sql(
      `select wk, uses from ${totals} where wk >= ? and wk < ? order by uses desc, wk limit ?`,
    ).all(prefix, hi, Math.max(limit, 30)) as { wk: string; uses: number }[])
      weight.set(r.wk, r.uses);
    const vaultUses = this.#sql(`select uses from ${totals} where wk = ?`);
    const layer = (paths: readonly string[], times: number) => {
      for (let i = 0; i < paths.length; i += 400) {
        const part = paths.slice(i, i + 400);
        const rows = this.db
          .prepare(
            `select s.wk, sum(s.uses) uses from spell_words s join notes n on n.id = s.note
             where n.path in (${part.map(() => "?").join(", ")}) and s.wk >= ? and s.wk < ?
             ${publicOnly ? "and s.pub = 1" : ""} group by s.wk`,
          )
          .all(...part, prefix, hi) as { wk: string; uses: number }[];
        for (const r of rows) {
          const base =
            weight.get(r.wk) ??
            (vaultUses.get(r.wk) as { uses: number } | undefined)?.uses ??
            r.uses;
          weight.set(r.wk, base + times * r.uses);
        }
      }
    };
    const context = (near.context ?? []).filter((p) => p !== near.note);
    layer(context, 2);
    if (near.note) layer([near.note], NOTE_WEIGHT);
    const form = this.#sql(
      `select w from spell_words where wk = ? ${publicOnly ? "and pub = 1" : ""} order by w desc limit 1`,
    );
    const out: { word: string; uses: number }[] = [];
    for (const [wk, uses] of [...weight].sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )) {
      // A word with no row left to show it (its note turned private underneath) is not offered.
      const w = (form.get(wk) as { w: string } | undefined)?.w;
      if (w === undefined) continue;
      out.push({ word: w, uses });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Your words, the most used first, as written, with how often and in how many notes. */
  spellTop(limit: number, publicOnly: boolean): { word: string; uses: number; notes: number }[] {
    return this.db
      .prepare(
        `select max(s.w) word, sum(s.uses) uses, count(*) notes from ${this.#spellRows(publicOnly)}
         group by s.wk order by uses desc, s.wk limit ?`,
      )
      .all(limit) as { word: string; uses: number; notes: number }[];
  }

  /** Your words used in no more than `most` notes and never as a name: where repeated typos hide. */
  spellRare(most: number, publicOnly: boolean, limit: number): { word: string; paths: string[] }[] {
    const rows = this.db
      .prepare(
        `select max(s.w) word, group_concat(n.path, char(10)) paths
         from ${this.#spellRows(publicOnly).replace("spell_words s where", "spell_words s join notes n on n.id = s.note where")}
         group by s.wk having count(*) <= ? and max(s.named) = 0 and sum(s.mid > 0) = 0 limit ?`,
      )
      .all(most, limit) as { word: string; paths: string }[];
    return rows.map((r) => ({ word: r.word, paths: r.paths.split("\n").sort() }));
  }

  /** The words one note uses, in lower case: for ranking by the note in front of you. */
  spellNoteWords(path: string, publicOnly: boolean): Set<string> {
    const rows = this.db
      .prepare(
        `select s.wk from ${this.#spellRows(publicOnly)} and s.note = (select id from notes where path = ?)`,
      )
      .all(path) as { wk: string }[];
    return new Set(rows.map((r) => r.wk));
  }

  /**
   * As your notes write these words (lower case) in the middle of a sentence, for completion's
   * phrases to keep their capitals (docs/completion-plan.md, section 2): a word written with a
   * capital mid-sentence more often than not, in its commonest such form. Others are left out.
   */
  spellForms(keys: readonly string[], publicOnly: boolean): Map<string, string> {
    const out = new Map<string, string>();
    const unique = [...new Set(keys)];
    if (!unique.length) return out;
    const rows = this.db
      .prepare(
        `select s.wk, s.w, sum(s.mid) mid, sum(s.uses) uses from ${this.#spellRows(publicOnly)}
         and s.wk in (${unique.map(() => "?").join(", ")}) group by s.wk, s.w`,
      )
      .all(...unique) as { wk: string; w: string; mid: number; uses: number }[];
    const by = new Map<string, { mid: number; uses: number; form: string; formMid: number }>();
    for (const r of rows) {
      const b = by.get(r.wk) ?? { mid: 0, uses: 0, form: r.wk, formMid: 0 };
      b.mid += r.mid;
      b.uses += r.uses;
      if (r.mid > b.formMid || (r.mid === b.formMid && r.mid > 0 && r.w < b.form)) {
        b.form = r.w;
        b.formMid = r.mid;
      }
      by.set(r.wk, b);
    }
    for (const [wk, b] of by) if (2 * b.mid > b.uses && b.form !== wk) out.set(wk, b.form);
    return out;
  }

  /**
   * A note as the index last read it, for completion's phrases: a stamp that changes whenever the
   * file does (its time and size), its size, whether it is a daily note, and its privacy.
   */
  phraseNote(path: string): { stamp: string; size: number; day: boolean } | undefined {
    const r = this.#sql("select mtime, size, day from notes where path = ?").get(path) as
      | { mtime: number; size: number; day: string | null }
      | undefined;
    return r ? { stamp: `${r.mtime}:${r.size}`, size: r.size, day: r.day !== null } : undefined;
  }

  /**
   * The notes around one note, nearest first, for completion's phrases (docs/completion-plan.md,
   * section 3), the note itself left out: the notes it links to and that link to it, by path; its
   * related notes, in the order given; the last 14 daily notes, newest first. A daily note has no
   * related notes: its context is its links, the last 14 days and the notes they link to. With
   * `publicOnly`, only public notes that are neither held nor failed, at every layer.
   */
  phraseContext(
    path: string,
    publicOnly: boolean,
    related: readonly string[] = [],
  ): { path: string; stamp: string; size: number }[] {
    const row = this.#sql("select id, day from notes where path = ?").get(path) as
      | { id: number; day: string | null }
      | undefined;
    if (!row) return [];
    const shown = publicOnly
      ? "n.private = 0 and n.path not in (select path from failed union select path from held)"
      : "1";
    const out = new Map<string, { path: string; stamp: string; size: number }>();
    const add = (rows: { path: string; mtime: number; size: number }[]) => {
      for (const r of rows)
        if (r.path !== path && !out.has(r.path))
          out.set(r.path, { path: r.path, stamp: `${r.mtime}:${r.size}`, size: r.size });
    };
    const linked = this.#sql(
      `select n.path, n.mtime, n.size from notes n where ${shown} and n.path in (
         select l.dest from links l where l.src = ? and l.dest is not null
         union select m.path from links l join notes m on m.id = l.src where l.dest = ?)
       order by n.path limit ${CONTEXT_LINKS}`,
    );
    const days = this.#sql(
      `select n.id, n.path, n.mtime, n.size from notes n where n.day is not null and ${shown}
       order by n.day desc, n.path limit 15`,
    ).all() as { id: number; path: string; mtime: number; size: number }[];
    const last = days.filter((d) => d.path !== path).slice(0, 14);
    add(linked.all(row.id, path) as { path: string; mtime: number; size: number }[]);
    if (row.day === null) {
      const one = this.#sql(
        `select n.path, n.mtime, n.size from notes n where n.path = ? and ${shown}`,
      );
      for (const p of related) {
        const r = one.get(p) as { path: string; mtime: number; size: number } | undefined;
        if (r) add([r]);
      }
      add(last);
    } else {
      add(last);
      for (const d of last)
        add(linked.all(d.id, d.path) as { path: string; mtime: number; size: number }[]);
    }
    return [...out.values()];
  }

  /**
   * Whether the index has read the whole vault: a full sync finished, with no folder it could not
   * read, and no note that failed to index.
   */
  complete(): boolean {
    const v = (
      this.#sql("select v from meta where k = 'complete'").get() as { v: string } | undefined
    )?.v;
    return v === "1" && !this.#sql("select 1 from failed limit 1").get();
  }

  /**
   * The private tags, and the test for the Private folder, the index last classified its notes
   * under, as `policyRevision` gives them.
   */
  policyRevision(): string | undefined {
    return (this.#sql("select v from meta where k = 'privacy'").get() as { v: string } | undefined)
      ?.v;
  }

  /** A note's privacy as the index last worked it out; undefined for a path it does not know. */
  /**
   * How private the note at a path is, whatever its spelling: by its name key, so `clash.md` gets
   * the verdict of `Clash.md`. More than one note under the key (a clash) is unknown.
   */
  privacyByKey(path: string): Privacy | undefined {
    const key = pathKey(path);
    const failed = this.#sql("select path from failed union select path from held").all() as {
      path: string;
    }[];
    if (failed.some((f) => pathKey(f.path) === key)) return "unknown";
    const rows = this.#sql("select private from notes where path_key = ?").all(key) as {
      private: number;
    }[];
    if (rows.length > 1) return "unknown";
    return rows[0] ? PRIVACY_OF_CODE[rows[0].private] : undefined;
  }

  /**
   * The keys of every note `privacyByKey` cannot answer for: held, failed, or one of two whose
   * names differ only by case or accents. Read once for a change of many notes.
   */
  unsettledKeys(): Set<string> {
    const keys = new Set(
      (
        this.#sql("select path from failed union select path from held").all() as {
          path: string;
        }[]
      ).map((r) => pathKey(r.path)),
    );
    for (const r of this.#sql(
      "select path_key k from notes group by path_key having count(*) > 1",
    ).all() as { k: string }[])
      keys.add(r.k);
    return keys;
  }

  /**
   * What decided a saved answer's privacy, for the check that the index is current for it
   * (docs/answer-privacy-plan.md, section 4): the hash its file had when indexed, and each cite's
   * one file (a note or an attachment), or null for a cite that counts as unknown. Undefined for a
   * path the index does not know; `answer` false for a note that is not one.
   */
  answerFacts(
    path: string,
  ):
    | { hash: string | null; answer: boolean; cites: ({ path: string; note: boolean } | null)[] }
    | undefined {
    const row = this.#sql("select id, hash, answer from notes where path = ?").get(path) as
      | { id: number; hash: string | null; answer: number | null }
      | undefined;
    if (!row) return undefined;
    if (row.answer === null) return { hash: row.hash, answer: false, cites: [] };
    const under = this.#sql("select path, kind from files where path_key in (?, ?)");
    const cites = (
      this.#sql("select k, k_md, broken from answer_cites where note = ? order by pos").all(
        row.id,
      ) as { k: string; k_md: string; broken: number }[]
    ).map((c) => {
      if (c.k === "" || c.broken) return null;
      const files = under.all(c.k, c.k_md) as { path: string; kind: string }[];
      const f = files[0];
      return files.length === 1 && f ? { path: f.path, note: f.kind === "note" } : null;
    });
    return { hash: row.hash, answer: true, cites };
  }

  /**
   * A saved answer's cites the index holds as broken (their file went from under them), by
   * `pathKey` of the cite as written: Pompom's rename leaves these as written, so a file that
   * merely took the old path never carries the answer's cite to its own new name.
   */
  brokenCites(path: string): Set<string> {
    const rows = this.#sql(
      "select c.k from answer_cites c join notes n on n.id = c.note where n.path = ? and c.broken = 1",
    ).all(path) as { k: string }[];
    return new Set(rows.map((r) => r.k));
  }

  /** A note's `id:` property, as indexed: null when it has none, undefined when not indexed. */
  noteIdOf(path: string): string | null | undefined {
    const r = this.#sql("select note_id from notes where path = ?").get(path) as
      | { note_id: string | null }
      | undefined;
    return r ? r.note_id : undefined;
  }

  /**
   * For a restricted reader's link resolution (docs/scoped-names-plan.md): the notes that count as
   * public now by file name or alias, through indexes that hold known-public rows alone.
   */
  publicNames(): PublicNames {
    const byName = this.#sql("select path from notes where link_key = ? and link_pub = 1");
    const byAlias = this.#sql(
      "select n.path path from note_aliases a join notes n on n.id = a.note where a.key = ? and a.pub = 1",
    );
    return {
      notes: (key) => (byName.all(key) as { path: string }[]).map((r) => r.path),
      aliases: (key) => (byAlias.all(key) as { path: string }[]).map((r) => r.path),
    };
  }

  /**
   * What is not known to be public now, for a link that reaches nothing (privacy/names-not-public.ts):
   * the paths of notes, and of files in the Private folder, held back, that a note not public links,
   * that too many notes link to check each, or that a saved answer set aside links (`referrersCurrent`
   * lets neither go), and those notes' aliases, lower-cased. Never shown: only looked for in what is
   * about to leave.
   */
  notPublic(): { paths: string[]; aliases: string[] } {
    const col = (sql: string) => this.#sql(sql).pluck().all() as string[];
    const linked = col(
      `select distinct f.path from files f where f.kind = 'file' and (pompom_private_folder(f.path) = 1
         or f.path in (select path from held)
         or exists (select 1 from links l join notes n on n.id = l.src where l.dest = f.path and n.link_pub = 0))`,
    );
    return {
      paths: [
        ...col("select path from notes where link_pub = 0"),
        ...linked.filter((p) => this.attachmentPrivacy(p) !== "public"),
        ...col(
          `select f.path from files f where f.kind = 'file' and not (${withinRead("f")} and ${noAnswerAside("f")})`,
        ),
      ],
      aliases: col("select key from note_aliases where pub = 0"),
    };
  }

  /**
   * The notes a note links to, in the order they first appear in it, public now by the index
   * (Ask's one hop of links, docs/ask-signature-plan.md, part D2). Only names: the caller reads
   * each again and checks it as it is now before anything of it is used.
   */
  linkedNotes(path: string, limit: number): string[] {
    return (
      this.#sql(
        `select n.path from links l join notes s on s.id = l.src join notes n on n.path = l.dest
         where s.path = ? and n.path != s.path and n.private = 0
           and n.path not in (select path from failed union select path from held)
         group by n.path order by min(l.rowid) limit ?`,
      ).all(path, limit) as { path: string }[]
    ).map((r) => r.path);
  }

  privacyOf(path: string): Privacy | undefined {
    if (
      this.#sql("select 1 from failed where path = ? union select 1 from held where path = ?").get(
        path,
        path,
      )
    )
      return "unknown";
    const r = this.#sql("select private from notes where path = ?").get(path) as
      | { private: number }
      | undefined;
    return r ? PRIVACY_OF_CODE[r.private] : undefined;
  }

  #dropAll() {
    // The mending's tables are named like pdf_fts's own, which the listing below passes over.
    this.db.exec("drop table if exists pdf_fts_mend; drop table if exists pdf_fts_mend_ids;");
    const tables = this.db
      .prepare(
        "select name, type from sqlite_master where type in ('table', 'index') and name not like 'sqlite_%' and name not like 'doc_fts_%' and name not like 'pdf_fts_%' and name not like 'emoji_fts_%'",
      )
      .all() as { name: string; type: string }[];
    for (const t of tables.filter((x) => x.type === "table"))
      this.db.exec(`drop table if exists "${t.name}"`);
  }

  /**
   * Bring the index in line with the vault: re-read files whose size or time changed. Each file is
   * indexed in its own savepoint, so one bad file never stops the rest; it is reported and retried.
   * Links that a change can affect are recorded in the same transaction and resolved again at the
   * end, so an interrupted sync finishes that work next time.
   */
  sync(options: SyncOptions = {}): SyncResult {
    try {
      const run = this.syncBegin(options);
      // In one call nothing waits between slices: 500 notes a transaction, as before (review).
      while (this.syncSlice(run, Number.POSITIVE_INFINITY)) {}
      return this.syncEnd(run);
    } catch (e) {
      this.syncDrop();
      throw e;
    }
  }

  /**
   * A whole check's first part (docs/save-wait-step3-plan.md, Part D): the scan, what is gone, the
   * not-current marks, removing what is gone, and finding and reading the moves, since a found
   * move cannot be held across calls. After it the move maps are empty, so a save read between
   * slices may use them. The rest is read by `syncSlice`, then `syncEnd` finishes.
   */
  syncBegin(options: SyncOptions = {}): SyncRun {
    const started = performance.now();
    this.#runOpen = false;
    this.#openRecords();
    this.syncHeld();
    this.#refreshPolicy();
    // Not complete until this sync has read everything.
    this.#sql("insert or replace into meta values ('complete', '0')").run();
    const scanned = this.vault.scan();
    const unreadable = scanned.unreadable;
    // The journal's temporary names are not part of the vault until the change is settled.
    const files = scanned.files.filter((f) => !this.#isStaging(f.path));
    const known = new Map(
      (
        this.#sql("select path, size, mtime from files").all() as {
          path: string;
          size: number;
          mtime: number;
        }[]
      ).map((r) => [r.path, r]),
    );
    const present = new Set(files.map((f) => f.path));
    // An empty index being built: folders are counted once at the end.
    const bulk = known.size === 0 && files.length > 0;
    // Saved answers are worked out once at a full build's end. One cut short (a crash) left them
    // as written, unknown: this sync works every answer out at its end.
    // So are folder counts and visibility (Part D): a first build that failed after some slices,
    // then a check that is no longer a first build, still does them at its end (Codex).
    const owed = (k: string) =>
      !bulk &&
      (this.#sql("select v from meta where k = ?").get(k) as { v: string } | undefined)?.v === "0";
    const answersOwed = owed("answers_whole");
    const foldersOwed = owed("folders_whole");
    const visOwed = owed("vis_whole");
    if (bulk)
      this.db.transaction(() => {
        for (const k of ["answers_whole", "folders_whole", "vis_whole"])
          this.#sql("insert or replace into meta values (?, '0')").run(k);
      })();
    // Notes marked not current (a failure, a folder that could not be read) are read again too.
    // So are notes indexed while Pompom's records could not be read (`#recordsMissed`).
    const notCurrent = new Set(
      (
        this.#sql("select path from failed union select path from records_missed").all() as {
          path: string;
        }[]
      ).map((r) => r.path),
    );
    const todo = files.filter((f) => {
      const k = known.get(f.path);
      return !k || k.size !== f.size || k.mtime !== f.mtimeMs || notCurrent.has(f.path);
    });
    const underUnreadable = (p: string) =>
      unreadable.some((d) => d === "" || p.startsWith(`${d}/`));
    const gone = [...known.keys()].filter((p) => !present.has(p) && !underUnreadable(p));
    const result: SyncResult = {
      added: 0,
      changed: 0,
      removed: 0,
      unchanged: files.length - todo.length,
      failed: [],
      unreadable,
      seconds: 0,
    };
    const changedPaths =
      gone.length + todo.length <= CHANGED_LIST_LIMIT
        ? [...gone, ...todo.map((f) => f.path)]
        : undefined;
    const run: SyncRun = {
      started,
      options,
      result,
      changedPaths,
      known: new Set(known.keys()),
      bulk,
      answersOwed,
      foldersOwed,
      visOwed,
      todo: [],
      at: 0,
      total: todo.length,
      stopped: false,
    };
    this.#bulk = bulk;
    try {
      // A note moved or renamed outside Pompom keeps its identity: a vanished note and a new one are
      // the same note if they share an `id` property, or else a content fingerprint that no other
      // vanished or new note has. Edited and moved at once, a note counts as new.
      this.#movedOrigins = new Map();
      this.#moveFrom = new Map();
      this.#moves = this.#findMoves(
        gone,
        todo.filter((f) => !known.has(f.path)),
      );
      // A moved note's old path goes only together with its new one being read (`#moveSafely`), so
      // a failure or a stop between the two never loses the note's identity (Codex, 15 November 2026).
      const movedAway = new Set(this.#moveFrom.values());
      // A waiting move not found again this time (its new path still cannot be parsed) keeps its
      // old row while the new path is on the disk; with the new path gone too, the old one goes.
      for (const p of gone) {
        const to = this.#pendingMoves.get(p);
        if (to !== undefined && !movedAway.has(p) && present.has(to)) movedAway.add(p);
      }
      // Nothing gone, nothing to read and no folder unreadable: nothing is written, and the index's
      // revision stays, so what was worked out from it (the quotation check, the graph) stays good.
      const unreadNotes = [...known.keys()].filter((p) => underUnreadable(p));
      if (gone.some((p) => !movedAway.has(p)))
        this.#transaction(() => {
          for (const path of gone) {
            if (movedAway.has(path)) continue;
            this.#removeFile(path);
            this.#pendingMoves.delete(path);
            result.removed++;
          }
        });
      // Until each changed note is read again, its row is out of date: marked as not current, so
      // privacy counts it unknown. Notes in a folder that cannot be read now are marked the same way.
      // Each mark is cleared as its note is indexed.
      if (todo.length > 0 || unreadNotes.length > 0 || movedAway.size > 0)
        this.db.transaction(() => {
          const mark = this.#sql("insert or ignore into failed values (?)");
          for (const f of todo)
            if (known.has(f.path)) {
              mark.run(f.path);
              this.#dirtyOf(f.path);
            }
          for (const p of unreadNotes) {
            mark.run(p);
            this.#dirtyOf(p);
          }
          // A moved note's old row stays until its new path is read: not current meanwhile.
          for (const p of movedAway) {
            mark.run(p);
            this.#dirtyOf(p);
          }
          this.#flushDirty();
          this.#bumpRev();
        })();
      // Moved notes first, all of them here: each old path then goes before any other note is read,
      // as it did when the old paths went first, so an answer whose cite a case-only rename rewrote
      // ("Notes/Open" to "Notes/OPEN", the same key) is read after the old path's removal marked its
      // cites broken, and its new cite stays whole.
      const moved = todo.filter((f) => this.#moveFrom.has(f.path));
      const size = 500;
      for (let i = 0; i < moved.length && !run.stopped; i += size) {
        this.#readSlice(run, moved.slice(i, i + size));
        if (options.shouldStop?.()) run.stopped = true;
      }
      run.todo = this.#moveFrom.size === 0 ? todo : todo.filter((f) => !this.#moveFrom.has(f.path));
      run.moved = this.#moves.size - this.#pendingMovesIn(this.#moveFrom);
      this.#runOpen = true;
    } finally {
      this.#moves = new Map();
      this.#movedOrigins = new Map();
      this.#moveFrom = new Map();
      this.#bulk = false;
    }
    return run;
  }

  /**
   * The next part of a whole check's reading, in one transaction: notes until about `budgetMs` has
   * passed, and at most 500, or, sooner, once `minMs` has passed and `yieldNow` says a save is
   * waiting (asked after each note, so a save waits at most `minMs` and one note's reading, not a
   * whole slice). False once nothing is left, or the check was told to stop.
   */
  syncSlice(
    run: SyncRun,
    budgetMs = SLICE_MS,
    yieldNow?: () => boolean,
    minMs = SLICE_MIN_MS,
  ): boolean {
    if (run.stopped || run.at >= run.todo.length) return false;
    const begun = performance.now();
    this.#bulk = run.bulk;
    const soonest = begun + Math.min(minMs, budgetMs);
    try {
      run.at += this.#readSlice(
        run,
        run.todo.slice(run.at, run.at + 500),
        begun + budgetMs,
        true,
        yieldNow && (() => performance.now() >= soonest && yieldNow()),
      );
    } finally {
      this.#bulk = false;
    }
    if (run.options.shouldStop?.()) run.stopped = true;
    return !run.stopped && run.at < run.todo.length;
  }

  /**
   * Read `files` in one transaction, stopping early once `until` (a performance.now() time) has
   * passed or `yieldNow` says a save is waiting; returns how many were read.
   */
  #readSlice(
    run: SyncRun,
    files: VaultFile[],
    until = Number.POSITIVE_INFINITY,
    fresh = false,
    yieldNow?: () => boolean,
  ): number {
    const { result } = run;
    let read = 0;
    const row = this.#sql("select size, mtime from files where path = ?");
    const notCurrent = this.#sql("select 1 from failed where path = ?");
    this.#transaction(() => {
      for (const scanned of files) {
        if (read > 0 && (performance.now() >= until || yieldNow?.())) break;
        read++;
        // Each file looked at again as its slice reads it (Part D): a save between slices may have
        // read it already, so the row's size and time match the words read, never the scan's older
        // ones; one read by such a save, and current, is passed over (review).
        let f = scanned;
        if (fresh) {
          let now: VaultFile | undefined;
          try {
            now = this.vault.statAsSpelt(scanned.path);
          } catch {
            now = undefined;
          }
          // There only in another spelling now (a case-only move read between slices): the
          // scanned spelling is never indexed again; the new one is read by its own change (Codex).
          if (now && now.path !== scanned.path) continue;
          if (now) {
            const r = row.get(now.path) as { size: number; mtime: number } | undefined;
            if (r && r.size === now.size && r.mtime === now.mtimeMs && !notCurrent.get(now.path)) {
              result.unchanged++;
              continue;
            }
            f = now;
          }
        }
        const from = this.#moveFrom.get(f.path);
        if (from !== undefined ? this.#moveSafely(from, f) : this.#indexFileSafely(f)) {
          if (run.known.has(f.path)) result.changed++;
          else result.added++;
          if (from !== undefined) result.removed++;
        } else result.failed.push(f.path);
      }
    });
    run.done = (run.done ?? 0) + read;
    run.options.onProgress?.(Math.min(run.done, run.total), run.total);
    return read;
  }

  /** A whole check's last part: answers owed, folders, the emoji fill, the relink, visibility. */
  syncEnd(run: SyncRun): SyncResult {
    const { result, options } = run;
    const stopped = run.stopped;
    this.#runOpen = false;
    try {
      const answers = run.bulk || run.answersOwed;
      const folders = run.bulk || run.foldersOwed;
      if (answers || folders)
        this.db.transaction(() => {
          if (answers) {
            this.#workOutAnswers();
            this.#sql("insert or replace into meta values ('answers_whole', '1')").run();
          }
          if (folders) {
            this.#rebuildFolders();
            this.#sql("insert or replace into meta values ('folders_whole', '1')").run();
          }
          this.#bumpRev();
        })();
      if (run.bulk || run.visOwed) this.#visDue = true;
      // The emoji piece switched on since the emoji table was last whole, here or by a process with
      // it off that has written a note holding emoji since: it is filled now.
      if (!stopped && this.emoji) {
        this.#emojiState();
        this.fillEmoji(options.shouldStop);
      }
      result.moved = run.moved ?? 0;
      this.#relink();
      if (this.#visDue) {
        this.#visDue = false;
        this.#visDirty.clear();
        this.db.transaction(() => {
          this.#recomputeVis();
          this.#sql("insert or replace into meta values ('vis_whole', '1')").run();
          this.#bumpRev();
        })();
      }
      // Last, once the links are resolved: said before, another connection could take a file whose
      // private note's link had not been resolved yet for one no note refers to, which is public.
      if (!stopped && result.unreadable.length === 0)
        this.#sql("insert or replace into meta values ('complete', '1')").run();
    } catch (e) {
      this.#visDue = false;
      throw e;
    }
    if (run.changedPaths) result.changedPaths = run.changedPaths;
    result.seconds = (performance.now() - run.started) / 1000;
    return result;
  }

  /** New path → the id of the vanished note it continues, for this sync. */
  #moves = new Map<string, number>();
  /** New path → the origin of the vanished note it continues, when its words are the same. */
  #movedOrigins = new Map<string, { creator: string | null; byYou: number }>();
  /** New path → the vanished path it continues, for this sync. */
  #moveFrom = new Map<string, string>();
  /**
   * Old path → the new path of a move whose new path could not be read yet (a failure, or a whole
   * check stopped first): the old row is kept, marked not current, so the next read of the new
   * path, alone or in a whole check, still continues the note. Keyed by the old path, so a later
   * move of the same note replaces the pair. Changed only with the transaction it belongs to
   * (`#transaction` puts it back on a failure). Lives as long as the index is open; a start's
   * whole check finds the pair again from the disk.
   */
  #pendingMoves = new Map<string, string>();

  /** The vanished note's id → its broken cites as written, for each note `#findMoves` continues. */
  #movedBroken = new Map<number, Set<string>>();
  /** The path keys removed in this sync: a moved answer's cite to one of them is broken too. */
  #goneKeys = new Set<string>();

  #findMoves(gone: string[], added: VaultFile[]): Map<string, number> {
    const moves = new Map<string, number>();
    this.#movedBroken = new Map();
    this.#goneKeys = new Set();
    const goneNotes = gone.filter((p) => p.toLowerCase().endsWith(".md"));
    const addedNotes = added.filter((f) => f.path.toLowerCase().endsWith(".md"));
    if (!goneNotes.length || !addedNotes.length) return moves;
    const old = goneNotes
      .map(
        (p) =>
          this.#sql("select id, path, note_id, fingerprint from notes where path = ?").get(p) as
            | { id: number; path: string; note_id: string | null; fingerprint: string }
            | undefined,
      )
      .filter(
        (r): r is { id: number; path: string; note_id: string | null; fingerprint: string } =>
          r !== undefined,
      );
    const fresh: { path: string; id?: string; fingerprint: string }[] = [];
    for (const f of addedNotes) {
      try {
        const n = parseNote(f.path, this.vault.read(f.path));
        fresh.push({ path: f.path, ...(n.id ? { id: n.id } : {}), fingerprint: n.fingerprint });
      } catch {
        // Unreadable now: indexed, or not, by the normal path.
      }
    }
    const count = <T>(xs: T[]) =>
      xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<T, number>());
    const oldPrints = count(old.map((o) => o.fingerprint));
    const newPrints = count(fresh.map((f) => f.fingerprint));
    const taken = new Set<number>();
    for (const f of fresh) {
      const byId = f.id ? old.find((o) => o.note_id === f.id && !taken.has(o.id)) : undefined;
      const byPrint =
        !byId && oldPrints.get(f.fingerprint) === 1 && newPrints.get(f.fingerprint) === 1
          ? old.find((o) => o.fingerprint === f.fingerprint && !taken.has(o.id))
          : undefined;
      const match = byId ?? byPrint;
      if (match) {
        moves.set(f.path, match.id);
        this.#moveFrom.set(f.path, match.path);
        taken.add(match.id);
        // A saved answer moved keeps its broken cites: its old rows go before the new path is
        // indexed (Codex recheck #2, 13 November 2026).
        const broken = this.#brokenCites(match.id);
        if (broken) this.#movedBroken.set(match.id, broken);
        // The same words in the same note under another name: who made it goes with it.
        if (match.fingerprint === f.fingerprint) {
          const o = this.#sql(
            `select creator, ${this.#byYou} as byYou from origins where path = ?`,
          ).get(match.path) as { creator: string | null; byYou: number } | undefined;
          if (o) this.#movedOrigins.set(f.path, o);
        }
      }
    }
    return moves;
  }

  /**
   * The vault's tables (docs/smart-table-plan.md, step 6), each with its note, place, heading,
   * header names and row count; with `find`, those whose note's title or path, or heading, hold
   * every word, in any case and with or without accents (Chinese as written, inside words too).
   * The closest names come first (equal, then starting with the words), then the latest changed.
   * Every note's, private ones included: whoever answers a reader without the grant filters them.
   */
  tables(find?: string): IndexedTable[] {
    return this.tablesRead(find).map(({ hash, ...t }) => t);
  }

  /**
   * The same, each with the hash of the note's text the index read it from, so a reader without
   * the grant can tell the index's words from the file's as it is now (privacy/scope.ts).
   */
  tablesRead(find?: string, publicOnly = false): (IndexedTable & { hash: string })[] {
    // Without the grant only notes held public are matched and ranked (none failed or held), so
    // private words never take part.
    const only = publicOnly ? ` where n.private = 0 and ${KNOWN("n.path")}` : "";
    const rows = this.db
      .prepare(
        `select n.path, n.title, n.mtime, n.hash, t.idx, t.line, t.heading, t.columns, t.rows from note_tables t join notes n on n.id = t.note${only} order by n.mtime desc, n.path, t.idx`,
      )
      .all() as {
      path: string;
      hash: string | null;
      title: string;
      mtime: number;
      idx: number;
      line: number;
      heading: string | null;
      columns: string;
      rows: number;
    }[];
    const words =
      find === undefined ? [] : plainKey(find.normalize("NFKC")).split(/\s+/).filter(Boolean);
    const out: (IndexedTable & { hash: string; close: number })[] = [];
    for (const r of rows) {
      const title = plainKey(r.title.normalize("NFKC"));
      const heading = r.heading === null ? "" : plainKey(r.heading.normalize("NFKC"));
      const hay = `${title}\n${heading}\n${plainKey(r.path.normalize("NFKC"))}`;
      if (!words.every((w) => hay.includes(w))) continue;
      const asked = words.join(" ");
      const close =
        asked === ""
          ? 2
          : title === asked || heading === asked
            ? 0
            : title.startsWith(asked) || heading.startsWith(asked)
              ? 1
              : 2;
      out.push({
        path: r.path,
        title: r.title,
        table: r.idx + 1,
        line: r.line,
        ...(r.heading ? { heading: r.heading } : {}),
        columns: JSON.parse(r.columns) as string[],
        rows: r.rows,
        hash: r.hash ?? "",
        close,
      });
    }
    // Stable: within one closeness the latest changed note stays first, as read.
    return out.sort((a, b) => a.close - b.close).map(({ close, ...t }) => t);
  }

  /** Whether a note's line is one of its tables' body rows (past the header and its delimiter). */
  inTable(note: number, line: number): boolean {
    return (
      this.#sql(
        "select 1 from note_tables where note = ? and line + 2 <= ? and line + rows + 1 >= ? limit 1",
      ).get(note, line, line) !== undefined
    );
  }

  /** Whether any table is in a note not known to be public (private, failed or held: not sure). */
  hasHiddenTables(): boolean {
    return (
      this.db
        .prepare(
          `select 1 from note_tables t join notes n on n.id = t.note where n.private is not 0 or not (${KNOWN("n.path")}) limit 1`,
        )
        .get() !== undefined
    );
  }

  /** The notes with a heading holding these words. */
  pathsWithHeading(words: string): string[] {
    return this.db
      .prepare("select path from notes where instr(headings, ?) > 0")
      .pluck()
      .all(words) as string[];
  }

  /**
   * What a full check would re-read under one path the watcher named as a folder, or as gone and
   * possibly a folder: the path itself if it was a file, the files under it whose size or time changed or that are
   * not current, and the ones the index knows that are no longer there. Unchanged files are left
   * out, as the full check leaves them, and the cost follows the folder, not the vault. Nothing is
   * followed through a link (`Vault.scan`). Reads only, so the server's reader can answer it.
   * `shallow` looks only at the files directly in the folder (the vault's own with ""), as the
   * watcher's check of folders whose contents changed asks.
   */
  changedUnder(folder: string, o: { shallow?: boolean } = {}): string[] {
    const scanned = this.vault.scan(folder, o);
    const unreadable = (p: string) =>
      scanned.unreadable.some((d) => p === d || p.startsWith(`${d}/`));
    // Every path under `folder/` sorts from `folder/` to just before `folder0` ("0" follows "/").
    const prefix = folder ? `${folder}/` : "";
    const range = folder ? [prefix, `${folder}0`] : ["", "\u{10ffff}"];
    // Shallow: only the files directly in the folder, by the folder each file is filed under, so
    // the cost follows what is in the folder itself, never everything under it.
    const known = (
      o.shallow
        ? this.#sql("select path, size, mtime from files where folder = ?").all(folder)
        : this.#sql("select path, size, mtime from files where path >= ? and path < ?").all(
            ...range,
          )
    ) as { path: string; size: number; mtime: number }[];
    const failedStmt = this.#sql("select 1 from failed where path = ?");
    const notCurrent = o.shallow
      ? new Set(scanned.files.map((f) => f.path).filter((p) => failedStmt.get(p)))
      : new Set(
          (
            this.#sql("select path from failed where path >= ? and path < ?").all(...range) as {
              path: string;
            }[]
          ).map((r) => r.path),
        );
    const byPath = new Map(known.map((k) => [k.path, k]));
    const present = new Set(scanned.files.map((f) => f.path));
    // The path itself only where the index knows it as a file (one with no extension, say).
    const out = this.#sql("select 1 from files where path = ?").get(folder) ? [folder] : [];
    for (const f of scanned.files) {
      const k = byPath.get(f.path);
      if (!k || k.size !== f.size || k.mtime !== f.mtimeMs || notCurrent.has(f.path))
        out.push(f.path);
    }
    for (const k of known) if (!present.has(k.path) && !unreadable(k.path)) out.push(k.path);
    return out;
  }

  /** Re-read one file now. */
  syncFile(path: string): void {
    this.syncPaths([path]);
  }

  /**
   * Re-read the files the watcher named. A file that vanished and one that appeared in the same batch
   * are matched as a move, as in a full sync, so a rename keeps the note's identity.
   */
  /** Whether the index has a row for this path (a note or another file), by its own spelling. */
  knows(path: string): boolean {
    return this.#sql("select 1 from files where path = ?").get(path) !== undefined;
  }

  /** Re-read the named paths; returns those that could not be read this time, to be tried again. */
  syncPaths(paths: string[]): { failed: string[] } {
    // Between two slices of a whole check, only the keys this save touches are relinked (Part D).
    this.#touched = this.#runOpen ? new Set() : undefined;
    try {
      return this.#syncPaths(paths);
    } finally {
      this.#touched = undefined;
    }
  }

  #syncPaths(paths: string[]): { failed: string[] } {
    const failed: string[] = [];
    this.#openRecords();
    // A name like a temporary case folder: read the journal's records afresh before judging it.
    if (paths.some((p) => isStagingPath(p))) this.syncHeld();
    this.#refreshPolicy();
    // Only the named paths are looked up, so the cost follows the batch, not the vault.
    const knownStmt = this.#sql("select 1 from files where path = ?");
    const known = new Set(paths.filter((p) => knownStmt.get(p)));
    const present: VaultFile[] = [];
    const gone: string[] = [];
    // Each file as the disk spells it (5 November 2026): on a disk that ignores case, a note
    // renamed by case or Unicode form alone is still reached by its old spelling, which is then
    // gone, and a path told in the old spelling only is read as the file's own.
    const seen = new Set<string>();
    for (const p of new Set(paths)) {
      // A path a link leads through is no note of its own, as in a whole scan, which skips links:
      // its words would be indexed under this path, classified by it (a public-looking folder
      // swapped for a link into Private; review of private-link-read, 8 November 2026).
      const f =
        this.#isStaging(p) || this.vault.throughLink(p) ? undefined : this.vault.statAsSpelt(p);
      if (f && !seen.has(f.path)) {
        seen.add(f.path);
        present.push(f);
      }
      if ((!f || f.path !== p) && known.has(p)) gone.push(p);
    }
    // A move whose new path could not be read before: its old path, still known and gone from the
    // disk, is taken with it, so the pair is found again.
    const named = new Set(present.map((f) => f.path));
    for (const [from, to] of this.#pendingMoves) {
      if (!named.has(to) || gone.includes(from) || !knownStmt.get(from)) continue;
      // Gone as `gone` above counts it: not on the disk, or there only under another spelling.
      if (this.vault.statAsSpelt(from)?.path !== from) gone.push(from);
    }
    this.#movedOrigins = new Map();
    this.#moveFrom = new Map();
    this.#moves = this.#findMoves(
      gone,
      present.filter((f) => !known.has(f.path) && !knownStmt.get(f.path)),
    );
    const movedAway = new Set(this.#moveFrom.values());
    // A note told again with the size, time and words its row already holds is not read again: the
    // watcher names whole folders' notes after a first build, and each one rewrote every row of
    // the note (its spelling rows above all) for nothing, ~110 ms a note at 100,000 notes
    // (docs/save-wait-step3-plan.md, Part C2). The words are hashed, so a size and time put back
    // never vouch for changed words. Other files are always taken again: their row losing its hash
    // is what has the PDF job check their bytes.
    const toIndex = present.filter((f) => !this.#moveFrom.has(f.path) && !this.#unchanged(f));
    const nothing = gone.length === 0 && toIndex.length === 0 && this.#moveFrom.size === 0;
    if (!nothing)
      this.#transaction(() => {
        for (const p of gone) {
          if (movedAway.has(p)) continue;
          // A waiting move's old path told alone, or with a new path that still cannot be parsed:
          // kept, marked not current, while its new path is on the disk (Codex, 15 November 2026).
          const to = this.#pendingMoves.get(p);
          if (to !== undefined && this.vault.statAsSpelt(to)?.path === to) {
            if (this.#sql("insert or ignore into failed values (?)").run(p).changes > 0)
              this.#dirtyOf(p);
            continue;
          }
          this.#removeFile(p);
          this.#pendingMoves.delete(p);
        }
        // Moved notes first, for the same reason as in a whole check.
        for (const f of present) {
          const from = this.#moveFrom.get(f.path);
          if (from !== undefined && !this.#moveSafely(from, f)) failed.push(f.path);
        }
        for (const f of toIndex) if (!this.#indexFileSafely(f)) failed.push(f.path);
      });
    this.#pendingMovesIn(this.#moveFrom);
    this.#moves = new Map();
    this.#movedOrigins = new Map();
    this.#moveFrom = new Map();
    this.#relink(this.#touched);
    return { failed };
  }

  /**
   * Whether a note told by the watcher is as its row holds it: same size and time, current (not in
   * `failed`), no part of a waiting move, and its words hashing to the hash they were read with.
   * A saved answer is always read again: its standing follows its sources as well as its words
   * (files/fresh.ts names an unchanged answer whose sources changed, to be worked out again).
   * A note indexed while Pompom's records could not be read is read again too (`records_missed`).
   * A note that cannot be read here counts as changed, so indexing it reports the failure.
   */
  #unchanged(f: VaultFile): boolean {
    if (!/\.md$/i.test(f.path)) return false;
    const row = this.#sql(
      `select f.size, f.mtime, n.hash from files f join notes n on n.path = f.path
       where f.path = ? and f.kind = 'note' and n.answer is null
         and not exists (select 1 from failed x where x.path = f.path)`,
    ).get(f.path) as { size: number; mtime: number; hash: string | null } | undefined;
    if (!row?.hash || row.size !== f.size || row.mtime !== f.mtimeMs) return false;
    if (this.#pendingMoves.has(f.path)) return false;
    if (this.#sql("select 1 from records_missed where path = ?").get(f.path)) return false;
    for (const to of this.#pendingMoves.values()) if (to === f.path) return false;
    try {
      const source = this.vault.readExact(f.path).toString("utf8");
      return createHash("sha256").update(source).digest("hex") === row.hash;
    } catch {
      return false;
    }
  }

  /** Run a write transaction; changes to the in-memory resolver are applied only once it commits. */
  #resolverOps: ((r: LinkResolver) => void)[] = [];
  /** The paths those changes are for, told to Ask's search worker once they commit. */
  #resolverPaths: string[] = [];
  #transaction(fn: () => void) {
    this.#resolverOps = [];
    this.#resolverPaths = [];
    const pending = new Map(this.#pendingMoves);
    try {
      this.db.transaction(() => {
        fn();
        this.#flushDirty();
        this.#bumpRev();
      })();
    } catch (error) {
      this.#pendingMoves = pending;
      this.#dirty.clear();
      this.#citeDirty.clear();
      this.#resolver = undefined;
      this.#resolverOps = [];
      this.#resolverPaths = [];
      this.#namesGeneration++;
      this.#allNamesMoved();
      throw error;
    }
    const ops = this.#resolverOps;
    this.#resolverOps = [];
    if (this.#resolver) for (const op of ops) op(this.#resolver);
    this.#namesGeneration++;
    this.#namesMoved(this.#resolverPaths);
    this.#resolverPaths = [];
  }

  /**
   * For each search worker (a lane: Ask's, the bar's), the paths whose names may have changed
   * since `takeNamesChanged` was last asked for it, or "all": each worker keeps a resolver of its
   * own and brings just these up to date (search/search-thread.ts), as `refreshNames` does here for
   * another connection's changes. A lane not yet asked starts at "all".
   */
  #namesSince = new Map<string, Set<string> | "all">();

  #namesMoved(paths: Iterable<string>) {
    const list = [...paths];
    for (const [lane, since] of this.#namesSince) {
      if (since === "all") continue;
      for (const p of list) since.add(p);
      // Past this many, building the names again costs less than following each one.
      if (since.size > 10_000) this.#namesSince.set(lane, "all");
    }
  }

  #allNamesMoved() {
    for (const lane of this.#namesSince.keys()) this.#namesSince.set(lane, "all");
  }

  /** What one lane's log holds, emptied: for its search worker, at each request it is sent. */
  takeNamesChanged(lane = "ask"): string[] | "all" {
    const was = this.#namesSince.get(lane) ?? "all";
    this.#namesSince.set(lane, new Set());
    return was === "all" ? "all" : [...was];
  }

  #namesGeneration = 0;
  /**
   * Moves whenever the cached resolver may have changed, which the database's change counter does
   * not see when another connection's change is taken in (refreshNames): searches made at one
   * generation and counter rank as any made at the same two would.
   */
  namesGeneration(): number {
    return this.#namesGeneration;
  }

  #touch(key: string) {
    this.#sql("insert or ignore into pending_relink(key) values (?)").run(key);
    this.#touched?.add(key);
  }

  /** Whether a whole check is under way between `syncBegin` and `syncEnd` (Part D). */
  #runOpen = false;
  /** The keys a save between two slices touched: only these are relinked at its end. */
  #touched: Set<string> | undefined;

  /** A whole check that failed part-way is dropped: a save after it relinks everything again. */
  syncDrop() {
    this.#runOpen = false;
    this.#bulk = false;
    this.#visDue = false;
  }

  /** Index one file in a savepoint. Returns false, leaving the index as it was, if it cannot be read. */
  #indexFileSafely(f: VaultFile): boolean {
    const ops = this.#resolverOps.length;
    const paths = this.#resolverPaths.length;
    // A note at the old path of a move still waiting (its new path not yet read) is another note:
    // the moved note's old rows go first, so it never takes the moved note's id or origins
    // (Claude review, 15 November 2026). The wait itself is in memory: a restart finds the pair
    // again from the disk only while nothing new has been made at the old path.
    const waiting = this.#pendingMoves.has(f.path);
    // The new path of a waiting move read as a note of its own (its words changed meanwhile, so it
    // no longer continues the old one): the old path's kept rows go with it (Codex recheck).
    const source = [...this.#pendingMoves].find(([, to]) => to === f.path)?.[0];
    const orphan =
      source !== undefined && this.vault.statAsSpelt(source)?.path !== source ? source : undefined;
    try {
      this.db.transaction(() => {
        if (waiting) this.#removeFile(f.path);
        if (orphan !== undefined) this.#removeFile(orphan);
        this.#indexFile(f);
      })();
      if (waiting) this.#pendingMoves.delete(f.path);
      if (orphan !== undefined) this.#pendingMoves.delete(orphan);
      // A note unknown until now moves its counts to the side it has: counted again.
      if (this.#sql("delete from failed where path = ?").run(f.path).changes > 0)
        this.#dirtyOf(f.path);
      return true;
    } catch {
      this.#resolverOps.length = ops;
      this.#resolverPaths.length = paths;
      // Remembered: while any note failed, what refers to an attachment may be incomplete.
      if (this.#sql("insert or ignore into failed values (?)").run(f.path).changes > 0)
        this.#dirtyOf(f.path);
      return false;
    }
  }

  /**
   * A moved note: its old path is removed and its new one read in one step, or neither is. If the
   * new path fails, both are rolled back; the old row stays, marked not current (`failed`), so it
   * counts as not public, and the pair is remembered for the next read of the new path.
   */
  #moveSafely(from: string, f: VaultFile): boolean {
    const ops = this.#resolverOps.length;
    const paths = this.#resolverPaths.length;
    // A change of case only: the same note may go on under the same key, so a saved answer's cite
    // of it is not broken, whether the answer was read before the move or after. Only if the bytes
    // indexed now are exactly those the old row was read from, properties included: a move found
    // by `id` alone or by its body alone, or a file replaced since it was found, breaks the cite as
    // a replacement does (Claude review and Codex, 16 November 2026).
    const was =
      pathKey(from) === pathKey(f.path)
        ? (this.#sql("select hash from notes where path = ?").get(from) as
            | { hash: string | null }
            | undefined)
        : undefined;
    const same = was?.hash != null;
    try {
      this.db.transaction(() => {
        this.#removeFile(from, same);
        this.#indexFile(f);
        if (same) {
          const now = this.#sql("select hash from notes where path = ?").get(f.path) as
            | { hash: string | null }
            | undefined;
          if (now?.hash !== was?.hash) this.#breakCitesUnder(pathKey(from));
        }
      })();
      if (this.#sql("delete from failed where path = ?").run(f.path).changes > 0)
        this.#dirtyOf(f.path);
      this.#pendingMoves.delete(from);
      return true;
    } catch {
      this.#resolverOps.length = ops;
      this.#resolverPaths.length = paths;
      for (const p of [from, f.path])
        if (this.#sql("insert or ignore into failed values (?)").run(p).changes > 0)
          this.#dirtyOf(p);
      this.#pendingMoves.set(from, f.path);
      return false;
    }
  }

  /**
   * After a sync: each move found whose new path is not yet in the index (failed, or not reached
   * before a stop) is remembered as pending; returns how many.
   */
  #pendingMovesIn(found: Map<string, string>): number {
    let pending = 0;
    for (const [to, from] of found)
      if (!this.#sql("select 1 from notes where path = ?").get(to)) {
        this.#pendingMoves.set(from, to);
        pending++;
      }
    return pending;
  }

  /** Have the folders of a note counted again, after its place in the failed table changed. */
  #dirtyOf(path: string) {
    const r = this.#sql("select folder from notes where path = ?").get(path) as
      | { folder: string }
      | undefined;
    if (r) this.#dirty.add(r.folder);
    this.#citeDirty.add(pathKey(path));
    this.#touchLinkedFiles("path", path);
    // A note held, failed or let go: its spelling rows follow, so a restricted caller's indexes
    // never hold a note that counts as unknown (Codex recheck, 24 October 2026).
    this.#notePub("path = ?", path);
  }

  /**
   * Mark a note's spelling and facts rows public exactly when the note counts as public now: not
   * private, held or failed. Every table a restricted caller reads by `pub` follows this one path.
   */
  #notePub(which: "path = ?" | "id = ?", key: string | number) {
    // The note's own row first: `which` names a column of `notes` itself (`path` or `id`), so it
    // picks this one row by its unique path or its primary key, and `link_pub` is worked out from
    // that row's `private` and path exactly as the rows below are from theirs.
    this.#sql(
      `update notes set link_pub = (private = 0 and ${KNOWN("notes.path")}) where ${which}`,
    ).run(key);
    // Only rows whose `pub` changes are written: a note read again keeps most of its rows
    // (`#writeNote`), and rewriting each one, through the public-only indexes, cost as much as the
    // words themselves (Part C2c).
    for (const t of PUB_TABLES) {
      const pub = `coalesce((select n.private = 0 and ${KNOWN("n.path")}
           from notes n where n.id = ${t}.note), 0)`;
      this.#sql(
        `update ${t} set pub = ${pub}
         where note = (select id from notes where ${which}) and pub is not ${pub}`,
      ).run(key);
    }
  }

  /**
   * `#notePub` for many notes at once, by their ids: the same rows end with the same `pub`, worked
   * out by the same expression from each row's own note, in one statement a table rather than one
   * a note. The rows' triggers keep the totals as ever. `spell_words`' two public-only indexes are
   * dropped first and made again after, whole and in order, exactly as the schema makes them:
   * what they hold is the rows with `pub = 1`, however they came to be made. Everything happens
   * inside the caller's transaction, so no reader ever meets the indexes missing or half made.
   */
  #notePubMany(ids: number[]) {
    reclassify.atOnce++;
    const moved = JSON.stringify(ids);
    this.#sql(
      `update notes set link_pub = (private = 0 and ${KNOWN("notes.path")})
       where id in (select value from json_each(?))`,
    ).run(moved);
    this.db.exec("drop index if exists spell_pub_wp; drop index if exists spell_pub_wkw;");
    for (const t of PUB_TABLES)
      this.#sql(
        `update ${t} set pub = coalesce((select n.private = 0 and ${KNOWN("n.path")}
           from notes n where n.id = ${t}.note), 0)
         where note in (select value from json_each(?))`,
      ).run(moved);
    this.db.exec(SPELL_PUB_INDEXES);
  }

  /** Have the files a note refers to looked at again: how private the note is has changed. */
  #touchLinkedFiles(by: "id" | "path", value: number | string) {
    if (this.#bulk) return;
    const rows = this.#sql(
      `select distinct dest from links where dest is not null and lower(dest) not like '%.md'
       and src ${by === "id" ? "= ?" : "in (select id from notes where path = ?)"}`,
    ).all(value) as { dest: string }[];
    for (const r of rows) {
      this.#visDirty.add(r.dest);
      // Its referrers' privacy changed: the answers citing the file are worked out again.
      this.#citeDirty.add(pathKey(r.dest));
    }
  }

  /** A saved answer's cites marked broken, as written, or undefined if none. */
  #brokenCites(id: number): Set<string> | undefined {
    const rows = this.#sql("select cite from answer_cites where note = ? and broken = 1").all(
      id,
    ) as { cite: string }[];
    return rows.length === 0 ? undefined : new Set(rows.map((r) => r.cite).filter(Boolean));
  }

  /** Cites marked broken before a build from nothing, handed over once, in the note's own savepoint. */
  #owedCites(path: string): string[] {
    if (!this.#owes()) return [];
    const rows = this.#sql("select cite from owed_cites where path = ?").all(path) as {
      cite: string;
    }[];
    if (rows.length > 0) this.#sql("delete from owed_cites where path = ?").run(path);
    return rows.map((r) => r.cite);
  }

  /** Kept only once true: another connection may build the index again and make the table. */
  #owesTable = false;
  #owes(): boolean {
    this.#owesTable ||=
      this.#sql(
        "select 1 from sqlite_master where type = 'table' and name = 'owed_cites'",
      ).get() !== undefined;
    return this.#owesTable;
  }

  #noteRow(path: string) {
    return this.#sql("select id, aliases, human_mtime, private from notes where path = ?").get(
      path,
    ) as { id: number; aliases: string; human_mtime: number | null; private: number } | undefined;
  }

  #removeNoteRows(id: number, keepParagraphs = false) {
    this.#touchLinkedFiles("id", id);
    this.#sql("delete from answer_cites where note = ?").run(id);
    if (!this.#bulk) {
      const was = this.#sql(
        "select folder, private, human_mtime h, (select count(*) from tasks t where t.note = notes.id and t.done = 0) open from notes where id = ?",
      ).get(id) as { folder: string; private: number; h: number | null; open: number } | undefined;
      if (was) {
        const pub = was.private === 0;
        this.#bump(was.folder, {
          notes: -1,
          tasks: -was.open,
          pub,
          last: 0,
        });
        // Taking a note away may lower a folder's last change: worked out again from what is left.
        // An edit puts the note back at once, and a time only grows, so it needs no recount.
        if (!keepParagraphs && was.h) this.#dirty.add(was.folder);
      }
    }
    // FTS5's delete command takes the row's original text, so ranking statistics stay exact; a plain
    // delete on a contentless table would leave the row counted. The text is rebuilt from what the
    // index stores, with the same functions that wrote it.
    const row = this.db
      .prepare("select title, icon, folder, aliases, headings, tags, props from notes where id = ?")
      .get(id) as
      | {
          title: string;
          icon: string | null;
          folder: string;
          aliases: string;
          headings: string;
          tags: string;
          props: string;
        }
      | undefined;
    if (row) {
      const texts = (
        this.#sql("select text from paras where note = ? order by pos").all(id) as {
          text: string;
        }[]
      ).map((p) => p.text);
      const values = docValues({
        title: row.title,
        aliases: JSON.parse(row.aliases),
        folder: row.folder,
        tags: JSON.parse(row.tags),
        headings: JSON.parse(row.headings),
        paragraphs: texts,
        props: row.props ?? "",
      });
      this.#sql(
        `insert into doc_fts(doc_fts, rowid, ${DOC_COLUMNS.join(", ")}) values ('delete', ?, ${DOC_COLUMNS.map(() => "?").join(", ")})`,
      ).run(id, ...values);
      // Deleted whether the piece is on or off: a process with it off never leaves a row of text the
      // note no longer holds (formerly private text included) for a process with it on to find.
      this.#sql("delete from emoji_fts where rowid = ?").run(id);
      this.#sql("delete from emoji_uses where note = ?").run(id);
      // Typo vocabulary is counted per note, so a word no note uses any more stops being a correction.
      const words = new Set(
        typoWords(
          `${[row.title, ...(JSON.parse(row.aliases) as string[])].join("\n")}\n${texts.join("\n")}`,
        ),
      );
      for (const w of words) {
        this.#sql("update vocab set notes = notes - 1 where w = ?").run(w);
        const left = this.#sql("select notes from vocab where w = ?").get(w) as
          | { notes: number }
          | undefined;
        if (left && left.notes <= 0) {
          this.#sql("delete from vocab where w = ?").run(w);
          for (const k of keysFor(w))
            this.#sql("delete from typo_keys where k = ? and w = ?").run(k, w);
        }
      }
    }
    // Paragraphs are kept when the note is about to be written again, so only changed ones change.
    for (const t of keepParagraphs
      ? ["tasks", "names", "note_aliases"]
      : ["paras", "tasks", "names", "note_aliases"])
      this.#sql(`delete from ${t} where note = ?`).run(id);
    this.#sql("delete from links where src = ?").run(id);
    // Kept too when the note is about to be written again: only the words that changed are
    // written then (`#writeNote`), since rewriting every word's row, through four indexes and the
    // totals' triggers, was most of what a changed note cost (Part C2c, 19 November 2026).
    if (!keepParagraphs) this.#sql("delete from spell_words where note = ?").run(id);
    for (const t of [
      "note_tags",
      "note_props",
      "zh_terms",
      "zh_block",
      "abbrevs",
      "facts_filled",
      "note_tables",
    ])
      this.#sql(`delete from ${t} where note = ?`).run(id);
    this.#sql("delete from notes where id = ?").run(id);
  }

  /** Whether another note's path differs from this one only in case or Unicode form. */
  #clashes(path: string): boolean {
    return (
      this.#sql("select 1 from notes where path_key = ? and path != ? limit 1").get(
        pathKey(path),
        path,
      ) !== undefined
    );
  }

  /**
   * A note's privacy, as stored. Two notes whose paths differ only in case or Unicode form (made
   * outside Pompom, on a disk that tells them apart) are both unknown: links and lookups cannot
   * tell them apart either, so neither reaches a restricted reader until one is renamed.
   */
  #privacyCode(path: string, tags: string[] | null, policy: PrivacyPolicy): number {
    if (this.#clashes(path)) return PRIVACY_CODE.unknown;
    return PRIVACY_CODE[classifyTags(path, tags, policy)];
  }

  /** Who last changed the words of a file by a version marked as an edit, or null; see `#noteOrigin`. */
  #lastWordsAuthor(path: string): string | null {
    const records = this.#records;
    if (!records) return null;
    const hasMark = (
      records.prepare("pragma table_info(versions)").all() as { name: string }[]
    ).some((c) => c.name === "moved");
    if (!hasMark) return null;
    const from = Number(
      (
        records.prepare("select value from meta where key = 'moved_from'").get() as
          | { value: string }
          | undefined
      )?.value ?? 0,
    );
    const r = records
      .prepare(
        "select author from versions where path = ? and id >= ? and hash is not null and moved is null order by id desc limit 1",
      )
      .get(path, from) as { author: string } | undefined;
    return r?.author.toLowerCase() ?? null;
  }

  /**
   * Who made a note, and whether you have written in it since, from Pompom's records. Worked out
   * when the note is first indexed and kept, so it outlives the records' seven days; a note the
   * records know nothing about is left for git to tell (the Files list reads it there).
   */
  #noteOrigin(path: string) {
    if (!this.#records) {
      this.#recordsUnread(path);
      return;
    }
    try {
      const had = this.#sql(
        `select creator, ${this.#byYou} as byYou from origins where path = ?`,
      ).get(path) as { creator: string | null; byYou: number } | undefined;
      let creator = had?.creator ?? null;
      if (creator === null) {
        const first = this.#records
          .prepare("select author, hash from versions where path = ? order by id limit 1")
          .get(path) as { author: string; hash: string | null } | undefined;
        if (first && first.hash === null) creator = first.author;
      }
      // Who last changed what was there: a file arriving (made or moved here) is not a change of
      // the words, so a note moved by you stays the agent's until you write in it. Versions saved
      // before moves were marked cannot be told from edits, so they are not taken as you writing
      // (fail safe: the user is never marked as having written what an agent made); records that do not
      // yet have the mark at all are treated the same.
      const last = this.#lastWordsAuthor(path);
      const byYou =
        had?.byYou === 1 || (creator !== null && creator.toLowerCase() !== "you" && last === "you");
      if (creator !== null || had)
        this.#sql("insert or replace into origins values (?, ?, ?)").run(
          path,
          creator,
          byYou ? 1 : 0,
        );
    } catch {
      // Records unreadable now: left for git to tell, and read again when the note is named again.
      this.#recordsMissed(path);
    }
  }

  /**
   * Change one note's own code (`#privacyCode`: its path, tags and name clashes). A note that is not
   * a saved answer takes it as its privacy at once (`#setPrivate`); an answer's privacy, and that of
   * every answer citing this note, is worked out again before the transaction commits.
   */
  #setOwn(id: number, code: number, rows = true): boolean {
    const r = this.#sql("select own, answer, path_key from notes where id = ?").get(id) as
      | { own: number | null; answer: number | null; path_key: string }
      | undefined;
    if (!r) return false;
    if (r.own !== code) {
      this.#sql("update notes set own = ? where id = ?").run(code, id);
      this.#citeDirty.add(r.path_key);
    }
    return r.answer === null ? this.#setPrivate(id, code, rows) : false;
  }

  /**
   * Work out again the privacy of the saved answers that reach a changed path key
   * (docs/answer-privacy-plan.md, sections 2 and 3): each answer's seed is its own code, unknown when
   * it is held, failed or has no valid cites; a cite counts as the one file under its keys, unknown
   * when there is none, more than one, or it was marked broken. An answer cited by another passes
   * its privacy on, through one worklist, so a chain costs what it holds and a cycle loosens again.
   * Inside the caller's transaction, so no reader sees a change without its answers.
   */
  #flushAnswers() {
    if (this.#citeDirty.size === 0) return;
    if (this.#bulk) {
      // A full build works every answer out once at its end.
      this.#citeDirty.clear();
      return;
    }
    const keys = [...this.#citeDirty];
    this.#citeDirty.clear();
    this.#workOutAnswers(keys);
  }

  /** `#flushAnswers` for these path keys; every answer when `keys` is undefined. */
  #workOutAnswers(keys?: string[]) {
    type Answer = { id: number; path: string; path_key: string; own: number; answer: number };
    const answers = new Map<number, Answer>();
    const byKey = this.#sql(
      "select id, path, path_key, own, answer from notes where answer is not null and path_key = ?",
    );
    const citing = this.#sql(
      `select n.id, n.path, n.path_key, n.own, n.answer from answer_cites c join notes n on n.id = c.note
       where c.k = ? or c.k_md = ?`,
    );
    if (keys === undefined)
      for (const a of this.#sql(
        "select id, path, path_key, own, answer from notes where answer is not null",
      ).all() as Answer[])
        answers.set(a.id, a);
    else {
      // Every answer under or citing a changed key, then every answer citing those, and so on.
      let frontier = [...new Set(keys)];
      const seenKeys = new Set(frontier);
      while (frontier.length > 0) {
        const next: string[] = [];
        for (const k of frontier)
          for (const a of [...(byKey.all(k) as Answer[]), ...(citing.all(k, k) as Answer[])])
            if (!answers.has(a.id)) {
              answers.set(a.id, a);
              if (!seenKeys.has(a.path_key)) {
                seenKeys.add(a.path_key);
                next.push(a.path_key);
              }
            }
        frontier = next;
      }
    }
    if (answers.size === 0) return;
    const answerKey = new Map<string, number>();
    for (const a of answers.values()) answerKey.set(a.path_key, a.id);
    const cites = this.#sql("select k, k_md, broken from answer_cites where note = ?");
    const under = this.#sql(
      "select f.path, f.kind, n.id, n.own, n.answer, n.private from files f left join notes n on n.path = f.path where f.path_key in (?, ?)",
    );
    const notKnown = this.#sql(
      "select 1 from failed where path = ? union all select 1 from held where path = ?",
    );
    const publicReferrer = this.#sql(
      `select 1 from links l join notes n on n.id = l.src
       where l.dest = ? and n.private = 0 and n.answer is null and ${NOT_AGENTS} and ${KNOWN("n.path")} limit 1`,
    );
    const code = (p: Privacy) => PRIVACY_CODE[p];
    const worse = (a: number, b: number) =>
      code(stricter(PRIVACY_OF_CODE[a] ?? "unknown", PRIVACY_OF_CODE[b] ?? "unknown"));
    // Each answer's value from its seed and everything it cites that is not itself being worked
    // out; the answers it cites that are, as edges to follow.
    const value = new Map<number, number>();
    const citedBy = new Map<number, number[]>();
    for (const a of answers.values()) {
      let v = a.answer === 1 ? a.own : PRIVACY_CODE.unknown;
      if (notKnown.get(a.path, a.path)) v = PRIVACY_CODE.unknown;
      for (const c of cites.all(a.id) as { k: string; k_md: string; broken: number }[]) {
        if (v === PRIVACY_CODE.private) break;
        const files =
          c.k === ""
            ? []
            : (under.all(c.k, c.k_md) as {
                path: string;
                kind: string;
                id: number | null;
                own: number | null;
                answer: number | null;
                private: number | null;
              }[]);
        const f = files[0];
        // A PDF or picture as it was cited, whatever is there now: its file gone, a note of the name
        // ("Report.pdf.md") is not what the answer's words came from (Codex, 12 December 2026).
        if (staysHere(c.k)) v = worse(v, PRIVACY_CODE.unknown);
        // Gone, ambiguous, or held or failed (an interrupted change, a file that could not be read):
        // unknown, an attachment as much as a note.
        if (c.broken || files.length !== 1 || !f || notKnown.get(f.path, f.path)) {
          v = worse(v, PRIVACY_CODE.unknown);
          continue;
        }
        if (f.kind !== "note") {
          // An attachment: private in the Private folder; unknown for a PDF or picture, whose words
          // the answer holds and which never leaves (`staysHere`); public while a public note that
          // is not an answer links it; unknown otherwise.
          v = worse(
            v,
            inPrivateFolder(f.path)
              ? PRIVACY_CODE.private
              : !staysHere(f.path) && publicReferrer.get(f.path)
                ? PRIVACY_CODE.public
                : PRIVACY_CODE.unknown,
          );
          continue;
        }
        if (f.id === null || notKnown.get(f.path, f.path)) {
          v = worse(v, PRIVACY_CODE.unknown);
          continue;
        }
        const other = answerKey.get(pathKey(f.path));
        if (other !== undefined && other !== a.id) {
          // Another answer being worked out: its seed now, its final value through the worklist.
          v = worse(v, f.answer === 1 ? (f.own ?? PRIVACY_CODE.unknown) : PRIVACY_CODE.unknown);
          const by = citedBy.get(other);
          if (by) by.push(a.id);
          else citedBy.set(other, [a.id]);
        } else if (other === a.id) continue;
        else v = worse(v, f.private ?? PRIVACY_CODE.unknown);
      }
      value.set(a.id, v);
    }
    // Push stricter values along the cites until nothing changes: each answer's value only ever
    // gets stricter here, and has three possible values, so each is queued a bounded number of times.
    const queue = [...answers.keys()];
    while (queue.length > 0) {
      const id = queue.pop() as number;
      const v = value.get(id) as number;
      for (const by of citedBy.get(id) ?? []) {
        const was = value.get(by) as number;
        const now = worse(was, v);
        if (now !== was) {
          value.set(by, now);
          queue.push(by);
        }
      }
    }
    for (const [id, v] of value) this.#setPrivate(id, v);
  }

  /**
   * Change one note's privacy code, and have its folders counted again. True when the code changed.
   * With `rows` false the note's `pub` rows are left to the caller, who brings every moved note's
   * in step at once (`#notePubMany`) before the transaction ends.
   */
  #setPrivate(id: number, code: number, rows = true): boolean {
    const r = this.#sql("select folder, private from notes where id = ?").get(id) as
      | { folder: string; private: number }
      | undefined;
    if (!r || r.private === code) return false;
    this.#sql("update notes set private = ? where id = ?").run(code, id);
    // Your words for spelling follow at once: a restricted caller reads only rows marked public.
    if (rows) this.#notePub("id = ?", id);
    if ((r.private === 0) !== (code === 0)) {
      this.#dirty.add(r.folder);
      this.#touchLinkedFiles("id", id);
    }
    return true;
  }

  /**
   * Add to the numbers of a folder and every folder above it. The note counts, open tasks and last
   * change go to the public or the private side, so a public count never holds a private note.
   */
  #bump(
    folder: string,
    d: { entries?: number; notes?: number; tasks?: number; pub?: boolean; last?: number },
  ) {
    const side = d.pub === false ? 1 : 0;
    const notes = d.notes ?? 0;
    const tasks = d.tasks ?? 0;
    const last = d.last ?? 0;
    const up = this.#sql(
      `insert into folders(path, parent, name_key, entries, pub_notes, priv_notes, pub_tasks, priv_tasks, pub_last, priv_last)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict(path) do update set entries = entries + excluded.entries,
         pub_notes = pub_notes + excluded.pub_notes, priv_notes = priv_notes + excluded.priv_notes,
         pub_tasks = pub_tasks + excluded.pub_tasks, priv_tasks = priv_tasks + excluded.priv_tasks,
         pub_last = max(pub_last, excluded.pub_last), priv_last = max(priv_last, excluded.priv_last)`,
    );
    for (const p of folderChain(folder))
      up.run(
        p,
        p === "" ? null : folderOfPath(p),
        p === "" ? "" : nameKey(p.slice(p.lastIndexOf("/") + 1)),
        d.entries ?? 0,
        side === 0 ? notes : 0,
        side === 1 ? notes : 0,
        side === 0 ? tasks : 0,
        side === 1 ? tasks : 0,
        side === 0 ? last : 0,
        side === 1 ? last : 0,
      );
  }

  /** Work the numbers of the dirty folders, and the folders above them, out again from their notes. */
  #flushDirty() {
    this.#flushAnswers();
    this.#flushVis();
    if (this.#dirty.size === 0 || this.#bulk) {
      this.#dirty.clear();
      return;
    }
    const all = new Set<string>();
    for (const f of this.#dirty) for (const p of folderChain(f)) all.add(p);
    this.#dirty.clear();
    for (const p of all) this.#recount(p);
  }

  /** One folder's numbers from the notes in it and below it. */
  #recount(path: string) {
    const range = path === "" ? "" : "where (folder = ? or (folder >= ? and folder < ?))";
    const args = path === "" ? [] : [path, `${path}/`, `${path}0`];
    const rows = this.db
      .prepare(
        `select case when private = 0 and path not in (select path from failed union select path from held) then 0 else 1 end side, count(*) n, max(human_mtime) last,
           sum((select count(*) from tasks t where t.note = notes.id and t.done = 0)) open
         from notes ${range} group by side`,
      )
      .all(...args) as { side: number; n: number; last: number | null; open: number | null }[];
    const by = (side: number) => rows.find((r) => r.side === side);
    const files = (
      this.db
        .prepare(
          `select count(*) n from files ${path === "" ? "" : "where (folder = ? or (folder >= ? and folder < ?))"}`,
        )
        .get(...args) as { n: number }
    ).n;
    if (files === 0 && path !== "") {
      this.#sql("delete from folders where path = ?").run(path);
      return;
    }
    this.#sql(
      `insert into folders(path, parent, name_key, entries, pub_notes, priv_notes, pub_tasks, priv_tasks, pub_last, priv_last)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict(path) do update set entries = excluded.entries, pub_notes = excluded.pub_notes,
         priv_notes = excluded.priv_notes, pub_tasks = excluded.pub_tasks, priv_tasks = excluded.priv_tasks,
         pub_last = excluded.pub_last, priv_last = excluded.priv_last`,
    ).run(
      path,
      path === "" ? null : folderOfPath(path),
      path === "" ? "" : nameKey(path.slice(path.lastIndexOf("/") + 1)),
      files,
      by(0)?.n ?? 0,
      by(1)?.n ?? 0,
      by(0)?.open ?? 0,
      by(1)?.open ?? 0,
      by(0)?.last ?? 0,
      by(1)?.last ?? 0,
    );
  }

  /** Every folder's numbers, worked out once from the notes and files, as after a full build. */
  #rebuildFolders() {
    this.#sql("delete from folders").run();
    const acc = new Map<string, { entries: number; n: number[]; open: number[]; last: number[] }>();
    const at = (p: string) => {
      let a = acc.get(p);
      if (!a) {
        a = { entries: 0, n: [0, 0], open: [0, 0], last: [0, 0] };
        acc.set(p, a);
      }
      return a;
    };
    for (const r of this.#sql("select folder, count(*) n from files group by folder").all() as {
      folder: string;
      n: number;
    }[])
      for (const p of folderChain(r.folder)) at(p).entries += r.n;
    for (const r of this.#sql(
      `select folder, case when private = 0 and path not in (select path from failed union select path from held) then 0 else 1 end side, count(*) n, max(human_mtime) last,
         sum((select count(*) from tasks t where t.note = notes.id and t.done = 0)) open
       from notes group by folder, side`,
    ).all() as {
      folder: string;
      side: number;
      n: number;
      last: number | null;
      open: number | null;
    }[])
      for (const p of folderChain(r.folder)) {
        const a = at(p);
        a.n[r.side] = (a.n[r.side] ?? 0) + r.n;
        a.open[r.side] = (a.open[r.side] ?? 0) + (r.open ?? 0);
        a.last[r.side] = Math.max(a.last[r.side] ?? 0, r.last ?? 0);
      }
    const put = this.#sql(
      "insert into folders(path, parent, name_key, entries, pub_notes, priv_notes, pub_tasks, priv_tasks, pub_last, priv_last) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const [p, a] of acc)
      put.run(
        p,
        p === "" ? null : folderOfPath(p),
        p === "" ? "" : nameKey(p.slice(p.lastIndexOf("/") + 1)),
        a.entries,
        a.n[0],
        a.n[1],
        a.open[0],
        a.open[1],
        a.last[0],
        a.last[1],
      );
  }

  /** Work every folder's numbers out again from the notes and files; for a check, or after damage. */
  rebuildFolders(): void {
    this.db.transaction(() => {
      this.#rebuildFolders();
      this.#recomputeVis();
    })();
  }

  /** In SQL, a file `f` a note a public reader may see refers to, or (`free`) that no note refers to. */
  static #fileSeen(free: boolean): string {
    return `(lower(f.path) not like 'private/%' and pompom_stays_here(f.path) = 0 and f.path not in (select path from held) and ${
      free
        ? `not exists (select 1 from links l join notes n on n.id = l.src where l.dest = f.path and n.answer is null and ${COUNTS_AS_REFERRER})`
        : `exists (select 1 from links l join notes n on n.id = l.src
            where l.dest = f.path and n.private = 0 and n.answer is null and ${NOT_AGENTS} and n.path not in (select path from failed union select path from held))`
    })`;
  }

  /**
   * Have the folders above each changed file say again whether a file a public reader may see lies
   * below them. A file now seen marks every folder above it; one now hidden takes the mark away
   * from the folders it alone held up, looking below a folder only while it still has the mark.
   */
  #flushVis() {
    if (this.#visDirty.size === 0) return;
    const paths = [...this.#visDirty];
    this.#visDirty.clear();
    if (this.#bulk || this.#visDue) return;
    for (const path of paths) {
      const row = this.#sql("select folder from files where path = ? and kind = 'file'").get(
        path,
      ) as { folder: string } | undefined;
      const chain = folderChain(row?.folder ?? folderOfPath(path));
      for (const [col, free] of [
        ["pub_files", false],
        ["free_files", true],
      ] as const) {
        const seen = row
          ? this.#sql(`select ${SearchIndex.#fileSeen(free)} v from files f where f.path = ?`).get(
              path,
            )
          : undefined;
        if ((seen as { v: number } | undefined)?.v === 1) {
          const up = this.#sql(`update folders set ${col} = 1 where path = ? and ${col} = 0`);
          for (const p of chain) up.run(p);
          continue;
        }
        const get = this.#sql(`select ${col} v from folders where path = ?`);
        const set = this.#sql(`update folders set ${col} = 0 where path = ?`);
        const below = this.#sql(
          `select 1 from files f where f.kind = 'file' and (f.folder = ? or (f.folder >= ? and f.folder < ?))
           and ${SearchIndex.#fileSeen(free)} limit 1`,
        );
        for (const p of [...chain].reverse()) {
          if ((get.get(p) as { v: number } | undefined)?.v !== 1) break;
          if (below.get(p, `${p}/`, `${p}0`) !== undefined) break;
          set.run(p);
        }
      }
    }
  }

  /** Every folder's file marks, worked out from all the files: after a build, or for a check. */
  #recomputeVis() {
    this.#sql("update folders set pub_files = 0, free_files = 0").run();
    for (const [col, free] of [
      ["pub_files", false],
      ["free_files", true],
    ] as const) {
      const folders = new Set<string>();
      for (const r of this.#sql(
        `select distinct f.folder from files f where f.kind = 'file' and ${SearchIndex.#fileSeen(free)}`,
      ).all() as { folder: string }[])
        for (const p of folderChain(r.folder)) folders.add(p);
      const up = this.#sql(`update folders set ${col} = 1 where path = ?`);
      for (const p of folders) up.run(p);
    }
  }

  /** The origin recorded for a note: who made it, and whether you have written in it since. */
  origin(path: string): { creator: string | null; byYou: boolean } | undefined {
    const r = this.#sql(`select creator, ${this.#byYou} as byYou from origins where path = ?`).get(
      path,
    ) as { creator: string | null; byYou: number } | undefined;
    return r ? { creator: r.creator, byYou: r.byYou === 1 } : undefined;
  }

  /**
   * A note moved or renamed through Pompom keeps who made it: its origin goes to the new path, and
   * the old path's goes with the old file. Called before the move, so the index catching up with
   * it first cannot lose it. Returns whether a row was made at the new path, for `dropOrigin`.
   */
  carryOrigin(from: string, to: string): boolean {
    if (from === to || this.#sql("select 1 from origins where path = ?").get(to)) return false;
    return (
      this.#sql(
        `insert into origins select ?, creator, ${this.#byYou} from origins where path = ?`,
      ).run(to, from).changes > 0
    );
  }

  /** Take a carried origin back when the move it was made for did not happen. */
  dropOrigin(path: string): void {
    this.#sql("delete from origins where path = ?").run(path);
  }

  setOrigin(path: string, creator: string | null, byYou: boolean): void {
    this.#sql("insert or replace into origins values (?, ?, ?)").run(path, creator, byYou ? 1 : 0);
  }

  /** A PDF's text rows at a path, every generation, gone. */
  #dropPdfText(path: string) {
    const ids = this.#sql("select id from pdf_pages where path = ?").all(path) as { id: number }[];
    if (ids.length === 0 && !this.#sql("select 1 from pdf_docs where path = ?").get(path)) return;
    const del = this.#sql("delete from pdf_fts where rowid = ?");
    for (const { id } of ids) del.run(id);
    this.#sql("delete from pdf_pages where path = ?").run(path);
    this.#sql("delete from pdf_docs where path = ?").run(path);
    this.#bumpPdfRev();
  }

  /** Saved answers' cites under `key` marked broken: their file is gone from under them. */
  #breakCitesUnder(key: string) {
    this.#sql("update answer_cites set broken = 1 where k = ? or k_md = ?").run(key, key);
    this.#goneKeys.add(key);
  }

  /**
   * `continued`: the same note may go on under the same key (a move that changes only case); the
   * caller checks its bytes and breaks the cites if they differ.
   */
  #removeFile(path: string, continued = false) {
    if (this.#sql("delete from failed where path = ?").run(path).changes > 0) this.#dirtyOf(path);
    const row = this.#noteRow(path);
    if (row) {
      for (const a of JSON.parse(row.aliases) as string[]) this.#touch(LinkResolver.keyOf(a));
      this.#removeNoteRows(row.id);
      // A note that clashed with this one by name is now alone: it is classified again.
      for (const other of this.#sql(
        "select id, path, tags, held, tags_sure from notes where path_key = ?",
      ).all(pathKey(path)) as {
        id: number;
        path: string;
        tags: string;
        held: string | null;
        tags_sure: number;
      }[]) {
        this.#setOwn(
          other.id,
          this.#privacyCode(other.path, storedPrivacyTags(other), this.#policy),
        );
      }
    }
    // A file gone from under a saved answer's cite: that cite stays unknown, even if a file
    // appears at the path again, until the answer itself is written again (docs/answer-privacy-plan.md,
    // section 2, "A source replaced at the same path").
    const key = pathKey(path);
    if (!continued) this.#breakCitesUnder(key);
    this.#citeDirty.add(key);
    this.#touch(LinkResolver.keyOf(path));
    this.#touch(`dest:${path}`);
    this.#sql("delete from origins where path = ?").run(path);
    this.#dropPdfText(path);
    if (!/\.md$/i.test(path) && !this.#bulk) this.#visDirty.add(path);
    if (this.#sql("delete from files where path = ?").run(path).changes > 0 && !this.#bulk) {
      for (const p of folderChain(folderOfPath(path)))
        this.#sql("update folders set entries = entries - 1 where path = ?").run(p);
      this.#sql("delete from folders where entries <= 0 and path != ''").run();
    }
    this.#resolverOps.push((r) => r.removeFile(path));
    this.#resolverPaths.push(path);
  }

  /** Record a file's row, and count it in its folders if it is new. */
  #putFile(f: VaultFile, kind: "note" | "file", before: boolean) {
    const folder = folderOfPath(f.path);
    // Every file seen again has no hash until the job hashes it: size and time can be put back by
    // anyone, so they never vouch for the bytes (Codex review of merge 1b, finding 2). One seen with
    // the size and time its row holds (a tag, a sync tool or Keep touching it) keeps its PDF text
    // while it waits, and the job, finding the same hash, gives it back without copying it again
    // (Claude review of 1b, finding 2); until then its pages are not searched, and a private one
    // holds the quotation check. Otherwise its old text goes.
    const had =
      kind === "file"
        ? (this.#sql("select size, mtime, kind from files where path = ?").get(f.path) as
            | { size: number; mtime: number; kind: string }
            | undefined)
        : undefined;
    const same = had?.kind === "file" && had.size === f.size && had.mtime === f.mtimeMs;
    this.#sql(
      // `seen`: a new random number each time the row is written, within JavaScript's exact integers.
      "insert or replace into files(path, size, mtime, kind, folder, ftype, hash, seen, path_key, name_key) values (?, ?, ?, ?, ?, ?, ?, abs(random() % 9007199254740991), ?, ?)",
    ).run(
      f.path,
      f.size,
      f.mtimeMs,
      kind,
      folder,
      fileType(f.path),
      null,
      pathKey(f.path),
      fileNameKey(f.path),
    );
    // A file new under a key a saved answer cites: the answer is worked out again.
    if (!before) this.#citeDirty.add(pathKey(f.path));
    if (kind === "file" && !same) this.#dropPdfText(f.path);
    if (!before && !this.#bulk) this.#bump(folder, { entries: 1 });
    if (!before && kind === "file" && !this.#bulk) this.#visDirty.add(f.path);
  }

  /** Read, parse and store one file. Throws if it cannot be read; the caller's savepoint undoes it. */
  #indexFile(f: VaultFile) {
    const isNote = f.path.toLowerCase().endsWith(".md");
    this.#sql("delete from records_missed where path = ?").run(f.path);
    const before = this.#sql("select 1 from files where path = ?").get(f.path);
    if (!before) this.#touch(LinkResolver.keyOf(f.path));
    if (!isNote) {
      this.#putFile(f, "file", before !== undefined);
      this.#resolverOps.push((r) => r.addFile(f.path));
      this.#resolverPaths.push(f.path);
      return;
    }
    // Exact: a folder swapped for a link since the file was listed fails here, and is not indexed.
    const source = this.vault.readExact(f.path).toString("utf8");
    const note = parseNote(f.path, source);
    const old = this.#noteRow(f.path);
    const oldAliases: string[] = old ? JSON.parse(old.aliases) : [];
    // A saved answer's broken cites stay broken through any write that keeps them as they were: an
    // edit of its words, or a rewrite of its other links (docs/answer-privacy-plan.md, section 2).
    // Kept by the cite as written, so a cite Pompom's rename rewrote (a change of case among them)
    // is bound afresh.
    const movedFrom = old ? undefined : this.#moves.get(f.path);
    let broken = old
      ? this.#brokenCites(old.id)
      : movedFrom !== undefined
        ? this.#movedBroken.get(movedFrom)
        : undefined;
    // Moved in the same sync as a file it cites went, whichever was removed first: the answer's
    // old rows may be gone before that file's removal marked them (Codex recheck 2, #1).
    if (movedFrom !== undefined)
      for (const c of answerOf(note)?.cites ?? [])
        if (c && (this.#goneKeys.has(pathKey(c)) || this.#goneKeys.has(pathKey(`${c}.md`))))
          broken = new Set([...(broken ?? []), c]);
    const owed = this.#owedCites(f.path);
    if (owed.length > 0) broken = new Set([...(broken ?? []), ...owed]);
    if (old) this.#removeNoteRows(old.id, true);
    const carried = this.#movedOrigins.get(f.path);
    if (carried)
      this.#sql("insert or replace into origins values (?, ?, ?)").run(
        f.path,
        carried.creator,
        carried.byYou,
      );
    for (const a of [...oldAliases, ...note.aliases]) this.#touch(LinkResolver.keyOf(a));
    this.#touch(`dest:${f.path}`);
    this.#writeNote(
      note,
      f,
      old?.id ?? this.#moves.get(f.path),
      old?.human_mtime ?? 0,
      old?.private,
      createHash("sha256").update(source).digest("hex"),
      source,
      broken,
      old !== undefined,
    );
    // Size and time are recorded last, so a file that failed is read again next time.
    this.#putFile(f, "note", before !== undefined);
    this.#resolverOps.push((r) => {
      r.removeNote(f.path);
      r.addFile(f.path);
      r.addNote(note);
    });
    this.#resolverPaths.push(f.path);
  }

  #writeNote(
    note: ParsedNote,
    f: VaultFile,
    reuseId?: number,
    keptHuman = 0,
    oldPrivate?: number,
    hash = "",
    source = "",
    /** Cites, as written, marked broken before this write: kept broken. */
    broken?: Set<string>,
    /** The note's spelling rows were kept (`#removeNoteRows(reuseId, true)`): bring them up to date. */
    spellKept = false,
  ) {
    const folder = note.path.includes("/") ? note.path.slice(0, note.path.lastIndexOf("/")) : "";
    // Tags from broken properties, or a parser fallback, cannot be trusted: the note is unknown.
    const sure = note.propertyError || !note.tagsComplete ? 0 : 1;
    const own = this.#privacyCode(note.path, sure ? privacyTags(note) : null, this.#policy);
    const answer = answerOf(note);
    // A saved answer is written unknown (or private, by its own place and tags) until its sources
    // are worked out at a full build's end; a build cut short leaves it unknown, never public,
    // until the next sync works every answer out (see `sync`). Outside a full build its sources
    // are worked out in this same transaction, so a note already indexed keeps the code it had
    // meanwhile: an edit of a public answer does not count it out and back in, which would have
    // its folders, the vault's root among them, counted again at every save (Codex recheck #1).
    const isPrivate =
      answer && own === PRIVACY_CODE.public
        ? !this.#bulk && oldPrivate !== undefined
          ? oldPrivate
          : PRIVACY_CODE.unknown
        : own;
    // Another note whose name differs only in case or Unicode form: both are unknown until one is
    // renamed (see #privacyCode), so the one already indexed is marked too.
    if (own === PRIVACY_CODE.unknown && this.#clashes(note.path))
      for (const o of this.#sql("select id from notes where path_key = ?").all(
        pathKey(note.path),
      ) as { id: number }[])
        this.#setOwn(o.id, PRIVACY_CODE.unknown);
    // The time of the last change by you or an agent: Pompom's own upkeep does not move it, and
    // nor does a file written by another app or one with no record of who wrote it.
    const author = this.#lastAuthor(note.path)?.toLowerCase();
    const byYouOrAnAgent = author != null && author !== "pompom" && author !== "another app";
    const human = byYouOrAnAgent ? f.mtimeMs : keptHuman;
    const info = this.db
      .prepare(
        "insert into notes(id, path, title, icon, folder, mtime, size, fingerprint, note_id, private, tags_sure, aliases, headings, block_ids, tags, props, path_key, name_key, human_mtime, hash, dates, day, link_key, own, answer, held) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        reuseId ?? null,
        note.path,
        note.title,
        note.icon ?? null,
        folder,
        f.mtimeMs,
        f.size,
        note.fingerprint,
        note.id ?? null,
        isPrivate,
        sure,
        JSON.stringify(note.aliases),
        JSON.stringify(note.headings.map((h) => [h.level, h.text])),
        JSON.stringify(note.blockIds),
        JSON.stringify(note.tags),
        note.propertyText,
        pathKey(note.path),
        nameKey(note.title),
        human,
        hash,
        propertyDates(note.properties),
        dayOfPath(note.path) ?? null,
        linkKeyOf(note.path),
        own,
        answer === null ? null : answer.ok ? 1 : 0,
        note.held.length ? JSON.stringify(note.held) : null,
      );
    const id = Number(info.lastInsertRowid);
    if (answer) {
      const put = this.#sql(
        "insert into answer_cites(note, pos, k, k_md, broken, cite) values (?, ?, ?, ?, ?, ?)",
      );
      for (const [pos, c] of answer.cites.entries())
        put.run(
          id,
          pos,
          c ? pathKey(c) : "",
          c ? pathKey(`${c}.md`) : "",
          c && broken?.has(c) ? 1 : 0,
          c ?? "",
        );
    }
    // Answers citing this note, and this note if it is one, are worked out again.
    this.#citeDirty.add(pathKey(note.path));
    if (!this.#bulk)
      this.#bump(folder, {
        notes: 1,
        tasks: note.tasks.filter((t) => !t.done).length,
        pub: isPrivate === PRIVACY_CODE.public,
        last: human,
      });
    // An edit that put the note on the other side (a tag added or taken away) leaves the old side's
    // last change out of date: the folders are counted again.
    if (oldPrivate !== undefined && (oldPrivate === 0) !== (isPrivate === 0))
      this.#dirty.add(folder);
    // An edit that lowered the note's time (an editor setting it back) leaves the folders' latest
    // change too high, as they only ever keep the larger: counted again, as a rebuild would.
    if (human < keptHuman) this.#dirty.add(folder);
    this.#noteOrigin(note.path);

    const nameIns = this.#sql("insert into names(key, note) values (?, ?)");
    // Names a note is found by exactly: its title, its aliases, and its path without `.md`.
    for (const n of new Set(
      [note.title, ...note.aliases, note.path.replace(/\.md$/i, "")].map((x) =>
        x.normalize("NFC").toLowerCase(),
      ),
    ))
      nameIns.run(n, id);
    // Its aliases alone, as the resolver keys them, for a restricted reader; `pub` set by `#notePub`.
    const aliasIns = this.#sql("insert or ignore into note_aliases(note, key) values (?, ?)");
    for (const k of aliasKeys(note.aliases)) aliasIns.run(id, k);

    // Paragraphs: only those whose text, place or heading changed are written; the rest stay.
    const existing = new Map(
      (
        this.#sql("select pos, hash, heading_path, line, block_id from paras where note = ?").all(
          id,
        ) as {
          pos: number;
          hash: string;
          heading_path: string;
          line: number;
          block_id: string | null;
        }[]
      ).map((r) => [r.pos, r]),
    );
    const paraPut = this.#sql(
      "insert or replace into paras(note, pos, text, heading_path, line, hash, block_id) values (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const p of note.paragraphs) {
      const e = existing.get(p.pos);
      const headingPath = JSON.stringify(p.headingPath);
      if (
        !e ||
        e.hash !== p.hash ||
        e.heading_path !== headingPath ||
        e.line !== p.line ||
        e.block_id !== (p.blockId ?? null)
      ) {
        paraPut.run(id, p.pos, p.text, headingPath, p.line, p.hash, p.blockId ?? null);
      }
    }
    this.#sql("delete from paras where note = ? and pos >= ?").run(id, note.paragraphs.length);

    // Its tables, read from the tree just parsed (the text parseNote read), when it has any.
    const text = source.normalize("NFC").replace(/\r\n?/g, "\n");
    if (TABLE_DELIMITER.test(text)) {
      const tablePut = this.#sql(
        "insert into note_tables(note, idx, line, heading, columns, rows) values (?, ?, ?, ?, ?, ?)",
      );
      for (const t of tableRecords(text, note.tree))
        tablePut.run(id, t.index, t.firstLine, t.heading, JSON.stringify(t.columns), t.rows.length);
    }

    const taskIns = this.#sql("insert into tasks(note, line, text, done) values (?, ?, ?, ?)");
    for (const t of note.tasks) taskIns.run(id, t.line, t.text, t.done ? 1 : 0);

    const linkIns = this.#sql(
      "insert into links(src, raw, target, anchor, display, embed, source, line, key) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const l of note.links)
      linkIns.run(
        id,
        l.raw,
        l.target,
        l.anchor ?? null,
        l.display ?? null,
        l.embed ? 1 : 0,
        l.source,
        l.line,
        LinkResolver.keyOf(l.source === "markdown" ? decodeUrlPath(l.target) : l.target),
      );
    // Files the note's page reaches by raw HTML or by a reference (hunt P): rows like a Markdown
    // picture's, so whatever asks which notes refer to a file, privacy first, counts this note
    // among them. The renderer itself says which (render.ts, drawnFiles); its Markdown links are
    // already rows.
    if (note.drawsMore && source) {
      // By the whole address as the resolver reads it, never the last name alone: `A/p.csv` and
      // `B/p.csv` are two files, and one left out would be a file no note refers to, which is public.
      const key = (target: string, embed: boolean) =>
        `${embed ? 1 : 0} ${decodeUrlPath(target).trim()}`;
      const rows = new Set(
        note.links.filter((l) => l.source === "markdown").map((l) => key(l.target, l.embed)),
      );
      for (const s of drawnFiles(note.path, source))
        if (!rows.has(key(s.target, s.embed))) {
          rows.add(key(s.target, s.embed));
          linkIns.run(
            id,
            s.target,
            s.target,
            null,
            null,
            s.embed ? 1 : 0,
            "markdown",
            s.line,
            LinkResolver.keyOf(decodeUrlPath(s.target)),
          );
        }
    }

    const values = docValues({
      title: note.title,
      aliases: note.aliases,
      folder,
      tags: note.tags,
      headings: note.headings.map((h) => [h.level, h.text]),
      paragraphs: note.paragraphs.map((p) => p.text),
      props: note.propertyText,
    });
    this.db
      .prepare(
        `insert into doc_fts(rowid, ${DOC_COLUMNS.join(", ")}) values (?, ${DOC_COLUMNS.map(() => "?").join(", ")})`,
      )
      .run(id, ...values);
    if (this.emoji)
      this.#putEmoji(id, {
        title: note.title,
        icon: note.icon ?? null,
        aliases: note.aliases,
        folder,
        tags: note.tags,
        headings: note.headings.map((h) => [h.level, h.text]),
        paragraphs: note.paragraphs.map((p) => p.text),
        props: "",
      });
    else if (
      note.icon ||
      [note.title, ...note.aliases, ...note.headings.map((h) => h.text)].some(mayHoldEmoji) ||
      note.paragraphs.some((p) => mayHoldEmoji(p.text))
    )
      this.#emojiIncomplete();

    const titles = [note.title, ...note.aliases].join("\n");
    const body = note.paragraphs.map((p) => p.text).join("\n");
    const vocabIns = this.#sql("insert or ignore into vocab(w, notes) values (?, 0)");
    const vocabInc = this.#sql("update vocab set notes = notes + 1 where w = ?");
    const keyIns = this.#sql("insert or ignore into typo_keys(k, w) values (?, ?)");
    for (const w of new Set(typoWords(`${titles}\n${body}`))) {
      if (vocabIns.run(w).changes) for (const k of keysFor(w)) keyIns.run(k, w);
      vocabInc.run(w);
    }
    // Your words for spelling, per note: whoever asks, they are added up over the notes that caller
    // may see, through this note's privacy as it stands then (docs/spelling-plan.md, section 6).
    const spellIns = this.#sql(
      "insert into spell_words(note, wk, wp, w, uses, mid, named, pub) values (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    // Your emoji, per note, for the picker's recent and frequent row (docs/emoji-plan.md, section 4).
    if (this.emoji) this.#putEmojiUses(id, note, source, isPrivate === PRIVACY_CODE.public);
    // The rows kept from the note's last reading: each word as it was is left, a changed one
    // updated, a new one added and a gone one deleted, so the totals' triggers see only changes.
    // `pub` is left to `#notePub` below, which works it out for every row of the note.
    type SpellRow = { wk: string; wp: string; w: string; uses: number; mid: number; named: number };
    const kept = new Map<string, SpellRow>();
    if (spellKept)
      for (const r of this.#sql(
        "select wk, wp, w, uses, mid, named from spell_words where note = ?",
      ).all(id) as SpellRow[])
        kept.set(r.wk, r);
    const spellUpd = this.#sql(
      "update spell_words set wp = ?, w = ?, uses = ?, mid = ?, named = ? where note = ? and wk = ?",
    );
    for (const w of noteWords(note, source)) {
      const had = kept.get(w.key);
      const wp = plainKey(w.key);
      const named = w.named ? 1 : 0;
      if (had) {
        kept.delete(w.key);
        if (
          had.wp !== wp ||
          had.w !== w.word ||
          had.uses !== w.uses ||
          had.mid !== w.mid ||
          had.named !== named
        )
          spellUpd.run(wp, w.word, w.uses, w.mid, named, id, w.key);
      } else
        spellIns.run(
          id,
          w.key,
          wp,
          w.word,
          w.uses,
          w.mid,
          named,
          isPrivate === PRIVACY_CODE.public ? 1 : 0,
        );
    }
    const spellDel = this.#sql("delete from spell_words where note = ? and wk = ?");
    for (const wk of kept.keys()) spellDel.run(id, wk);
    this.#writeFacts(id, note);
    this.#notePub("id = ?", id);
  }

  /**
   * Bring the cached resolver up to date for files another connection changed, such as the
   * indexing worker. Reads only those files' rows.
   */
  refreshNames(paths: string[]): void {
    this.#namesGeneration++;
    this.#namesMoved(paths);
    const r = this.#resolver;
    if (!r) return;
    const fileRow = this.#sql("select kind from files where path = ?");
    const noteRow = this.#sql("select aliases, headings, block_ids from notes where path = ?");
    for (const path of paths) {
      r.removeFile(path);
      const f = fileRow.get(path) as { kind: string } | undefined;
      if (!f) continue;
      r.addFile(path);
      const n = noteRow.get(path) as
        | { aliases: string; headings: string; block_ids: string }
        | undefined;
      if (n) {
        r.addNote({
          path,
          aliases: JSON.parse(n.aliases),
          headings: (JSON.parse(n.headings) as [number, string][]).map(([level, text]) => ({
            level,
            text,
            line: 0,
          })),
          blockIds: JSON.parse(n.block_ids),
        });
      }
    }
  }

  /** Forget the cached resolver; it is rebuilt from the index on next use. */
  resetResolver(): void {
    this.#namesGeneration++;
    this.#allNamesMoved();
    this.#resolver = undefined;
  }

  /** Every file and every note's names, as the resolver is built from: for planning a move. */
  nameData(): { files: string[]; notes: NoteNames[] } {
    const files = (this.#sql("select path from files").all() as { path: string }[]).map(
      (r) => r.path,
    );
    const notes = (
      this.#sql("select path, aliases, headings, block_ids from notes").all() as {
        path: string;
        aliases: string;
        headings: string;
        block_ids: string;
      }[]
    ).map(
      (r): NoteNames => ({
        path: r.path,
        aliases: JSON.parse(r.aliases),
        headings: (JSON.parse(r.headings) as [number, string][]).map(([level, text]) => ({
          level,
          text,
          line: 0,
        })),
        blockIds: JSON.parse(r.block_ids),
      }),
    );
    return { files, notes };
  }

  /** Notes with a link whose target name is one of `keys`, or that reaches `dest`. */
  linkSources(keys: string[], dest: string): string[] {
    const marks = keys.map(() => "?").join(", ");
    return (
      this.db
        .prepare(
          `select distinct n.path as path from links l join notes n on n.id = l.src where l.key in (${marks}) or l.dest = ?`,
        )
        .all(...keys, dest) as { path: string }[]
    ).map((r) => r.path);
  }

  /** The same for many names and many destinations, in batches the database can take. */
  linkSourcesMany(keys: string[], dests: string[]): string[] {
    const out = new Set<string>();
    const batch = 400;
    for (let i = 0; i < Math.max(keys.length, dests.length, 1); i += batch) {
      const ks = keys.slice(i, i + batch);
      const ds = dests.slice(i, i + batch);
      const kMarks = ks.map(() => "?").join(", ") || "null";
      const dMarks = ds.map(() => "?").join(", ") || "null";
      const rows = this.db
        .prepare(
          `select distinct n.path as path from links l join notes n on n.id = l.src where l.key in (${kMarks}) or l.dest in (${dMarks})`,
        )
        .all(...ks, ...ds) as { path: string }[];
      for (const r of rows) out.add(r.path);
    }
    return [...out];
  }

  /** The link resolver, built from the index on first use and kept up to date after. */
  resolver(): LinkResolver {
    if (!this.#resolver) {
      this.#resolverAt = this.db.pragma("data_version", { simple: true }) as number;
      this.#resolver = this.#resolverOf();
    }
    return this.#resolver;
  }

  /**
   * Drop the cached resolver if another connection has committed since it was built: the indexing
   * worker's changes reach it only once the server is told (`refreshNames`), and what is about to
   * leave Pompom is judged by the names as they are committed now.
   */
  catchUpNames(): void {
    if (!this.#resolver) return;
    if (this.db.pragma("data_version", { simple: true }) === this.#resolverAt) return;
    this.#resolver = undefined;
    this.#namesGeneration++;
    this.#allNamesMoved();
  }

  /**
   * The links as they will resolve once `gone` is trashed: a link by name that reached a file gone
   * finds a namesake left, and one by its whole path reaches nothing (Codex's review of
   * c-agents-moves, 7 December 2026). Built afresh, never kept.
   */
  resolverWithout(gone: ReadonlySet<string>): LinkResolver {
    return this.#resolverOf(gone);
  }

  #resolverOf(gone?: ReadonlySet<string>): LinkResolver {
    {
      const files = (this.#sql("select path from files").all() as { path: string }[])
        .map((r) => r.path)
        .filter((p) => !gone?.has(p));
      const notes = (
        this.#sql("select path, aliases, headings, block_ids from notes").all() as {
          path: string;
          aliases: string;
          headings: string;
          block_ids: string;
        }[]
      ).map(
        (r): NoteNames => ({
          path: r.path,
          aliases: JSON.parse(r.aliases),
          headings: (JSON.parse(r.headings) as [number, string][]).map(([level, text]) => ({
            level,
            text,
            line: 0,
          })),
          blockIds: JSON.parse(r.block_ids),
        }),
      );
      return new LinkResolver(files, gone ? notes.filter((n) => !gone.has(n.path)) : notes);
    }
  }

  /**
   * Resolve again the links a change can affect, as recorded in `pending_relink`: links whose target
   * name appeared or went, links into a changed note (its headings or blocks may differ), and the
   * links of a changed note. The record is cleared in the same transaction as the updates.
   */
  /**
   * `only`: the keys a save between two slices of a whole check touched (Part D). The rest of
   * `pending_relink`, which the check's slices fill, is left for the check's end, so a save never
   * pays for relinking a half-read build.
   */
  #relink(only?: Set<string>) {
    const pending = (this.#sql("select key from pending_relink").all() as { key: string }[])
      .map((r) => r.key)
      .filter((k) => !only || only.has(k));
    if (pending.length === 0) return;
    const resolver = this.resolver();
    const keys = pending.filter((k) => !k.startsWith("dest:"));
    const dests = pending.filter((k) => k.startsWith("dest:")).map((k) => k.slice(5));
    type Row = {
      rowid: number;
      src: number;
      raw: string;
      target: string;
      anchor: string | null;
      display: string | null;
      embed: number;
      source: string;
      line: number;
      dest: string | null;
    };
    const rows = new Map<number, Row>();
    const pick = (sql: string, values: string[]) => {
      for (let i = 0; i < values.length; i += 500) {
        const chunk = values.slice(i, i + 500);
        for (const r of this.db
          .prepare(sql.replace("(?)", `(${chunk.map(() => "?").join(", ")})`))
          .all(...chunk) as Row[])
          rows.set(r.rowid, r);
      }
    };
    const cols = "rowid, src, raw, target, anchor, display, embed, source, line, dest";
    pick(`select ${cols} from links where key in (?)`, keys);
    pick(`select ${cols} from links where dest in (?)`, dests);
    pick(`select ${cols} from links where src in (select id from notes where path in (?))`, dests);
    const pathOf = this.#sql("select path from notes where id = ?");
    const update = this.#sql("update links set dest = ?, status = ?, reason = ? where rowid = ?");
    this.db.transaction(() => {
      for (const r of rows.values()) {
        const from = (pathOf.get(r.src) as { path: string } | undefined)?.path;
        if (!from) continue;
        const resolved = resolver.resolve(
          {
            raw: r.raw,
            target: r.target,
            embed: r.embed === 1,
            source: r.source as "body",
            line: r.line,
            ...(r.anchor ? { anchor: r.anchor } : {}),
            ...(r.display !== null ? { display: r.display } : {}),
          },
          from,
        );
        update.run(resolved.to, resolved.status, resolved.reason ?? null, r.rowid);
        if (resolved.to !== r.dest)
          for (const d of [resolved.to, r.dest])
            if (d && !/\.md$/i.test(d)) {
              // An attachment's referrers changed: the answers citing it are worked out again.
              this.#citeDirty.add(pathKey(d));
              if (!this.#visDue) this.#visDirty.add(d);
            }
      }
      if (only) {
        const del = this.#sql("delete from pending_relink where key = ?");
        for (const k of pending) del.run(k);
      } else this.#sql("delete from pending_relink").run();
      this.#flushAnswers();
      this.#flushVis();
      this.#bumpRev();
    })();
  }
}
