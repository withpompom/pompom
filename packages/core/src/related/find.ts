// Finding a note's related notes (docs/related-notes-plan.md, section 3): every note's vector
// compared with the open one's, the vault's average taken away; the best 40 (80 for bge-m3) scored
// again by their passages; those above the vault's own threshold kept, at most five, each with the passage that
// matched best as its reason.

import { looksLikeTable, tableLineWords } from "../tables/row-words.ts";
import { shownWords } from "../tasks/shown-words.ts";
import type { NearTable } from "./bits.ts";
import {
  CANDIDATE_PASSAGES,
  centred,
  closest,
  OPEN_PASSAGES,
  rescore,
  type ScoredPassage,
  unquantise,
} from "./maths.ts";
import type { NoteRow, Stats } from "./store.ts";

export const CANDIDATES = 40;
export const LISTED = 5;

/**
 * bge-m3 (1024 numbers) takes more first-pass candidates and a fixed floor under the strictness
 * (docs/related-strictness-plan.md, measured on real-shaped vaults of 1,880, 9,880 and 29,880 notes;
 * 0.41, which keeps lone notes empty at all three, chosen on 17 November 2026).
 * Random pairs spread less as a vault grows more varied, so the strictness alone, counted in their
 * spread, fell to a score of 0.30 at 10,000 notes, where lone notes found chance matches; a short
 * note often lies outside the first 40 by its note vector, so long notes were listed twice as often.
 */
export const WIDE_CANDIDATES = 80;
export const WIDE_FLOOR = 0.41;

/**
 * Whether a note's vector is bge-m3's (1024 numbers) rather than e5-small's (384): the one place
 * the rule is chosen, as the finder's table is chosen by the reader's width. A third model gets its
 * own measured rule here, not bge-m3's by default: only bge-m3's width (`BGE_M3.dim`) takes this
 * one, any other keeps today's (Codex review, 17 November 2026).
 */
const WIDE_DIM = 1024;
export const isWide = (numbers: number) => numbers === WIDE_DIM;

/** The score a candidate must reach, for a note of `numbers` numbers. */
export function thresholdOf(stats: Pick<Stats, "mean" | "sd">, k: number, numbers: number): number {
  const byStrictness = stats.mean + k * stats.sd;
  return isWide(numbers) ? Math.max(WIDE_FLOOR, byStrictness) : byStrictness;
}

/**
 * A little off a candidate's score for every passage it had to offer, so a long note does not win
 * by having many to try; set on the messy vault (section 9's gate on long and short notes).
 */
export const LENGTH_PENALTY = 0.027;

/**
 * How far above a typical pair a score must be, in standard deviations. The best of more
 * candidates is higher by chance, so it grows with the vault; set on generated vaults of three
 * sizes so a note with nothing related gets an empty list at least 19 times in 20.
 */
export function strictness(notes: number): number {
  // 3.4 at 1,000 notes: on the realistic vault (1,374 notes, `pnpm bench:related`, 26 October
  // 2026) 19 of 20 notes on subjects no other note shares got an empty list.
  return 3.4 + 0.5 * Math.log10(Math.max(notes, 1000) / 1000);
}

export interface Related {
  path: string;
  score: number;
  /** The candidate's passage that matched best: its first line and first words. */
  line: number;
  preview: string;
}

type Vectors = (hashes: string[]) => Map<string, Float32Array>;

function scored(
  row: NoteRow,
  vectors: Vectors,
  muPassage: Float32Array[],
): (ScoredPassage & { preview: string })[] {
  const got = vectors(row.passages.map((p) => p.hash));
  const out: (ScoredPassage & { preview: string })[] = [];
  for (const p of row.passages) {
    const v = got.get(p.hash);
    if (v)
      out.push({
        v: centred(v, muPassage[p.script ?? 0] as Float32Array),
        line: p.line,
        text: p.hash,
        // No repeat's id and no daily note's place; a preview stored before tables were read as rows shows the first row's pairs (K6).
        preview: shownWords(
          looksLikeTable(p.preview) ? tableLineWords(p.preview, 0, []).text : p.preview,
        ),
      });
  }
  return out;
}

/** The open note's side of the rescoring: its vector and closest passages, worked out once. */
function openSide(open: NoteRow, vectors: Vectors, s: Pick<Stats, "mu" | "muPassage">) {
  const q = centred(unquantise(open.q, open.scale), s.mu[open.script] as Float32Array);
  return { q, mine: closest(scored(open, vectors, s.muPassage), q, OPEN_PASSAGES) };
}

/** One note scored against another by their passages: the rescoring, also used for the threshold. */
export function scorePair(
  open: NoteRow,
  other: NoteRow,
  vectors: Vectors,
  s: Pick<Stats, "mu" | "muPassage">,
  /** The bench of step 9b tries others; Pompom uses its own. */
  penalty = LENGTH_PENALTY,
  /** The open note's side, when scoring many candidates against one note. */
  side = openSide(open, vectors, s),
): { score: number; reason: ScoredPassage & { preview: string } } | null {
  const { q, mine } = side;
  const theirs = closest(
    scored(other, vectors, s.muPassage),
    q,
    CANDIDATE_PASSAGES,
  ) as (ScoredPassage & {
    preview: string;
  })[];
  const r = rescore(mine, theirs, other.passages.length, penalty);
  return r && { score: r.score, reason: r.reason as ScoredPassage & { preview: string } };
}

/**
 * The open note's related notes. `skip` leaves out, before the first pass takes its best, the note itself,
 * notes it links to or that link to it, its unlinked mentions and daily notes.
 */
export function findRelated(
  open: NoteRow,
  table: NearTable,
  row: (path: string) => NoteRow | undefined,
  vectors: Vectors,
  stats: Stats,
  skip: (path: string) => boolean,
  /** How strict, in standard deviations; by default the calibrated one for the vault's size. */
  k = strictness(table.size),
  penalty = LENGTH_PENALTY,
): Related[] {
  const side = openSide(open, vectors, stats);
  const threshold = thresholdOf(stats, k, open.q.length);
  const first = isWide(open.q.length) ? WIDE_CANDIDATES : CANDIDATES;
  const out: Related[] = [];
  for (const c of table.nearest(side.q, first, (p) => p === open.path || skip(p))) {
    const other = row(c.path);
    if (!other) continue;
    const r = scorePair(open, other, vectors, stats, penalty, side);
    if (!r || r.score < threshold) continue;
    out.push({ path: c.path, score: r.score, line: r.reason.line, preview: r.reason.preview });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, LISTED);
}
