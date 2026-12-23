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

export const KNOWN: Known[] = [
  {
    case: "album row · 1 blank lines above · Backspace at the block's bottom edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "album row · 1 blank lines above · Backspace at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "album row · 1 blank lines above · Delete at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "small picture · 1 blank lines above · Backspace at the block's bottom edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "small picture · 1 blank lines above · Delete at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "wide picture · 0 blank lines below · ArrowUp from the line below",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "wide picture · 1 blank lines above · Backspace at the block's bottom edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "wide picture · 1 blank lines above · Delete at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own once the matrix runs in editing (the whole run of 10 December 2026, 14:34, main 32eb5da41 with a-matrix-lane), not Q2's; Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "album grid · 1 blank lines above · Backspace at the block's bottom edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own family (picture ring lost after Backspace or Delete at an edge with one blank line above): the same cases fail for album row, small and wide picture on main (the whole run of 10 December 2026, 14:34); tall picture and album grid were not in that filtered check and show it in Q2's whole Mac (the whole run of 10 December 2026, 18:12). Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "album grid · 1 blank lines above · Backspace at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own family (picture ring lost after Backspace or Delete at an edge with one blank line above): the same cases fail for album row, small and wide picture on main (the whole run of 10 December 2026, 14:34); tall picture and album grid were not in that filtered check and show it in Q2's whole Mac (the whole run of 10 December 2026, 18:12). Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "album grid · 1 blank lines above · Delete at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own family (picture ring lost after Backspace or Delete at an edge with one blank line above): the same cases fail for album row, small and wide picture on main (the whole run of 10 December 2026, 14:34); tall picture and album grid were not in that filtered check and show it in Q2's whole Mac (the whole run of 10 December 2026, 18:12). Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "tall picture · 1 blank lines above · Backspace at the block's bottom edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own family (picture ring lost after Backspace or Delete at an edge with one blank line above): the same cases fail for album row, small and wide picture on main (the whole run of 10 December 2026, 14:34); tall picture and album grid were not in that filtered check and show it in Q2's whole Mac (the whole run of 10 December 2026, 18:12). Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "tall picture · 1 blank lines above · Delete at the block's top edge",
    fault: "picture 1's ring is missing",
    owner: "A",
    until: "2026-12-28",
    why: "Main's own family (picture ring lost after Backspace or Delete at an edge with one blank line above): the same cases fail for album row, small and wide picture on main (the whole run of 10 December 2026, 14:34); tall picture and album grid were not in that filtered check and show it in Q2's whole Mac (the whole run of 10 December 2026, 18:12). Stream A fixes it in R or A15. Renewed 18 December 2026 to 0.1.1's cut (Stream C's read that morning: still red on main on Mac, Linux and Windows, no regression); mended in its batch 3 (picture-row-older-faults).",
  },
  {
    case: "album row · 0 blank lines above · Control+ArrowDown from the line above",
    fault: "picture 1's ring is missing",
    owner: "A",
    platform: "win32",
    until: "2026-12-28",
    why: "On Windows, and on Linux (below), since a-row-click (Stream C's Windows lane of its gate, run 20261218T024455; never in 757 Windows runs before). The row mend's Ctrl+Down stops at the row's top edge, as ArrowDown does; the ring is not painted in that one state; the caret, typing and undo are right (C's Windows probe, 18 December 2026: cloud-win/20261218T071534 on the gate, 071937 on main, where Ctrl+Down skips the row). Stream A mends it in 0.1.1's batch 3, with row-cursor-unpainted.",
  },
  {
    case: "album row · 0 blank lines above · Control+ArrowDown from the line above",
    fault: "picture 1's ring is missing",
    owner: "A",
    engine: "chromium",
    platform: "linux",
    until: "2026-12-28",
    why: "The same fault as on Windows, above, on Linux too (Stream C's read of the whole Linux run on c44500148, 20261218T091312; not in the nightly before that merge). Goes with the same mend.",
  },
];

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
