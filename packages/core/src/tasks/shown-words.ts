// A note's words as a person reads them away from the note: in search, Backlinks, a folder's page,
// the Graph's panel, the trash. The index keeps the words as written, which links' places and the
// Private checks read; only what is shown is cleaned (17 December 2026: "🔁 every Monday · m5n6p7 ·
// 2026-12-14" under Backlinks). The repeat's rule stays, as its mark and words; its id and date, a
// notice's bracket and the place of a daily note ("Daily/2026-12-18") do not. Loads in the browser.
import { readRepeat } from "./repeat.ts";

type Marks = [number, number][];
type Cut = { from: number; to: number; as: string };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A daily note by its place, whole: not a longer path's end, nor a longer name's start, nor a file's
 *  name ("Daily/2026-12-18.md"). Chinese is written with no space round a link, so its words may
 *  stand against one. */
const DAILY =
  /(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}_/.-])Daily\/(\d{4})-(\d{2})-(\d{2})(?![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}_/+-]|\.\w)/gu;
const ANY_NOTICE = /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/g;
const NOTICE = /^\(@(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2}))?\)$/;

/** "Fri 18 Dec", with the year when it is not this one; undefined for a day that does not exist. */
function dayAs(y: number, m: number, d: number, now: Date): string | undefined {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d)
    return undefined;
  const words = `${DAYS[t.getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
  return y === now.getFullYear() ? words : `${words} ${y}`;
}

function dayCuts(text: string, now: Date): Cut[] {
  if (!text.includes("Daily/")) return [];
  return [...text.matchAll(DAILY)].flatMap((m) => {
    const as = dayAs(Number(m[1]), Number(m[2]), Number(m[3]), now);
    return as ? [{ from: m.index, to: m.index + m[0].length, as }] : [];
  });
}

/**
 * Where the notice's bracket ending `line` starts, as `bracketOf` (tasks.ts) reads one: a day and a
 * time that exist, and no second bracket; -1 for none, and the words stay.
 */
function noticeAt(line: string): number {
  const at = line.lastIndexOf("(@");
  if (at < 0 || (line.match(ANY_NOTICE)?.length ?? 0) !== 1) return -1;
  const m = NOTICE.exec(line.slice(at).trimEnd());
  if (!m || !dayAs(Number(m[1]), Number(m[2]), Number(m[3]), new Date())) return -1;
  return Number(m[4] ?? 0) < 24 && Number(m[5] ?? 0) < 60 ? at : -1;
}

/** The repeat's id and date, and a notice's bracket before or after them, at each line's end. */
function codeCuts(text: string): Cut[] {
  if (!text.includes("🔁") && !text.includes("(@")) return [];
  const cuts: Cut[] = [];
  let at = 0;
  for (const line of text.split("\n")) {
    const after = noticeAt(line);
    const body = (after < 0 ? line : line.slice(0, after)).trimEnd();
    if (after >= 0) cuts.push({ from: at + body.length, to: at + line.length, as: "" });
    const repeat = readRepeat(body);
    if (repeat) {
      const { start } = repeat.at;
      const before = after < 0 ? noticeAt(body.slice(0, start)) : -1;
      if (before >= 0) cuts.push({ from: at + before, to: at + start, as: "" });
      const rule = / · [a-z0-9]{6} · \d{4}-\d{2}-\d{2}$/.exec(body);
      cuts.push({ from: at + start, to: at + start + "🔁".length, as: "↻" });
      if (rule) cuts.push({ from: at + rule.index, to: at + body.length, as: "" });
    }
    at += line.length + 1;
  }
  return cuts;
}

/** Makes the cuts, and moves each mark with its words: one wholly cut away goes. */
function cutAway(text: string, cuts: Cut[], marks: Marks, first: number) {
  cuts.sort((a, b) => a.from - b.from);
  let out = "";
  let at = 0;
  for (const c of cuts) {
    out += text.slice(at, c.from) + c.as;
    at = c.to;
  }
  out += text.slice(at);
  /** Where a place of `text` is in `out`; inside what was replaced, its start or its end. */
  const moved = (pos: number, end: boolean) => {
    let by = 0;
    for (const c of cuts) {
      if (pos <= c.from) break;
      if (pos < c.to) return c.from + by + (end ? c.as.length : 0);
      by += c.as.length - (c.to - c.from);
    }
    return pos + by;
  };
  return {
    text: out,
    highlights: marks
      .map(([s, e]): [number, number] => [moved(s, false), moved(e, true)])
      // Two marks in one date are one.
      .filter(
        ([s, e], i, all) => e > s && !(i > 0 && s === all[i - 1]?.[0] && e === all[i - 1]?.[1]),
      ),
    first: Math.min(moved(first, false), out.length),
  };
}

/** A passage as it is shown, its marks and the place it is cut around moved to match. */
export function shownPassage(text: string, marks: Marks = [], first = 0, now = new Date()) {
  const cuts = [...codeCuts(text), ...dayCuts(text, now)];
  return cuts.length ? cutAway(text, cuts, marks, first) : { text, highlights: marks, first };
}

/** `shownPassage`'s words alone. */
export const shownWords = (text: string, now = new Date()): string =>
  shownPassage(text, [], 0, now).text;

/** Whether words of a note's line, from `from` to `to`, touch one of its codes: nothing there is ever linked. */
export function inCode(line: string, from: number, to: number): boolean {
  const body = line.replace(/\s\^[A-Za-z0-9-]+\s*$/, "");
  return codeCuts(body).some((c) => c.from < to && from < c.to);
}

/**
 * Words as shown, but for a daily note's place: for Backlinks, which finds the link's own words in
 * them to mark, and then says the day (`dayPlaces`).
 */
export const withoutCodes = (text: string): string => {
  const cuts = codeCuts(text);
  return cuts.length ? cutAway(text, cuts, [], 0).text : text;
};

/** A daily note's place, "Daily/2026-12-18", said as its day. */
export const dayPlaces = (text: string, now = new Date()): string => {
  const cuts = dayCuts(text, now);
  return cuts.length ? cutAway(text, cuts, [], 0).text : text;
};
