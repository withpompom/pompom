// Why a place was refused (places.ts): its own module, with nothing imported, so the page and its
// tests can read the list without loading the grant rules.

/**
 * Why a place was refused, from a fixed list: a request from Finder tells the tab by this alone,
 * never by the message with its names (markdown-reader-plan, "Finding and choosing files", 3).
 */
export const PLACE_REASONS = [
  "path",
  "not-markdown",
  "inside-vault",
  "own-place",
  "system",
  "package",
  "broad",
  "whole-disk",
  "library",
  "icloud-top",
  "holds-vault",
  "holds-own",
  "hidden",
  "guarded",
  "network",
  "name",
  "cloud-top",
  "drive-top",
] as const;
export type PlaceReason = (typeof PLACE_REASONS)[number];
