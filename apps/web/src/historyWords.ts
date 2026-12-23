// The History panel's words for its rows (docs/history-props-plan.md, section 4): what a change
// did rather than the note's name, who made it only when it was not you, and an echo as the day
// itself says it.

/** A save point's row as the list gives it. */
export interface PointRow {
  message: string;
  /** What it changed, in words, worked out when the list is asked for. */
  said?: string;
}

/** Who made it, said only when it was not you: "added 2 lines · Claude". */
export const by = (author: string) => (author.toLowerCase() === "you" ? "" : ` · ${author}`);

/** Pompom's own plain messages, which say only the note's name: the row says what changed instead. */
const PLAIN = /^(Edited|Added|Changed|Saved|Updated) |^A private note changed$/;

/**
 * An echo as the day's own History says it: the day only gained a mark on each passage (history
 * props plan, section 4 item 4); the topic note's row keeps "Echoed …".
 */
const ECHOED = /^Echoed (\d+) passages? from your days/;
export const inDay = (path: string, words: string) => {
  const m = /^Daily\//.test(path) ? ECHOED.exec(words) : null;
  if (!m) return words;
  const n = Number(m[1]);
  return `Marked ${n === 1 ? "a passage" : `${n} passages`} to echo`;
};

/** A save point's row: what it changed, in words, unless its message names what was done. */
export const pointSaid = (c: PointRow, path: string) => {
  if (!c.said || !PLAIN.test(c.message)) return inDay(path, c.message);
  return `${c.said.charAt(0).toUpperCase()}${c.said.slice(1)}`;
};
