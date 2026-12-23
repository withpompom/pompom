// At hand's list (docs/at-hand-plan.md, section 2): Carry on, Waiting, then Recent by frecency, each
// row with the kind of its reason and its times, so the screen words them and they stay true. Pure:
// the commands gather what may be shown to their audience and hand it here, so the order, the caps
// and the reasons are the same for the browser and the terminal, and testable on a fixed clock.
import type { OpenKind, OpenRow } from "./record.ts";

const DAY = 86_400_000;
const MINUTE = 60_000;
/** Each open counts half as much for every 3 days of its age. */
const HALF_LIFE = 3 * DAY;
export const KEEP_MS = 30 * DAY;
/** Carry on: the note you wrote in, saved in the last 2 hours. */
export const CARRY_ON_MS = 2 * 60 * MINUTE;
/** A follow: a note opened within 10 minutes after another, in the same tab. */
export const FOLLOW_MS = 10 * MINUTE;
/** Often next lists a note only from 2 follows in 30 days. */
export const FOLLOWS_NEEDED = 2;
export const MAX_ROWS = 8;
export const MAX_WAITING = 2;
export const MAX_NEXT = 3;
/** The quiet line about the record shows until it holds this many opens. */
export const FEW_OPENS = 10;

/** What a row is, for its icon and for opening it. */
export type What = OpenKind | "change" | "captures" | "filing" | "reminder" | "reminders";

/** Why a row is there; the screen words it, with any time last. */
export type Reason =
  | { kind: "writing"; at: number }
  | { kind: "waiting"; words: string }
  | { kind: "missed"; time: string }
  | { kind: "opened-today"; count: number }
  | { kind: "most-days" }
  | { kind: "asked"; at: number }
  | { kind: "opened"; at: number }
  | { kind: "edited"; at: number };

export interface Row {
  /** The plan's names for kinds of row; never shown. */
  kind: "carry-on" | "waiting" | "recent";
  what: What;
  title: string;
  icon?: string | null;
  /** A vault path; a grant's id for a file outside the vault; a conversation's id; a change's number. */
  target: string;
  /** A task's line, for a missed reminder. */
  line?: number;
  private?: true;
  /** A saved answer private only through what it was made from (docs/answer-privacy-plan.md, 7). */
  madeFrom?: true;
  reason: Reason;
  /** A recent row's latest open, edit or question, for the time the At hand tab shows at its right. */
  last?: number;
}

/**
 * A row's private mark: `private`, and `madeFrom` when it is a saved answer private only through
 * what it was made from, so its mark can say why (docs/answer-privacy-plan.md, section 7).
 */
export function privateMark(x: { private?: boolean; madeFrom?: boolean }): {
  private?: true;
  madeFrom?: true;
} {
  if (!x.private) return {};
  return x.madeFrom ? { private: true, madeFrom: true } : { private: true };
}

/** Something that may be listed, as it is now: found again from an open, an edit or a conversation. */
export interface Thing {
  what: OpenKind;
  /** As it is now: a renamed note's new path. */
  target: string;
  title: string;
  icon?: string | null;
  private?: boolean;
  /** A saved answer private only through what it was made from. */
  madeFrom?: boolean;
}

export interface Inputs {
  now: number;
  /** The local day of an instant, YYYY-MM-DD. */
  dayOf: (t: number) => string;
  /** When a local day (YYYY-MM-DD) starts: worked out for the last 7 days once, not per open. */
  startOf: (day: string) => number;
  /** Left out before ranking and caps: the note open in this tab, today's daily note. */
  leaveOut: ReadonlySet<string>;
  limit: number;
  /** The most rows: the bar's eight unless asked otherwise (the At hand tab's Recent takes ten). */
  max?: number;
  /** The note you last wrote in, already checked to be listable. */
  carryOn: (Thing & { at: number }) | null;
  /** In their order; capped here. */
  waiting: Row[];
  opens: readonly OpenRow[];
  /** An open as the thing it names now, or null when it is gone or may not be shown. */
  resolve: (open: OpenRow) => Thing | null;
  /** Notes by their last edit, each saying whether that edit counts (not an agent's). */
  edits: readonly (Thing & { at: number; counts: boolean })[];
  /** Ask conversations, by when they were last asked. */
  conversations: readonly (Thing & { at: number })[];
}

const keyOf = (t: { what: string; target: string }) => `${t.what}:${t.target}`;
const weight = (now: number, at: number) => 0.5 ** (Math.max(0, now - at) / HALF_LIFE);

interface Tally {
  thing: Thing;
  score: number;
  /** The latest event of each kind. */
  opened: number | null;
  edited: number | null;
  asked: number | null;
  opensToday: number;
  /** Which of the last 7 days it was opened on: 0 today, 1 yesterday. */
  days: Set<number>;
}

/** The At hand list: Carry on (at most 1), Waiting (at most 2), then Recent, never one thing twice. */
export function compose(i: Inputs): Row[] {
  const out: Row[] = [];
  const taken = new Set<string>(i.leaveOut);
  const limit = Math.min(i.limit, i.max ?? MAX_ROWS);
  if (i.carryOn && !taken.has(i.carryOn.target)) {
    out.push({
      kind: "carry-on",
      what: i.carryOn.what,
      title: i.carryOn.title,
      ...(i.carryOn.icon ? { icon: i.carryOn.icon } : {}),
      target: i.carryOn.target,
      ...privateMark(i.carryOn),
      reason: { kind: "writing", at: i.carryOn.at },
    });
    taken.add(i.carryOn.target);
  }
  out.push(...i.waiting.slice(0, MAX_WAITING));
  if (out.length >= limit) return out.slice(0, limit);

  // The starts of today and the 6 days before it, newest first: an open's day is found by
  // comparing numbers, so 20,000 opens cost no formatting of dates. Each day is found from the
  // moment before the next one starts, never by taking 24 hours off: a day with a clock change is
  // 23 or 25 hours long.
  const starts = [i.startOf(i.dayOf(i.now))];
  while (starts.length < 7) starts.push(i.startOf(i.dayOf((starts.at(-1) as number) - 1)));
  const dayIndex = (t: number) => {
    for (let n = 0; n < starts.length; n++) if (t >= (starts[n] as number)) return n;
    return -1;
  };
  const tallies = new Map<string, Tally>();
  const tally = (thing: Thing): Tally | null => {
    if (taken.has(thing.target)) return null;
    const key = keyOf(thing);
    let t = tallies.get(key);
    if (!t) {
      t = {
        thing,
        score: 0,
        opened: null,
        edited: null,
        asked: null,
        opensToday: 0,
        days: new Set(),
      };
      tallies.set(key, t);
    }
    return t;
  };
  for (const open of i.opens) {
    if (i.now - open.at > KEEP_MS) continue;
    const thing = i.resolve(open);
    const t = thing && tally(thing);
    if (!t) continue;
    t.score += weight(i.now, open.at);
    t.opened = Math.max(t.opened ?? 0, open.at);
    const day = open.at <= i.now ? dayIndex(open.at) : 0;
    if (day === 0) t.opensToday++;
    if (day >= 0) t.days.add(day);
  }
  for (const e of i.edits) {
    if (!e.counts) continue;
    const t = tally(e);
    if (!t) continue;
    t.score += weight(i.now, e.at);
    t.edited = Math.max(t.edited ?? 0, e.at);
  }
  for (const c of i.conversations) {
    const t = tally(c);
    if (!t) continue;
    t.score += weight(i.now, c.at);
    t.asked = Math.max(t.asked ?? 0, c.at);
  }
  const last = (t: Tally) => Math.max(t.opened ?? 0, t.edited ?? 0, t.asked ?? 0);
  const ranked = [...tallies.values()].sort(
    (a, b) =>
      b.score - a.score || last(b) - last(a) || keyOf(a.thing).localeCompare(keyOf(b.thing)),
  );
  for (const t of ranked) {
    if (out.length >= limit) break;
    out.push({
      kind: "recent",
      what: t.thing.what,
      title: t.thing.title,
      ...(t.thing.icon ? { icon: t.thing.icon } : {}),
      target: t.thing.target,
      ...privateMark(t.thing),
      reason: reasonOf(t),
      last: last(t),
    });
  }
  return out;
}

function reasonOf(t: Tally): Reason {
  if (t.opensToday >= 2) return { kind: "opened-today", count: t.opensToday };
  if (t.days.size >= 4) return { kind: "most-days" };
  if (t.asked !== null) return { kind: "asked", at: t.asked };
  if (t.opened !== null && t.opened >= (t.edited ?? 0)) return { kind: "opened", at: t.opened };
  return { kind: "edited", at: t.edited ?? 0 };
}

/**
 * Often next for one note: the notes opened within 10 minutes after it in the same tab, from 2
 * follows in 30 days, most first, at most 3. `resolve` gives each open as it is now, or null.
 */
export function oftenNext(
  opens: readonly OpenRow[],
  note: string,
  resolve: (open: OpenRow) => Thing | null,
  now: number,
  /** Left out before the three are counted: pins, in the At hand tab. */
  leaveOut: ReadonlySet<string> = new Set(),
): { thing: Thing; count: number }[] {
  const bySeq = new Map(opens.map((o) => [o.seq, o]));
  const counts = new Map<string, { thing: Thing; count: number; last: number }>();
  const asNow = new Map<number, Thing | null>();
  const thingOf = (o: OpenRow) => {
    if (!asNow.has(o.seq)) asNow.set(o.seq, o.kind === "note" ? resolve(o) : null);
    return asNow.get(o.seq) ?? null;
  };
  for (const o of opens) {
    if (o.prev === null || now - o.at > KEEP_MS) continue;
    const p = bySeq.get(o.prev);
    if (!p || o.tab !== p.tab || o.at - p.at > FOLLOW_MS) continue;
    const from = thingOf(p);
    if (from?.target !== note) continue;
    const to = thingOf(o);
    if (!to || to.target === note || leaveOut.has(to.target)) continue;
    const c = counts.get(to.target) ?? { thing: to, count: 0, last: 0 };
    c.count++;
    c.last = Math.max(c.last, o.at);
    counts.set(to.target, c);
  }
  return [...counts.values()]
    .filter((c) => c.count >= FOLLOWS_NEEDED)
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .slice(0, MAX_NEXT)
    .map(({ thing, count }) => ({ thing, count }));
}

/**
 * The day before the one `now` is in, as `dayOf` names days. Never `dayOf(now - DAY)`: around a
 * clock change a day is 23 or 25 hours long, so 24 hours back can be two days back or still today
 * (an hour a year each, found by running the tests on another day, 1 December 2026).
 */
export function dayBefore(now: number, dayOf: (t: number) => string): string {
  const today = dayOf(now);
  // 20 hours back is today or yesterday on any day; then back by quarter hours to the day before.
  let t = now - 20 * 60 * MINUTE;
  while (dayOf(t) === today) t -= 15 * MINUTE;
  return dayOf(t);
}

/** "12 minutes ago", "2 hours ago", "yesterday", "3 days ago": how long ago, in plain words. */
export function ago(at: number, now: number, dayOf: (t: number) => string): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE) return "just now";
  if (d < 60 * MINUTE) {
    const m = Math.floor(d / MINUTE);
    return `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  }
  if (dayOf(at) === dayOf(now)) {
    const h = Math.floor(d / (60 * MINUTE));
    return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  }
  if (dayOf(at) === dayBefore(now, dayOf)) return "yesterday";
  const days = Math.max(2, Math.round(d / DAY));
  return `${days} days ago`;
}

/** A reason in words, as the terminal prints it (the browser words it the same way). */
export function reasonWords(r: Reason, now: number, dayOf: (t: number) => string): string {
  switch (r.kind) {
    case "writing":
      return `Writing here ${ago(r.at, now, dayOf)}`;
    case "waiting":
      return r.words;
    case "missed":
      return `Missed at ${r.time}`;
    case "opened-today":
      return `Opened ${r.count} times today`;
    case "most-days":
      return "Opened most days this week";
    case "asked":
      return `Asked ${ago(r.at, now, dayOf)}`;
    case "opened":
      return `Opened ${ago(r.at, now, dayOf)}`;
    case "edited":
      return `Edited ${ago(r.at, now, dayOf)}`;
  }
}
