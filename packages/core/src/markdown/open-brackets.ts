// Micromark's reader of plain web addresses asks, at every word, whether a `[` before it is still
// open, and walks back to that bracket each time: one `[` never closed made a long paragraph cost its
// length squared (20,000 characters a second, 200,000 minutes; a connected app may send a million).
// Here the bracket found is remembered, so each word looks back only as far as the one before it. The
// tree is the same. No Node or browser dependency, as tree.ts has none.
import type { Construct, Event, Extension, Token, Tokenizer } from "micromark-util-types";
import type { Processor } from "unified";

/** For the event a search began at, the open bracket it found and that bracket's place. */
type Found = WeakMap<Token, { bracket: Token; place: number }>;

/** Whether a `[` or `![` before here is not closed, as micromark's own `previousUnbalanced` says. (Exported for its test.) */
export function bracketOpen(events: Event[], found: Found): boolean {
  const last = events.at(-1)?.[1];
  if (!last) return false;
  const keep = (bracket: Token, place: number) => {
    found.set(last, { bracket, place });
    return true;
  };
  for (let i = events.length - 1; i >= 0; i--) {
    const token = (events[i] as Event)[1];
    if ((token.type === "labelLink" || token.type === "labelImage") && !token._balanced)
      return keep(token, i);
    // Micromark's own mark: nothing is open before this one.
    if ((token as { _gfmAutolinkLiteralWalkedInto?: boolean })._gfmAutolinkLiteralWalkedInto)
      return false;
    const was = found.get(token);
    // Still open, and still there: a link made since takes its brackets out of the events.
    if (was && events[was.place]?.[1] === was.bracket) {
      if (!was.bracket._balanced) return keep(was.bracket, was.place);
      // Closed since: nothing was open between the two, so the search goes on from there.
      i = Math.min(i, was.place);
    }
  }
  return false;
}

/** A remark plugin, used after remark-gfm. */
export function remarkOpenBrackets(this: Processor): void {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  const made = new Map<Construct, Construct>();
  const quick = (construct: Construct): Construct => {
    if (!/Autolink$/.test(construct.name ?? "")) return construct;
    const before = made.get(construct);
    if (before) return before;
    const tokenize: Tokenizer = function (effects, ok, nok) {
      const start = construct.tokenize.call(this, effects, ok, nok);
      // An address inside an open bracket is never read as one, whatever it is. Asked only where one
      // could start: `a_a_a_` would walk back at every `_` for an answer micromark never needs.
      const here = () => !construct.previous || construct.previous.call(this, this.previous);
      return (code) => (here() && bracketOpen(this.events, found) ? nok(code) : start(code));
    };
    const wrapped = { ...construct, tokenize };
    made.set(construct, wrapped);
    return wrapped;
  };
  const found: Found = new WeakMap();
  data.micromarkExtensions = (data.micromarkExtensions ?? []).map((extension) =>
    extension.text
      ? {
          ...extension,
          text: Object.fromEntries(
            Object.entries(extension.text).map(([code, one]) => [
              code,
              Array.isArray(one) ? one.map(quick) : one && quick(one as Construct),
            ]),
          ),
        }
      : extension,
  );
}
