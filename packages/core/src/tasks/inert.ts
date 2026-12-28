import { defuseRepeats } from "./repeat.ts";

/** Space within one line: a pattern that steps over line ends costs the square of the blank lines. */
const S = "[^\\S\\r\\n\\u2028\\u2029]";
const MARKER = "(?:[-*+]|\\d{1,9}[.)])";
const EOL = "(?:\\r\\n?|\\n)";
/** A footnote's label, as its definition starts: a list may begin on the same line. */
const NOTE = "\\[\\^(?:\\\\.|[^\\\\\\]\\r\\n]){1,999}\\]:";
/**
 * A task's box and the marks before it on its line: quotes, list markers and a footnote's label, one
 * list in another among them; the box may stand on the line under its marker, and a line may end in
 * it. After it a space, a tab or a line end, as the reader asks: `[x]` before any other space is a
 * link. Nothing else between brackets is a box: a link of one letter stays a link.
 */
const BOX = new RegExp(
  `^((?:${S}*(?:>|${NOTE}|${MARKER}(?=\\s)))*${S}*${MARKER}(?:${S}+|${S}*${EOL}(?:${S}*>)*${S}+))\\[([ \\txX]|${EOL}(?:${S}|>)*)\\](?=[ \\t\\r\\n])`,
  "gm",
);

/** A task's box in captured words, written escaped so it never becomes a task (D19). */
export function escapeTasks(text: string): string {
  return text.replace(BOX, "$1\\[$2]");
}

/**
 * An outside program's words as it may write them by itself: no task that could remind, and no live
 * repeat. Pompom's own notifications never say what an agent, or a page it read, put there.
 */
export const inertTasks = (text: string) => escapeTasks(defuseRepeats(text));
