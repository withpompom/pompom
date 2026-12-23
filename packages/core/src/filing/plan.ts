// "File my days": what would be suggested, and why (docs/night-filing-plan.md, sections 5, 10 and
// 13). Reads the daily notes up to today, within the days looked back, and offers each passage not
// yet considered for the one note it is most about, by signals 1 to 3. Writes nothing to the vault;
// `file run` only remembers what it showed, so an answer can be bound to it.
import { createHash } from "node:crypto";
import { parseNote, propertiesOnly, titleOf } from "../markdown/parse.ts";
import { classifyNote, type Privacy, type PrivacyPolicy } from "../privacy/classify.ts";
import { textHash } from "../related/read.ts";
import { nameKey, type SearchIndex } from "../search/store.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { isGuidelines } from "../vault/guidelines.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { newBlockId } from "./anchors.ts";
import { FILE_TASKS } from "./feature.ts";
import {
  judge,
  type MeaningCandidate,
  type MeaningCut,
  type MeaningVerdict,
  meaningEligible,
  type NoteLang,
  noteLang,
  type PassageLang,
  passageLang,
} from "./meaning.ts";
import { type Passage, passagesOf } from "./passages.ts";
import { dayHeading, entryLine, sectionOf } from "./section.ts";
import {
  because,
  becauseAll,
  type Candidate,
  destinationsOf,
  shortNamesIn,
  type Topics,
  topicWords,
} from "./signals.ts";
import { changedByAThird, type FilingStore, passageKey, type Shown, shapeOf } from "./store.ts";

export interface FilingDeps {
  index: SearchIndex;
  writer: VaultWriter;
  policy: PrivacyPolicy;
  store: FilingStore;
  /** Filing by meaning, when its switch is on and its model is here (docs/filing-meaning-plan.md). */
  meaning?: FilingMeaning;
}

/**
 * What filing by meaning needs from search by meaning: a passage's candidates from its stored
 * vectors (undefined when they are not read yet, so nothing is offered), the cut-off for its
 * language, and whether the vault's meaning is fully read.
 */
export interface FilingMeaning {
  candidates(text: string, skip: Iterable<string>): MeaningCandidate[] | undefined;
  /** Whether any direction from this passage language is on. */
  on(lang: PassageLang): boolean;
  /** The cut-off for a passage of this language into a note of that one. */
  cut(lang: PassageLang, into: NoteLang): MeaningCut | undefined;
  /** Whether every note that may receive is read as it is now, asked with the look's own rule. */
  complete(receives: (path: string) => boolean): boolean;
}

/**
 * At most this many passages are asked of meaning's finder in one look, newest days first; the rest
 * on Look again. Answers already kept are only looked up, and do not count.
 */
export const MEANING_PER_LOOK = 100;

/** At most this many Maybes on a card, after everything links, tags and names found. */
export const MAYBES_PER_CARD = 5;

/** The pairing's destination when the user leaves a Maybe in the day: every meaning offer, not one note. */
export const BY_MEANING = "~meaning";

/** What a Maybe says of itself. */
export const MAYBE_BECAUSE = "Maybe: close in meaning";

export interface Suggestion {
  id: string;
  day: string;
  /** The daily note's path. */
  from: string;
  pos: number;
  line: number;
  kind: Passage["kind"];
  task: boolean;
  text: string;
  to: string;
  because: string;
  /** Up to two more notes it could also go into, offered unticked, each with its own id to tick. */
  also: Array<{ id: string; to: string; because: string; oneByOne?: true }>;
  /**
   * Not sure enough to go with the others in one press: shown in Choose one by one for its own
   * answer, never counted in Echo in N notes (Day-first plan, item 13; a link with too little
   * topical support, 23 November 2026).
   */
  oneByOne?: true;
  /** The anchor: the id the passage has, or the one it would be given. */
  anchor: { id: string; added: boolean };
  /** The line to be added in the topic note. */
  entry: string;
  /** Where it will appear there (plan item 2). */
  place: Place;
  /** Whether anything in it is private: the passage's day or the note it goes into. */
  private: boolean;
  /** Found by meaning alone: a Maybe, never in File all (docs/filing-meaning-plan.md, 2.8). */
  maybe?: true;
  /**
   * A Maybe's evidence: the start of the closest passage in the receiving note, read from the note
   * as it is now (second-hand text: private when the note is).
   */
  evidence?: string;
}

/**
 * Where a passage would appear in its note (docs/where-it-belongs-plan.md, item 2): in a new
 * "Echoes from your daily notes" section at the note's end, at the top of the section (the section is
 * latest day first, so a day later than every other comes first), or further down under its day;
 * with the day's heading and whether that heading is new.
 */
export interface Place {
  where: "new section" | "top" | "below";
  heading: string;
  newHeading: boolean;
  /** The day headings either side of it in the section, for the preview: dates only, never words. */
  above?: string;
  below?: string;
}

/** Where a passage of `day` goes in a note whose section stands as `section`. */
export function placeOf(section: ReturnType<typeof sectionOf>, day: string): Place {
  const heading = dayHeading(day);
  if (section.kind !== "owned") return { where: "new section", heading, newHeading: true };
  const has = section.days.some((d) => d.heading === heading);
  // Written again latest day first: a day no earlier than any other is the section's first.
  const top = section.placed.every((p) => p.day === undefined || p.day <= day);
  const days = [...new Set(section.placed.map((p) => p.day).filter((d) => d !== undefined))];
  const later = days.filter((d) => d > day).sort();
  const earlier = days.filter((d) => d < day).sort();
  return {
    where: top ? "top" : "below",
    heading,
    newHeading: !has,
    ...(later.length ? { above: dayHeading(later[0] as string) } : {}),
    ...(earlier.length ? { below: dayHeading(earlier.at(-1) as string) } : {}),
  };
}

export interface Question {
  day: string;
  from: string;
  pos: number;
  line: number;
  text: string;
  /** One short reason for all its notes, as every item on the card gives one. */
  because: string;
  /** Equally likely notes: Pompom asks rather than pick one. Each answer has its own id. */
  choices: Array<{ id: string; to: string; because: string }>;
  private: boolean;
}

export interface FilingPlan {
  suggestions: Suggestion[];
  questions: Question[];
  /** Passages that cannot be filed until a duplicate block id in their day is repaired. */
  repairs: Array<{ from: string; id: string; line: number }>;
  /** Days read. */
  days: string[];
  /** Earlier days with passages, not looked at: Pompom asks before reading them. */
  earlier: number;
  /**
   * Passages with nowhere new to go because a note already shows them: the empty card says so
   * rather than "nothing" (bug, 24 November 2026).
   */
  showing: number;
  /** A note's name too short to find a home alone, mentioned by a passage that found none. */
  shortName?: string;
}

const DAY_FILE = /^Daily\/\d{4}-\d{2}-\d{2}\.md$/;

/** The day before or after `day` (YYYY-MM-DD) by `n` days. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The daily notes up to and including `today`, newest last; and how many are older than `since`. */
export function dailyNotes(
  index: SearchIndex,
  today: string,
  since: string,
): { days: string[]; earlier: number } {
  const rows = index.db
    .prepare("select path from notes where folder = 'Daily' order by path")
    .all() as { path: string }[];
  const all = rows
    .map((r) => r.path)
    .filter(
      (p) => DAY_FILE.test(p) && dayOfPath(p) !== undefined && (dayOfPath(p) as string) <= today,
    );
  const days = all.filter((p) => (dayOfPath(p) as string) >= since);
  return { days, earlier: all.length - days.length };
}

/** Notes nobody may file into, whoever made them (section 5). */
function neverReceives(path: string): boolean {
  if (!/\.md$/i.test(path) || DAY_FILE.test(path)) return true;
  if (isGuidelines(path) || /^Private\/Guidelines\.md$/i.test(path)) return true;
  // A capture still in its Inbox, public or private (capture keeps a private one in Private/Inbox).
  // The Mac's disk ignores case, so `inbox/` is the same folder.
  if (/^(private\/)?inbox\//i.test(path)) return true;
  return false;
}

/**
 * Who may receive a filing, and how private each is: existing notes that are yours (no maker but
 * you, or written in by you since), never a daily note, the Guidelines, a capture still in Inbox or Private/Inbox.
 * A private passage goes only into a note known to be private.
 */
export function receivers(
  index: SearchIndex,
  /** A note's properties as written now; undefined if it cannot be read. */
  propertiesOf: (path: string) => Record<string, unknown> | undefined,
) {
  const cache = new Map<string, { ok: boolean; privacy: Privacy }>();
  const known = index.db.prepare("select 1 from notes where path = ?");
  return (path: string): { ok: boolean; privacy: Privacy } => {
    const had = cache.get(path);
    if (had) return had;
    let ok = !neverReceives(path) && known.get(path) !== undefined;
    const privacy = index.privacyOf(path) ?? "unknown";
    if (ok) {
      const props = propertiesOf(path);
      const origin = index.origin(path);
      const yours = (who: unknown) =>
        who === undefined || who === null || String(who).toLowerCase() === "you";
      // An agent's note becomes yours once you have written in it.
      if (!props) ok = false;
      else if (!(yours(props.created_by) && yours(origin?.creator)) && !origin?.byYou) ok = false;
    }
    const verdict = { ok, privacy };
    cache.set(path, verdict);
    return verdict;
  };
}

/** Signals' view of the index. */
export function topicsOf(
  index: SearchIndex,
  /** A note's text, for the words a link's support is read from; none when it cannot be read. */
  read: (path: string) => string | undefined,
): Topics {
  const resolver = index.resolver();
  const byName = index.db.prepare(
    "select n.path from names k join notes n on n.id = k.note where k.key = ?",
  );
  const names = index.db.prepare("select title, icon, aliases from notes where path = ?");
  const nameCache = new Map<string, string[]>();
  const wordCache = new Map<string, Set<string>>();
  return {
    resolve(target, from, markdown) {
      const r = resolver.resolveTarget(target, from, markdown);
      return r.status === "ok" && r.to ? r.to : undefined;
    },
    byName(key) {
      // Path-like keys (`Folder/Note`) are links, not names said in passing.
      if (key.includes("/")) return [];
      return (byName.all(nameKey(key)) as { path: string }[]).map((r) => r.path);
    },
    namesOf(path) {
      const had = nameCache.get(path);
      if (had) return had;
      const r = names.get(path) as
        | { title: string; icon: string | null; aliases: string }
        | undefined;
      const out = r ? [titleOf(path), ...(JSON.parse(r.aliases) as string[])] : [];
      nameCache.set(path, out);
      return out;
    },
    wordsOf(path) {
      const had = wordCache.get(path);
      if (had) return had;
      const out = topicWords(read(path) ?? "");
      wordCache.set(path, out);
      return out;
    },
  };
}

/** Block ids of each day that a note's body already embeds: covered passages (section 6). */
function coverage(index: SearchIndex, day: string): Map<string, Set<string>> {
  const rows = index.db
    .prepare(
      "select n.path as src, l.anchor as anchor from links l join notes n on n.id = l.src where l.dest = ? and l.embed = 1 and l.source = 'body' and l.anchor like '^%'",
    )
    .all(day) as { src: string; anchor: string }[];
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const id = r.anchor.slice(1);
    const set = out.get(id) ?? new Set<string>();
    set.add(r.src);
    out.set(id, set);
  }
  return out;
}

/** A note's durable identity: its `id` property, else its path (section 10). */
export function destKey(index: SearchIndex, path: string): string {
  const r = index.db.prepare("select note_id from notes where path = ?").get(path) as
    | { note_id: string | null }
    | undefined;
  return r?.note_id ? `id:${r.note_id}` : `path:${path}`;
}

export const suggestionId = (day: string, key: string, dest: string) =>
  createHash("sha256").update(`${day}\n${key}\n${dest}`).digest("hex").slice(0, 12);

/** A note the user named for a passage ("Another note…"): offered whatever the signals say. */
export interface Chosen {
  from: string;
  pos: number;
  to: string;
}

/** Every passage-and-note offered, main or not, with what was shown of it. */
export interface Offer {
  s: Suggestion;
  shown: Shown;
  /** The one note suggested; "also", a tied choice and a chosen note each need their own answer. */
  main: boolean;
}

/** What would be suggested for these days. Writes nothing. */
export function planFiling(
  d: FilingDeps,
  o: {
    today: string;
    now: number;
    lookBack: number;
    day?: string;
    chosen?: Chosen;
    /** Every Maybe of the day, past the card's five: answering checks them all as they stand. */
    allMaybes?: boolean;
  },
): FilingPlan & { shown: Shown[]; offers: Offer[] } {
  const { index, writer, policy, store } = d;
  const since = o.day ?? addDays(o.today, -(o.lookBack - 1));
  const { days, earlier } = o.day
    ? { days: DAY_FILE.test(`Daily/${o.day}.md`) ? [`Daily/${o.day}.md`] : [], earlier: 0 }
    : dailyNotes(index, o.today, since);
  const topics = topicsOf(index, (path) => writer.read(path)?.toString("utf8"));
  const receive = receivers(index, (path) => {
    const bytes = writer.read(path);
    // The property block alone: this is asked of every note in the vault (meaning's skip list).
    return bytes ? propertiesOnly(bytes.toString("utf8")) : undefined;
  });
  const title = (p: string) => titleOf(p);
  const suggestions: Suggestion[] = [];
  const questions: Question[] = [];
  const repairs: FilingPlan["repairs"] = [];
  const shown: Shown[] = [];
  const offers: Offer[] = [];
  const read: string[] = [];
  const now = o.now;
  const meaning = d.meaning;
  let maybes = 0;
  let showing = 0;
  let shortName: string | undefined;
  // Meaning's turn comes after every day is read, newest days first (section 1's order), so the
  // card's few Maybes are for the days nearest today.
  const byMeaning: { day: string; judge: () => void }[] = [];
  // Notes that can never take a filing, for meaning's finder to leave out before its shortlist:
  // every rule of who may receive, and for a private day every note not known to be private.
  const noteById = index.db.prepare("select path from notes where note_id = ?");
  const langs = new Map<string, NoteLang>();
  const langOfNote = (path: string): NoteLang => {
    let l = langs.get(path);
    if (!l) {
      l = noteLang(writer.read(path)?.toString("utf8") ?? "");
      langs.set(path, l);
    }
    return l;
  };
  const skips = new Map<boolean, string[]>();
  const skipFor = (dayPrivate: boolean) => {
    let out = skips.get(dayPrivate);
    if (!out) {
      out = [];
      for (const { path } of index.db.prepare("select path from notes").all() as {
        path: string;
      }[]) {
        const r = receive(path);
        if (!r.ok || (dayPrivate && r.privacy !== "private")) out.push(path);
      }
      skips.set(dayPrivate, out);
    }
    return out;
  };

  for (const from of days) {
    const bytes = writer.read(from);
    if (!bytes) continue;
    read.push(from);
    const text = bytes.toString("utf8");
    const dayHash = sha256(bytes);
    const day = dayOfPath(from) as string;
    // The day's privacy as it is now, and as the index has it: unknown, or either private, is private.
    const dayPrivacy = classifyNote(from, text, policy);
    const indexed = index.privacyOf(from);
    const dayPrivate = dayPrivacy !== "public" || indexed !== "public" || inPrivateFolder(from);
    const note = parseNote(from, text);
    const { passages, duplicateIds } = passagesOf(note, text);
    const covered = coverage(index, from);
    const pairs = store.pairsOf(from);
    const taken = new Set(note.blockIds);
    for (const p of passages) {
      if (p.task && !FILE_TASKS) continue;
      // A done task is not offered: it has done its work in the day (review, 21 November 2026).
      if (p.done) continue;
      if (p.blockId && duplicateIds.includes(p.blockId)) {
        repairs.push({ from, id: p.blockId, line: p.line });
        continue;
      }
      const key = passageKey(p);
      const shape = shapeOf(p.text);
      // A note may receive it if it is eligible, private enough, does not already show it, and
      // has not been answered for it (unless the words changed by more than a third since).
      // Whether a note may take this passage at all: eligible, private enough, not already
      // showing it, not filed there. The user naming the note answers a "kept" or an earlier choice.
      const mayTake = (path: string) => {
        const r = receive(path);
        if (!r.ok) return false;
        if (dayPrivate && r.privacy !== "private") return false;
        if (p.blockId && covered.get(p.blockId)?.has(path)) return false;
        return true;
      };
      const pairWith = (path: string) => {
        const dest = destKey(index, path);
        return pairs.find((x) => x.passage === key && x.dest === dest);
      };
      const filedThere = (path: string) => {
        const st = pairWith(path)?.state;
        return st === "filed" || st === "filing" || st === "undoing";
      };
      // A note may be suggested if it may take it and has not been answered for it (unless the
      // words changed by more than a third since).
      const receives = (path: string) => {
        if (!mayTake(path)) return false;
        const pair = pairWith(path);
        if (pair) {
          if (filedThere(path)) return false;
          return changedByAThird(pair.shape, shape);
        }
        // A passage with no id yet is known by its place and words, which edits move: an answer
        // given for it still holds while its words are within a third of what was answered.
        if (p.blockId) return true;
        const dest = destKey(index, path);
        return !pairs.some(
          (x) => x.dest === dest && x.passage.startsWith("@") && !changedByAThird(x.shape, shape),
        );
      };
      // A link names the passage's home if that note could take it at all, filed there or not.
      const home = (path: string) => {
        const r = receive(path);
        return r.ok && (!dayPrivate || r.privacy === "private");
      };
      const found = destinationsOf(p, from, topics, receives, home);
      // The finder's skip for this passage: the notes no passage of this day may take, and the
      // notes this one may not (answered, filed or shown there), all left out before the shortlist
      // is taken, so a note it may not go to never crowds out one it may.
      const skipOf = (dayPrivate: boolean) => {
        const base = skipFor(dayPrivate);
        const near = new Set<string>(p.blockId ? (covered.get(p.blockId) ?? []) : []);
        for (const x of pairs) {
          const path = x.dest.startsWith("path:")
            ? x.dest.slice(5)
            : x.dest.startsWith("id:")
              ? ((noteById.get(x.dest.slice(3)) as { path: string } | undefined)?.path ?? undefined)
              : undefined;
          if (path) near.add(path);
        }
        const extra = [...near].filter((path) => !base.includes(path) && !receives(path));
        return extra.length ? [...base, ...extra.sort()] : base;
      };
      // Whether links, tags or names place it anywhere, whether or not that note may take it now
      // (already filed or shown there, answered, private): meaning only finds a home for what the
      // other signals could not place (section 1), and never a second home (2.6).
      const placedElsewhere = () => {
        // A note that can never take a filing (a daily note, a capture, the Guidelines, an
        // agent's) places nothing: a link to it leaves meaning free to look.
        const any = destinationsOf(p, from, topics, (path) => receive(path).ok);
        if (any.to || any.tied.length) return true;
        if (p.blockId && (covered.get(p.blockId)?.size ?? 0) > 0) return true;
        return pairs.some(
          (x) =>
            x.passage === key &&
            x.dest !== BY_MEANING &&
            (x.state === "filed" || x.state === "filing" || x.state === "undoing"),
        );
      };
      const relPrivate = (to: string) => dayPrivate || receive(to).privacy !== "public";
      const words = (c: Candidate) => because(c, title);
      // The passage's anchor, given a new id only once it is offered somewhere.
      let anchor: string | undefined = p.blockId;
      const anchorOf = () => {
        if (anchor === undefined) {
          anchor = newBlockId(p.text, taken);
          taken.add(anchor);
        }
        return anchor;
      };
      // One passage into one note, as it would be shown; undefined if that note cannot take it now.
      const offer = (
        to: string,
        reason: string,
        main: boolean,
        /** A Maybe: where its evidence is, in the note's text as meaning read it. */
        maybe?: { line: number | undefined; noteHash: string | undefined },
      ): Suggestion | undefined => {
        const destBytes = writer.read(to);
        if (!destBytes) return undefined;
        const destText = destBytes.toString("utf8");
        // A note not in composed form could not be tidied again by undo: not offered.
        if (destText.normalize("NFC") !== destText) return undefined;
        // A Maybe quotes the closest passage from the note as meaning read it: a note changed since
        // quotes nothing until it is read again, and a Maybe with no evidence is not offered.
        let evidence: string | undefined;
        if (maybe) {
          if (maybe.line === undefined) return undefined;
          if (maybe.noteHash !== undefined && maybe.noteHash !== textHash(destText))
            return undefined;
          evidence = evidenceAt(destText, maybe.line);
          if (!evidence) return undefined;
        }
        const section = sectionOf(to, destText);
        // A section Pompom does not own is never written to: the passage waits, and the card asks.
        if (section.kind === "not ours") return undefined;
        const destId = destKey(index, to);
        const id = suggestionId(from, key, destId);
        const had = offers.find((x) => x.s.id === id);
        if (had) return had.s;
        const anchorId = anchorOf();
        const s: Suggestion = {
          id,
          day,
          from,
          pos: p.pos,
          line: p.line,
          kind: p.kind,
          task: p.task,
          text: p.text,
          to,
          because: reason,
          also: [],
          anchor: { id: anchorId, added: !p.blockId },
          entry: entryLine(from, anchorId),
          place: placeOf(section, day),
          private: relPrivate(to),
          ...(maybe ? { maybe: true as const } : {}),
          ...(evidence !== undefined ? { evidence } : {}),
        };
        const sh: Shown = {
          id,
          run: "",
          key: id,
          day: from,
          dayHash,
          pos: p.pos,
          passageHash: p.hash,
          ...(p.blockId ? { blockId: p.blockId } : { newId: anchorId }),
          dest: to,
          destId,
          destHash: sha256(destBytes),
          sectionHash: section.hash,
          at: now,
          ...(main ? {} : { option: true }),
          // The line and its words as a hash: an answer only compares them, and a note's own words
          // are never kept in filing's records (12 December 2026).
          ...(maybe
            ? { byMeaning: true, evidence: sha256(Buffer.from(`${maybe.line}\n${evidence}`)) }
            : {}),
        };
        offers.push({ s, shown: sh, main });
        shown.push(sh);
        return s;
      };
      const chosen = o.chosen;
      if (chosen && chosen.from === from && chosen.pos === p.pos && mayTake(chosen.to))
        if (!filedThere(chosen.to)) offer(chosen.to, "You chose it", false);
      if (found.tied.length) {
        const choices: Question["choices"] = [];
        for (const c of found.tied) {
          const s = offer(c.path, words(c), false);
          if (s) choices.push({ id: s.id, to: c.path, because: s.because });
        }
        if (choices.length > 1)
          questions.push({
            day,
            from,
            pos: p.pos,
            line: p.line,
            text: p.text,
            because: becauseAll(
              found.tied.filter((c) => choices.some((x) => x.to === c.path)),
              title,
            ),
            choices,
            private: dayPrivate || choices.some((c) => relPrivate(c.to)),
          });
        continue;
      }
      const to = found.to;
      if (!to) {
        // Why nothing came, for the empty card: already showing in a note, or a name too short.
        if (p.blockId && (covered.get(p.blockId)?.size ?? 0) > 0) showing++;
        else if (shortName === undefined) shortName = shortNamesIn(p, topics, mayTake)[0];
        // Nothing by links, tags or names: by meaning, one destination or none (section 2).
        if (!meaning || !meaningEligible(p.text)) continue;
        if (o.chosen && o.chosen.from === from && o.chosen.pos === p.pos) continue;
        // Left in the day as a Maybe: no meaning offer until its words change by a third.
        if (
          pairs.some(
            (x) =>
              x.dest === BY_MEANING &&
              (x.passage === key || (!p.blockId && x.passage.startsWith("@"))) &&
              !changedByAThird(x.shape, shape),
          )
        )
          continue;
        if (placedElsewhere()) continue;
        byMeaning.push({
          day,
          judge: () => {
            const v = meaningVerdict(
              meaning,
              p.text,
              () => skipOf(dayPrivate),
              receives,
              langOfNote,
            );
            if (v.kind !== "home") return;
            const s = offer(v.path, MAYBE_BECAUSE, true, { line: v.line, noteHash: v.noteHash });
            if (s) {
              suggestions.push(s);
              maybes++;
            }
          },
        });
        continue;
      }
      const main = offer(to.path, words(to), true);
      if (!main) continue;
      // An offer made first as the user's choice is the suggestion all the same.
      const mine = offers.find((x) => x.s === main);
      // The user's own choice is never sent to be asked again.
      if (!to.sure && !(mine && !mine.main)) main.oneByOne = true;
      if (mine && !mine.main) {
        mine.main = true;
        mine.s.because = words(to);
        delete mine.shown.option;
      }
      for (const c of found.also) {
        const s = offer(c.path, words(c), false);
        if (s)
          main.also.push({
            id: s.id,
            to: c.path,
            because: s.because,
            ...(c.sure ? {} : { oneByOne: true as const }),
          });
      }
      suggestions.push(main);
    }
  }
  // Newest days first; within a day, in the order written.
  const order = byMeaning.map((x, i) => ({ ...x, i }));
  order.sort((a, b) => (a.day === b.day ? a.i - b.i : a.day < b.day ? 1 : -1));
  for (const x of order) {
    if (maybes >= MAYBES_PER_CARD && !o.allMaybes) break;
    x.judge();
  }
  return {
    suggestions,
    questions,
    repairs,
    days: read,
    earlier,
    showing,
    ...(shortName !== undefined ? { shortName } : {}),
    shown,
    offers,
  };
}

/**
 * One passage's verdict by meaning: its candidates with the never-receivers left out before the
 * shortlist, then those this passage may not go to (already showing it, answered, filed there),
 * and the best judged against the second of what is left.
 */
export function meaningVerdict(
  meaning: FilingMeaning,
  text: string,
  /** Asked only once the language has a cut-off: working it out reads every note. */
  skip: () => Iterable<string>,
  receives: (path: string) => boolean,
  /** A candidate note's language, for the direction's cut-off. */
  langOf: (path: string) => NoteLang,
): MeaningVerdict {
  const lang = passageLang(text);
  if (!meaning.on(lang)) return { kind: "none", why: "off" };
  const found = meaning.candidates(text, skip());
  if (!found) return { kind: "none", why: "unsure" };
  const left = found.filter((c) => receives(c.path));
  // The direction is the best candidate's: a direction left off offers nothing.
  const best = left[0];
  // Nothing found is a verdict only once every note that may receive is read as it is now: one not
  // read yet may be the home (Codex recheck, round 3).
  if (!best) return { kind: "none", why: meaning.complete(receives) ? "few" : "unsure" };
  const cut = meaning.cut(lang, langOf(best.path));
  if (!cut) return { kind: "none", why: "off" };
  return judge(left, cut, meaning.complete(receives));
}

/** At most this many characters of evidence, cut at a word where it can be. */
export const EVIDENCE_CHARS = 100;

/**
 * The start of the passage at a line (from 1) of a note: its first line of words at or after it,
 * past a heading or the properties, with Markdown's marks left as written. Undefined when the note
 * has no words there any more (it changed since it was read).
 */
export function evidenceAt(text: string, line: number): string | undefined {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // The properties block is never evidence.
  let start = Math.max(0, line - 1);
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0 && start <= end) start = end + 1;
  }
  for (let i = start; i < lines.length && i < start + 6; i++) {
    const t = (lines[i] ?? "").trim();
    if (!t || /^#{1,6}\s/.test(t)) continue;
    if (t.length <= EVIDENCE_CHARS) return t;
    const cut = t.slice(0, EVIDENCE_CHARS);
    const at = cut.lastIndexOf(" ");
    return `${at > EVIDENCE_CHARS / 2 ? cut.slice(0, at) : cut}…`;
  }
  return undefined;
}
