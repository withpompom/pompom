// Finding in a note's shown words (docs/find-replace-plan.md): pure, shared by core and the page.
// Replacing is its own entry (`@pompom/core/find/replace`), so the page loads the parser only when
// Replace is used.
export {
  type FindOptions,
  findInSegments,
  type LeftReason,
  type Match,
  matchText,
  placeMatch,
  type Segment,
  segmentsOf,
  wholeAt,
} from "./match.ts";
export { expandReplacement, matchPattern, type PatternAnswer } from "./pattern-match.ts";
export { piecesIn, piecesOf, type ShownRun } from "./spans.ts";
