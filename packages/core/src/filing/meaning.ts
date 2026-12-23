// Filing by meaning's verdict for one passage of the day (docs/filing-meaning-plan.md, section 2):
// the nearest notes by its stored vectors, every rule of who may receive applied before the
// shortlist is taken, and the best one offered only when it clears the model's cut-off for the
// passage's language and leads the second by the margin. One destination, never "Also in": two
// close candidates leave the passage in the day. Pure: the finder, the skip and the cut-offs are
// given, so the bench and the server judge with this same code.
import { parseNoteAlone } from "../markdown/parse.ts";
import type { Found } from "../meaning/finder.ts";
import { measure, passagesOf } from "./passages.ts";

/** A passage's language, as the bench sets cut-offs: Chinese, English, or both in one paragraph. */
export type PassageLang = "en" | "zh" | "mixed";

/** One language's cut-off and margin, from the model's record, with the version they were set at. */
export interface MeaningCut {
  version: string;
  cutoff: number;
  margin: number;
}

/** A note meaning found for a passage: its score, and the line its closest passage starts on. */
export interface MeaningCandidate {
  path: string;
  score: number;
  line?: number;
  /** The note's text hash when its pieces were read: the evidence's line belongs to that text. */
  noteHash?: string;
}

/** How a passage of several pieces scores a note: its best piece, or its pieces' average. */
export type PieceScoring = "best" | "average";

export type MeaningVerdict =
  | {
      kind: "home";
      path: string;
      score: number;
      second: number;
      cut: string;
      /** Where the closest passage in the note starts: the evidence, read again from the note. */
      line?: number;
      /** The note's text hash that line belongs to; another text quotes nothing. */
      noteHash?: string;
    }
  | {
      kind: "none";
      /**
       * `off`: no cut-off for this language (it stays off); `unsure`: the meaning index is not fully
       * read; `few`: fewer than two candidates, so the margin cannot be trusted; `below`: the best
       * is under the cut-off; `close`: the second is within the margin.
       */
      why: "off" | "unsure" | "few" | "below" | "close";
    };

const CJK = /[㐀-䶿一-鿿豈-﫿]/g;
const LATIN_WORD = /[A-Za-z][A-Za-z'-]*/g;

/**
 * A passage's language: Chinese when at least nine in ten of its words are Chinese characters,
 * English when none are, mixed otherwise (a Chinese character counted as a word, as filing's
 * length rule does).
 */
export function passageLang(text: string): PassageLang {
  const zh = (text.match(CJK) ?? []).length;
  const en = (text.match(LATIN_WORD) ?? []).length;
  if (zh === 0) return "en";
  if (en === 0 || zh >= 9 * en) return "zh";
  return "mixed";
}

/** An 8-bit vector back to unit length, for the finder. */
export function unitOf(p: { q: Int8Array; scale: number }): Float32Array {
  const v = new Float32Array(p.q.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    const x = (p.q[i] as number) * p.scale;
    v[i] = x;
    n += x * x;
  }
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] = (v[i] as number) / n;
  return v;
}

/** Candidates, best first: each note's score by the way given, over every piece's finds. */
export function candidates(
  pieces: Float32Array[],
  find: (
    v: Float32Array,
    limit: number,
    skip: Iterable<string>,
  ) => (Pick<Found, "path" | "score"> & { line?: number; noteHash?: string })[],
  skip: Iterable<string>,
  o: { limit?: number; scoring?: PieceScoring } = {},
): MeaningCandidate[] {
  const skipped = [...skip];
  const per = new Map<
    string,
    { scores: number[]; best: number; line?: number; noteHash?: string }
  >();
  for (const v of pieces)
    for (const f of find(v, o.limit ?? 20, skipped)) {
      const had = per.get(f.path) ?? { scores: [], best: Number.NEGATIVE_INFINITY };
      had.scores.push(f.score);
      // The evidence is the closest passage: where the best-scoring piece matched.
      if (f.score > had.best) {
        had.best = f.score;
        if (f.line !== undefined) had.line = f.line;
        else delete had.line;
        if (f.noteHash !== undefined) had.noteHash = f.noteHash;
        else delete had.noteHash;
      }
      per.set(f.path, had);
    }
  const average = o.scoring === "average";
  return [...per]
    .map(([path, x]) => ({
      path,
      // A note one piece did not find counts nothing for it in the average.
      score: average ? x.scores.reduce((a, b) => a + b, 0) / pieces.length : x.best,
      ...(x.line !== undefined ? { line: x.line } : {}),
      ...(x.noteHash !== undefined ? { noteHash: x.noteHash } : {}),
    }))
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
}

/** The verdict from the candidates: the best, only past the cut-off and ahead by the margin. */
export function judge(
  found: MeaningCandidate[],
  cut: MeaningCut | undefined,
  complete: boolean,
): MeaningVerdict {
  if (!cut) return { kind: "none", why: "off" };
  if (!complete) return { kind: "none", why: "unsure" };
  const [a, b] = found;
  if (!a || !b) return { kind: "none", why: "few" };
  if (a.score < cut.cutoff) return { kind: "none", why: "below" };
  if (a.score - b.score < cut.margin) return { kind: "none", why: "close" };
  return {
    kind: "home",
    path: a.path,
    score: a.score,
    second: b.score,
    cut: cut.version,
    ...(a.line !== undefined ? { line: a.line } : {}),
    ...(a.noteHash !== undefined ? { noteHash: a.noteHash } : {}),
  };
}

/**
 * Long enough to be matched by meaning (section 2.1): 20 words, or 40 Chinese characters, or a mix
 * weighing as much. Shorter passages carry too little meaning for a margin to be trusted.
 */
export function meaningEligible(text: string): boolean {
  const { words, chinese } = measure(text);
  return words + chinese / 2 >= 20;
}

/**
 * A day's passages the meaning reader embeds, as filing cuts them: every one long enough, whether
 * or not links, tags and names place it now, since what they place changes as notes change and a
 * vector kept ready costs nothing on the card's path. Which are matched is decided when looked at.
 */
export function dayPassagesForMeaning(path: string, text: string): string[] {
  const note = parseNoteAlone(path, text);
  return passagesOf(note, text)
    .passages.map((p) => p.text)
    .filter(meaningEligible);
}

/** A note's language for a direction: Chinese when its Chinese characters weigh most, else English. */
export type NoteLang = "en" | "zh";

/** A note's language, as the bench reads it: Chinese characters past 30% of its letters, counted twice. */
export function noteLang(text: string): NoteLang {
  const zh = (text.match(CJK) ?? []).length;
  return zh * 2 > text.replace(/\s/g, "").length * 0.3 ? "zh" : "en";
}

type FilingRecord =
  | {
      version: string;
      directions?: Partial<Record<string, { cutoff: number; margin: number }>>;
    }
  | undefined;

/** Whether any direction from this passage language is on: otherwise nothing is looked for. */
export function langOn(filing: FilingRecord, lang: PassageLang): boolean {
  return Object.keys(filing?.directions ?? {}).some((k) => k.startsWith(`${lang}>`));
}

/** The cut-off for one direction from a model's filing record; undefined keeps it off. */
export function cutFrom(
  filing: FilingRecord,
  lang: PassageLang,
  into: NoteLang,
): MeaningCut | undefined {
  const c = filing?.directions?.[`${lang}>${into}`];
  return filing && c ? { version: filing.version, ...c } : undefined;
}
