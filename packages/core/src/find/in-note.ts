// Finding and replacing in a note from Node (docs/find-replace-plan.md, 4.4): the commands' way in,
// with Pattern run by the shared runner, so `note find --pattern` with no server running has the
// page's guard. Node only (the page runs Pattern in its own Web Worker and calls replace.ts).

import type { FindOptions } from "./match.ts";
import { runPattern } from "./pattern-runner.ts";
import {
  type Found,
  findWords,
  foundByPattern,
  MAX_MATCHES,
  type NoteWords,
  noteWords,
  planReplace,
  type ReplacePlan,
} from "./replace.ts";

export interface FindRequest extends FindOptions {
  find: string;
  /** A JavaScript regular expression, with the `u` and `m` flags. */
  pattern?: boolean;
  /** Who asks, so one caller's newer search cancels only its own older one (pattern-runner.ts). */
  caller?: string;
}

export type FoundInNote =
  | { note: NoteWords; found: Found[] }
  | { stopped: "limit" | "too-many" | "cancelled" }
  | { error: string };

/** The note's matches, each with the words it would show (`replace`, its groups filled in). */
export async function findInNote(
  raw: string,
  req: FindRequest,
  replace = "",
): Promise<FoundInNote> {
  const note = noteWords(raw);
  if (!req.find) return { note, found: [] };
  if (!req.pattern) {
    const matches = findWords(note, req.find, req);
    if (matches.length > MAX_MATCHES) return { stopped: "too-many" };
    return { note, found: matches.map((match) => ({ match, with: replace })) };
  }
  const r = await runPattern(
    {
      source: req.find,
      matchCase: req.matchCase === true,
      segments: note.segments.map((s) => s.text),
    },
    req.caller,
  );
  if ("matches" in r) return { note, found: foundByPattern(note, r.matches, replace, req) };
  return r;
}

/** Replaces in a note: all, or only the nth match (from 0). Nothing is written here. */
export async function replaceInNote(
  raw: string,
  req: FindRequest & { replace: string; only?: number },
): Promise<ReplacePlan | Exclude<FoundInNote, { found: Found[] }>> {
  const f = await findInNote(raw, req, req.replace);
  if (!("found" in f)) return f;
  return planReplace(f.note, f.found, req.only);
}
