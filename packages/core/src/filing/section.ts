// The topic note's "Echoes from your daily notes" section (docs/night-filing-plan.md, section 6): at the end of
// the note, the latest day first (25 October 2026), a date heading per day and an embed per
// filed passage. Pompom owns the section only by its record, the `days_section` property it writes
// when it first files there; it adds to or tidies only a section it owns that holds nothing but
// entries and date headings. A heading you wrote that happens to say "Echoes from your daily notes" is
// never taken for Pompom's.
import { createHash } from "node:crypto";
import type { Heading, RootContent } from "mdast";
import { offsetMap } from "../files/move.ts";
import { parseNote, textOf } from "../markdown/parse.ts";
import {
  MARK,
  plainLines,
  propertiesAt,
  topEnding,
  UNCLOSED,
  withoutBlock,
  yamlIn,
} from "../markdown/properties-at.ts";
import type { WikiLink } from "../markdown/remark-obsidian.ts";
import { isMap, parseDocument } from "../yaml-quiet.ts";

export const SECTION = "Echoes from your daily notes";
/**
 * The section's earlier names: "From your days" until 8 November 2026, then "From your daily notes"
 * until 20 November. A section Pompom owns under one of them is still its own, by its record;
 * it is renamed when the server starts, or inside the next change that adds to it.
 */
export const OLD_SECTIONS = ["From your daily notes", "From your days"] as const;
const NAMES: readonly string[] = [SECTION, ...OLD_SECTIONS];
/** The name a note's record gives its section, when it is one of Pompom's names. */
const ownName = (owned: unknown): string | undefined =>
  typeof owned === "string" && NAMES.includes(owned) ? owned : undefined;
export const OWNER_PROPERTY = "days_section";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Friday, 10 October 2026", for a day written 2026-10-10. */
export function dayHeading(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${weekday}, ${d} ${MONTHS[m - 1]} ${y}`;
}

/** The embed line for a passage: `![[Daily/2026-10-10#^id]]`. */
export const entryLine = (dayPath: string, id: string) =>
  `![[${dayPath.replace(/\.md$/i, "")}#^${id}]]`;

export type SectionState =
  /** No section and no heading of that name: Pompom may make one. */
  | { kind: "none" }
  /** Pompom's own, by its record, holding only entries and date headings. */
  | {
      kind: "owned";
      /** Where it starts and ends in the text as parsed. */
      start: number;
      end: number;
      /** Whether it runs to the end of the note; otherwise a heading of the user's follows it. */
      atEnd: boolean;
      /** Its date headings, with where each one's group of entries ends. */
      days: Array<{ heading: string; end: number }>;
      /** The embeds it holds, as `Daily/2026-10-10#^id`. */
      entries: string[];
      /** Each embed with the day of the heading it sits under, and whether the user gave it a block id. */
      placed: Array<{ entry: string; day: string | undefined; named?: boolean }>;
    }
  /** Something Pompom will not touch without asking. */
  | { kind: "not ours"; why: "written by you" | "changed" | "renamed" };

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** A heading of plain words and nothing else. */
const isPlain = (n: Heading) => n.children.length === 1 && n.children[0]?.type === "text";

/** Whether a block has an id in the topic note. Filing writes none there, so it is the user's. */
const isNamed = (n: RootContent | undefined) => n?.data?.blockId !== undefined;

/**
 * A date heading as filing writes it: plain words and nothing else. With a link, a comment or a
 * picture on its line it holds something of the user's, which its words alone do not show, so it is not
 * Pompom's to take out (12 December 2026).
 */
const isDateHeading = (n: RootContent) =>
  n.type === "heading" &&
  n.depth === 3 &&
  isPlain(n) &&
  /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), \d{1,2} [A-Z][a-z]+ \d{4}$/.test(
    textOf(n).trim(),
  );

/** An entry: a paragraph holding one embed of a daily note's block and nothing else. */
function entryOf(n: RootContent): string | undefined {
  if (n.type !== "paragraph" || n.children.length !== 1) return undefined;
  const w = n.children[0] as unknown as WikiLink;
  // Exactly as filing writes it: an entry given a caption of the user's own is the user's, not Pompom's.
  if (w.type !== "wikiLink" || !w.embed || !w.anchor?.startsWith("^") || w.display !== undefined)
    return undefined;
  return `${w.target}#${w.anchor}`;
}

/** The section of a topic note, as its text stands. */
export function sectionOf(path: string, text: string): SectionState & { hash: string } {
  // The parser counts its places from after a byte order mark: read without it, then each place
  // moved past it, so they are places in the text as given (12 December 2026).
  if (text.startsWith(MARK)) {
    const s = sectionOf(path, text.slice(1));
    if (s.kind !== "owned") return s;
    const days = s.days.map((d) => ({ ...d, end: d.end + 1 }));
    return { ...s, start: s.start + 1, end: s.end + 1, days };
  }
  const note = parseNote(path, text);
  // The parser's offsets are into the text as it reads it: line endings made `\n`.
  const normal = text.normalize("NFC").replace(/\r\n?/g, "\n");
  const owned = note.properties[OWNER_PROPERTY];
  // Under the name its record gives: an earlier name until it is renamed.
  const name = ownName(owned) ?? SECTION;
  const kids = note.tree.children as RootContent[];
  const at = kids.findIndex(
    (n) => n.type === "heading" && n.depth === 2 && textOf(n).trim() === name,
  );
  if (at === -1) {
    // The record says Pompom made one, and it is gone or renamed: ask.
    if (owned !== undefined) return { kind: "not ours", why: "renamed", hash: hash("") };
    return { kind: "none", hash: hash("") };
  }
  if (owned !== name) return { kind: "not ours", why: "written by you", hash: hash("") };
  let stop = kids.length;
  for (let i = at + 1; i < kids.length; i++) {
    const n = kids[i] as RootContent;
    if (n.type === "heading" && (n as Heading).depth <= 2) {
      stop = i;
      break;
    }
  }
  const start = kids[at]?.position?.start.offset ?? 0;
  // At the end of the note the section runs to the last of its source, not of the last block the
  // parser made: a block id written on its own line after the last entry belongs to that entry.
  const end =
    stop < kids.length
      ? (kids[stop]?.position?.start.offset ?? text.length)
      : normal.replace(/\s+$/, "").length;
  const days: Array<{ heading: string; end: number }> = [];
  const entries: string[] = [];
  const placed: Extract<SectionState, { kind: "owned" }>["placed"] = [];
  for (let i = at + 1; i < stop; i++) {
    const n = kids[i] as RootContent;
    if (isDateHeading(n)) {
      days.push({ heading: textOf(n).trim(), end: n.position?.end.offset ?? 0 });
      continue;
    }
    const entry = entryOf(n);
    if (!entry || days.length === 0)
      return { kind: "not ours", why: "changed", hash: hash(normal.slice(start, end)) };
    entries.push(entry);
    placed.push({
      entry,
      day: dayOf((days.at(-1) as { heading: string }).heading),
      ...(isNamed(n) ? { named: true } : {}),
    });
    (days.at(-1) as { end: number }).end = n.position?.end.offset ?? 0;
  }
  return {
    kind: "owned",
    start,
    end,
    atEnd: stop >= kids.length,
    days,
    entries,
    placed,
    hash: hash(normal.slice(start, end)),
  };
}

/** The line endings a text ends with, a lone `\r` too: they stay after the section. */
export const LAST_ENDINGS = /[\r\n]*$/;

/** The note's text with Pompom's own property set, other properties kept as written. */
export function withOwnerProperty(text: string): string {
  const line = `${OWNER_PROPERTY}: ${SECTION}`;
  const at = propertiesAt(text);
  if (at.kind === "open") throw new Error(UNCLOSED);
  if (at.kind === "none") {
    const eol = topEnding(text);
    return `${text.slice(0, at.start)}---${eol}${line}${eol}---${eol}${eol}${text.slice(at.start)}`;
  }
  const doc = parseDocument(yamlIn(text, at));
  if (doc.contents !== null && !isMap(doc.contents))
    throw new Error("The note's properties are not a list of names and values");
  if (doc.get(OWNER_PROPERTY) === SECTION) return text;
  if (doc.has(OWNER_PROPERTY)) throw new Error("The note already has its own days_section");
  if (!plainLines(yamlIn(text, at)))
    throw new Error("The note's properties are not written one to a line");
  // One line added before the closing `---`, in the block's own line ending; nothing else moves.
  return `${text.slice(0, at.to)}${line}${at.eol}${text.slice(at.to)}`;
}

/**
 * The topic note's text with entries added under their days, the latest day first; undefined when
 * the section is not Pompom's to add to. Each entry is `{ day: "2026-10-10", line }`. Within a day
 * entries keep the order they were written in, new ones after those already there.
 */
export function withEntries(
  path: string,
  given: string,
  add: Array<{ day: string; line: string }>,
): string | undefined {
  // A byte order mark stays first; the rest is worked out without it (see sectionOf).
  if (given.startsWith(MARK)) {
    const out = withEntries(path, given.slice(1), add);
    return out === undefined ? undefined : MARK + out;
  }
  // Properties nothing closes cannot take the section's record: left for the user.
  if (propertiesAt(given).kind === "open") return undefined;
  // A section of Pompom's still under an earlier name takes its new name in the same change, so
  // the rename is part of that one change (Desk's suggestion, 20 November 2026). Undoing the echo
  // takes its entries out and keeps the new name, which was Pompom's to give.
  const text = withSectionRenamed(path, given) ?? given;
  const state = sectionOf(path, text);
  if (state.kind === "not ours") return undefined;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  // Latest day first; a stable sort, so one day's entries keep the order they came in.
  const sorted = [...add].sort((a, b) => (a.day > b.day ? -1 : a.day < b.day ? 1 : 0));
  // A note not in composed form could not be tidied again by undo: nothing is added to it.
  if (text.normalize("NFC") !== text) return undefined;
  if (state.kind === "none") {
    // Properties a line cannot be put into: this note is left, and the others filed (Codex).
    const at = propertiesAt(text);
    if (at.kind === "block") {
      const yaml = yamlIn(text, at);
      if (!plainLines(yaml)) return undefined;
      const had = parseDocument(yaml).contents;
      if (had !== null && !isMap(had)) return undefined;
    }
    const whole = withOwnerProperty(text);
    const body = whole.replace(LAST_ENDINGS, "");
    // The note's own ending stays after the section, so undo gives it back as it was.
    const tail = whole.slice(body.length);
    const groups: string[] = [];
    let last = "";
    for (const e of sorted) {
      if (e.day !== last) groups.push(`### ${dayHeading(e.day)}`);
      groups.push(e.line);
      last = e.day;
    }
    return `${body}${eol}${eol}## ${SECTION}${eol}${eol}${groups.join(eol + eol)}${tail}`;
  }
  // Into a section Pompom owns: each entry at the end of its day's group, a new day under its own
  // heading. The section holds nothing but date headings and entries, so it is written again with
  // its days latest first; one written oldest first, as filing did before 25 October 2026, comes
  // into that order the next time something is filed there.
  const map = offsetMap(text);
  if (!map) return undefined;
  const { top, groups } = groupsOf(path, text, state, map.parsed);
  for (const e of sorted) {
    const g = groups.find((x) => dayOf(x.heading) === e.day);
    if (g) g.lines.push(e.line);
    else {
      const heading = dayHeading(e.day);
      groups.push({ heading, head: `### ${heading}`, lines: [e.line] });
    }
  }
  const latestFirst = groups
    .map((g, i) => ({ g, i, day: dayOf(g.heading) ?? "" }))
    .sort((a, b) => (a.day > b.day ? -1 : a.day < b.day ? 1 : a.i - b.i))
    .map((x) => x.g);
  return writeSection(text, state, map.original, top, latestFirst);
}

/** A day of the section: its heading's words, and its heading and entries as their source stands. */
interface Group {
  heading: string;
  head: string;
  lines: string[];
  /** The user gave the heading a block id: it stays with nothing under it. */
  named?: boolean;
}

/**
 * The section as its source stands: its own heading, then its days, each with its entries, in the
 * order they stand. Each piece is the source from where its block starts to where the next one
 * starts, so what the parser folds into a block keeps its bytes: a block id written on a line of
 * its own after a heading or an entry stays with it (Codex).
 */
function groupsOf(
  path: string,
  text: string,
  state: Extract<SectionState, { kind: "owned" }>,
  parsed: string,
  leave: Set<string> = new Set(),
): { top: string; topHasMore: boolean; groups: Group[] } {
  const kids = (parseNote(path, text).tree.children as RootContent[]).filter((n) => {
    const s = n.position?.start.offset ?? -1;
    return s >= state.start && s < state.end;
  });
  const source = (i: number) =>
    parsed
      .slice(
        kids[i]?.position?.start.offset,
        i + 1 < kids.length ? kids[i + 1]?.position?.start.offset : state.end,
      )
      .replace(/\s+$/, "");
  const groups: Group[] = [];
  for (let i = 1; i < kids.length; i++) {
    const n = kids[i] as RootContent;
    if (isDateHeading(n))
      groups.push({ heading: textOf(n).trim(), head: source(i), lines: [], named: isNamed(n) });
    else {
      const e = entryOf(n);
      if (e && !leave.has(e)) groups.at(-1)?.lines.push(source(i));
    }
  }
  // Words, a link or a picture of the user's beside the section's own name, or a block id under it.
  const top = kids[0];
  const topHasMore = isNamed(top) || (top?.type === "heading" && !isPlain(top));
  return { top: source(0), topHasMore, groups };
}

/**
 * The note's text with its section written again from these days. Only the section is written, in
 * the file's own offsets: the user's words around it keep their bytes, line endings included.
 */
function writeSection(
  text: string,
  state: Extract<SectionState, { kind: "owned" }>,
  original: (i: number) => number,
  top: string,
  groups: Group[],
): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const section = [top, ...groups.flatMap((g) => [g.head, ...g.lines])]
    .join("\n\n")
    .replace(/\n/g, eol);
  const from = original(state.start);
  const to = original(state.end);
  return `${text.slice(0, from)}${section}${state.atEnd ? "" : eol + eol}${text.slice(to)}`;
}

function dayOf(heading: string): string | undefined {
  const m = /^\w+, (\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(heading);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[2] as string) + 1;
  if (month === 0) return undefined;
  return `${m[3]}-${String(month).padStart(2, "0")}-${String(Number(m[1])).padStart(2, "0")}`;
}

/**
 * The topic note's text with these entries (`Daily/2026-10-10#^id`) taken out of its own section:
 * a date heading goes when nothing is left under it, and the section and its record when nothing
 * is left in it, unless the user put something of their own on the heading. Entries not found in a
 * section Pompom owns are left, for the user to see.
 */
export function withoutEntries(
  path: string,
  text: string,
  entries: string[],
): { text: string; removed: string[]; left: string[] } {
  if (text.startsWith(MARK)) {
    const out = withoutEntries(path, text.slice(1), entries);
    return { ...out, text: MARK + out.text };
  }
  const state = sectionOf(path, text);
  if (state.kind !== "owned") return { text, removed: [], left: entries };
  const map = offsetMap(text);
  if (!map) return { text, removed: [], left: entries };
  // An entry written twice, or moved under another day's heading, is the user's doing and is not guessed
  // at: it stays, for the user to see. So does one given a block id, which a link of the user's may use.
  const once = (e: string) => {
    const [at, another] = state.placed.filter((x) => x.entry === e);
    const day = /Daily\/(\d{4}-\d{2}-\d{2})#/.exec(e)?.[1];
    return at !== undefined && !another && !at.named && at.day === day;
  };
  const removed = entries.filter(once);
  const want = new Set(removed);
  const left = entries.filter((e) => !once(e));
  if (removed.length === 0) return { text, removed, left };
  // The section holds only date headings and entries, so it is written again from what stays.
  const { top, topHasMore, groups } = groupsOf(path, text, state, map.parsed, want);
  const kept = groups.filter((g) => g.lines.length || g.named);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const from = map.original(state.start);
  const to = map.original(state.end);
  let out: string;
  if (kept.length || topHasMore) {
    out = writeSection(text, state, map.original, top, kept);
  } else {
    // The section goes with the blank lines before it; a heading of the user's after it stays apart.
    const head = text.slice(0, from).replace(LAST_ENDINGS, "");
    out = state.atEnd
      ? `${head}${text.slice(to).trim() ? eol + eol : ""}${text.slice(to)}`
      : `${head}${eol}${eol}${text.slice(to)}`;
    out = withoutOwnerProperty(out);
  }
  return { text: out, removed, left };
}

/**
 * The note's text with Pompom's own section under its old name given the new one: the property
 * and the heading, nothing else. Undefined when the note has no such section of Pompom's.
 */
export function withSectionRenamed(path: string, text: string): string | undefined {
  const note = parseNote(path, text);
  const old = ownName(note.properties[OWNER_PROPERTY]);
  if (old === undefined || old === SECTION) return undefined;
  const named = (name: string) =>
    (note.tree.children as RootContent[]).filter(
      (n) => n.type === "heading" && n.depth === 2 && textOf(n).trim() === name,
    );
  // Exactly one to rename, and none already called that: which is Pompom's is otherwise a guess.
  const [heading, another] = named(old);
  if (another || named(SECTION).length > 0) return undefined;
  const at = heading?.position?.start.line;
  if (at === undefined) return undefined;
  // By line: the parser reads line endings as `\n`, and every other byte of the file stays.
  const lines = text.split("\n");
  const head = lines[at - 1];
  if (head === undefined || !/^ {0,3}##[ \t]/.test(head) || !head.includes(old)) return undefined;
  lines[at - 1] = head.replace(old, SECTION);
  const owner = new RegExp(`^${OWNER_PROPERTY}:(\\s*)(["']?)${old}\\2(\\s*)$`);
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  const line = lines.findIndex((l, i) => i > 0 && i < end && owner.test(l));
  if (line < 0) return undefined;
  lines[line] = (lines[line] as string).replace(old, SECTION);
  return lines.join("\n");
}

/** The note's text without Pompom's record of the section, in the file's own line endings. */
function withoutOwnerProperty(text: string): string {
  const at = propertiesAt(text);
  if (at.kind !== "block") return text;
  // Under whichever of Pompom's names the record gives.
  const line = `${OWNER_PROPERTY}: (?:${NAMES.join("|")})`;
  // A block Pompom made for the record alone goes whole, with the blank line it put after it.
  const yaml = text.slice(at.from, at.to);
  if (new RegExp(`^${line}(?:\\r\\n|\\n|\\r)$`).test(yaml))
    return withoutBlock(text, at, at.end + (text.startsWith(at.eol, at.end) ? at.eol.length : 0));
  const left = yaml.replace(new RegExp(`(^|[\\r\\n])${line}(?:\\r\\n|\\n|\\r)`), "$1");
  return text.slice(0, at.from) + left + text.slice(at.to);
}
