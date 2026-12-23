// The Graph's topic colours: which of the ten colour slots each topic takes. Pure, so the screen and
// the printout (graph/print) share it and it is tested without a browser; the colours are tokens in
// apps/web/src/styles.css (--topic-0 to --topic-9), and print/colours.ts keeps their light steps.

/**
 * Topic colours: ten slots, each a token in styles.css with a light and a dark step of the same hue
 * (agent blue is kept for agents, grey for loose notes). Ten is as many as stay clearly apart for
 * normal sight in both themes (an OKLab difference of at least 15 between any two, and 13 from
 * agent blue and from the loose notes' grey); eleven would bring two within 13. A vault with more topics reuses a
 * slot only for topics far apart on the map (slotsFor).
 */
export const SLOTS = 10;
/**
 * Slot pairs a touching topic may not take: those that come close for red-green colour blindness
 * in one theme or the other (OKLab difference under 8, Machado's simulation at full strength), and
 * those of one family to normal sight (rose and magenta, green and sea green, sky and deep blue).
 */
export const CLOSE = new Set(["0,5", "1,4", "2,3", "0,9", "3,5", "6,7"]);
/** Whether two slots are the same or a close pair. */
export const alike = (a: number, b: number) =>
  a === b || CLOSE.has(`${Math.min(a, b)},${Math.max(a, b)}`);

/** What a slot is chosen from: a topic's place and size on the map. */
export interface Placed {
  id: number;
  parent: number | null;
  kind: "topic" | "group";
  notes: number;
  x: number;
  y: number;
  r: number;
  /** The colour core keeps for the topic through tidies (0 to 11); its slot is kept where it fits. */
  colour?: number;
}

/**
 * Whether two topics are near enough that their colours must differ: the same slot while the gap
 * between them is narrower than the two together, a close pair while it is narrower than half
 * that. A line, not a slope, so a topic that grows by a note keeps its colour.
 */
export function clashes(a: Placed, sa: number, b: Placed, sb: number): boolean {
  if (!alike(sa, sb)) return false;
  const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
  return gap < (sa === sb ? 1 : 0.5) * (a.r + b.r);
}

/**
 * A slot for each topic at one level (the top level, or one topic's sub-topics), so topics side by
 * side never share a colour or take two a colour-blind eye mixes up, and no two share one while
 * there are slots enough. Each keeps the slot of the colour core keeps for it unless that clashes
 * with a near neighbour or an earlier topic has it; the rest take, in turn, the least used slot
 * that clashes with nothing near. Topics are taken by id, which tidies keep, so neither growth nor
 * a change in size order moves a colour.
 */
export function slotsFor(topics: Placed[], level: number | null = null): Map<number, number> {
  const these = topics
    .filter((t) => t.parent === level && t.kind === "topic")
    .sort((a, b) => a.id - b.id);
  const out = new Map<number, number>();
  const used = new Array<number>(SLOTS).fill(0);
  const placed: Placed[] = [];
  const free = (t: Placed, s: number) =>
    placed.every((o) => !clashes(t, s, o, out.get(o.id) as number));
  const take = (t: Placed, s: number) => {
    out.set(t.id, s);
    used[s] = (used[s] as number) + 1;
    placed.push(t);
  };
  const rest: Placed[] = [];
  for (const t of these) {
    const own = t.colour !== undefined && t.colour >= 0 ? t.colour % SLOTS : -1;
    if (own >= 0 && !used[own] && free(t, own)) take(t, own);
    else rest.push(t);
  }
  for (const t of rest) {
    // The least used slot that clashes with nothing near; among those, the one whose topics are
    // farthest away, so a colour used twice is used by topics far apart.
    const far = (s: number) =>
      Math.min(
        Number.POSITIVE_INFINITY,
        ...placed.filter((o) => out.get(o.id) === s).map((o) => Math.hypot(t.x - o.x, t.y - o.y)),
      );
    let best = -1;
    for (let s = 0; s < SLOTS; s++) {
      if (!free(t, s)) continue;
      const fewer = best < 0 || (used[s] as number) < (used[best] as number);
      const tie = best >= 0 && used[s] === used[best] && far(s) > far(best);
      if (fewer || tie) best = s;
    }
    // Near every slot already: the least used, as there is no better.
    if (best < 0) best = used.indexOf(Math.min(...used));
    take(t, best);
  }
  return out;
}
