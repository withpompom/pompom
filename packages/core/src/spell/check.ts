// Spelling (docs/spelling-plan.md): whether a word is a word, and what it may have meant. The
// English word lists are the SCOWL-derived Hunspell dictionaries (MIT and BSD), read by nspell. A
// word right in British or American English is never marked, whichever is chosen; the choice
// decides what is suggested. Your own words (section 6) and your dictionary count as words too.

import type { NSpell } from "nspell";

export type English = "british" | "american";

export interface Dictionaries {
  british: NSpell;
  american: NSpell;
}

/** Common English words, sorted, each with how common it is (Zipf times 100), for completion. */
export interface CommonWords {
  words: string[];
  zipf: Uint16Array;
}

/** The common words' list read into a sorted array and its frequencies. */
function commonWords(text: string): CommonWords {
  const lines = text.split("\n").filter(Boolean);
  const words: string[] = new Array(lines.length);
  const zipf = new Uint16Array(lines.length);
  lines.forEach((l, i) => {
    const tab = l.indexOf("\t");
    words[i] = l.slice(0, tab);
    zipf[i] = Number(l.slice(tab + 1));
  });
  return { words, zipf };
}

let loading: Promise<Dictionaries> | undefined;
let loadingCommon: Promise<CommonWords> | undefined;

/**
 * The two word lists, loaded once, after the first usable screen (about 300 ms): until then
 * nothing is checked. A headless command loads them on first use.
 */
export function dictionaries(): Promise<Dictionaries> {
  loading ??= (async () => {
    const [{ default: nspell }, { default: gb }, { default: us }] = await Promise.all([
      import("nspell"),
      import("dictionary-en-gb"),
      import("dictionary-en"),
    ]);
    return { british: nspell(gb), american: nspell(us) };
  })();
  return loading;
}

/**
 * The common words' list (about 580 KB), loaded once, only when a completion first finds none of
 * your words going on from a start: checking and your own completions never wait for it.
 */
export function commonList(): Promise<CommonWords> {
  loadingCommon ??= import("./english-words.ts").then((m) => commonWords(m.ENGLISH_WORDS));
  return loadingCommon;
}

/**
 * Common slips: never counted as a word, however often your notes use them (a repeated typo must
 * not become a word), and fixed as you type when that is switched on. Each with its one fix.
 */
export const SLIPS: Readonly<Record<string, string>> = {
  teh: "the",
  hte: "the",
  adn: "and",
  nad: "and",
  taht: "that",
  thta: "that",
  wiht: "with",
  whit: "with",
  recieve: "receive",
  recieved: "received",
  beleive: "believe",
  acheive: "achieve",
  seperate: "separate",
  definately: "definitely",
  occured: "occurred",
  occurence: "occurrence",
  untill: "until",
  wich: "which",
  becuase: "because",
  thier: "their",
  freind: "friend",
  alot: "a lot",
  tommorow: "tomorrow",
  tomorow: "tomorrow",
  goverment: "government",
  enviroment: "environment",
  wierd: "weird",
  begining: "beginning",
  calender: "calendar",
  accomodate: "accommodate",
  neccessary: "necessary",
  noticable: "noticeable",
  publically: "publicly",
  realy: "really",
  similiar: "similar",
  succesful: "successful",
  truely: "truly",
  wether: "whether",
  arguement: "argument",
  existance: "existence",
};

/** A word's plain form for comparing: the curly apostrophe made straight. */
export const plainWord = (word: string) => word.replace(/’/g, "'");

/** Whether `word` is a slip on the list, in any capitals. */
export const isSlip = (word: string) => Object.hasOwn(SLIPS, plainWord(word).toLowerCase());

/**
 * Whether a word is a word: in either English, among your words or in your dictionary (`known`,
 * which compares without regard to capitals). "Me's" is "Me" with 's; a hyphenated word not in the
 * lists is a word when each part is.
 */
export function isWord(d: Dictionaries, word: string, known: (w: string) => boolean): boolean {
  const w = plainWord(word);
  if (isSlip(w)) return false;
  const one = (x: string) =>
    known(x) ||
    d.british.correct(x) ||
    d.american.correct(x) ||
    // A capital at a sentence's start: the word in lower case.
    (/^\p{Lu}\p{Ll}/u.test(x) &&
      (d.british.correct(x.toLowerCase()) || d.american.correct(x.toLowerCase())));
  if (one(w)) return true;
  // "café" and "naïve": the word lists keep the plain spelling.
  const plain = w.normalize("NFD").replace(/\p{M}/gu, "");
  if (plain !== w && one(plain)) return true;
  const base = w.replace(/'s$/i, "");
  if (base !== w && one(base)) return true;
  if (w.includes("-")) return w.split("-").every((part) => part.length < 3 || one(part));
  return false;
}
