// The day a link in a task's line gives it: one reader for the lists, the reminders, the bell and the
// commands that write a task, on Pompom's own page and for a reader who sees public notes only.

import type { LinkRef } from "../markdown/parse.ts";
import { publicOnly } from "../privacy/shadow.ts";
import type { SearchIndex } from "../search/store.ts";
import { dayOfLink } from "./tasks.ts";

/** What it asks of the index, so a planned change can stand in for one. */
export type DayNames = Pick<
  SearchIndex,
  "resolver" | "publicNames" | "privacyOf" | "attachmentLeaving"
>;

/**
 * Where a link in the note at `from` leads, for `readTasks`. Every link is looked up among public
 * notes alone, for every reader: were a private note to answer to it on Pompom's page, by its name,
 * its path or an alias, the page and a reader who cannot see the note would give the task different
 * days, a change made for that reader would turn on a note it may not know of, and a notification
 * could show a private note's day. Made for one reading: the names are asked for once.
 */
export function reachIn(index: DayNames, from: string): (l: LinkRef) => string | undefined {
  let resolver: ReturnType<DayNames["resolver"]> | undefined;
  const seen = publicOnly(index);
  const names = index.publicNames();
  return (l) => {
    resolver ??= index.resolver();
    return resolver.resolve(l, from, seen, names).to ?? undefined;
  };
}

/** The day a link in a task's line in the note at `from` gives it. */
export const dayLinkIn = (index: DayNames, from: string) => {
  const reach = reachIn(index, from);
  return (l: LinkRef) => dayOfLink(l.target, reach(l));
};
