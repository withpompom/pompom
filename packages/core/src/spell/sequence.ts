// The next item of a sequence (docs/completion-plan.md, 15.6): at the start of a heading or a list
// item whose sibling just above begins with an item of a sequence, the next one. "## Monday", later
// "## ", and the next is "Tuesday"; "- Week 3: reading", then "- W", and the rest is "eek 4". A
// fixed list, nothing learned: days of the week and months, in full or short, round the week and
// the year; a counting word ("Week", "Day", "Chapter"), after one other word or none, then a
// number; Q1 to Q4. English only in 0.1 (a Chinese item after an input method commits would break
// its latch). It needs only the note's own text, so the editor runs it on its words with no
// request, and `spell complete` on the saved note for the terminal.
//
// The editor's copy is `apps/web/src/live/sequence.ts`, the same file byte for byte (a test holds
// the two equal): it imports nothing, so both packages can hold it.

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAYS_SHORT = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const MONTHS_SHORT = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/** Words that count things in order: the word just before an item's number must be one. */
const COUNTED = new Set([
  "act",
  "appendix",
  "assignment",
  "book",
  "chapter",
  "class",
  "day",
  "draft",
  "episode",
  "exam",
  "exercise",
  "figure",
  "game",
  "homework",
  "issue",
  "iteration",
  "lab",
  "lecture",
  "lesson",
  "level",
  "match",
  "meeting",
  "milestone",
  "module",
  "month",
  "part",
  "phase",
  "problem",
  "question",
  "quiz",
  "release",
  "round",
  "scene",
  "season",
  "section",
  "semester",
  "seminar",
  "session",
  "sprint",
  "stage",
  "step",
  "table",
  "task",
  "term",
  "test",
  "trial",
  "tutorial",
  "unit",
  "version",
  "volume",
  "week",
  "workshop",
  "year",
]);

/**
 * What may follow an item for it to count: nothing, or a mark that ends it (": reading", " - done",
 * ", 3 Nov", " (draft)"), or a number after a space ("Mon 3 Nov"). Words after it ("Sat down with
 * Bob", "March on") mean it is prose, not an item, and nothing is offered.
 */
const ENDS = /^(?:$|\s*[:\-–—,(.)|/;]|\s+\d)/u;

/**
 * A span or a choice rather than an item: "Mon-Fri", "Mar–May", "Mon/Tue", "Week 3-4", "Q1–Q2".
 * Nothing is offered after one.
 */
const SPAN =
  /^(?:[-–—/~]\S|\s*[-–—/~]\s*(?:\d|Q\d|(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?![a-z])))/iu;

/** What follows an item, when it ends the item and does not make it a span. */
const endsItem = (after: string) => ENDS.test(after) && !SPAN.test(after);

/** A word's capitals, put on another word: "MONDAY", "Monday" or "monday". */
function likeCase(model: string, word: string): string {
  if (model.length > 1 && model === model.toUpperCase()) return word.toUpperCase();
  const first = model.charAt(0);
  if (first === first.toUpperCase()) return word.charAt(0).toUpperCase() + word.slice(1);
  return word;
}

/** The item a sibling's words begin with, and the next one; null when they begin with none. */
export function sequenceItem(words: string): { item: string; next: string | null } | null {
  const named = /^(\p{Script=Latin}+)/u.exec(words);
  if (named) {
    const word = named[1] as string;
    const after = words.slice(word.length);
    const low = word.toLowerCase();
    for (const list of [DAYS, MONTHS, DAYS_SHORT, MONTHS_SHORT]) {
      const i = list.indexOf(low);
      if (i < 0) continue;
      if (!endsItem(after)) return null;
      return { item: word, next: likeCase(word, list[(i + 1) % list.length] as string) };
    }
  }
  const quarter = /^([Qq])([1-4])(?![\p{L}\p{N}])/u.exec(words);
  if (quarter) {
    if (!endsItem(words.slice(quarter[0].length))) return null;
    const n = Number(quarter[2]);
    return { item: quarter[0], next: n < 4 ? `${quarter[1]}${n + 1}` : null };
  }
  const counted = /^((?:\p{Script=Latin}+ )?)(\p{Script=Latin}+) (\d{1,4})(?![\p{L}\p{N}])/u.exec(
    words,
  );
  if (counted) {
    const [whole, lead, word, digits] = counted as unknown as [string, string, string, string];
    if (!COUNTED.has(word.toLowerCase())) return null;
    const after = words.slice(whole.length);
    // "Part 1.2" is a part of a part: not an item to count on from.
    if (/^\.\d/.test(after) || !endsItem(after)) return null;
    const next = String(Number(digits) + 1).padStart(digits.length, "0");
    return { item: whole, next: `${lead}${word} ${next}` };
  }
  return null;
}

/**
 * Which lines are code, the properties or an HTML comment's, where nothing is a heading or a list
 * item.
 */
function codeLines(lines: string[]): boolean[] {
  const out = new Array<boolean>(lines.length).fill(false);
  let i = 0;
  if (/^---\s*$/.test(lines[0] ?? "")) {
    for (let j = 1; j < Math.min(lines.length, 200); j++)
      if (/^(---|\.\.\.)\s*$/.test(lines[j] as string)) {
        for (let k = 0; k <= j; k++) out[k] = true;
        i = j + 1;
        break;
      }
  }
  let fence: { mark: string; size: number } | null = null;
  let comment = false;
  for (; i < lines.length; i++) {
    const line = lines[i] as string;
    const m = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    // A comment's lines are hidden: "<!--" opening at a line's start, to the line with "-->".
    if (comment || (!fence && /^ {0,3}<!--/.test(line))) {
      out[i] = true;
      comment = !line.slice(comment ? 0 : line.indexOf("<!--") + 4).includes("-->");
      continue;
    }
    if (fence) {
      out[i] = true;
      const mark = m?.[1];
      if (m && mark && mark[0] === fence.mark && mark.length >= fence.size) {
        if (!/\S/.test(line.slice(m[0].length))) fence = null;
      }
    } else if (m?.[1]) {
      out[i] = true;
      fence = { mark: m[1][0] as string, size: m[1].length };
    }
  }
  return out;
}

const HEADING = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?(.*)$/;

/** How many columns a line's indent takes, a tab reaching the next fourth. */
function indentOf(s: string): number {
  let col = 0;
  for (const c of s) {
    if (c === " ") col++;
    else if (c === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

/** A list marker's kind: the bullet itself, or an ordered item's delimiter. */
const markerKind = (m: string) => (/\d/.test(m) ? m.slice(-1) : m);

/** How far from the caret's line a sibling is looked for, either way. */
const REACH = 400;

/**
 * The next item of a sequence for the caret's line (`line`, counted from 1), when its words so far
 * are the start of it: the item, and the rest the ghost shows. Null otherwise: not a heading or a
 * list item, no letter typed in a list item (Tab indents an empty one), no sibling above beginning
 * with an item, the next item already the sibling just below (you are inserting), or what is typed
 * not its start.
 */
export function nextInSequence(text: string, line: number): { item: string; rest: string } | null {
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  const at = line - 1;
  const here = lines[at];
  if (here === undefined) return null;
  const code = codeLines(lines);
  if (code[at]) return null;
  let typed: string;
  let above: string | undefined;
  let below: string | undefined;
  const heading = /^(#{1,6})[ \t]+(.*)$/.exec(here);
  const item = heading ? null : ITEM.exec(here);
  if (heading) {
    const level = (heading[1] as string).length;
    typed = heading[2] as string;
    // The nearest heading of the same level, under the same parent heading.
    const sibling = (step: number): string | undefined => {
      for (let i = at + step; i >= 0 && i < lines.length && Math.abs(i - at) <= REACH; i += step) {
        if (code[i]) continue;
        const h = HEADING.exec(lines[i] as string);
        if (!h) continue;
        const l = (h[1] as string).length;
        if (l < level) return undefined;
        if (l === level) return h[2] ?? "";
      }
      return undefined;
    };
    above = sibling(-1);
    below = sibling(1);
  } else if (item) {
    typed = item[3] as string;
    // A letter, or the first character, typed: Tab indents an empty item.
    if (!typed) return null;
    const depth = indentOf(item[1] as string);
    const kind = markerKind(item[2] as string);
    // The item just before or after at the same depth in the same list.
    const sibling = (step: number): string | undefined => {
      for (let i = at + step; i >= 0 && i < lines.length && Math.abs(i - at) <= REACH; i += step) {
        const l = lines[i] as string;
        if (!/\S/.test(l)) continue;
        if (code[i]) {
          if (indentOf(l) > depth) continue;
          return undefined;
        }
        const m = ITEM.exec(l);
        const d = indentOf(l);
        if (m) {
          if (d > depth) continue;
          if (d < depth || markerKind(m[2] as string) !== kind) return undefined;
          return m[3] as string;
        }
        // A line of an item deeper in, or the item's own words wrapped onto the next line.
        if (d > depth) continue;
        return undefined;
      }
      return undefined;
    };
    above = sibling(-1);
    below = sibling(1);
  } else return null;
  if (above === undefined) return null;
  const found = sequenceItem(above.trim());
  if (!found?.next) return null;
  const next = found.next;
  if (below !== undefined && sequenceItem(below.trim())?.item.toLowerCase() === next.toLowerCase())
    return null;
  if (typed.length >= next.length || !next.startsWith(typed)) return null;
  return { item: next, rest: next.slice(typed.length) };
}
