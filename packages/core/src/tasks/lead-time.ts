// A time at the start of a task's words, one pattern for the reader, the drawn note and the editor.
// No imports: the page loads it.

/**
 * `9:00`, `09:00`, or two figures with a space after the colon, `15: 25` (a first install, 18
 * December 2026: "15: 25 test the bell" gave no reminder, and nothing said so). `1: 10 press-ups` stays
 * words, and so does a range or a measure, `15: 25-30 people`, `15: 25%`. Only at the start: elsewhere
 * "Chapter 15: 25 pages" looks the same.
 */
export const LEAD_TIME = "(?:\\d{1,2}:\\d{2}|(?:[01]\\d|2[0-3]): [0-5]\\d(?!%|[.\\-–/]\\d))";

/** Not a longer number, nor `3:30 pm`, which is read with its am or pm. */
export const LEAD_ENDS = "(?![\\d:])(?!\\s*[ap]\\.?m\\b)";

/** The time as it is read: `15: 25` is 15:25. */
export const closedTime = (written: string) => written.replace(" ", "");

const LEAD = new RegExp(`^(\\s*(?:!\\s*)?)(${LEAD_TIME})${LEAD_ENDS}`);

/**
 * The words with the time they start with closed up, for the readers of days and repeats, which look
 * for a time anywhere and so know none with a space in it. `back` gives a place in them as written.
 */
export function closeLead(words: string): {
  words: string;
  back: (at: number) => number;
} {
  const m = LEAD.exec(words);
  const gap = m ? (m[2] as string).indexOf(" ") : -1;
  if (!m || gap < 0) return { words, back: (at) => at };
  const from = (m[1] as string).length + gap;
  return {
    words: words.slice(0, from) + words.slice(from + 1),
    back: (at) => (at < from ? at : at + 1),
  };
}

/** The words after a time they start with, closed up already; undefined when they start with none. */
export function afterLead(words: string): { time: string; rest: string } | undefined {
  const m = LEAD.exec(words);
  return m
    ? { time: (m[2] as string).padStart(5, "0"), rest: words.slice(m[0].length) }
    : undefined;
}
