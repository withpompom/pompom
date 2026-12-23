// Spelling (docs/spelling-plan.md, sections 5 and 7): the one engine the commands and the editor
// use. It checks a text's prose against the word lists, your words and your dictionary, offers
// spellings, and completes a word's start, always for one audience: what a caller may not see never
// changes what it is told.

import { commonInCapitals, shortOfPlural } from "./abbrevs.ts";
import {
  type CommonWords,
  type Dictionaries,
  type English,
  isSlip,
  isWord,
  plainWord,
  SLIPS,
} from "./check.ts";
import { wholeSyllables } from "./pinyin.ts";
import { proseWords } from "./prose.ts";
import { COMPLETION_RULES, NOTE_WEIGHT } from "./rules.ts";
import { distance, suggest } from "./suggest.ts";

/** What the engine may know, already narrowed to the caller's audience. */
export interface SpellSources {
  english: English;
  /** Of these words (lower case), the ones you use: what may be offered or written. */
  known(keys: readonly string[]): Set<string>;
  /**
   * Of these words, the ones you use anywhere, for judging only the words already typed (never what
   * is offered): wider than `known` in a public note on Pompom's own screens. `known` when absent.
   */
  typed?(keys: readonly string[]): Set<string>;
  /** Your words near a typo, as written, with how often you use each. */
  near(word: string): ReadonlyMap<string, number>;
  /**
   * Your words starting with a lower-case start, the likeliest first, each with its weight: its uses,
   * weighted by nearness to the note being written when there is one.
   */
  prefix(start: string, limit: number): { word: string; uses: number }[];
  /**
   * Note titles and aliases starting with a lower-case start, as written, up to `limit`; `more` when
   * there may be others not returned. Optional.
   */
  names?(start: string, limit: number): { names: string[]; more: boolean };
  /** Words in your dictionary, in lower case; none for a restricted caller. */
  dictionary: ReadonlySet<string>;
  /** Words the note in front of you uses, in lower case. */
  inNote?: ReadonlySet<string>;
  /**
   * Of these short forms (capitals, no plural "s"), the ones you have defined as abbreviations
   * (docs/completion-plan.md, 15.5): their plurals ("LLMs") are not marked. Optional.
   */
  shorts?(shorts: readonly string[]): Set<string>;
  /** A spelling chosen before for a typo, by its lower case; Pompom's own screens only. */
  chosen?: (typo: string) => string | undefined;
}

export interface Mark {
  word: string;
  from: number;
  to: number;
  /** Up to five spellings, when asked for. */
  suggestions?: string[];
}

/** The words of a text's prose that may be misspelt, in order. */
export function checkText(
  d: Dictionaries,
  text: string,
  sources: SpellSources,
  withSuggestions: boolean,
): Mark[] {
  const words = proseWords(text);
  const keys = (w: string) => {
    const k = plainWord(w).toLowerCase();
    const parts = k.includes("-") ? k.split("-") : [];
    return [k, k.replace(/'s$/, ""), ...parts];
  };
  const yours = (sources.typed ?? sources.known)(words.flatMap((w) => keys(w.word)));
  const known = (w: string) => {
    const k = plainWord(w).toLowerCase();
    return yours.has(k) || sources.dictionary.has(k);
  };
  // A defined short form's plural ("LLMs"): its capitals alone are never checked.
  const plurals = words.flatMap((w) => {
    const s = shortOfPlural(w.word);
    return s && !commonInCapitals(s) ? [s] : [];
  });
  const defined = plurals.length && sources.shorts ? sources.shorts(plurals) : new Set<string>();
  const out: Mark[] = [];
  for (const w of words) {
    const short = shortOfPlural(w.word);
    if (short && defined.has(short)) continue;
    if (isWord(d, w.word, known)) continue;
    out.push({
      word: w.word,
      from: w.from,
      to: w.to,
      ...(withSuggestions ? { suggestions: suggestionsFor(d, w.word, sources) } : {}),
    });
  }
  return out;
}

/**
 * Your words near a typo that are words themselves: in the word lists, your dictionary, or used
 * enough to count as yours. A typo that one note repeats is never offered or fixed to.
 */
function nearWords(d: Dictionaries, word: string, sources: SpellSources): Map<string, number> {
  const near = sources.near(word);
  const known = sources.known([...near.keys()].map((w) => w.toLowerCase()));
  const out = new Map<string, number>();
  for (const [w, n] of near) {
    const k = w.toLowerCase();
    if (isSlip(w)) continue;
    if (known.has(k) || sources.dictionary.has(k) || d.british.correct(w) || d.american.correct(w))
      out.set(w, n);
  }
  return out;
}

/** Up to five spellings for one word. */
export function suggestionsFor(d: Dictionaries, word: string, sources: SpellSources): string[] {
  const chosen = sources.chosen?.(plainWord(word).toLowerCase());
  return suggest(d, sources.english, word, {
    yours: nearWords(d, word, sources),
    ...(sources.inNote ? { inNote: sources.inNote } : {}),
    ...(chosen ? { chosen } : {}),
  });
}

/** A word's start that completion takes: three Latin letters or more. */
const completable = (start: string) => [...start].length >= 3 && /^\p{Script=Latin}+$/u.test(start);

/** A completion's candidates, each with its weight, the likeliest first. */
export type Candidates = { word: string; weight: number }[];

/**
 * Your words going on from a start, the start itself among them ("the" written 500 times wins over
 * "therefore", so nothing is offered after "the"), weighted by nearness as `prefix` gives them (the
 * note in front of you and its context counting more); a slip is never offered. Nothing for a start
 * completion does not take.
 */
export function ownCandidates(start: string, sources: SpellSources): Candidates | undefined {
  if (!completable(start)) return undefined;
  return sources
    .prefix(start.toLowerCase(), 30)
    .filter((c) => !isSlip(c.word))
    .map((c) => ({ word: c.word, weight: c.uses }))
    .sort((a, b) => b.weight - a.weight);
}

/**
 * The candidates less the start's own half-typed copy: once the note is saved with "philo" half
 * typed, that copy weighs one use in the vault and NOTE_WEIGHT more in the note, and would hold off
 * "philosophy" for good. Only that one copy is taken off, so a start that is a word you use ("the",
 * "car") stays the rival it is (the quality check, which tuned the rules, never counts the paragraph
 * being typed, so it has no such copy to take off).
 */
export function withoutTypedCopy(
  start: string,
  found: Candidates,
  inNote: ReadonlySet<string> | undefined,
): Candidates {
  const typed = start.toLowerCase();
  if (!inNote?.has(typed)) return found;
  return found
    .map((c) =>
      c.word.toLowerCase() === typed ? { word: c.word, weight: c.weight - 1 - NOTE_WEIGHT } : c,
    )
    .filter((c) => c.weight > 0)
    .sort((a, b) => b.weight - a.weight);
}

/**
 * The rest of a word from its candidates, when one is clearly the likeliest (`COMPLETION_RULES`: three
 * times as used as the next, and with its longer forms 80% of all the start's uses), and adding at
 * least three letters.
 */
export function restFrom(start: string, found: Candidates): string | undefined {
  // The start itself stays a rival: "the" written 500 times holds off "therefore". Its half-typed
  // copy in the note being written is taken off before this (`withoutTypedCopy`).
  // A longer form of the leader is no rival: "organisation" is offered over "organisations",
  // which typing on reaches.
  const [first] = found;
  const second = found
    .slice(1)
    .find((c) => !c.word.toLowerCase().startsWith((first?.word ?? "").toLowerCase()));
  if (!first || (second && first.weight < second.weight * COMPLETION_RULES.wordLead))
    return undefined;
  // The share among the candidates given: your words' first 30, or the common words up to the
  // first rival (the lead making the share at least three quarters, so 80% still asks more).
  const lead = first.word.toLowerCase();
  let mine = 0;
  let total = 0;
  for (const c of found) {
    total += c.weight;
    if (c.word.toLowerCase().startsWith(lead)) mine += c.weight;
  }
  if (mine < COMPLETION_RULES.wordShare * total) return undefined;
  if ([...first.word].length < [...start].length + 3) return undefined;
  // The rest, written as the start was: "Philo" goes on with the word's own letters.
  return first.word.slice(start.length);
}

/**
 * The commonest English words with this start (lower case) that the chosen English spells so, up to
 * the first that is not a longer form of the leader, weighed by how often they are used (a Zipf step
 * of 0.3 is about twice as often).
 */
export function commonFrom(
  d: Dictionaries,
  common: CommonWords,
  lower: string,
  english: English,
): Candidates {
  const { words, zipf } = common;
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((words[mid] as string) < lower) lo = mid + 1;
    else hi = mid;
  }
  const range: number[] = [];
  for (let i = lo; i < words.length && (words[i] as string).startsWith(lower); i++) range.push(i);
  range.sort((a, b) => (zipf[b] as number) - (zipf[a] as number));
  const list = english === "british" ? d.british : d.american;
  const out: Candidates = [];
  for (const i of range) {
    const w = words[i] as string;
    if (isSlip(w) || !list.correct(w)) continue;
    out.push({ word: w, weight: 10 ** ((zipf[i] as number) / 100) });
    if (out.length >= 20 || (out.length >= 2 && !w.startsWith((out[0] as { word: string }).word)))
      break;
  }
  return out;
}

/**
 * The rest of the word being typed from a note's name (its title or an alias), when the start holds
 * two words or more and the names of up to four words that go on from it, begun with the same first
 * letter as written, all go on with the same word, by at least three letters: "Ye W" then "enjie",
 * "Dr Oka" then "for" (never "for meeting"). The start keeps what was typed.
 */
export function completeName(start: string, sources: SpellSources): string | undefined {
  if (
    !sources.names ||
    !/^[\p{Script=Latin}\p{M}\p{N}]+(?: [\p{Script=Latin}\p{M}\p{N}]*)+$/u.test(start)
  )
    return undefined;
  if ([...start.replace(/ /g, "")].length < 3) return undefined;
  const typed = start.normalize("NFC");
  const lower = typed.toLowerCase();
  // Enough that names this filter drops rarely hide a second one it keeps; with more than that,
  // nothing is offered rather than a guess.
  const got = sources.names(lower, 50);
  if (got.more) return undefined;
  const names = [
    ...new Set(
      got.names
        .map((n) => n.normalize("NFC"))
        // Begun as it is written ("Ye W", not "ye w"), so words that merely start a title, typed
        // in a sentence, do not call it up. Only the first letter is held to it, on purpose: "Ye w"
        // still completes to "Ye wenjie", what was typed being kept.
        .filter((n) => n.trim().split(/\s+/).length <= 4 && n.charAt(0) === typed.charAt(0)),
    ),
  ];
  // The rest goes only to the end of the word being typed: "Dr Oka" gives "for", not "for meeting"
  // from a note named "Dr Okafor meeting", since what follows a name in a sentence is rarely the
  // rest of a title (completion plan, step 1 measured). Cut by the start as matched (NFC), so a
  // start typed decomposed loses no letter of the rest.
  const rests = names.map((n) => /^\S*/u.exec(n.slice(typed.length))?.[0] ?? "");
  const distinct = [...new Set(rests.map((r) => r.toLowerCase()))];
  if (distinct.length !== 1) return undefined;
  const rest = rests[0] as string;
  return [...rest].length >= 3 ? rest : undefined;
}

/**
 * The fix for a word just typed, when it is clear (section 2): a word on the list of common slips,
 * or a word that is no word with exactly one of your words one letter away. Written as the typo
 * was ("Teh" gives "The"). Nothing for a word that is a word, or with more than one candidate.
 */
export function fixFor(d: Dictionaries, word: string, sources: SpellSources): string | undefined {
  const w = plainWord(word);
  const lower = w.toLowerCase();
  const capital = (fix: string) =>
    /^\p{Lu}/u.test(w) ? fix.charAt(0).toUpperCase() + fix.slice(1) : fix;
  const slip = SLIPS[lower];
  if (slip) return capital(slip);
  const known = (sources.typed ?? sources.known)([lower]);
  if (isWord(d, w, (x) => known.has(x.toLowerCase()) || sources.dictionary.has(x.toLowerCase())))
    return undefined;
  // A word that reads as Pinyin is a name or a Chinese word, never a typo of a near English one:
  // "Mei" became "Met" once "met" was a word of yours (Stream D, 30 November and 10 December 2026).
  if (wholeSyllables(lower)) return undefined;
  const near = [...nearWords(d, w, sources).keys()].filter(
    (c) => distance(lower, c.toLowerCase()) === 1,
  );
  const unique = [...new Set(near.map((c) => c.toLowerCase()))];
  if (unique.length !== 1) return undefined;
  const fix = near[0] as string;
  // A word you wrote with a capital that is no word may be a name not written before ("call
  // Mei", "Wei said"): it is fixed only to a name of yours that is no English word ("Wenjei" to
  // "Wenjie"), never to a word one letter away ("Met", "Wet"), even one your notes first write
  // with a capital at a sentence's start. A slip ("Teh") is fixed above, at a sentence's start too.
  if (/^\p{Lu}/u.test(w)) {
    const plain = fix.toLowerCase();
    if (!/^\p{Lu}/u.test(fix) || d.british.correct(plain) || d.american.correct(plain))
      return undefined;
    return fix;
  }
  // Your word as you write it: a name keeps its capital, a plain word follows the typo's.
  return fix;
}
