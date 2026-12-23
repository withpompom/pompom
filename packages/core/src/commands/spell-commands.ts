// Spelling (docs/spelling-plan.md, section 7): checking a note's prose, suggestions for a word,
// completing a word, your words, the repeated typos among them, and your dictionary. Pompom's own
// screens and the terminal holding its grant are told from every note; any other caller from public
// notes only, so no answer can show that a private name exists. The dictionary is the user's alone.

import { z } from "zod";
import { parseNote } from "../markdown/parse.ts";
import { aboutOf } from "../privacy/boundary.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import {
  type Abbreviation,
  definitionAfter,
  longFormRest,
  longStarts,
  readAbbrevs,
  shortTyped,
} from "../spell/abbrevs.ts";
import { commonList, dictionaries, type English, isWord, plainWord } from "../spell/check.ts";
import { dateHint } from "../spell/date-hint.ts";
import { changeDictionary, readDictionary } from "../spell/dictionary.ts";
import {
  checkText,
  commonFrom,
  completeName,
  fixFor,
  ownCandidates,
  restFrom,
  type SpellSources,
  suggestionsFor,
  withoutTypedCopy,
} from "../spell/engine.ts";
import { CONTEXT_BYTES, type PhraseReader } from "../spell/phrase-context.ts";
import { nextWords, phraseKeysOf, wordsBefore } from "../spell/phrases.ts";
import { pinyinTyped, pinyinWinner } from "../spell/pinyin.ts";
import { nextInSequence } from "../spell/sequence.ts";
import { oneEditAway } from "../spell/suggest.ts";
import { macZone, wall } from "../tasks/clock.ts";
import { dailyPathOf, dayOfPath } from "../tasks/tasks.ts";
import { readSettings } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import { LEARN_DAYS, takenKey, takenNote } from "../write/completion-records.ts";
import { sha256 } from "../write/records.ts";
import type { Context } from "./context.ts";
import { defineCommand, PlainError } from "./registry.ts";

const READ = { vault: "read", cache: "read" } as const;
const WRITE = { vault: "write", cache: "read" } as const;

/** At most this much text in one call to check. */
const MAX_TEXT = 64 * 1024;

const mark = z.object({
  word: z.string(),
  /** Where it is in the text checked, as offsets. */
  from: z.number(),
  to: z.number(),
  /** Its line in the text, counted from 1. */
  line: z.number(),
  suggestions: z.array(z.string()).optional(),
});

const englishOf = (vault: Vault): English => readSettings(vault).settings.english;

/**
 * Where a word's weight comes from for completing it in a note (docs/completion-plan.md, section 3):
 * the note and its context, as phrases take it, worked out once, when first asked.
 */
export function nearOf(ctx: Context, path: string | undefined, publicOnly: boolean) {
  if (!path) return () => ({});
  let near: { note: string; context: readonly string[] } | undefined;
  return () => {
    if (!near) {
      const index = ctx.index();
      const self = index.phraseNote(path);
      const related = self && !self.day ? (ctx.options.related?.known?.(path) ?? []) : [];
      // Nearest first, to the bytes a phrase context reads at most, so a word's context is bounded
      // as a phrase's is (Codex, 4 November 2026).
      const context: string[] = [];
      let bytes = 0;
      for (const m of index.phraseContext(path, publicOnly, related)) {
        if (bytes + m.size > CONTEXT_BYTES) break;
        bytes += m.size;
        context.push(m.path);
      }
      near = { note: path, context };
    }
    return near;
  };
}

/** What the engine may know for Pompom's own screens and the granted terminal: every note. */
function allSources(ctx: Context, path?: string): SpellSources {
  const index = ctx.index();
  const near = nearOf(ctx, path, false);
  // The dictionary is the user's alone: a guest, even one granted private notes, is not told about it.
  const dictionary = ctx.options.guest
    ? new Set<string>()
    : new Set(readDictionary(ctx.vault()).map((w) => plainWord(w).toLowerCase()));
  return {
    english: englishOf(ctx.vault()),
    known: (keys) => index.spellKnown(keys, false),
    near: (word) => index.spellNear(word, false),
    prefix: (start, limit) => index.spellPrefix(start, false, limit, near()),
    names: (start, limit) => {
      const r = index.spellNames(start, false, limit);
      return { names: r.found.map((n) => n.name), more: r.more };
    },
    dictionary,
    // A short form you have defined in any note is spared, as a private name is in a public note:
    // it only keeps a mark away and shows nothing (docs/completion-plan.md, 15.5).
    shorts: (shorts) => index.abbrevShorts(shorts, false),
    ...(path ? { inNote: index.spellNoteWords(path, false) } : {}),
  };
}

/**
 * What may be offered or written into a note on Pompom's own screens (a completion, a fix as you
 * type, a suggestion), by the Private rule (docs/decisions.md, completion and private notes): in a
 * private note, every note; in any other note (public, of unknown privacy, or not yet indexed),
 * public notes only, as a restricted caller sees them, so a private word or name never reaches a
 * public note by a press of Tab, a fix or a suggestion. Whether a word is a word still counts every
 * note (it only spares a typed word from a mark or a fix, and shows nothing), while what is offered
 * is qualified by public notes alone, and the dictionary stays, as
 * it is yours wherever you write.
 */
function writingSources(ctx: Context, path?: string): SpellSources {
  const all = allSources(ctx, path);
  if (path && ctx.index().privacyOf(path) === "private") return all;
  const index = ctx.index();
  const near = nearOf(ctx, path, true);
  return {
    ...all,
    // What is offered is qualified by public notes only; the words typed are judged by every note.
    known: (keys) => index.spellKnown(keys, true),
    typed: all.known,
    near: (word) => index.spellNear(word, true),
    prefix: (start, limit) => index.spellPrefix(start, true, limit, near()),
    names: (start, limit) => {
      const r = index.spellNames(start, true, limit);
      return { names: r.found.map((n) => n.name), more: r.more };
    },
    ...(path ? { inNote: index.spellNoteWords(path, true) } : {}),
  };
}

/** Whether a note's words are yours to check: not a clip, a capture or an agent's note. */
function yours(path: string, saved: string | undefined): boolean {
  if (saved === undefined) return true;
  // Only the properties decide, so only they are parsed: a long note is not read through on every
  // check the editor asks for as you pause.
  const note = parseNote(path, propertiesOf(saved));
  return aboutOf(path, note.title, [], note.properties).from === "yours";
}

/** A note's properties block with nothing after it, or nothing when it has none. */
function propertiesOf(text: string): string {
  const m = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? m[0] : "";
}

const lineAt = (text: string, at: number) => text.slice(0, at).split("\n").length;

const checkInput = z.object({
  note: z.string().min(1).describe("The note's path"),
  text: z
    .string()
    .max(MAX_TEXT)
    .optional()
    .describe("Text to check instead of the saved note, such as words not saved yet"),
  suggestions: z.boolean().default(true).describe("Give each word's suggestions too"),
});
const checkOutput = z.object({
  /** False when the note is not your words (a clip, a capture, an agent's note): nothing is checked. */
  checked: z.boolean(),
  marks: z.array(mark),
});

function checked(text: string, marks: ReturnType<typeof checkText>) {
  return { checked: true, marks: marks.map((m) => ({ ...m, line: lineAt(text, m.from) })) };
}

export const spellCheck = defineCommand({
  name: "spell check",
  feature: "spelling",
  summary: "Words in a note that may be misspelt, with suggestions",
  input: checkInput,
  output: checkOutput,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, text, suggestions }) {
    let saved: string | undefined;
    try {
      saved = ctx.vault().read(note);
    } catch {
      if (text === undefined) throw new PlainError("not_found", "There is no such note.");
    }
    if (!yours(note, saved)) return { checked: false, marks: [] };
    const body = text ?? (saved as string);
    const d = await dictionaries();
    return checked(body, checkText(d, body, writingSources(ctx, note), suggestions));
  },
  async scoped({ scope }, { note, text, suggestions }) {
    // A private, unknown or missing note is refused, as reading it would be.
    const saved = scope.spellText(note);
    if (saved === undefined) throw new PlainError("not_found", "There is no such note.");
    if (!yours(note, saved)) return { checked: false, marks: [] };
    const body = text ?? saved;
    const d = await dictionaries();
    return checked(
      body,
      checkText(d, body, scope.spellSources(scope.spellEnglish(), note), suggestions),
    );
  },
  format: (o) =>
    !o.checked
      ? "This note is not your own words (a clip, a capture or an agent's note), so it is not checked."
      : o.marks.length === 0
        ? "No words look misspelt."
        : o.marks
            .map(
              (m) =>
                `${m.line}: ${m.word}${m.suggestions?.length ? ` (perhaps ${m.suggestions.join(", ")})` : ""}`,
            )
            .join("\n"),
});

export const spellSuggest = defineCommand({
  name: "spell suggest",
  feature: "spelling",
  summary: "Spellings for a word that may be misspelt",
  input: z.object({
    word: z.string().min(1).max(64).describe("The word"),
    note: z.string().optional().describe("The note it is in, to rank its own words first"),
  }),
  output: z.object({ suggestions: z.array(z.string()) }),
  positional: ["word"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { word, note }) {
    const d = await dictionaries();
    // Asked with no note at all (the terminal, about a word): nothing goes into a note, so every
    // note counts. The editor always names its note, even an empty name for one not yet saved.
    const sources = note === undefined ? allSources(ctx) : writingSources(ctx, note);
    return { suggestions: suggestionsFor(d, word, sources) };
  },
  async scoped({ scope }, { word, note }) {
    const d = await dictionaries();
    return { suggestions: suggestionsFor(d, word, scope.spellSources(scope.spellEnglish(), note)) };
  },
  format: (o) => (o.suggestions.length ? o.suggestions.join("\n") : "No suggestions."),
});

const completeOutput = z.object({
  rest: z.string().optional(),
  /**
   * What the rest is: a word's, a note's name's, the next words of a phrase you write, or the next
   * item of a sequence (15.6).
   */
  kind: z.enum(["word", "name", "abbreviation", "sequence", "phrase", "date", "pinyin"]).optional(),
  /**
   * Pinyin's only (15.3): how many characters before the caret the rest replaces, the letters
   * typed, since the rest is the Chinese term they stand for rather than what follows them.
   */
  replace: z.number().int().positive().optional(),
  /**
   * The date hint's only (15.1), with no rest: the day the words ending the start name, the words
   * and where they begin in the start, the link's target and the day as the hint says it.
   */
  day: z
    .object({
      date: z.string(),
      words: z.string(),
      from: z.number(),
      target: z.string(),
      label: z.string(),
    })
    .optional(),
  /**
   * An abbreviation's (15.5): its short form and long form, so the editor can offer to add " (WM)"
   * after a long form where neither is written yet; `define` when the rest is the definition after
   * a short form; `private` when a private note's definition was read for it, so the editor asks
   * again with its words as they are now before writing it.
   */
  abbrev: z
    .object({
      short: z.string(),
      long: z.string(),
      define: z.boolean().optional(),
      private: z.boolean().optional(),
    })
    .optional(),
  /**
   * A name's rest only: the one note it names, which Tab again links to (section 4), with the link's
   * target and how many characters of the start belong to the name.
   */
  link: z.object({ path: z.string(), target: z.string(), length: z.number() }).optional(),
  /**
   * The answer's key, a salted hash of the last words before it and its rest: the editor sends it
   * back with a turn-down, and an answer turned down twice is not offered for 30 days (section 5).
   */
  key: z.string().optional(),
  /**
   * A phrase's only: its note and the counts its words would add, as salted hashes, word by word,
   * sent back if Tab takes it (the words typed through by hand left out), so what Tab wrote is not
   * counted as your phrase for 30 days (section 2).
   */
  taken: z.object({ note: z.string(), keys: z.array(z.array(z.string())) }).optional(),
});

/**
 * The key an answer is learned by: the last two words of the start (in lower case, so "Dark" and
 * "dark" are one), whether the start ends in a space, and the rest, whatever kind gave it, so a
 * name turned down does not come back as a word. Hashed with the records' own salt, so the records
 * hold no words of any note.
 */
export function completionKey(salt: string, start: string, rest: string): string {
  const tail = start.trim().toLowerCase().split(/\s+/).slice(-2).join(" ");
  const space = /\s$/.test(start) ? " " : "";
  return sha256(new TextEncoder().encode(`${salt}\0${tail}${space}\0${rest.toLowerCase()}`));
}

export const spellComplete = defineCommand({
  name: "spell complete",
  feature: "spelling",
  summary:
    "The rest of a word, of a note's name, or the next words of a phrase you write, if one is clearly likeliest",
  input: z.object({
    start: z
      .string()
      .min(1)
      .max(200)
      .describe(
        "The word's start, three letters or more, after the words before it, which may begin a note's name; with --next, the sentence so far; for a sequence, the caret's line",
      ),
    note: z.string().optional().describe("The note it is in, whose words count double"),
    next: z
      .boolean()
      .default(false)
      .describe(
        "Offer the next words of a phrase from the notes around this one, after a start ending in a word or a space",
      ),
    revision: z
      .string()
      .max(128)
      .optional()
      .describe(
        "The hash of the note's text as the editor last saved it: if the file differs, the note's own phrases are left out",
      ),
    line: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "The caret's line: its paragraph is left out of the note's own phrases, and a heading or list item there may go on a sequence",
      ),
    dirty: z
      .boolean()
      .default(false)
      .describe("The editor holds changes not yet saved: the note's own phrases are left out"),
    skip: z
      .array(z.string().regex(/^\p{Lu}{2,6}$/u))
      .max(50)
      .optional()
      .describe(
        "Short forms whose definition is not wanted here (offered already, or defined in the words being written): the next kind may answer",
      ),
    date: z
      .boolean()
      .default(false)
      .describe(
        "Ask only for the date hint: whether the words ending the start (its line before the caret) name one day to link to",
      ),
  }),
  output: completeOutput,
  positional: ["start"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    const sources = writingSources(ctx, input.note);
    const learned = ctx.writer().records.completions;
    const now = ctx.now;
    // An answer turned down twice is passed over: the next kind may still answer.
    const keyed = (rest: string) => {
      const key = completionKey(learned.salt, input.start, rest);
      return learned.declined(key, now) ? undefined : key;
    };
    if (input.date) return dateIn(ctx, input.start, input.note, learned);
    const name = completeNameIn(input.start, sources);
    const nameKey = name && keyed(name.rest);
    if (name && nameKey) {
      const link = input.note ? nameLink(ctx, name.name, input.note) : undefined;
      return {
        rest: name.rest,
        kind: "name" as const,
        // How much of the start is the name's, so the editor knows where the link would begin.
        ...(link ? { link: { ...link, length: name.name.length - name.rest.length } } : {}),
        key: nameKey,
      };
    }
    const abbrev = abbrevIn(ctx, input.start, input.note, input.skip ?? []);
    const abbrevKey = abbrev && keyed(abbrev.rest);
    if (abbrev && abbrevKey)
      return {
        rest: abbrev.rest,
        kind: "abbreviation" as const,
        abbrev: abbrev.abbrev,
        key: abbrevKey,
      };
    const sequence = sequenceIn(ctx, input);
    const sequenceKey = sequence && keyed(sequence);
    if (sequence && sequenceKey)
      return { rest: sequence, kind: "sequence" as const, key: sequenceKey };
    if (input.next && input.note) {
      const got = await completePhrase(ctx, input);
      const rest = got?.rest;
      const key = rest && keyed(rest);
      if (got && rest && key) {
        const { salt } = learned;
        const note = input.note;
        const taken = {
          note: takenNote(salt, note),
          keys: got.words.map((_, i) =>
            phraseKeysOf([...got.before, ...got.words.slice(0, i)], [got.words[i] as string]).map(
              (k) => takenKey(salt, note, k),
            ),
          ),
        };
        return { rest, kind: "phrase" as const, key, taken };
      }
    }
    const rest = await completeWord(input.start, sources);
    // A word's rest wins over Pinyin, even one turned down: "wen" and "chang" stay English.
    if (rest) {
      const key = keyed(rest);
      return key ? { rest, kind: "word" as const, key } : {};
    }
    const zh = await pinyinIn(ctx, input.start, input.note, sources);
    const zhKey = zh && keyed(zh.rest);
    return zh && zhKey ? { ...zh, key: zhKey } : {};
  },
  // A restricted caller is told words only, as before: no names and no phrases (a context's links
  // and days run through private notes' rows, so the time taken could tell of them).
  async scoped({ scope }, { start, note, date }) {
    if (date) return {};
    const rest = await completeWord(start, scope.spellSources(scope.spellEnglish(), note));
    return rest ? { rest, kind: "word" as const } : {};
  },
  format: (o) => o.rest ?? "",
});

/** Tab's check before Pinyin is written (15.3): the same answer for the text as it is now. */
export const spellPinyin = defineCommand({
  name: "spell pinyin",
  feature: "spelling",
  summary:
    "The Chinese name or term of yours that Pinyin letters ending the start stand for, if one is clear",
  input: z.object({
    start: z.string().min(1).max(200).describe("The text before the caret, ending in the letters"),
    note: z.string().optional().describe("The note it is in"),
    text: z
      .string()
      .max(2_000_000)
      .optional()
      .describe("The note's text as it is now, for whether it holds Chinese and is private"),
  }),
  output: completeOutput,
  positional: ["start"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    const sources = writingSources(ctx, input.note);
    if (await completeWord(input.start, sources)) return {};
    return (await pinyinIn(ctx, input.start, input.note, sources, input.text)) ?? {};
  },
  // A restricted caller is told words only: Pinyin reads names and terms across notes.
  async scoped() {
    return {};
  },
  format: (o) => o.rest ?? "",
});

/**
 * An abbreviation (docs/completion-plan.md, 15.5), after a name and before a sequence: the
 * definition after a short form and a space, in a note that does not define it yet (as saved), or
 * the rest of a long form begun with two of its words. In a note that is not private, only
 * definitions in public notes count (section 8); the note and the notes around it weigh more.
 */
function abbrevIn(
  ctx: Context,
  start: string,
  note: string | undefined,
  skip: readonly string[],
):
  | {
      rest: string;
      abbrev: { short: string; long: string; define?: boolean; private?: boolean };
    }
  | undefined {
  const index = ctx.index();
  const publicOnly = !(note && index.privacyOf(note) === "private");
  const near = nearOf(ctx, note, publicOnly);
  type Rows = ReturnType<typeof index.factAbbrevs>;
  const read = (rows: Rows): Abbreviation[] => readAbbrevs(rows, near());
  // Any private row read for this short form: the editor checks again before writing (Codex).
  const told = (rows: Rows, short: string) =>
    rows.some((r) => r.short === short && !r.pub) ? { private: true } : {};
  const typed = shortTyped(start);
  if (typed) {
    if (skip.includes(typed.short)) return undefined;
    const rows = index.factAbbrevs({ shorts: [typed.short] }, publicOnly);
    if (!rows.length || (note && rows.some((r) => r.path === note))) return undefined;
    const got = definitionAfter(start, read(rows));
    return (
      got && {
        rest: got.rest,
        abbrev: {
          short: got.abbrev.short,
          long: got.abbrev.long,
          define: true,
          ...told(rows, got.abbrev.short),
        },
      }
    );
  }
  for (const t of longStarts(start)) {
    const rows = index.factAbbrevs({ long: t }, publicOnly);
    if (!rows.length) continue;
    const got = longFormRest(t, read(rows));
    return (
      got && {
        rest: got.rest,
        abbrev: { short: got.abbrev.short, long: got.abbrev.long, ...told(rows, got.abbrev.short) },
      }
    );
  }
  return undefined;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day as the hint says it: "Wed 4 Nov", with its year when that is not this year's. */
export function dayLabel(date: string, today: string): string {
  const t = new Date(`${date}T12:00:00Z`);
  const year = date.slice(0, 4) === today.slice(0, 4) ? "" : ` ${date.slice(0, 4)}`;
  return `${WEEKDAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}${year}`;
}

/**
 * The date hint (15.1): the day the words before the caret name, relative to a daily note's own
 * day or else today, with the link's target the daily note's path, as a task's day is written: the
 * same whatever other notes are named, so a private note's alias never changes it (Codex review).
 * Turned down twice for the same words in the
 * same kind of note (daily or not), not offered for 30 days.
 */
function dateIn(
  ctx: Context,
  start: string,
  note: string | undefined,
  learned: { salt: string; declined(key: string, now: number): boolean },
): z.infer<typeof completeOutput> {
  const today = wall(ctx.now, macZone()).slice(0, 10);
  const noteDay = note ? dayOfPath(note) : undefined;
  const hint = dateHint(start, { today, ...(noteDay ? { noteDay } : {}) });
  if (!hint) return {};
  const key = completionKey(learned.salt, noteDay ? "date daily" : "date", hint.words);
  if (learned.declined(key, ctx.now)) return {};
  const target = dailyPathOf(hint.date).replace(/\.md$/, "");
  return {
    kind: "date",
    key,
    day: { ...hint, target, label: dayLabel(hint.date, today) },
  };
}

/**
 * The next item of a sequence (15.6), for the caret's line of the note as saved: the editor works
 * it out from its own words with no request, and this gives the terminal the same answer. Only when
 * the file is the one the editor last saved (`revision`, when given) with no changes since, and the
 * line's words as saved are the start given, so the answer is about what was asked. The rule reads
 * the note alone, so the note's privacy does not matter: nothing of another note is involved.
 */
function sequenceIn(
  ctx: Context,
  input: {
    start: string;
    note?: string | undefined;
    revision?: string | undefined;
    line?: number | undefined;
    dirty: boolean;
  },
): string | undefined {
  const { note, line } = input;
  if (!note || line === undefined || input.dirty) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = ctx.vault().readBytes(note);
  } catch {
    return undefined;
  }
  if (input.revision !== undefined && sha256(bytes) !== input.revision) return undefined;
  const text = new TextDecoder().decode(bytes);
  const words = text.split("\n")[line - 1]?.replace(/\r$/, "");
  if (words === undefined || !words.endsWith(input.start)) return undefined;
  return nextInSequence(text, line)?.rest;
}

/**
 * A name first, from the longest run of words before the caret (up to four): "Ye W" completes the
 * name; a start ending in a space ("Ye ") is a name's start too.
 */
function completeNameIn(
  start: string,
  sources: SpellSources,
): { rest: string; name: string } | undefined {
  // After a space, a name's further words come only as a phrase, when the phrase rules allow them:
  // asked as a name, "The " went on to "Information" and "Chinese " to "sci-fi", right one time
  // in seven on the realistic vault (step 7).
  if (start.endsWith(" ")) return undefined;
  const words = start.split(" ");
  for (let k = Math.min(4, words.length); k >= 2; k--) {
    const typed = words.slice(-k).join(" ");
    const rest = completeName(typed, sources);
    if (rest) return { rest, name: typed + rest };
  }
  return undefined;
}

/**
 * A Chinese name or term of your own for the Pinyin letters ending the start (docs/completion-plan.md,
 * 15.3): one clear winner the letters find, in a note that holds Chinese or for a note's name, never
 * an English word or a short Latin word of yours, nor letters word completion would go on from. In a
 * note that is not private (as indexed and as its text reads now), only terms of public notes, one
 * of which must still read as public. The cheap lookup comes first; the word lists are loaded only
 * once there is a winner.
 */
async function pinyinIn(
  ctx: Context,
  start: string,
  note: string | undefined,
  sources: SpellSources,
  text?: string,
): Promise<
  | {
      rest: string;
      kind: "pinyin";
      replace: number;
      link?: { path: string; target: string; length: number };
    }
  | undefined
> {
  const vault = ctx.vault();
  if (readSettings(vault).settings.complete_pinyin === "off") return undefined;
  const typed = pinyinTyped(start);
  if (!typed) return undefined;
  const index = ctx.index();
  const policy = readPolicy(vault);
  let body = text;
  const fileText = () => {
    if (body !== undefined || !note) return body;
    try {
      body = vault.read(note);
    } catch {}
    return body;
  };
  const savedPrivate = !!note && index.privacyOf(note) === "private";
  const publicOnly = !(
    savedPrivate &&
    note &&
    // Only a note that still reads as private now: one whose privacy cannot be read (its
    // properties broken mid-edit) is public here (Codex r3, 10 November 2026).
    classifyNote(note, fileText() ?? "", policy) === "private"
  );
  const rows = index.factPinyin(
    typed.letters,
    publicOnly,
    nearOf(ctx, note, publicOnly),
    typed.full,
  );
  const won = pinyinWinner(rows);
  if (!won) return undefined;
  // In a note written only in English, only a note's name.
  const HAN = /\p{Script=Han}/u;
  if (!won.named && !HAN.test(start) && !HAN.test(fileText() ?? "")) return undefined;
  // Never an English word or yours, nor the start of one word completion would go on from.
  const [d, common] = await Promise.all([dictionaries(), commonList()]);
  const dictionary = ctx.options.guest
    ? new Set<string>()
    : new Set(readDictionary(vault).map((w) => plainWord(w).toLowerCase()));
  if (isWord(d, plainWord(typed.typed), (w) => dictionary.has(w.toLowerCase()))) return undefined;
  if (inCommon(common.words, typed.letters)) return undefined;
  if (index.pinyinBlocked(typed.letters, note, publicOnly)) return undefined;
  if (await completeWord(typed.typed, sources)) return undefined;
  // A public note's term is checked against the notes as they read now (section 8).
  if (publicOnly) {
    const still = index.pinyinNotes(won.term).some((path) => {
      try {
        return classifyNote(path, vault.read(path), policy) === "public";
      } catch {
        return false;
      }
    });
    if (!still) return undefined;
  }
  const link = note ? nameLink(ctx, won.term, note, { publicOnly }) : undefined;
  return {
    rest: won.term,
    kind: "pinyin",
    replace: typed.typed.length,
    ...(link ? { link: { ...link, length: 0 } } : {}),
  };
}

/** Whether a word is on the common list, by a binary search of its sorted words. */
function inCommon(words: readonly string[], lower: string): boolean {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((words[mid] as string) < lower) lo = mid + 1;
    else hi = mid;
  }
  return words[lo] === lower;
}

/**
 * The link a completed name can become (docs/completion-plan.md, section 4): the one note whose
 * title or alias is the whole name, as the audience of the note being written may see it, never
 * that note itself; the link's target is the name itself when it reaches that note from here,
 * otherwise the note's path. Nothing when several notes share the name.
 */
function nameLink(
  ctx: Context,
  name: string,
  note: string,
  audience?: { publicOnly: boolean },
): { path: string; target: string } | undefined {
  const index = ctx.index();
  // Pinyin passes the audience it read from the note's words as they are now (section 8).
  const publicOnly = audience?.publicOnly ?? index.privacyOf(note) !== "private";
  const key = name.normalize("NFC").toLowerCase();
  const found = index.spellNames(key, publicOnly, 8).found;
  const paths = [
    ...new Set(
      found.filter((n) => n.name.normalize("NFC").toLowerCase() === key).map((n) => n.path),
    ),
  ];
  const [path] = paths;
  if (paths.length !== 1 || !path || path === note) return undefined;
  const reaches = (target: string) =>
    index.resolver().resolveTarget(target, note, false).to === path;
  if (reaches(name)) return { path, target: name };
  const bare = path.replace(/\.md$/i, "");
  return reaches(bare) ? { path, target: bare } : undefined;
}

/**
 * The last word alone: "Some philo" completes the word. The word lists are waited for only when
 * none of your words goes on from the start, so your own completions never wait for them.
 */
async function completeWord(start: string, sources: SpellSources): Promise<string | undefined> {
  const last = start.slice(start.lastIndexOf(" ") + 1);
  const own = ownCandidates(last, sources);
  if (!own) return undefined;
  let found = withoutTypedCopy(last, own, sources.inNote);
  if (!found.length) {
    const [d, common] = await Promise.all([dictionaries(), commonList()]);
    found = commonFrom(d, common, last.toLowerCase(), sources.english);
  }
  return restFrom(last, found);
}

/**
 * The next words of a phrase you write (docs/completion-plan.md, section 2), from the notes around
 * this one (section 3): up to three words, each clearly likeliest. After a space, the next word
 * whole; after letters of it, its rest, one letter being enough when your phrases say so. In a note
 * that is not private, only public notes count (section 8), judged by their own bytes as read.
 */
async function completePhrase(
  ctx: Context,
  input: {
    start: string;
    note?: string | undefined;
    revision?: string | undefined;
    line?: number | undefined;
    dirty: boolean;
  },
): Promise<{ rest: string; before: string[]; words: string[] } | undefined> {
  const { start, note } = input;
  if (!note) return undefined;
  const typed = /\p{Script=Latin}[\p{Script=Latin}\p{M}]*$/u.exec(start)?.[0] ?? "";
  const before = wordsBefore(start.slice(0, start.length - typed.length));
  if (!before.length) return undefined;
  const index = ctx.index();
  const vault = ctx.vault();
  const publicOnly = index.privacyOf(note) !== "private";
  const policy = readPolicy(vault);
  const read: PhraseReader = (path) => {
    let text: string;
    try {
      text = vault.read(path);
    } catch {
      return undefined;
    }
    return { text, public: classifyNote(path, text, policy) === "public" };
  };
  const self = index.phraseNote(note);
  let own: { stamp: string; size: number; leaveOutLine?: number } | undefined;
  if (self && !input.dirty) {
    // The file differs from what the editor last saved: its phrases cannot be told apart from
    // what is being written, so they are left out, as with unsaved changes.
    let same = input.revision === undefined;
    if (!same)
      try {
        // As the editor's saves are hashed: the file's bytes.
        same = sha256(vault.readBytes(note)) === input.revision;
      } catch {}
    if (same)
      own = {
        stamp: self.stamp,
        size: self.size,
        ...(input.line !== undefined ? { leaveOutLine: input.line } : {}),
      };
  }
  const related = self && !self.day ? (ctx.options.related?.known?.(note) ?? []) : [];
  const holder = ctx.phrases();
  const members = index.phraseContext(note, publicOnly, related);
  // The phrases Tab wrote, in this note and the notes around it: no evidence for themselves.
  const learned = ctx.writer().records.completions;
  const { salt } = learned;
  const taken = learned.taken(
    [note, ...members.map((m) => m.path)].map((p) => takenNote(salt, p)),
    ctx.now,
  );
  const asked = holder.view({
    path: note,
    ...(own ? { own } : {}),
    members,
    read,
    publicOnly,
    ...(taken.size
      ? {
          taken: (path: string) => {
            const keys = taken.get(takenNote(salt, path));
            return keys && ((k: string) => keys.get(takenKey(salt, path, k)) ?? 0);
          },
        }
      : {}),
  });
  // On the server, an answer waits only so long for a context still being counted; the counting
  // goes on, and the next pause finds it ready.
  const deadline = holder.deadline;
  const view = await (deadline === undefined
    ? asked
    : Promise.race([asked, new Promise<undefined>((r) => setTimeout(r, deadline))])
  ).catch(() => undefined);
  if (!view) return undefined;
  const words = nextWords(view, before, typed.toLowerCase());
  if (!words.length) return undefined;
  const forms = index.spellForms(words, publicOnly);
  const shaped = words.map((w) => forms.get(w) ?? w.replace(/^i(?=$|')/, "I"));
  return {
    rest: [(shaped[0] as string).slice(typed.length), ...shaped.slice(1)].join(" "),
    before,
    words,
  };
}

const wordRow = z.object({ word: z.string(), uses: z.number(), notes: z.number() });

export const spellWords = defineCommand({
  name: "spell words",
  feature: "spelling",
  summary: "Your own words, the most used first",
  input: z.object({ limit: z.number().int().positive().max(5000).default(100) }),
  output: z.object({ words: z.array(wordRow) }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { limit }) {
    return { words: ctx.index().spellTop(limit, false) };
  },
  scoped({ scope }, { limit }) {
    return { words: scope.spellTop(limit) };
  },
  format: (o) => o.words.map((w) => `${w.word}  ${w.uses}`).join("\n"),
});

/** Of your rare words, those one letter from a word the word list knows: likely repeated typos. */
export async function slipsAmong(rare: { word: string; paths: string[] }[], english: English) {
  const d = await dictionaries();
  const list = english === "british" ? d.british : d.american;
  const known = (w: string) => list.correct(w);
  const out: { word: string; likely: string; paths: string[] }[] = [];
  let since = performance.now();
  for (const r of rare) {
    // Up to 2,000 words: the server's one thread is let go every few milliseconds, so Pompom
    // answers everything else meanwhile (Hunt P, 12 November 2026: minutes with nothing answered).
    if (performance.now() - since > 8) {
      await new Promise((go) => setImmediate(go));
      since = performance.now();
    }
    // A word of one or two letters is one letter from many; one past 30 is a link or a code.
    const length = [...r.word].length;
    if (length < 3 || length > 30) continue;
    if (d.british.correct(r.word) || d.american.correct(r.word)) continue;
    const likely = oneEditAway(r.word, known)[0];
    if (likely) out.push({ word: r.word, likely, paths: r.paths });
  }
  return out;
}

export const spellSlips = defineCommand({
  name: "spell slips",
  feature: "spelling",
  summary: "Your words that look like a typo repeated across notes",
  input: z.object({ limit: z.number().int().positive().max(500).default(100) }),
  output: z.object({
    slips: z.array(z.object({ word: z.string(), likely: z.string(), paths: z.array(z.string()) })),
  }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { limit }) {
    const rare = ctx.index().spellRare(3, false, 2000);
    return { slips: (await slipsAmong(rare, englishOf(ctx.vault()))).slice(0, limit) };
  },
  async scoped({ scope }, { limit }) {
    return {
      slips: (await slipsAmong(scope.spellRare(3, 2000), scope.spellEnglish())).slice(0, limit),
    };
  },
  format: (o) =>
    o.slips.length === 0
      ? "No repeated typos found."
      : o.slips.map((s) => `${s.word} (perhaps ${s.likely}): ${s.paths.join(", ")}`).join("\n"),
});

const dictionaryOutput = z.object({ changed: z.boolean(), words: z.number() });

// No `scoped` and no guest: a caller that may not see private notes is refused, since the
// dictionary is the user's and lives in Private.
export const spellAdd = defineCommand({
  name: "spell add",
  feature: "spelling",
  summary: "Add a word to your dictionary (Private/dictionary.txt)",
  input: z.object({ word: z.string().min(1).describe("The word") }),
  output: dictionaryOutput,
  positional: ["word"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { word }) {
    return changeDictionary(ctx.writer(), "add", word);
  },
  format: (o) => (o.changed ? `Added. Your dictionary has ${o.words} words.` : "Already there."),
});

export const spellRemove = defineCommand({
  name: "spell remove",
  feature: "spelling",
  summary: "Remove a word from your dictionary",
  input: z.object({ word: z.string().min(1).describe("The word") }),
  output: dictionaryOutput,
  positional: ["word"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { word }) {
    return changeDictionary(ctx.writer(), "remove", word);
  },
  format: (o) =>
    o.changed ? `Removed. Your dictionary has ${o.words} words.` : "It was not there.",
});

export const spellDictionary = defineCommand({
  name: "spell dictionary",
  feature: "spelling",
  summary: "The words in your dictionary",
  input: z.object({}),
  output: z.object({ words: z.array(z.string()) }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    return { words: readDictionary(ctx.vault()) };
  },
  format: (o) => (o.words.length ? o.words.join("\n") : "Your dictionary is empty."),
});

export const spellFix = defineCommand({
  name: "spell fix",
  feature: "spelling",
  summary:
    "The fix for a word just typed, when it is clear (a common slip, or one near word of yours)",
  input: z.object({
    word: z.string().min(1).max(64).describe("The word"),
    note: z.string().optional().describe("The note it is in"),
  }),
  output: z.object({ fix: z.string().optional() }),
  positional: ["word"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { word, note }) {
    const fix = fixFor(await dictionaries(), word, writingSources(ctx, note));
    return fix ? { fix } : {};
  },
  async scoped({ scope }, { word, note }) {
    const fix = fixFor(await dictionaries(), word, scope.spellSources(scope.spellEnglish(), note));
    return fix ? { fix } : {};
  },
  format: (o) => o.fix ?? "",
});

const kindEnum = z.enum(["word", "name", "abbreviation", "sequence", "phrase", "date", "pinyin"]);
const counts = z.object({
  shown: z.number(),
  taken: z.number(),
  declined: z.number(),
  typed: z.number(),
  past: z.number(),
  left: z.number(),
  letters: z.number(),
});

export const spellCompleteRecord = defineCommand({
  name: "spell complete record",
  feature: "spelling",
  summary:
    "Keep what became of completions shown: taken, turned down, typed past (the editor sends these)",
  input: z.object({
    events: z
      .array(
        z.object({
          // The editor's random id, in hex: so nothing else, a path or a word, is ever kept.
          id: z.string().regex(/^[0-9a-f]{8,64}$/),
          kind: kindEnum,
          outcome: z.enum(["taken", "declined", "typed", "past", "left"]),
          letters: z.number().int().min(0).max(400).default(0),
          key: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .optional(),
          taken: z
            .object({
              note: z.string().regex(/^[0-9a-f]{64}$/),
              keys: z
                .array(z.string().regex(/^[0-9a-f]{64}$/))
                .min(1)
                .max(6),
            })
            .optional(),
        }),
      )
      .min(1)
      .max(50),
  }),
  output: z.object({ recorded: z.number() }),
  // Pompom's own records, as Focus keeps its sessions; the index is not touched.
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { events }) {
    return { recorded: ctx.writer().records.completions.record(events, ctx.now) };
  },
  format: (o) => `Kept ${o.recorded}.`,
});

export const spellCompleteStats = defineCommand({
  name: "spell complete stats",
  feature: "spelling",
  summary: "How often completions were shown, taken, turned down and typed past, on this computer",
  input: z.object({
    days: z.number().int().min(1).max(LEARN_DAYS).default(LEARN_DAYS),
  }),
  output: z.object({
    days: z.number(),
    word: counts,
    name: counts,
    abbreviation: counts,
    sequence: counts,
    phrase: counts,
    date: counts,
    pinyin: counts,
  }),
  effects: { vault: "none", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { days }) {
    return { days, ...ctx.writer().records.completions.stats(days, ctx.now) };
  },
  format(o) {
    const line = (label: string, c: z.infer<typeof counts>) =>
      `${label}: ${c.shown} shown, ${c.taken} taken, ${c.declined} turned down, ${c.past} typed past, ${c.typed} typed in full, ${c.letters} letters saved`;
    return [
      `Over the last ${o.days} days:`,
      line("Words", o.word),
      line("Names", o.name),
      line("Abbreviations", o.abbreviation),
      line("Sequences", o.sequence),
      line("Phrases", o.phrase),
      line("Dates", o.date),
      line("Pinyin", o.pinyin),
    ].join("\n");
  },
});

export const spellCompleteForget = defineCommand({
  name: "spell complete forget",
  feature: "spelling",
  summary: "Forget what completion has learned from you, and its counts",
  input: z.object({}),
  output: z.object({ forgotten: z.number() }),
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx) {
    return { forgotten: ctx.writer().records.completions.forget() };
  },
  format: () => "Completion has forgotten what it learned.",
});

export const SPELL_COMMANDS = [
  spellCompleteRecord,
  spellCompleteStats,
  spellCompleteForget,
  spellFix,
  spellDictionary,
  spellCheck,
  spellSuggest,
  spellComplete,
  spellPinyin,
  spellWords,
  spellSlips,
  spellAdd,
  spellRemove,
];
