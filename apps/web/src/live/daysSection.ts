// The "Echoes from your daily notes" section night filing keeps in a note (docs/night-filing-plan.md, section 6):
// Pompom's scaffolding, its heading and date headings, drawn quietly so the note's own headings stay
// its outline. Live Preview draws a heading as its own line, at rest and while written; this gives
// that line the look the render gives the section in an embed or a print (render.ts marks them
// `days-heading`), at the same height either way, so nothing moves as the cursor comes and goes.
// Matched as render.ts matches them: the note's `days_section` property names the section, and its
// level-two heading says exactly that.
//
// At rest the section's heading is drawn "Echoes" and each date heading as Pompom's day form
// ("Today", "Yesterday", "Sat 21 Nov"); the file keeps the whole words, which every Markdown reader
// shows plainly, and the source shows on the line being written (docs/where-it-belongs-plan.md, 9b).
//
// The section is one read-only piece (29 November 2026): its heading, its days and its passages
// can be selected and copied, but the cursor never rests in them and no change reaches them; what is
// typed there goes above, at the end of the note's own words. Words a file holds between or after
// them (another editor's, a sync's) are the note's own: shown, editable and never moved. Changes
// from the file, Pompom's own and undo pass, so filing adds to the section as before.
//
// Months before the current one fold under one line, "September · 14 entries" (its year when not this
// year), as a view only: the file holds every entry. A click on the line, or the cursor entering the month, opens it; the
// same line closes it again. Which months are open is remembered per note in this browser.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type Annotation,
  ChangeSet,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  type Range,
  type StateCommand,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { propertiesAt } from "@pompom/core/properties-at";
import { dayWords } from "../filingWords.ts";
import { renderSoon } from "./drawn.ts";
import { activeLines } from "./focus.ts";
import { chevron } from "./folds.ts";
import { echoes, type Span, setGap } from "./stay.ts";

export const SECTION = "Echoes from your daily notes";
/** Its earlier names, still Pompom's by the note's record until the server renames them. */
const NAMES = [SECTION, "From your daily notes", "From your days"];
const named = (value: string) => {
  const name = value.replace(/^(["'])(.*)\1$/, "$2");
  return NAMES.includes(name) ? name : null;
};
const quiet = Decoration.line({ class: "cm-days-heading" });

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
const DATE = new RegExp(`(\\d{1,2}) (${MONTHS.join("|")}) (\\d{4})$`);

/** The name of the section the note's properties say Pompom owns, or null. */
export function ownsDaysSection(text: string): string | null {
  const properties = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text)?.[1];
  const m = properties && /^days_section:[ \t]*(.*?)[ \t]*$/m.exec(properties);
  return m ? named(m[1] ?? "") : null;
}

function owned(state: EditorState): string | null {
  const doc = state.doc;
  if (doc.lines < 2 || doc.line(1).text.trim() !== "---") return null;
  let first = true;
  for (const text of doc.iterLines()) {
    if (first) {
      first = false;
      continue;
    }
    if (/^(---|\.\.\.)\s*$/.test(text)) return null;
    const m = /^days_section:\s*(.*?)\s*$/.exec(text);
    if (m) return named(m[1] ?? "");
  }
  return null;
}

/** A filed passage as Pompom writes it, and the block id of its own it may have on the next line. */
const ENTRY = /^ {0,3}!\[\[[^\]|\n]+#\^[^\]|\n]+\]\][ \t]*$/;
const ENTRY_ID = /^[ \t]*\^[\w-]+[ \t]*$/;
/** A day's heading as filing writes it, its weekday first: one of yours that ends in a date is yours. */
const DAY = new RegExp(
  `^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \\d{1,2} (?:${MONTHS.join("|")}) \\d{4}$`,
);

/** A divider: `---`, `* * *`. */
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

const dated = (heading: string) => DAY.test(heading.trim());

/** A heading's words, without its marks: `## Echoes ##` is "Echoes". */
const wordsOf = (line: string) =>
  line
    .replace(/^ {0,3}#{1,6}(?:[ \t]+|$)/, "")
    .replace(/[ \t]+#+[ \t]*$/, "")
    .trim();

/** A date heading's month, "2026-09" for "Friday, 18 September 2026"; none for other words. */
export function monthOf(heading: string): string | null {
  const m = DATE.exec(heading.trim());
  if (!m) return null;
  return `${m[3]}-${String(MONTHS.indexOf(m[2] as string) + 1).padStart(2, "0")}`;
}

/** The month a date falls in, in this browser's time, as `monthOf` writes it. */
export const monthNow = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

/**
 * "September · 14 entries", with its year when not `now`'s year: "September 2025 · 14 entries".
 * The count is named, so it never reads as part of the date (28 November 2026).
 */
export function monthLabel(month: string, entries: number, now: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const year = String(y) === now.slice(0, 4) ? "" : ` ${y}`;
  return `${MONTHS[m - 1]}${year} · ${entries === 1 ? "1 entry" : `${entries} entries`}`;
}

/** A date heading's day, "2026-09-18" for "Friday, 18 September 2026"; none for other words. */
export function dayOf(heading: string): string | null {
  const m = DATE.exec(heading.trim());
  const month = monthOf(heading);
  return m && month ? `${month}-${String(Number(m[1])).padStart(2, "0")}` : null;
}

/** One month of the section: from its first date heading to the end of its last entry. */
export interface Month {
  month: string;
  from: number;
  to: number;
  entries: number;
}

interface Found {
  /** The lines drawn quietly: the section's heading and its date headings. */
  quietLines: number[];
  /** The words drawn in place of the source at rest: the section's heading and each day's. */
  named: Array<{ from: number; to: number; words: (now: Date) => string }>;
  months: Month[];
  /** The runs of Pompom's own lines, heading, days and passages, that nothing is written in. */
  held: Held[];
}

/** A run of the section's own lines, and where the first words after it start, if any do. */
interface Held extends Span {
  after: number | null;
}

/**
 * The runs of the section's own lines, read line by line from the whole text: the parse reaches
 * only what is near the window as a long note opens, and the section is at its end.
 */
function heldIn(state: EditorState): Held[] {
  const held: Held[] = [];
  const name = owned(state);
  if (!name) return held;
  let fence: string | null = null;
  let inside = false;
  let running = false;
  let entry = false;
  // Where a `## ` or `===` is no section of the note: in a list, or in a comment.
  let list = false;
  let comment = false;
  let blank = true;
  let words = false;
  let pos = 0;
  // The note's properties, where the parser reads them (markdown/properties-at.ts).
  const properties = endOfProperties(state);
  for (const text of state.doc.iterLines()) {
    const from = pos;
    pos += text.length + 1;
    if (from < properties) continue;
    if (!text.trim()) {
      entry = false;
      blank = true;
      words = false;
      continue;
    }
    const indented = /^[ \t]/.test(text);
    if (!fence && !comment) {
      if (RULE.test(text)) list = indented && list;
      else if (/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]/.test(text)) list = true;
      else if (!indented && blank) list = false;
    }
    blank = false;
    const opens = !fence && !comment && /^ {0,3}<!--/.test(text);
    const marks = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    let ours = false;
    if (comment || opens) {
      comment = !text.includes("-->");
      words = false;
    } else if (fence) {
      words = false;
      const end = marks?.[1];
      if (end && end[0] === fence[0] && end.length >= fence.length && !marks?.[2]?.trim())
        fence = null;
    } else if (marks) {
      fence = marks[1] as string;
      words = false;
    } else {
      const atx = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(text)?.[1]?.length ?? 0;
      const depth = list && indented ? 0 : atx;
      if (depth === 1 || depth === 2) inside = depth === 2 && wordsOf(text) === name;
      // A heading of yours underlined with = or - ends the section as one with # does.
      if (words && /^ {0,3}(?:=+|-+)[ \t]*$/.test(text)) inside = false;
      words = !atx && !list && !ENTRY.test(text) && !RULE.test(text) && !/^ {0,3}>|\|/.test(text);
      if (inside)
        ours =
          depth === 2 ||
          (depth === 3 && DAY.test(wordsOf(text))) ||
          ENTRY.test(text) ||
          (entry && ENTRY_ID.test(text));
      entry = inside && ENTRY.test(text);
    }
    const run = held.at(-1);
    if (ours && running && run) run.to = from + text.length;
    else {
      if (run && run.after === null) run.after = from;
      if (ours) held.push({ from, to: from + text.length, after: null });
    }
    running = ours;
  }
  return held;
}

const CONTEXT = /`{3}|~{3}|<!--|-->|^ {0,3}#/m;

/** The runs after a change: the same ones, moved, when it was made in your words above them all. */
function heldAfter(tr: Transaction, held: Held[]): Held[] {
  if (!tr.docChanged) return held;
  const first = held[0];
  const ends = first ? endOfProperties(tr.startState) : 0;
  if (first && ends > 0) {
    let above = true;
    const lines = (doc: EditorState["doc"], a: number, b: number) =>
      doc.sliceString(doc.lineAt(a).from, doc.lineAt(b).to);
    tr.changes.iterChangedRanges((a, b, c, d) => {
      if (a <= ends || b >= first.from - 1) above = false;
      // A fence, a comment or a heading made or unmade above can change what stands below it.
      else if (
        CONTEXT.test(lines(tr.startState.doc, a, b)) ||
        CONTEXT.test(lines(tr.state.doc, c, d))
      )
        above = false;
    });
    if (above) {
      const at = (pos: number) => tr.changes.mapPos(pos, 1);
      return held.map((h) => ({
        from: at(h.from),
        to: at(h.to),
        after: h.after === null ? null : at(h.after),
      }));
    }
  }
  return heldIn(tr.state);
}

/**
 * Where a note's properties end, after their closing line, as the parser reads them; 0 with none.
 * Asked of the one reader (markdown/properties-at.ts), never by looking for a line of dashes here.
 */
function endOfProperties(state: EditorState): number {
  const at = propertiesAt(state.sliceDoc(0, 20000));
  return at.kind === "block" ? at.end : 0;
}

function find(state: EditorState, held: Held[]): Found {
  const found: Found = { quietLines: [], named: [], months: [], held };
  const name = owned(state);
  if (!name) return found;
  const doc = state.doc;
  let inside = false;
  let open: Month | null = null;
  const close = () => {
    if (!open) return;
    for (let n = doc.lineAt(open.from).number; n <= doc.lineAt(open.to).number; n++)
      if (doc.line(n).text.trimStart().startsWith("![[")) open.entries++;
    found.months.push(open);
    open = null;
  };
  // Only the top level: a heading in a list or a quote is not one of the note's sections.
  const top = syntaxTree(state).topNode.cursor();
  if (!top.firstChild()) return found;
  do {
    const m = /^(ATX|Setext)Heading(\d)$/.exec(top.name);
    const depth = m ? Number(m[2]) : 0;
    const line = doc.lineAt(top.from);
    const last = doc.lineAt(top.to);
    if (m && depth <= 2) {
      close();
      inside = depth === 2 && wordsOf(line.text) === name;
    }
    if (!inside) continue;
    if (m && (depth === 2 || depth === 3))
      for (let n = line.number; n <= last.number; n++) found.quietLines.push(n);
    // The words of a one-line heading, drawn as Pompom names them; a heading of other words as written.
    const marks = m?.[1] === "ATX" ? /^ {0,3}#{2,3}[ \t]+/.exec(line.text) : null;
    if (marks) {
      const words = wordsOf(line.text);
      const from = line.from + marks[0].length;
      const to = from + line.text.slice(marks[0].length).indexOf(words) + words.length;
      // Only a day as filing writes it: a heading of yours that ends in a date shows as written.
      const day = depth === 3 && dated(words) ? dayOf(words) : null;
      if (depth === 2) found.named.push({ from, to, words: () => "Echoes" });
      else if (day) found.named.push({ from, to, words: (now) => dayWords(day, now) });
    }
    if (m && depth === 3) {
      // A date heading of another month starts that month; one without a date ends the last.
      const month = dated(wordsOf(line.text)) ? monthOf(wordsOf(line.text)) : null;
      if (month !== (open as Month | null)?.month) {
        close();
        if (month) open = { month, from: line.from, to: last.to, entries: 0 };
        continue;
      }
    }
    if (open) open.to = last.to;
  } while (top.nextSibling());
  close();
  return found;
}

/** The months of a note's section, in the order written. */
export const monthsIn = (state: EditorState) => find(state, heldIn(state)).months;

const toggleMonth = StateEffect.define<string>();
/** The section's field of the editor made last: one note is open at a time. */
let daysField: StateField<Days> | undefined;

class MonthLine extends WidgetType {
  constructor(
    readonly month: string,
    readonly entries: number,
    readonly folded: boolean,
    readonly now: string,
  ) {
    super();
  }
  eq(other: MonthLine) {
    return (
      other.month === this.month &&
      other.entries === this.entries &&
      other.folded === this.folded &&
      other.now === this.now
    );
  }
  toDOM(view: EditorView) {
    const row = document.createElement("div");
    row.className = this.folded ? "cm-days-month cm-days-month-folded" : "cm-days-month";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-days-month-line";
    button.setAttribute("aria-expanded", String(!this.folded));
    button.title = this.folded ? "Show this month's entries" : "Fold this month";
    const words = document.createElement("span");
    words.textContent = monthLabel(this.month, this.entries, this.now);
    button.setAttribute(
      "aria-label",
      `${words.textContent} ${this.entries === 1 ? "entry" : "entries"}`,
    );
    // The arrow after the words: left of the text, the editor's scrolling area would clip it.
    button.append(words, chevron(this.folded));
    // The click opens or closes the month; the cursor stays where it was.
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => view.dispatch({ effects: toggleMonth.of(this.month) }));
    row.append(button);
    return row;
  }
  ignoreEvent() {
    return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Remembered per note, in this browser.

const keyFor = (path: string) => `pompom.daysOpen:${path}`;

function load(path: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(keyFor(path)) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function save(path: string, opened: Set<string>) {
  try {
    if (opened.size) localStorage.setItem(keyFor(path), JSON.stringify([...opened]));
    else localStorage.removeItem(keyFor(path));
  } catch {
    // Not remembered: the months still open and close.
  }
}

/** What the server's render is told of the folds as a note opens: they are left out of it. */
export function daysAsk(path: string, now = new Date()): { now: string; open: string[] } {
  return { now: monthNow(now), open: [...load(path)].sort() };
}

/**
 * Whether the line at `at` is the heading of the note's Echoes section, Pompom's scaffolding: no
 * place to write in, so the cursor above it stands before it instead (gapCursor.ts).
 */
export function sectionHeadingAt(state: EditorState, at: number): boolean {
  const held = daysField && state.field(daysField, false)?.found.held;
  return held?.[0]?.from === at;
}

/** What the render is told of the folds as they are in the editor now; none without the section. */
export function daysNow(state: EditorState): { now: string; open: string[] } | undefined {
  const d = daysField && state.field(daysField, false);
  return d ? { now: d.now, open: [...d.opened].sort() } : undefined;
}

/** The months open in a note follow it to its new path. */
export function carryDays(from: string, to: string) {
  try {
    const v = localStorage.getItem(keyFor(from));
    if (v === null || from === to) return;
    localStorage.setItem(keyFor(to), v);
    localStorage.removeItem(keyFor(from));
  } catch {
    // Not remembered: the months still open and close.
  }
}

// ---------------------------------------------------------------------------------------------

interface Days {
  found: Found;
  /** The months opened, by hand or by the cursor; the others before this month are folded. */
  opened: Set<string>;
  /** This month when last worked out: it and later ones never fold. */
  now: string;
  deco: DecorationSet;
}

function draw(found: Found, opened: Set<string>, now: string): Days {
  const out: Range<Decoration>[] = [];
  for (const m of found.months) {
    if (m.month >= now) continue;
    const folded = !opened.has(m.month);
    const widget = new MonthLine(m.month, m.entries, folded, now);
    if (!folded) {
      out.push(Decoration.widget({ widget, block: true, side: -1 }).range(m.from));
      continue;
    }
    // Only Pompom's own lines fold: words of yours among them stay in sight, where they stand.
    const own = piecesOf(found, m);
    if (own[0]?.from !== m.from)
      out.push(Decoration.widget({ widget, block: true, side: -1 }).range(m.from));
    for (const p of own)
      out.push(
        Decoration.replace({ ...(p.from === m.from ? { widget } : {}), block: true }).range(
          p.from,
          p.to,
        ),
      );
  }
  return { found, opened, now, deco: Decoration.set(out, true) };
}

/** A month's lines that are Pompom's own. */
const piecesOf = (found: Found, m: Month): Span[] =>
  found.held
    .map((h) => ({ from: Math.max(h.from, m.from), to: Math.min(h.to, m.to) }))
    .filter((p) => p.from < p.to);

/** The folded month a place is in, if any. */
function entered(d: Days, head: number): string | undefined {
  return d.found.months.find(
    (m) =>
      m.month < d.now &&
      !d.opened.has(m.month) &&
      piecesOf(d.found, m).some((p) => head >= p.from && head <= p.to),
  )?.month;
}

function quietOf(state: EditorState, found: Found): DecorationSet {
  return Decoration.set(found.quietLines.map((n) => quiet.range(state.doc.line(n).from)));
}

/** A heading's words as Pompom names them, in place of the source's, in the same quiet type. */
class Named extends WidgetType {
  constructor(readonly words: string) {
    super();
  }
  eq(other: Named) {
    return other.words === this.words;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-days-named";
    span.textContent = this.words;
    return span;
  }
}

/** The section's heading and days in Pompom's words, off the lines being written. */
function namedOf(state: EditorState, found: Found, now: Date): DecorationSet {
  if (!found.named.length) return Decoration.none;
  const active = activeLines(state);
  const out: Range<Decoration>[] = [];
  for (const n of found.named) {
    if (n.to <= n.from || active.has(state.doc.lineAt(n.from).number)) continue;
    out.push(Decoration.replace({ widget: new Named(n.words(now)) }).range(n.from, n.to));
  }
  return Decoration.set(out, true);
}

/**
 * Where words written at a run of the section go: the end of the note's own words before it, as the
 * end of any note is the end of its last line (on the blank line above the heading a word typed would
 * join the paragraph before it); with no words of the note's own yet, the blank line after its
 * properties. None when the run starts the words: they go just before it, by the cursor above it.
 */
function writingPlace(state: EditorState, run: Span): number | null {
  const doc = state.doc;
  const heading = doc.lineAt(run.from).number;
  const fm = /^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
    doc.sliceString(0, Math.min(doc.length, 200_000)),
  );
  const fence = fm ? doc.lineAt(Math.max(0, fm[0].replace(/\r?\n$/, "").length)).number : 0;
  let n = heading - 1;
  while (n > fence && !doc.line(n).text.trim()) n--;
  if (n > fence) return doc.line(n).to;
  return fence + 1 < heading ? doc.line(fence + 1).to : null;
}

/**
 * What goes around words put on the blank line `writingPlace` gives when the note has no words of
 * its own yet: a line break before them after the properties, and one after them when the section's
 * heading is on the next line, so they stand as a paragraph of their own with the blank lines kept
 * (whiskers first-block-top, "Echoes after a blank line": they were joined to the heading's line).
 */
function aroundBlank(
  state: EditorState,
  own: number,
  run: Span,
): { before: string; after: string } {
  const doc = state.doc;
  const brk = state.lineBreak;
  const line = doc.lineAt(own).number;
  return {
    before: line > 1 ? brk : "",
    after: line + 1 === doc.lineAt(run.from).number ? brk : "",
  };
}

/** The run a place is in, the blank lines under it included: words written there would join it. */
const runAt = (held: readonly Held[], pos: number): Held | undefined =>
  held.find((h) => pos >= h.from && (pos <= h.to || pos < (h.after ?? Infinity)));

/**
 * Where to put something that was to go in at `at` (a picture stored meanwhile, say) and how many
 * lines it needs around it: the section is never written in, so above it.
 */
export function placeBeside(state: EditorState, at: number, text: string) {
  const held = (daysField && state.field(daysField, false)?.found.held) || [];
  const first = held[0];
  if (!first || !runAt(held, at)) return { from: at, insert: text };
  const brk = state.lineBreak;
  const own = writingPlace(state, first);
  if (own === null) return { from: first.from, insert: text + brk + brk };
  if (state.doc.lineAt(own).text.trim()) return { from: own, insert: brk + brk + text };
  const { before, after } = aroundBlank(state, own, first);
  return { from: own, insert: before + text + after };
}

/**
 * A change as it may be made: what would touch the section's own lines is left out, words typed
 * over them go above, and the rest is as asked. Null when nothing needs leaving out.
 */
function keptOut(
  tr: Transaction,
  found: Found,
): { changes: ChangeSet; selection: EditorSelection } | "none" | null {
  const state = tr.startState;
  const brk = state.lineBreak;
  const typed =
    tr.isUserEvent("input.type") || tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop");
  const moving = tr.isUserEvent("move");
  type Piece = { from: number; to: number; insert: string };
  /** One change with what touches the section left out; whether it touched it, and its words went in. */
  const cut = (a: number, b: number, text: string) => {
    const specs: Piece[] = [];
    let at = a;
    let placed = text === "";
    let hit = false;
    for (const run of found.held) {
      const { after } = run;
      const end = after ?? state.doc.length;
      if (a === b) {
        if (a < run.from || a > end || (a === end && after !== null)) continue;
        // Whole lines put just before it, or after it by Pompom itself: not in it.
        if (a === run.from && text.endsWith("\n")) continue;
        // A block of yours moved to the note's end is not: the section stays last.
        if (a >= run.to && !typed && !(moving && after === null) && /^\r?\n/.test(text)) continue;
      } else {
        // The line break before it and the blank line after it keep it a piece of its own.
        const top = Math.max(0, run.from - 1);
        const foot = after === null ? run.to : Math.min(after, run.to + 2);
        if (a >= foot || b <= top) continue;
        if (b <= run.from && (text.endsWith("\n") || (!text && isBreakBefore(state, a)))) continue;
      }
      hit = true;
      const own = writingPlace(state, run) ?? run.from;
      if (at < run.from && a !== b) {
        const to = Math.max(at, Math.min(b, own));
        const before = !placed && own === run.from && to === run.from ? brk + brk : "";
        if (to > at || !placed) specs.push({ from: at, to, insert: placed ? "" : text + before });
        placed = true;
      }
      at = Math.max(at, end);
    }
    if (!hit) return { specs: [{ from: a, to: b, insert: text }], hit, placed: true };
    if (at < b) {
      specs.push({ from: at, to: b, insert: placed ? "" : text });
      placed = true;
    }
    return { specs, hit, placed };
  };
  const specs: Piece[] = [];
  let touched = false;
  // Words typed on the section itself, in order, and the caret's place in what was typed.
  let over = "";
  const head = tr.newSelection.main.head;
  let caret: { from: number; lead: number } | null = null;
  let overCaret: number | null = null;
  const pair = tr.isUserEvent("input.type") ? pairAround(tr) : null;
  const many = state.selection.ranges.length > 1;
  const cursors: number[] = [];
  let mainAt = 0;
  const inOrder = (text: string) => state.toText(text).length;
  tr.changes.iterChanges((a, b, fromB, toB, inserted) => {
    let text = inserted.sliceString(0, inserted.length, brk);
    // A pair closed around an echo: its first mark alone goes above, so typing on closes it once.
    if (pair && (runAt(found.held, pair.from) || runAt(found.held, pair.to)))
      text = a === pair.from ? text : "";
    let made = cut(a, b, text);
    if (made.hit && !typed) {
      const early = earliest(state, a, b, inserted.sliceString(0, inserted.length, "\n"));
      const again = cut(early.a, early.b, early.text);
      if (!again.hit) made = again;
    }
    if (made.hit) touched = true;
    if (many && typed && !made.placed) {
      // One of several cursors, on the section itself: the others write; with none, all write once.
      if (!over) over = text;
      return;
    }
    if (many && typed) {
      const main = state.selection.main.from;
      if (main >= a && main <= b) mainAt = cursors.length;
      cursors.push(made.specs.find((x) => x.insert)?.to ?? b);
    }
    // The caret's place in what went in: where the command put it, else after it.
    const here = !text
      ? null
      : !tr.selection
        ? toB - fromB
        : head >= fromB && head <= toB
          ? head - fromB
          : null;
    if (made.placed) {
      const at = made.specs.find((x) => x.insert);
      if (at && here !== null) caret ??= { from: at.from, lead: here };
    } else {
      if (here !== null) overCaret ??= inOrder(over) + here;
      over += text;
    }
    specs.push(...made.specs);
  });
  if (!touched) return null;
  const first = found.held[0] as Held;
  if (typed && over.trim() && !cursors.length) {
    // Above the section: after your words that went in there with them, or as a paragraph of its own.
    const own = writingPlace(state, first);
    const joins = !many && specs.some((x) => x.insert);
    let insert = over;
    let lead = 0;
    if (own === null) insert = over + (joins ? "" : brk + brk);
    else if (!joins && state.doc.lineAt(own).text.trim()) {
      insert = brk + brk + over;
      lead = 2;
    } else if (!joins) {
      const { before, after } = aroundBlank(state, own, first);
      insert = before + over + after;
      lead = before.length;
    }
    const from = own ?? first.from;
    specs.push({ from, to: from, insert });
    if (caret === null || overCaret !== null)
      caret = { from, lead: lead + (overCaret ?? inOrder(over)) };
  }
  const changes = ChangeSet.of(specs as ChangeSpec[], state.doc.length, brk);
  if (changes.empty) return "none";
  // Each cursor in your words, after what went in for it.
  if (cursors.length)
    return {
      changes,
      selection: EditorSelection.create(
        cursors.map((at) => EditorSelection.cursor(changes.mapPos(at, 1))),
        mainAt,
      ),
    };
  if (many && !typed) return { changes, selection: state.selection.map(changes, 1) };
  // In the words that went in, where it stood in them, or where the first deletion was.
  const put = caret as { from: number; lead: number } | null;
  const at = put
    ? changes.mapPos(put.from, -1) + put.lead
    : changes.mapPos((specs.find((x) => x.insert) ?? specs[0])?.from ?? 0, 1);
  return { changes, selection: EditorSelection.single(Math.min(at, changes.newLength)) };
}

/** Where a pair of marks is being put around one selection, as a bracket typed over it is. */
function pairAround(tr: Transaction): Span | null {
  const r = tr.startState.selection.main;
  if (r.empty || tr.startState.selection.ranges.length > 1) return null;
  const at: number[] = [];
  let plain = true;
  tr.changes.iterChanges((a, b, _c, _d, inserted) => {
    at.push(a);
    if (a !== b || !inserted.length) plain = false;
  });
  return plain && at.length === 2 && at[0] === r.from && at[1] === r.to
    ? { from: r.from, to: r.to }
    : null;
}

/**
 * The same change made as early in the text as it can be. A section taken out or moved just above
 * the Echoes comes as the text that differs, which starts after the `## ` both headings share and
 * so ends inside the Echoes heading, though it leaves that heading as it was.
 */
function earliest(state: EditorState, a: number, b: number, ins: string) {
  const start = Math.max(0, a - (b - a) - ins.length);
  const lead = state.doc.sliceString(start, a, "\n");
  const was = lead + state.doc.sliceString(a, b, "\n");
  const now = lead + ins;
  let e = 0;
  while (e < was.length && e < now.length && was.at(-1 - e) === now.at(-1 - e)) e++;
  let s = 0;
  const most = Math.min(was.length, now.length) - e;
  while (s < most && was[s] === now[s]) s++;
  return {
    a: start + s,
    b: start + was.length - e,
    text: now.slice(s, now.length - e).replaceAll("\n", state.lineBreak),
  };
}

/** Whether the line break is what stands before a place: a deletion back to it leaves lines whole. */
const isBreakBefore = (state: EditorState, pos: number) => state.doc.lineAt(pos).from === pos;

/**
 * The key for the note's end, when the Echoes are what ends it: the end of your own words, from
 * anywhere, an echo selected by a click too (Stream C's run, 14 December 2026: the key did nothing
 * there, since a key moving down into the section stays where it was).
 */
export const endOfOwnWords: StateCommand = ({ state, dispatch }) => {
  const run = runAt(
    (daysField && state.field(daysField, false)?.found.held) || [],
    state.doc.length,
  );
  if (!run) return false;
  const to = writingPlace(state, run);
  dispatch(
    state.update({
      selection: { anchor: to ?? run.from },
      effects: to === null ? [setGap.of(run.from)] : [],
      scrollIntoView: true,
      userEvent: "select.pointer",
    }),
  );
  return true;
};

/**
 * The section for a note. Worked out again only when the text or its parse changes or a month
 * opens or closes, never for a move of the cursor; only the few drawn heading words follow it.
 */
export function daysSection(
  path: string,
  clock: () => Date = () => new Date(),
  /** Changes that may reach the section: those from the file, and Pompom's own. */
  passes: (tr: Transaction) => boolean = () => false,
): Extension {
  const days = StateField.define<Days>({
    create: (state) => draw(find(state, heldIn(state)), load(path), monthNow(clock())),
    update(value, tr) {
      let d = value;
      if (tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state))
        d = draw(find(tr.state, heldAfter(tr, d.found.held)), d.opened, monthNow(clock()));
      for (const e of tr.effects) {
        if (!e.is(toggleMonth)) continue;
        const opened = new Set(d.opened);
        if (!opened.delete(e.value)) opened.add(e.value);
        d = draw(d.found, opened, d.now);
      }
      if (tr.selection) {
        const month = entered(d, tr.state.selection.main.head);
        if (month) d = draw(d.found, new Set(d.opened).add(month), d.now);
      }
      return d;
    },
    provide: (f) => EditorView.decorations.from(f, (d) => d.deco),
  });
  daysField = days;
  const lines = StateField.define<DecorationSet>({
    create: (state) => quietOf(state, state.field(days).found),
    update(value, tr) {
      const found = tr.state.field(days).found;
      return found === tr.startState.field(days, false)?.found ? value : quietOf(tr.state, found);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  const named = StateField.define<DecorationSet>({
    create: (state) => namedOf(state, state.field(days).found, clock()),
    update(value, tr) {
      const found = tr.state.field(days).found;
      if (found.named.length === 0 && value === Decoration.none) return value;
      // The lines being written change with the selection and the focus (an effect).
      const same = found === tr.startState.field(days, false)?.found;
      if (same && !tr.selection && !tr.effects.length && !tr.reconfigured) return value;
      return namedOf(tr.state, found, clock());
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  // The cursor never rests in the section, nor on the blank lines under it (a click there, the end of
  // the note): it goes to the end of the note's own words before it. A key moving down into it stays
  // where it was, or goes on to words below it. A selection over it is left, to copy. The file is
  // not changed.
  const toWriting = EditorState.transactionFilter.of((tr) => {
    if (!tr.selection || tr.docChanged || tr.effects.some((e) => e.is(setGap))) return tr;
    const d = tr.startState.field(days, false);
    if (!d?.found.held.length) return tr;
    const { found } = d;
    const state = tr.startState;
    const sel = tr.selection;
    const main = sel.main;
    const inIt = (r: { empty: boolean; head: number }) =>
      r.empty ? runAt(found.held, r.head) : undefined;
    if (sel.ranges.length > 1) {
      // One of several cursors: that one is left out.
      const left = sel.ranges.filter((r) => !inIt(r));
      if (left.length === sel.ranges.length) return tr;
      if (left.length)
        return [tr, { selection: EditorSelection.create(left, 0), sequential: true }];
    }
    const run = inIt(main);
    if (!run) return tr;
    const was = state.selection.main;
    const byKey = tr.isUserEvent("select") && !tr.isUserEvent("select.pointer");
    const past = main.head > run.to;
    if (byKey && main.head > was.head && !(past && was.head < run.from)) {
      // Come to the section's heading from the note's start (Cmd-Up, a click above the first line)
      // with no words of the note's own above it: the cursor above the heading, where typing writes
      // a paragraph before it, not past the section (whiskers first-block-top, 15 December 2026).
      const own = writingPlace(state, run);
      if (
        main.head === run.from &&
        run === found.held[0] &&
        (own === null || !state.doc.lineAt(own).text.trim())
      )
        return [
          tr,
          { selection: { anchor: run.from }, effects: setGap.of(run.from), sequential: true },
        ];
      const on = run.after;
      return [tr, { selection: on === null ? state.selection : { anchor: on }, sequential: true }];
    }
    const to = writingPlace(state, run);
    // Gone to by a link, Find or Contents: what was asked for is shown, its month opened.
    const asked = !tr.isUserEvent("select") && !past;
    const month = asked ? entered(d, main.head) : undefined;
    return [
      tr,
      {
        selection: { anchor: to ?? run.from },
        effects: [
          ...(to === null ? [setGap.of(run.from)] : []),
          ...(month ? [toggleMonth.of(month)] : []),
          ...(asked && tr.scrollIntoView
            ? [EditorView.scrollIntoView(main.head, { y: "nearest" })]
            : []),
        ],
        sequential: true,
      },
    ];
  });
  // Nothing written here changes the section's own lines: not typing, a deletion from beside it, a
  // cut, a replace, nor the block menu. After every other guard, so it sees what they settled on.
  const readOnly = EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || passes(tr)) return tr;
    const found = tr.startState.field(days, false)?.found;
    if (!found?.held.length) return tr;
    const kept = keptOut(tr, found);
    if (!kept) return tr;
    // A move carries a block past or out of the section: not made at all, so nothing is doubled.
    if (kept === "none" || tr.isUserEvent("move")) return [];
    const annotations: Annotation<unknown>[] = [];
    if (tr.annotation(Transaction.addToHistory) === false)
      annotations.push(Transaction.addToHistory.of(false));
    // What asked for an undo step of its own still has one.
    const alone = tr.annotation(isolateHistory);
    if (alone) annotations.push(isolateHistory.of(alone));
    const userEvent = tr.annotation(Transaction.userEvent);
    return {
      changes: kept.changes,
      selection: kept.selection,
      scrollIntoView: tr.scrollIntoView,
      annotations,
      ...(userEvent ? { userEvent } : {}),
    };
  });
  const remember = EditorView.updateListener.of((u) => {
    // The field is new when the section is turned on after the note opened: nothing to keep yet.
    const was = u.startState.field(days, false);
    const opened = u.state.field(days).opened;
    if (!was || opened === was.opened) return;
    save(path, opened);
    // A month just opened was left out of the render: its entries are rendered now.
    if ([...opened].some((m) => !was.opened.has(m)))
      queueMicrotask(() => u.view.dispatch({ effects: renderSoon.of(null) }));
  });
  const piece = echoes.of({
    runs: (state) => state.field(days, false)?.found.held ?? [],
    above: writingPlace,
  });
  const toEnd = Prec.highest(
    keymap.of([
      { mac: "Cmd-ArrowDown", run: endOfOwnWords },
      { key: "Mod-End", run: endOfOwnWords },
    ]),
  );
  return [days, lines, named, piece, Prec.highest([toWriting, readOnly]), toEnd, remember];
}
