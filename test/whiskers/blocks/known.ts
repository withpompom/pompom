// The block matrix's known failures (docs/hand-checks-plan.md, "When a check fails"): each by its
// case and its failure's words, with an owner and an end date. A listed failure is not counted until
// its date; one that stops failing fails the list, so it is taken off when its fix merges.

export interface Known {
  /** The case's name as a failure prints it, and words from the failure. */
  case: string;
  fault: string;
  owner: "A" | "C" | "D";
  /** Only in this engine; both when left out. */
  engine?: "chromium" | "webkit";
  /** Only on this system (Node's process.platform); every system when left out. */
  platform?: "darwin" | "linux" | "win32";
  /** The last day it may stay listed (UTC). */
  until: string;
  why: string;
}

export const KNOWN: Known[] = [];

/** Splits a kind's failures into those that count and the known ones; adds a line for each known one that no longer fails. */
export function sortFailures(
  failures: string[],
  kind: string,
  ranAll: boolean,
  engine: "chromium" | "webkit" = "chromium",
  today = new Date().toISOString().slice(0, 10),
  platform: string = process.platform,
): string[] {
  const mine = KNOWN.filter(
    (k) =>
      k.case.startsWith(`${kind} · `) &&
      (!k.engine || k.engine === engine) &&
      (!k.platform || k.platform === platform),
  );
  const matches = (f: string, k: Known) => f.startsWith(`${k.case}: `) && f.includes(k.fault);
  const out = failures.filter((f) => !mine.some((k) => k.until >= today && matches(f, k)));
  if (ranAll)
    for (const k of mine)
      if (!failures.some((f) => matches(f, k)))
        out.push(
          `${k.case}: listed as known ("${k.fault}") but no longer fails: take it off test/whiskers/blocks/known.ts`,
        );
  return out;
}
