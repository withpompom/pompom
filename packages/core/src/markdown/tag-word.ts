// What a `#` word is: one rule for every reader of tags (the parser, so the index, search, the Graph,
// export and Ask; the editor's drawing and its clicks; a table column's kind). Browser-safe.
//
// Obsidian reads nearly any `#` word as a tag. Pompom does not read these as tags (20 November
// 2026, through Desk: "all color coding become a tag", then "are there other similar situation
// could cause the issue? fix them all"):
// - a colour's code (`isColourCode`);
// - a number with a short suffix: ordinals (#1st, #3rd, #10th), a room, size or speed (#3B, #4k,
//   #2x, #10am, #1080p); a decade (#1990s) stays a tag;
// - a word with no letter: #123, #2024/05, #_, #-, and a keycap emoji (#️⃣, whose `#` is followed
//   only by marks).

/** The characters a tag may follow, besides the start of the text. */
export const TAG_AFTER = "\\s(（“\"'";

/** `#` after the start or one of TAG_AFTER, then the tag's characters: m[1] the lead, m[2] the word. */
export const TAG_IN_TEXT = new RegExp(`(^|[${TAG_AFTER}])#([\\p{L}\\p{M}\\p{N}_\\-/]+)`, "gu");

const HEX = /^[0-9a-f]+$/i;

/**
 * True when a `#` word (without its `#`) is a colour's code: exactly 3, 4, 6 or 8 hex characters
 * holding a digit (#2aa198, #fff0, #123), 6 or 8 hex letters that are no English word (#fffefa;
 * #facade and #decade stay tags), or 3 or 4 of one letter repeated (#fff, #eee, #ffff). Other 3 or 4
 * hex letters are words people tag with (#bad, #cafe, #face, #add).
 */
export function isColourCode(word: string): boolean {
  const n = word.length;
  if (!(n === 3 || n === 4 || n === 6 || n === 8) || !HEX.test(word)) return false;
  if (/\d/.test(word) || /^(.)\1+$/i.test(word)) return true;
  return n >= 6 && !HEX_WORDS.has(word.toLowerCase());
}

/** English words of 6 hex letters (Codex review: #facade is a tag someone means). */
const HEX_WORDS = new Set(["accede", "beaded", "bedded", "decade", "deface", "efface", "facade"]);

/** A number with a short suffix of Latin letters: #1st, #3B, #4k, #2x, #10am; not a decade (#1990s, #80s). */
const NUMBERED = /^\d+[a-z]{1,2}$/i;
const DECADE = /^\d+0s$/i;

/**
 * The tag a `#` word reads as (without its `#`, trailing slashes dropped), or null when it is no
 * tag. `word` is what TAG_IN_TEXT's second group took.
 */
export function tagWord(word: string): string | null {
  const value = word.replace(/\/+$/, "");
  if (!value || value.startsWith("/") || !/\p{L}/u.test(value)) return null;
  if (isColourCode(value)) return null;
  if (NUMBERED.test(value) && !DECADE.test(value)) return null;
  return value;
}

/**
 * TAG_IN_TEXT for Markdown source, as the editor sees it: a tag may also open an emphasis or a
 * strikethrough (`**#tag**`, `_#tag_`, `~~#tag~~`), whose marks the parser has taken off before it
 * reads the words; the editor checks with its own tree that they do (apps/web live/tagSource.ts).
 * m[1] is the lead, marks included; m[2] the word.
 */
export const TAG_IN_SOURCE = new RegExp(
  `((?:^|[${TAG_AFTER}])[*_~]*)#([\\p{L}\\p{M}\\p{N}_\\-/]+)`,
  "gu",
);
