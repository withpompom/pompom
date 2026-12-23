// What a click asked of the server did not happen, said on the page's one line (ShowLine, the same
// place as the pin line) for 8 seconds, never silently dropped (7 December 2026, through Desk,
// after an outside review: every server call has a failure path). For clicks whose own place has no
// line of its own: Show in Finder from a file's menu or a picture, a saved version, and the like.
// The words are the page's: what did not happen, then the server's own plain reason ("Pompom is not
// answering just now", api.ts).
import { sayPinLine } from "./pinNotice.ts";

const reason = (e: unknown) => (e instanceof Error && e.message ? e.message : "Try again.");

/** What did not happen, then why: "Not undone. Pompom is not answering just now." */
export function failedWords(what: string, e: unknown): string {
  const why = reason(e);
  return `${what}. ${/[.?!…]$/.test(why) ? why : `${why}.`}`;
}

export function sayFailed(what: string, e: unknown): void {
  if (e instanceof DOMException && e.name === "AbortError") return;
  sayPinLine({ words: failedWords(what, e), problem: true });
}

/** The promise, its failure said on the page's line instead of thrown away. */
export function orSay<T>(p: Promise<T>, what: string): Promise<T | undefined> {
  return p.catch((e: unknown) => {
    sayFailed(what, e);
    return undefined;
  });
}
