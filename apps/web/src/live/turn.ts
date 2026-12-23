// Turn into (decided 12 October 2026, N2): a block becomes another kind by changing the marks at
// the start of its lines, never its words. Pure text work, so it can be checked on its own; the
// block menu runs it as one change, so one Cmd-Z puts the block back.

export type TurnKind =
  | "text"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "number"
  | "task"
  | "quote"
  | "callout"
  | "code";

export const TURN_KINDS: { kind: TurnKind; label: string; shows: string }[] = [
  { kind: "text", label: "Text", shows: "" },
  { kind: "h1", label: "Heading 1", shows: "#" },
  { kind: "h2", label: "Heading 2", shows: "##" },
  { kind: "h3", label: "Heading 3", shows: "###" },
  { kind: "bullet", label: "Bullet list", shows: "-" },
  { kind: "number", label: "Numbered list", shows: "1." },
  { kind: "task", label: "Task", shows: "- [ ]" },
  { kind: "quote", label: "Quote", shows: ">" },
  { kind: "callout", label: "Callout", shows: "> [!note]" },
  { kind: "code", label: "Code block", shows: "```" },
];

/** What a unit is, as the block menu knows it. */
export interface TurnUnit {
  kind: "block" | "section" | "item";
  from: number;
  to: number;
  label: string;
}

export type Turned = { from: number; to: number; insert: string } | { off: string };

/** A line's own marks: quote marks, a list's marker and box, a heading's #. */
const LEAD = /^(?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}\s+)?/;
const LISTY = new Set<TurnKind>(["bullet", "number", "task"]);
const HEADING: Record<string, string> = { h1: "# ", h2: "## ", h3: "### " };

/**
 * The edit that turns a unit into another kind, or why it cannot. A list item changes its own line
 * and keeps what is under it, so only another kind of list item suits an item with children; a
 * heading changes its own line, not its section. A blank line is kept where the new kind would
 * otherwise run into a neighbour (text after a list item, a paragraph under a quote).
 */
export function turnInto(text: string, unit: TurnUnit, to: TurnKind): Turned {
  if (["Code", "Table", "Callout", "Picture"].includes(unit.label))
    return { off: "Not for this kind of block" };
  const lines = text.slice(unit.from, unit.to).split("\n");
  if (unit.kind === "item" && lines.length > 1 && !LISTY.has(to))
    return { off: "It has more under it" };
  if (unit.kind === "section" && (to === "callout" || to === "code"))
    return { off: "Not for a section" };
  // A block changes all its lines; a heading or an item, its own first line.
  const own = unit.kind === "block" ? lines : [lines[0] as string];
  // An item keeps its place in what holds it: its indent, and any quote marks before it.
  const indent = unit.kind === "item" ? (/^\s*(?:>\s*)*/.exec(own[0] as string)?.[0] ?? "") : "";
  // A paragraph's later lines are plain text, whatever they start with ("1984. was the year"): only
  // its first line can carry marks. A quote's lines each do.
  const bodies = own.map((l, i) =>
    unit.label === "Paragraph" && i > 0 ? l : l.slice((LEAD.exec(l)?.[0] ?? "").length),
  );
  let out: string[];
  if (to === "callout") out = ["> [!note]", ...bodies.map((b) => `> ${b}`)];
  else if (to === "code") out = ["```", ...bodies, "```"];
  else if (to === "text") out = bodies;
  else if (to === "quote") out = bodies.map((b) => `> ${b}`);
  else if (HEADING[to]) out = [`${HEADING[to]}${bodies.join(" ")}`];
  else if (to === "bullet") out = bodies.map((b) => `- ${b}`);
  else if (to === "task") out = bodies.map((b) => `- [ ] ${b}`);
  else out = bodies.map((b, i) => `${i + 1}. ${b}`);
  const insert = out.map((l) => indent + l).join("\n");
  const end = unit.kind === "block" ? unit.to : unit.from + (lines[0] as string).length;
  // A blank line where the new kind would run into a neighbour: text, a quote or a callout under
  // a line of the list or quote before it, or over the line after it; a section made into
  // anything but a heading, over its own words.
  const prev =
    unit.from > 0
      ? (text
          .slice(0, unit.from - 1)
          .split("\n")
          .pop() ?? "")
      : "";
  const next = text.startsWith("\n", end) ? (text.slice(end + 1).split("\n")[0] ?? "") : "";
  const joins = to === "text" || to === "quote" || to === "callout";
  const lead = joins && prev.trim() !== "" ? "\n" : "";
  const tail =
    next.trim() !== "" && (joins || (unit.kind === "section" && !HEADING[to])) ? "\n" : "";
  return { from: unit.from, to: end, insert: `${lead}${insert}${tail}` };
}

/** One change at a place in the note's text. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** A list item's first line, as `turnList` needs it (the `Item` of `../blocks.ts`). */
interface TurnItem {
  from: number;
  to: number;
  prefix: string;
  task: boolean;
}

/** The columns of a run of text's start, tabs to the next multiple of four. */
const columns = (s: string) => [...s].reduce((n, c) => (c === "\t" ? n + 4 - (n % 4) : n + 1), 0);

/** Where a later line of an item stands from its words: lazy (left of them), its own, or code. */
const standing = (r: number) => (r < 0 ? -1 : r < 4 ? 0 : 1);

/**
 * A later line's indent once its item's words move `by` columns from `words`: null to leave it.
 * Spaces are added, or taken from its end; tabs stay tabs only where the line still stands where
 * it stood from the words (its own words, a child, code), else the indent is written in spaces
 * (Codex review: a tab kept under a narrower marker turned a child list into code).
 */
export function shiftedLead(lead: string, by: number, words: number): string | null {
  if (by === 0) return null;
  const cols = columns(lead);
  if (lead.includes("\t")) {
    if (standing(cols - words) === standing(cols - words - by)) return null;
    if (by > 0) return lead + " ".repeat(by);
    if (lead.endsWith(" ".repeat(-by))) return lead.slice(0, lead.length + by);
    return " ".repeat(Math.max(0, cols + by));
  }
  if (by > 0) return lead + " ".repeat(by);
  return lead.endsWith(" ".repeat(-by)) ? lead.slice(0, lead.length + by) : null;
}

/**
 * The marker the note's bullets use, from the first bullet item in its lists, else `-` (plan,
 * section 3.10: numbers turned to bullets take it).
 */
export function noteBullet(
  lists: Array<{ ordered: boolean; items: Array<TurnItem & { lists: unknown[] }> }>,
): string {
  const walk = (ls: typeof lists): string | null => {
    for (const l of ls) {
      if (!l.ordered) {
        const m = /^[ \t]*([-*+])/.exec(l.items[0]?.prefix ?? "");
        if (m) return m[1] as string;
      }
      for (const it of l.items) {
        const found = walk(it.lists as typeof lists);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(lists) ?? "-";
}

/**
 * Items turned into another kind of list (plan, section 3.10), each as the smallest changes: a
 * bullet or a task keeps its marker as written (`*` turned to tasks is `* [ ] `), numbers turned
 * to bullets or tasks take `bullet`, bullets turned to numbers count from 1 and numbers keep
 * theirs, a task's box goes unless it stays a task. Where the words start moves when the marker's
 * width changes, so the item's later lines and the items under it move by the same columns, or
 * they would come loose from it. Nested items keep their own kinds.
 */
export function turnList(
  text: string,
  items: TurnItem[],
  to: "bullet" | "number" | "task",
  bullet = "-",
  /** How many items before these count, when only some of a list's items are turned. */
  before = 0,
): TextChange[] {
  const out: TextChange[] = [];
  items.forEach((it, i) => {
    const m = /^([ \t]*)([-*+]|\d+[.)])([ \t]*)$/.exec(it.prefix);
    if (!m) return;
    const [, indent, marker, gap] = m as unknown as [string, string, string, string];
    const eol = text.indexOf("\n", it.from);
    const first = text.slice(it.from, eol < 0 || eol > it.to ? it.to : eol);
    const words = first.slice(it.prefix.length);
    const box = it.task ? (/^\[[ xX]\][ \t]*/.exec(words)?.[0] ?? "") : "";
    const numbered = /\d/.test(marker);
    const mark =
      to === "number" ? (numbered ? marker : `${before + i + 1}.`) : numbered ? bullet : marker;
    const newBox = to === "task" ? box || "[ ] " : "";
    const space = gap || (newBox || words.length > box.length ? " " : "");
    const prefix = `${indent}${mark}${space}`;
    if (prefix + newBox !== it.prefix + box)
      out.push({
        from: it.from,
        to: it.from + it.prefix.length + box.length,
        insert: prefix + newBox,
      });
    const by = columns(prefix) - columns(it.prefix);
    if (by === 0 || eol < 0 || eol >= it.to) return;
    // The item's later lines, its own words and the items under it, by the same columns.
    const markCol = columns(indent);
    let at = eol + 1;
    let kept: number | null = null;
    while (at <= it.to) {
      const end = text.indexOf("\n", at);
      const line = text.slice(at, end < 0 ? text.length : end);
      const lead = /^[ \t]*/.exec(line)?.[0] ?? "";
      if (line.trim() !== "" && columns(lead) > markCol) {
        // Under a line that kept its place (a tab that still holds), its own lines keep theirs.
        if (kept === null || columns(lead) <= kept) {
          kept = null;
          const moved = shiftedLead(lead, by, columns(it.prefix));
          if (moved !== null) out.push({ from: at, to: at + lead.length, insert: moved });
          else if (lead.includes("\t")) kept = columns(lead);
        }
      }
      if (end < 0) break;
      at = end + 1;
    }
  });
  return out;
}
