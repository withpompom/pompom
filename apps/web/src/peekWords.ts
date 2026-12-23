// The words an Ask citation rests on, lit in the source's peek (docs/ask-signature-plan.md, part B).
// The words are the passage's own, checked by core; the peek shows the note rendered, so they are
// found again in its text with core's own folding (width, case, spaces, punctuation and symbols do
// not decide). Lit only where they occur exactly once; otherwise nothing is lit, never a guess.

import { findIn, folded } from "../../../packages/core/src/privacy/cited-words.ts";

/**
 * Where `words` are in `text`, as [start, end) in `text`, when they occur there exactly once;
 * otherwise null. Two folded characters at least, as core asks of a quotation.
 */
export function wordsOnce(text: string, words: string): [number, number] | null {
  const needle = folded(words).chars;
  if (needle.length < 2) return null;
  const hay = folded(text);
  const i = findIn(hay, needle, 0);
  if (i < 0 || findIn(hay, needle, i + 1) >= 0) return null;
  return [hay.at[i] as number, hay.to[i + needle.length - 1] as number];
}

/** The longest words carried in an address: a citation's quotation is a short phrase. */
export const MAX_WORDS = 300;

/** Words cut to what an address carries, never inside a character. */
export const capWords = (words: string) => Array.from(words).slice(0, MAX_WORDS).join("");

/**
 * Light `words` inside `root` (the peek's rendered note) and scroll `root` to them, again as its
 * pictures load. Text not shown (the note's own title, hidden there) is not looked in. Lit with the
 * CSS highlight `pompom-cited` where the browser has highlights; scrolled to either way. Returns
 * what takes the light off, or undefined when the words are not there exactly once.
 */
export function lightWords(root: HTMLElement, words: string): (() => void) | undefined {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let all = "";
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement && n.parentElement.getClientRects().length > 0
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT,
  });
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    nodes.push(n as Text);
    starts.push(all.length);
    all += (n as Text).data;
  }
  const found = wordsOnce(all, words);
  if (!found) return undefined;
  const place = (offset: number, end: boolean): [Text, number] => {
    // The node holding this offset: for an end, the one it closes.
    let k = nodes.length - 1;
    while (k > 0 && (end ? (starts[k] as number) >= offset : (starts[k] as number) > offset)) k--;
    return [nodes[k] as Text, offset - (starts[k] as number)];
  };
  const range = document.createRange();
  const [sn, so] = place(found[0], false);
  const [en, eo] = place(found[1], true);
  range.setStart(sn, so);
  range.setEnd(en, eo);
  const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  if (reg && typeof Highlight !== "undefined") reg.set("pompom-cited", new Highlight(range));
  // The words near the top of the peek, with a line above them for context.
  const scroll = () => {
    const box = root.getBoundingClientRect();
    const at = range.getBoundingClientRect();
    root.scrollTop = Math.max(0, root.scrollTop + at.top - box.top - 28);
  };
  scroll();
  // A picture above the words moves them as it loads.
  root.addEventListener("load", scroll, true);
  return () => {
    root.removeEventListener("load", scroll, true);
    reg?.delete("pompom-cited");
  };
}
