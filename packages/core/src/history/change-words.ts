// What one change did to a note, body and properties, in one phrase: "deleted a paragraph and
// removed the tag #travel" (docs/history-props-plan.md, section 1). Body first, then properties.
// "some text" is never said: a body changed only in white space "changed spacing". Worked out when
// asked for and never written into a commit message (history plan 3.11).

import { propertyChanges, propertyWords } from "./property-words.ts";
import { bodyStart, changesOf, describe } from "./reverse.ts";

const VAGUE = "some text";

/** The body's change in words, or "" when the body did not change. */
export function bodyWords(before: string, after: string): string {
  const b = before.slice(bodyStart(before));
  const a = after.slice(bodyStart(after));
  if (b === a) return "";
  if (b.replace(/\s+/g, "") === a.replace(/\s+/g, "")) return "changed spacing";
  const ch = changesOf(b, a);
  if (ch.rough) return "rewrote the note";
  const parts: string[] = [];
  const said = (verb: string, text: string, ranges: Array<{ from: number; to: number }>) => {
    if (ranges.length === 0) return;
    const w = describe(text, ranges);
    if (w !== VAGUE) parts.push(`${verb} ${w}`);
  };
  said(
    "deleted",
    b,
    ch.removed.filter((r) => !r.replaced),
  );
  said(
    "rewrote",
    b,
    ch.removed.filter((r) => r.replaced),
  );
  said("added", a, ch.added);
  // Only marks or spacing between the words changed: nothing a word for a block can name.
  if (parts.length === 0) return "changed the formatting";
  return joined(parts);
}

/** What a change did, body first then properties; "" when nothing changed. */
export function changeWords(before: string, after: string): string {
  const body = bodyWords(before, after);
  const props = propertyWords(propertyChanges(before, after));
  if (body && props) return `${body} and ${props}`;
  return body || props;
}

function joined(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
