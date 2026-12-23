// What Replace and Replace all will change, worked out from the note's text: core reads the note
// (the parse is most of the cost), finds the matches again and checks each change on a scratch
// copy (docs/find-replace-plan.md, 4.3). Run in the bar's replace worker (findReplace.worker.ts),
// which keeps the last note read, so the press does not wait for the parse; or here on the page if
// the worker cannot be made.

import type { FindOptions } from "@pompom/core/find";
import {
  findWords,
  foundByPattern,
  type NoteWords,
  noteWords,
  type PatternHit,
  planReplace,
} from "@pompom/core/find/replace";

export type PlanAsk =
  | { kind: "segments"; text: string }
  | {
      kind: "plan";
      text: string;
      /** Plain words, or the pattern's hits over the segments of this same text. */
      find: { words: string } | { hits: PatternHit[] };
      with: string;
      options: FindOptions;
      /** Replace (one): the match shown, at this place in the editor's text. All when absent. */
      onlyAt?: number;
    };

export type PlanAnswer =
  | { segments: string[] }
  | { changes: { from: number; to: number; insert: string }[]; replaced: number; left: number }
  | { tooMuch: true }
  /** Replace (one): the match shown is not among those found again. */
  | { notFound: true };

/** Keeps the last note read, by its text. */
export function planner(
  readNote: (text: string) => NoteWords = noteWords,
): (ask: PlanAsk) => PlanAnswer {
  let last: NoteWords | null = null;
  const read = (text: string) => {
    if (last?.raw !== text) last = readNote(text);
    return last;
  };
  return (ask) => {
    const note = read(ask.text);
    if (ask.kind === "segments") return { segments: note.segments.map((s) => s.text) };
    const found =
      "words" in ask.find
        ? findWords(note, ask.find.words, ask.options).map((match) => ({ match, with: ask.with }))
        : foundByPattern(note, ask.find.hits, ask.with, ask.options);
    let only: number | undefined;
    if (ask.onlyAt !== undefined) {
      only = found.findIndex((x) => note.toEditor(x.match.from) === ask.onlyAt);
      if (only < 0) return { notFound: true };
    }
    const plan = planReplace(note, found, only);
    if ("tooMuch" in plan) return plan;
    return { changes: plan.changes, replaced: plan.replaced, left: plan.left };
  };
}
