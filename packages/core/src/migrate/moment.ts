// Obsidian writes daily notes' names with moment.js format tokens (`YYYY-MM-DD`, `YYYY/MM/YYYY-MM-DD`,
// `YYYY年MM月DD日`, `dddd, MMMM Do YYYY`). This reads a path back into a date by the same format,
// without moment: only the tokens that carry the date are read; the rest must match as they are.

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

type Part = "year" | "year2" | "month" | "monthName" | "day" | "skip";

/** Each token Pompom reads, longest first, with what it holds and the text it matches. */
const TOKENS: [string, Part, string][] = [
  ["YYYY", "year", "(\\d{4})"],
  ["YY", "year2", "(\\d{2})"],
  ["MMMM", "monthName", "([A-Za-z]+)"],
  ["MMM", "monthName", "([A-Za-z]{3})"],
  ["MM", "month", "(\\d{2})"],
  ["Mo", "month", "(\\d{1,2})(?:st|nd|rd|th)"],
  ["M", "month", "(\\d{1,2})"],
  ["DDDD", "skip", "\\d{3}"],
  ["DD", "day", "(\\d{2})"],
  ["Do", "day", "(\\d{1,2})(?:st|nd|rd|th)"],
  ["D", "day", "(\\d{1,2})"],
  ["dddd", "skip", "[A-Za-z]+"],
  ["ddd", "skip", "[A-Za-z]{3}"],
  ["dd", "skip", "[A-Za-z]{2}"],
  ["d", "skip", "\\d"],
  ["E", "skip", "\\d"],
  ["e", "skip", "\\d"],
  ["gggg", "skip", "\\d{4}"],
  ["GGGG", "skip", "\\d{4}"],
  ["ww", "skip", "\\d{2}"],
  ["WW", "skip", "\\d{2}"],
  ["w", "skip", "\\d{1,2}"],
  ["W", "skip", "\\d{1,2}"],
  ["Q", "skip", "\\d"],
];

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A compiled format: a pattern over a path without `.md`, and which group holds which part. */
export interface DateFormat {
  source: string;
  pattern: RegExp;
  parts: Part[];
  /** Whether it names a whole day (a year, a month and a day). */
  daily: boolean;
}

/** Compile a moment format. `[text]` is literal, as in moment. */
export function compileFormat(format: string): DateFormat {
  let re = "";
  const parts: Part[] = [];
  for (let i = 0; i < format.length; ) {
    if (format[i] === "[") {
      const end = format.indexOf("]", i);
      if (end > i) {
        re += literal(format.slice(i + 1, end));
        i = end + 1;
        continue;
      }
    }
    const token = TOKENS.find(([t]) => format.startsWith(t, i));
    if (token) {
      re += token[2];
      if (token[1] !== "skip") parts.push(token[1]);
      i += token[0].length;
      continue;
    }
    re += literal(format[i] as string);
    i++;
  }
  const has = (p: Part) => parts.includes(p);
  return {
    source: format,
    pattern: new RegExp(`^${re}$`, "i"),
    parts,
    daily: (has("year") || has("year2")) && (has("month") || has("monthName")) && has("day"),
  };
}

/**
 * Names a day in the usual ways, for notes outside the daily notes' own folder and format: an
 * older format kept from before it was changed, or notes named by hand. Only orders that cannot be
 * misread (the year first, or the month in words): 03-04-2025 could be either day.
 */
const OTHER_DAY_FORMATS = [
  "YYYY-MM-DD",
  "YYYY-M-D",
  "YYYY.MM.DD",
  "YYYY.M.D",
  "YYYY_MM_DD",
  "YYYY MM DD",
  "YYYYMMDD",
  "YYYY/MM/DD",
  "YYYY年M月D日",
  "YYYY年MM月DD日",
  "dddd, MMMM Do YYYY",
  "dddd, MMMM D, YYYY",
  "MMMM Do, YYYY",
  "MMMM D, YYYY",
  "D MMMM YYYY",
  "Do MMMM YYYY",
].map(compileFormat);

/** The day a note's own name (not its folders) names in one of the usual ways, or null. */
export function dayFromName(name: string): string | null {
  for (const f of OTHER_DAY_FORMATS) {
    const day = dateFromPath(f, name);
    if (day) return day;
  }
  return null;
}

/** The day a path names by this format, as `YYYY-MM-DD`, or null when it names none. */
export function dateFromPath(format: DateFormat, path: string): string | null {
  const m = format.pattern.exec(path.replace(/\.md$/i, ""));
  if (!m || !format.daily) return null;
  let year = 0;
  let month = 0;
  let day = 0;
  format.parts.forEach((part, i) => {
    const v = m[i + 1] as string;
    if (part === "year") year = Number(v);
    else if (part === "year2") year = 2000 + Number(v);
    else if (part === "month") month = Number(v);
    else if (part === "day") day = Number(v);
    else if (part === "monthName") {
      const k = v.toLowerCase();
      month = MONTHS.findIndex((n) => n === k || n.slice(0, 3) === k) + 1;
    }
  });
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 ||
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  )
    return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
