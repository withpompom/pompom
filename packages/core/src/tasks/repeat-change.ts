// Reading the words typed into Change repeat (docs/reminders-review-plan.md, Part C): Pompom's own
// suffix words first, so the field's starting words always read back as they are, then words as
// a task line's repeat is read, with the same refusals. It reads only: the line is rewritten by
// `changedLine` (repeat-line.ts), in core's command and in the editor alike.
import type { ReadWhenOptions } from "./dates.ts";
import { type RepeatChange, readOwnRepeatWords } from "./repeat-line.ts";
import { readRepeatWords } from "./repeat-read.ts";

const UNREAD =
  "Pompom cannot read this repeat. Try every Monday, every month on the 1st or every year on 13 Dec.";

/**
 * The repeat that `words` ask for, or why they cannot be read: a time belongs in the task's words,
 * and words left over that the reading did not take are refused, never dropped ("every Monday and
 * every other Thursday" is not set as every Monday). `anchor` is the series' date, an interval's
 * first date when the words are Pompom's own.
 */
export function readChangeWords(
  words: string,
  anchor: string,
  o: ReadWhenOptions,
): RepeatChange | { refused: string } {
  const w = words.trim();
  if (!w) return { refused: "Write the repeat, such as every Monday." };
  const own = readOwnRepeatWords(w, anchor);
  if (own) return { ...own, lang: /[㐀-鿿]/.test(w) ? "zh" : "en" };
  // A notice in hours is checked against the task's own time when the line is changed
  // (`changedLine`), not against a time in these words, which are refused.
  const r = readRepeatWords(w, { ...o, taskHasTime: true });
  if (!r) return { refused: UNREAD };
  if ("refused" in r) return { refused: r.refused };
  if (r.time) return { refused: "A time goes in the task's own words, not in its repeat." };
  let rest = w;
  for (const s of [...r.spans].sort((a, b) => b.start - a.start))
    rest = rest.slice(0, s.start) + " ".repeat(s.end - s.start) + rest.slice(s.end);
  const left = rest
    .replace(
      /\b(?:and|from|starting|starts|repeat|repeats|repeating)\b|[\s,，、.。;；:：·-]+/gi,
      " ",
    )
    .trim();
  if (left) return { refused: `Only part of this reads: “${left}” does not.` };
  return {
    rule: r.rule,
    ...(r.notice ? { notice: r.notice } : {}),
    lang: r.spans.some((s) => /每|隔周|工作日/.test(s.text)) ? "zh" : "en",
    ...(r.explicitFirst ? { first: r.firstDate } : {}),
  };
}
