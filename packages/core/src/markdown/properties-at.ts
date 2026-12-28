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
  at: Pick<Extract<PropertiesAt, { kind: "block" }>, "start" | "from" | "to" | "end">,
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
    // A comment says nothing of the lines under it, indented or not.
    if (/^[ \t]*(?:#|$)/.test(line)) continue;
    return !/^[\s{[&!]/.test(line);
  }
  return true;
}

/** Said when a write is stopped by `joinsProperties`. */
export const WORDS_JOIN =
  "This would have put words of the note into its properties, so nothing was written.";

/** One change in a text, by the places before it. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * Whether a change to part of a note would leave its properties with no closing line, put words from
 * below them inside them or properties below their closing line, or close a block round the words
 * under a rule at its top (docs/property-block-plan.md, part 3).
 *
 * The two texts alone cannot always tell: properties taken out above words that read as properties
 * look the same as those words moved away. So a command that changes the properties and leaves the
 * words gives its `edits`: the first word they leave must stand below the closing line, and the last
 * property above it. Without them, or when they do not make `after`, the same properties above pass
 * whole, and otherwise the end both texts share must stand below, and no line may have gone from one
 * side of the closing line to the other.
 */
export function joinsProperties(
  before: string,
  after: string,
  edits?: readonly TextEdit[],
): boolean {
  const was = propertiesAt(before);
  const now = propertiesAt(after);
  if (was.kind === "none") return now.kind === "block" && closesWords(before, after, now, edits);
  if (was.kind !== "block") return false;
  if (now.kind === "open") return true;
  // The opening line stands and nothing closes it, over a comment alone too; but for the block taken
  // out whole, above words that start with a rule.
  if (now.kind === "none")
    return now.rule === true && after.slice(now.start) !== before.slice(was.end);
  // The very same properties, ended at the same place: whatever changed is below them.
  if (now.to === was.to && after.startsWith(before.slice(0, was.to))) return false;
  const left = edits && leftBy(before, after, edits, was.end, was);
  if (left) return left.word < now.end || left.property >= now.end;
  if (crossed(before.slice(was.from, was.to), before.slice(was.end), after, now)) return true;
  const shared = sharedEnd(before, after, was.end);
  const shift = after.length - before.length;
  const property = lastWord(before, Math.max(was.from, shared.start), was.to);
  if (property >= 0 && property + shift >= now.end) return true;
  if (shared.word !== null) return shared.word < now.end;
  // Nothing at the end to go by: a line of the words that now stands among the properties.
  const had = new Set(linesOf(before.slice(was.from, was.to)));
  const words = new Set(linesOf(before.slice(was.end)));
  return linesOf(after.slice(now.from, now.to)).some((l) => words.has(l) && !had.has(l));
}

/** Whether a line went from the words into the properties, or the other way: fewer there, more here. */
function crossed(
  properties: string,
  words: string,
  after: string,
  now: { from: number; to: number; end: number },
): boolean {
  const count = (text: string) => {
    const n = new Map<string, number>();
    for (const l of linesOf(text)) n.set(l, (n.get(l) ?? 0) + 1);
    return n;
  };
  const had = count(properties);
  const below = count(words);
  const has = count(after.slice(now.from, now.to));
  const left = count(after.slice(now.end));
  const went = (
    from: Map<string, number>,
    to: Map<string, number>,
    fromNow: Map<string, number>,
    toNow: Map<string, number>,
  ) => {
    for (const [l, n] of toNow)
      if (n > (to.get(l) ?? 0) && (fromNow.get(l) ?? 0) < (from.get(l) ?? 0)) return true;
    return false;
  };
  return went(below, had, left, has) || went(had, below, has, left);
}

const linesOf = (text: string) => text.split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");

/** Where the last character that is no space stands in a range, or -1. */
function lastWord(text: string, from: number, to: number): number {
  const words = from < to ? text.slice(from, to).trimEnd().length : 0;
  return words ? from + words - 1 : -1;
}

/** Whether words of a note with no properties, under a rule at its top or not, now stand in a block. */
function closesWords(
  before: string,
  after: string,
  now: { from: number; to: number; end: number },
  edits?: readonly TextEdit[],
): boolean {
  const rule = /^\uFEFF?---[ \t]*(?:\r\n|\n|\r)/.exec(before);
  const top = rule ? rule[0].length : propertiesAt(before).start;
  const left = edits && leftBy(before, after, edits, top);
  if (left) return left.word < now.end;
  if (crossed("", before.slice(top), after, now)) return true;
  if (!rule) return false;
  const first = before.slice(top).search(/\S/) + top;
  if (first < top) return false;
  // The rule and the first words under it stand as they did: it is their block that was closed.
  if (
    after.startsWith(
      before.slice(0, first + (/^[^\r\n]*/.exec(before.slice(first))?.[0].length ?? 0)),
    )
  )
    return true;
  if (sharedEnd(before, after, 0).start <= first)
    return first + after.length - before.length < now.end;
  const line = /^.*/.exec(before.slice(first).replace(/\r/g, "\n"))?.[0] as string;
  return linesOf(after.slice(now.from, now.to)).some((l) => l.trim() === line.trim());
}

/**
 * Where the first word below `end` that the edits leave stands in `after`, and the last property
 * they leave (-1 for none); no word left stands at Infinity. Undefined when the edits are not what
 * made `after`.
 */
function leftBy(
  before: string,
  after: string,
  edits: readonly TextEdit[],
  end: number,
  properties?: { from: number; to: number },
): { word: number; property: number } | undefined {
  let at = 0;
  let shift = 0;
  let made = "";
  const left = { word: Number.POSITIVE_INFINITY, property: -1 };
  const keep = (to: number) => {
    const from = Math.max(at, end);
    const words = left.word < Number.POSITIVE_INFINITY ? -1 : before.slice(from, to).search(/\S/);
    if (words >= 0) left.word = from + words + shift;
    if (properties) {
      const last = lastWord(before, Math.max(at, properties.from), Math.min(to, properties.to));
      if (last >= 0) left.property = last + shift;
    }
    made += before.slice(at, to);
  };
  for (const e of [...edits].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (e.from < at || e.to < e.from || e.to > before.length) return undefined;
    keep(e.from);
    made += e.insert;
    shift += e.insert.length - (e.to - e.from);
    at = e.to;
  }
  keep(before.length);
  return made === after ? left : undefined;
}

/**
 * The end both texts share: where it starts in `before`, and where in `after` its first word stands,
 * from a line's start below `end` (null for none).
 */
function sharedEnd(
  before: string,
  after: string,
  end: number,
): { start: number; word: number | null } {
  const most = Math.min(before.length, after.length);
  let n = 0;
  while (n < most && before[before.length - 1 - n] === after[after.length - 1 - n]) n++;
  const start = before.length - n;
  let from = Math.max(start, end);
  if (from > end) {
    // At a line's start already, or the next one; never between a \r and its \n.
    const line = /\r\n|\n|\r/g;
    line.lastIndex = from - (before[from - 1] === "\r" && before[from] === "\n" ? 1 : 0);
    const starts =
      before[from - 1] === "\n" || (before[from - 1] === "\r" && before[from] !== "\n");
    if (!starts) from = line.exec(before) ? line.lastIndex : before.length;
  }
  const word = before.slice(from).search(/\S/);
  return { start, word: word < 0 ? null : from + word + after.length - before.length };
}
