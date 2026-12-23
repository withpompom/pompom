// Where a note's properties start and end, read exactly as the Markdown parser reads them. Every
// writer into a note's top asks here, and so does the parser's own check, so the two can never
// disagree: a writer that missed the block put a second one above it, and a private tag in the first
// turned into words (rule 8; a byte order mark, 4 and 12 December 2026, and a closing line written
// `--- `, 12 December 2026). Used in the page too, so nothing of Node's here.

/** U+FEFF, the byte order mark some Windows tools put at a file's start. */
export const MARK = "﻿";

export type PropertiesAt =
  /**
   * No properties: a block of them may be added at `start`, after a leading mark. `rule` when the
   * first line is a rule over words.
   */
  | { kind: "none"; start: number; rule?: true }
  /**
   * An opening line, and under it what reads like properties, that no line closes. What they say is
   * not known, so nothing may be put above them: `after` is where the line after the opening starts.
   */
  | { kind: "open"; start: number; after: number }
  | {
      kind: "block";
      /** Where the opening line starts: after a leading mark. */
      start: number;
      /** The YAML, its last line ending included: empty when `from` is `to`. */
      from: number;
      to: number;
      /** After the closing line and its line ending. */
      end: number;
      /** The opening line's own line ending. */
      eol: string;
    };

const FENCE = /---[ \t]*(\r\n|\n|\r|$)/y;
/** A line that reads as a property: `key:`. */
export const PROPERTY_LINE = /^["']?[\p{L}\p{N}_][^:\n\r]{0,60}:(?:[ \t]|$)/u;
/** A line holding only YAML's anchor or type for what comes under it. */
const NODE_LINE = /^(?:&[\w-]+|!{1,2}[\w/:.-]*)[ \t]*$/;
/** A `{...}` map's first line, with an anchor or a type before it or not; never a `{{template}}`. */
const FLOW_LINE = /^(?:[&!]\S*[ \t]+)*\{(?![{%])/;
/** The same, and a map indeed: alone on its line or with a `key:` (a quoted one as JSON has it), never `{x} is a placeholder`. */
const FLOW_MAP =
  /^(?:[&!]\S*[ \t]+)*\{[ \t]*(?:$|#|"[^"]*"[ \t]*:|'[^']*'[ \t]*:|[^\s"'{}:,][^:{}]{0,60}:(?:[ \t"'[{]|$))/;

/** A closing key where a line of YAML starts: indented or not, after an anchor, a type or `?`. */
const CLOSING_LINE =
  /^[ \t﻿]*(?:[&!]\S*[ \t]+)*(?:["']?(?:tags?|screenshot|captured|kind)["']?[ \t]*:|\?(?:[ \t]+|[ \t]*\n[ \t]*)["']?(?:tags?|screenshot|captured|kind)["']?[ \t]*(?:[:#]|$))/im;
/** The same inside a `{...}` map. */
const CLOSING_IN_MAP =
  /[{,][ \t]*(?:\?[ \t]+)?["']?(?:tags?|screenshot|captured|kind)["']?[ \t]*:/i;
/**
 * A key with a letter written as its number (`"ta\u0067s"`): only the YAML reader knows it. Never a
 * quoted sentence with a Windows path.
 */
const ESCAPED_KEY = String.raw`(?:\?[ \t]+)?"[^"\n]*\\[xuU][0-9a-fA-F]{2}[^"\n]*"[ \t]*(?:[:#]|$)`;
const ESCAPED_LINE = new RegExp(`^[ \\t]*${ESCAPED_KEY}`, "m");
const ESCAPED_IN_MAP = new RegExp(`[{,][ \\t]*${ESCAPED_KEY}`, "m");

/**
 * Whether lines that may be YAML hold a key that makes a note private, or keeps it from the cloud
 * model, or one that cannot be told: never the "tag" in "Stage", a heading that is only "Tags", nor
 * "fruit, kind: pear" in a sentence. `\n` line ends.
 */
export function holdsClosingKey(yaml: string): boolean {
  if (CLOSING_LINE.test(yaml) || ESCAPED_LINE.test(yaml)) return true;
  for (const line of yaml.split("\n")) {
    const at = line.trimStart();
    if (at === "" || at.startsWith("#") || NODE_LINE.test(at)) continue;
    return FLOW_LINE.test(at) && (CLOSING_IN_MAP.test(yaml) || ESCAPED_IN_MAP.test(yaml));
  }
  return false;
}

/**
 * The lines outside fenced code, an example whatever it holds. A fence nothing closes hides nothing.
 */
export function outsideCode(text: string): string {
  const out: string[] = [];
  let fence: { mark: string; size: number; at: number; quoted: boolean } | null = null;
  for (const line of text.split("\n")) {
    // An opening one may stand in a list's item or a quote; a closing one never after a list's mark.
    const m = /^((?:[ \t]|>|(?:[-*+]|\d{1,9}[.)])[ \t])*)(`{3,}|~{3,})(.*)$/.exec(line);
    const run = m?.[2] ?? "";
    const quoted = m?.[1]?.includes(">") === true;
    out.push(line);
    if (!m) continue;
    if (!fence) fence = { mark: run[0] as string, size: run.length, at: out.length - 1, quoted };
    else if (
      !/[^ \t>]/.test(m[1] ?? "") &&
      quoted === fence.quoted &&
      run[0] === fence.mark &&
      run.length >= fence.size &&
      m[3]?.trim() === ""
    ) {
      out.length = fence.at;
      fence = null;
    }
  }
  return out.join("\n");
}

/** The fence line at `at`, which must be a line's start: where it ends and its line ending. */
function fenceAt(text: string, at: number): { end: number; eol: string } | null {
  FENCE.lastIndex = at;
  const m = FENCE.exec(text);
  return m ? { end: at + m[0].length, eol: m[1] as string } : null;
}

/** Whether the lines under an opening fence read like properties, not words under a rule. */
function likeProperties(under: string): boolean {
  // Any closing key, in what looks like code too: in doubt the note is not known (Desk, 13 December).
  if (holdsClosingKey(under.replace(/\r\n?/g, "\n"))) return true;
  for (const line of under.split(/\r\n|\n|\r/)) {
    const at = line.trimStart();
    if (at === "" || at.startsWith("#") || NODE_LINE.test(at)) continue;
    // Indented whole, or a map in braces, is YAML too (OpenAI's review, 13 December 2026).
    return PROPERTY_LINE.test(at) || FLOW_MAP.test(at);
  }
  return false;
}

export function propertiesAt(text: string): PropertiesAt {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const open = fenceAt(text, start);
  if (!open || open.eol === "") return { kind: "none", start };
  for (let i = text.indexOf("---", open.end); i >= 0; i = text.indexOf("---", i + 1)) {
    const before = text[i - 1];
    if (before !== "\n" && before !== "\r") continue;
    const close = fenceAt(text, i);
    if (close)
      return { kind: "block", start, from: open.end, to: i, end: close.end, eol: open.eol };
  }
  return likeProperties(text.slice(open.end))
    ? { kind: "open", start, after: open.end }
    : { kind: "none", start, rule: true };
}

/** Where a note's words start: after its properties, and after an opening line nothing closes. */
export function wordsFrom(text: string): number {
  const at = propertiesAt(text);
  return at.kind === "block" ? at.end : at.kind === "open" ? at.after : 0;
}

/** A block's YAML, for the YAML reader, which knows no lone `\r`: every place in it is the same. */
export const yamlIn = (text: string, at: { from: number; to: number }): string =>
  text.slice(at.from, at.to).replace(/\r(?!\n)/g, "\n");

/** The line ending to write at a note's top: its properties' own, else its first line's. */
export const topEnding = (text: string): string => {
  const at = propertiesAt(text);
  return at.kind === "block" ? at.eol : (/\r\n|\n|\r/.exec(text)?.[0] ?? "\n");
};

/**
 * The text without its properties block; the block is kept, empty, when the words under it start
 * with a fence line, which would become the properties (a private tag read as words, or the reverse).
 */
export function withoutBlock(
  text: string,
  at: Extract<PropertiesAt, { kind: "block" }>,
  from: number = at.end,
): string {
  const rest = text.slice(from);
  return fenceAt(rest, 0) || rest.startsWith(MARK)
    ? text.slice(0, at.from) + text.slice(at.to, at.end) + rest
    : text.slice(0, at.start) + rest;
}

/** Said when a note's properties are opened and never closed, so none can be added. */
export const UNCLOSED =
  "This note's properties start with --- but no line --- ends them. Add that line first.";

/**
 * Whether a block's YAML is plain lines at the margin, where a `key: value` line can be put in; not
 * a `{...}` map, nor one indented whole or with an anchor or a type before it (`&a {...}`), which
 * such a line would break. An empty one is.
 */
export function plainLines(yaml: string): boolean {
  for (const line of yaml.split(/\r\n|\n|\r/)) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    return !/^[\s{[&!]/.test(line);
  }
  return true;
}
