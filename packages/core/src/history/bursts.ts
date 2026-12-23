// Bursts: the unit of "deleted together". Saves less than 30 seconds apart are one burst, so a
// selection deleted in one keystroke, or a quick run of deletions, comes back as one, while a
// deliberate cut a few minutes earlier stays apart.

/** Saves closer than this belong to one burst. */
export const BURST_GAP_MS = 30_000;

/** One recent save: when it was made, and the note's text just before it. */
export interface SaveRow {
  id: number;
  at: number;
  before: string;
}

export interface Burst {
  /** Its first save's number, or 0 for a change with no saves recorded. */
  id: number;
  /** When its first and last saves were made. */
  at: number;
  end: number;
  /** The saves it holds, oldest first. */
  saves: number[];
  /** The note just before it and just after it. */
  before: string;
  after: string;
}

/**
 * The bursts of a run of saves, oldest first. Each save holds the text from before it, so a burst
 * runs from its first save's text to the next burst's first save's text, or to `end` for the last.
 */
export function burstsOf(saves: SaveRow[], end: string, gap = BURST_GAP_MS): Burst[] {
  const sorted = [...saves].sort((a, b) => a.at - b.at || a.id - b.id);
  const groups: SaveRow[][] = [];
  for (const s of sorted) {
    const last = groups[groups.length - 1];
    const prev = last?.[last.length - 1];
    if (last && prev && s.at - prev.at < gap) last.push(s);
    else groups.push([s]);
  }
  return groups.map((g, k) => {
    const first = g[0] as SaveRow;
    const next = groups[k + 1]?.[0];
    return {
      id: first.id,
      at: first.at,
      end: (g[g.length - 1] as SaveRow).at,
      saves: g.map((s) => s.id),
      before: first.before,
      after: next ? next.before : end,
    };
  });
}
