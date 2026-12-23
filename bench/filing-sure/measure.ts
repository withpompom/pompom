import { noteLang, passageLang } from "../../packages/core/src/filing/meaning.ts";
import type { Candidate } from "../../packages/core/src/filing/signals.ts";

export const KINDS = ["link", "tag", "name"] as const;
export type Kind = (typeof KINDS)[number];
/** The bar's cells: each kind for each passage language (Day-first plan, item 13: nine cells). */
export const LANGS = ["en", "zh", "mixed"] as const;
export type Lang = (typeof LANGS)[number];
/** Exact directions, passage > destination note, reported beside the cells for information. */
export const DIRECTIONS = ["en>en", "en>zh", "zh>en", "zh>zh", "mixed>en", "mixed>zh"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const BARS: Record<Kind, number> = { link: 0.95, tag: 0.9, name: 0.9 };

export function kindOf(candidate: Pick<Candidate, "evidence">): Kind {
  if (candidate.evidence.some((e) => e.kind === "link")) return "link";
  if (candidate.evidence.some((e) => e.kind === "tag")) return "tag";
  if (candidate.evidence.some((e) => e.kind === "mention" || e.kind === "heading")) return "name";
  throw new Error("A sure suggestion must have signal evidence.");
}

export function directionOf(passage: string, note: string): Direction {
  return `${passageLang(passage)}>${noteLang(note)}`;
}

/** Lower endpoint of the two-sided 90% Wilson score interval: z = Phi^-1(0.95). */
export function wilsonLower(right: number, made: number): number {
  if (!Number.isInteger(right) || !Number.isInteger(made) || right < 0 || made < right)
    throw new Error("Counts must be whole numbers with 0 <= right <= made.");
  if (made === 0) return 0;
  const z = 1.6448536269514722;
  const z2 = z * z;
  const p = right / made;
  return Math.max(
    0,
    (p + z2 / (2 * made) - z * Math.sqrt((p * (1 - p) + z2 / (4 * made)) / made)) / (1 + z2 / made),
  );
}

export function minimumN(bar: number): number {
  if (!(bar > 0 && bar < 1)) throw new Error("The bar must lie between zero and one.");
  let n = 1;
  while (wilsonLower(n, n) < bar) n++;
  return n;
}

export function verdict(kind: Kind, right: number, made: number) {
  const lower90 = wilsonLower(right, made);
  const minimum = minimumN(BARS[kind]);
  return {
    made,
    right,
    rate: made ? right / made : null,
    lower90,
    bar: BARS[kind],
    minimum,
    status: made < minimum ? "too few = missed" : lower90 >= BARS[kind] ? "pass" : "missed",
  };
}
