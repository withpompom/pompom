// A capture's kind in a few words (6 December 2026: "yes, go with your naming"): the start of
// the grey line under its title in the Captures tray and on its card, and the name of a capture
// that has no title of its own ("Screen capture 3 Dec 09.28"). From its route, its kind, the
// chatbot the user said and the approved program's name only, never anything it holds. Pure, so
// the page shares it (`@pompom/core/capture-kind`).
import { SAID_NAMES, saidOf } from "./said.ts";

export interface KindOf {
  route: string;
  kind: string;
  /** The chatbot the user said a pasted answer came from, as stored. */
  said?: unknown;
  /** The approved program's own name, for a program's capture. */
  sourceName?: string | null;
}

/** Its kind in sentence case: "Screen capture", "Web page", "Pasted from Claude", "File", "From …". */
export function captureKind(c: KindOf): string {
  if (c.route === "clip" || c.kind === "clip") return "Web page";
  // Never a program's: a program cannot say (core refuses it), so this is the user's paste.
  const said = c.route === "program" ? null : saidOf(c.said);
  if (said) return `Pasted from ${SAID_NAMES[said]}`;
  if (c.route === "program") return c.sourceName ? `From ${c.sourceName}` : "From another program";
  if (c.route === "screen") return "Screen capture";
  if (c.route === "terminal") return "From the terminal";
  // A file dropped on the Dock app (docs/dock-steps4-6-plan.md, 4.3): never its path.
  if (c.route === "dock") return "From the Dock";
  // In Pompom's page: a file dropped, pasted or chosen (a Markdown file comes as its text).
  return "File";
}

/** A stored capture's fields as `captureKind` reads them. */
export const kindOfRow = (row: {
  route: string;
  kind: string;
  said: string | null;
  source_name: string | null;
}): KindOf => ({ route: row.route, kind: row.kind, said: row.said, sourceName: row.source_name });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Screen capture 3 Dec 09.28": its kind and the time it came, in this computer's own time. */
export function kindDatedName(kind: string, at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${kind} ${at.getDate()} ${MONTHS[at.getMonth()]} ${two(at.getHours())}.${two(at.getMinutes())}`;
}
