// Whose boxes a note's are, for Not dated (bug hunt r8, 4 December 2026; docs/decisions.md): the
// checkboxes of a clipped page, of a note still in an Inbox and of a saved answer are not the
// person's own list, so they never fill To do's Not dated. Told by what Pompom itself writes there,
// never by a `source` or `url` alone: a note moved in has a `source`, the person's own note may name
// a `url`, and a kept capture's boxes are written escaped, so a live one there is the person's
// (Codex review, 17 December 2026).

import { propertiesOnly } from "../markdown/parse.ts";

/** An Inbox, public or private; the Mac's disk ignores case. */
const INBOX = /^(private\/)?inbox\//i;

/** The day a page was clipped, as Pompom writes it; a person's own `clipped: false` is none. */
const isDay = (value: unknown): boolean =>
  value instanceof Date || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value));

/** Whether a note's open boxes stay out of Not dated. */
export function notOwnBoxes(path: string, text: string): boolean {
  if (INBOX.test(path)) return true;
  const properties = propertiesOnly(text);
  return isDay(properties.clipped) || properties.kind === "answer";
}
