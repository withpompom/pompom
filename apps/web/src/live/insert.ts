// Adding things while writing (decided 12 October 2026, docs/notion-editing-lessons.md N1 and N5):
// `/` at the start of a line opens a menu of what to add, `@` opens dates and notes, a faint hint
// on the empty line being written says both, and the + beside a block's handle opens the same menu
// on a new line. Each choice writes plain markdown in one change, so one Cmd-Z takes it back. The
// hint is drawn, never written. Nothing opens while an input method composes.

import {
  acceptCompletion,
  type Completion,
  CompletionContext,
  type CompletionResult,
  type CompletionSource,
  closeCompletion,
  completionStatus,
  selectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { ChangeSet, EditorSelection, EditorState, Prec, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  runScopeHandlers,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { call } from "../api.ts";
import type { LinkTarget } from "../editor.ts";
import { closingLine } from "./afterProperties.ts";
import { openEmojiPicker } from "./emojiPicker.ts";
import { exactRows, guardedRows, MENU_INTERACTION_DELAY, menuRow, tabRows } from "./menuRows.ts";
import { control } from "./resting.ts";
import { openedFirst, propertiesEnd } from "./rhythm.ts";
import { makeTableHere, tableEditingOn } from "./tableCell.ts";

const CODE = new Set(["FencedCode", "CodeBlock", "CodeText", "InlineCode"]);

/** Whether a position is inside code, where nothing here applies. */
export function inCode(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n)
    if (CODE.has(n.name)) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------
// The / menu.

interface Item {
  label: string;
  /** What is written, shown beside the name so the markdown is never a surprise. */
  shows: string;
  /** Other words that find it: its markdown, and its name in Chinese. */
  words: string;
  /** The text to write, with `|` marking where the cursor goes (and a second `|` ends a selection). */
  text: string;
}

// `\u0001` marks where the cursor goes and `\u0002` where a selection from there ends.
const AT = "\u0001";
const END = "\u0002";

export const ITEMS: Item[] = [
  { label: "Heading 1", shows: "#", words: "h1 heading title 标题 一级", text: `# ${AT}` },
  { label: "Heading 2", shows: "##", words: "h2 heading 标题 二级", text: `## ${AT}` },
  { label: "Heading 3", shows: "###", words: "h3 heading 标题 三级", text: `### ${AT}` },
  {
    label: "Bullet list",
    shows: "-",
    words: "bullet list ul unordered 列表 无序",
    text: `- ${AT}`,
  },
  {
    label: "Numbered list",
    shows: "1.",
    words: "numbered ordered ol list 编号 有序",
    text: `1. ${AT}`,
  },
  { label: "Task", shows: "- [ ]", words: "task todo checkbox box 待办 任务", text: `- [ ] ${AT}` },
  { label: "Quote", shows: ">", words: "quote blockquote 引用", text: `> ${AT}` },
  {
    label: "Callout",
    shows: "> [!note]",
    words: "callout note admonition 提示 标注",
    text: `> [!note]\n> ${AT}`,
  },
  {
    label: "Code block",
    shows: "```",
    words: "code fence snippet 代码",
    text: `\`\`\`\n${AT}\n\`\`\``,
  },
  {
    label: "Formula",
    shows: "$$",
    words: "formula maths math equation latex katex tex 公式 数学",
    text: `$$\n${AT}\n$$`,
  },
  {
    label: "Table",
    shows: "| a | b |",
    words: "table grid 表格",
    text: `| ${AT}Column${END} | Column |\n| --- | --- |\n|  |  |`,
  },
  { label: "Rule", shows: "---", words: "rule divider line hr 分割线", text: `---\n${AT}` },
  {
    label: "Link to a note",
    shows: "[[",
    words: "link wikilink note 链接 笔记",
    text: `[[${AT}]]`,
  },
];

/** What an item writes after a line's indent, and where the cursor (or selection) goes. */
function placeOf(item: Item, indent: string, from: number) {
  let text = item.text
    .split("\n")
    .map((l, i) => (i ? indent + l : l))
    .join("\n");
  const a = text.indexOf(AT);
  text = text.replace(AT, "");
  const e = text.indexOf(END);
  text = text.replace(END, "");
  return {
    insert: text,
    anchor: from + (a < 0 ? text.length : a),
    head: from + (e < 0 ? (a < 0 ? text.length : a) : e),
  };
}

/** Each item's icon, by name. */
const ICON: Record<string, string> = {
  "Heading 1": "h1",
  "Heading 2": "h2",
  "Heading 3": "h3",
  "Bullet list": "bullet",
  "Numbered list": "numbered",
  Task: "task",
  Quote: "quote",
  Callout: "callout",
  "Code block": "code",
  Formula: "formula",
  Table: "table",
  Rule: "rule",
  "Link to a note": "link",
};

const matches = (item: Item, query: string) =>
  !query || `${item.label} ${item.words} ${item.shows}`.toLowerCase().includes(query.toLowerCase());

function write(item: Item): Completion {
  return {
    label: item.label,
    detail: item.shows,
    // Its icon: drawn by the stylesheet from the type (`.cm-completionIcon-pp-…`).
    type: `pp-${ICON[item.label] ?? "text"}`,
    apply: (view, _c, from, to) => {
      // With the table editor on, a table on a line of its own is core's: 3 columns, the cell
      // editor in the first header cell (docs/table-editor-plan.md, "Making tables").
      if (item.label === "Table" && tableEditingOn()) {
        const line = view.state.doc.lineAt(from);
        if (line.text.slice(0, from - line.from).trim() === "" && line.to === to)
          return makeTableHere(view, from, to, () => writeItem(view, item, from, to));
      }
      writeItem(view, item, from, to);
    },
  };
}

/** An item written as its markdown, in one change. */
function writeItem(view: EditorView, item: Item, from: number, to: number) {
  const state = view.state;
  const line = state.doc.lineAt(from);
  const indent = /^\s*/.exec(line.text)?.[0] ?? "";
  // A rule straight under a paragraph would make that paragraph a heading: a blank line first.
  // On the first line it could open a properties block with a later `---`: also a blank line.
  const prev = line.number > 1 ? state.doc.line(line.number - 1).text.trim() : "";
  const gap = item.label === "Rule" && (prev !== "" || line.number === 1) ? `\n${indent}` : "";
  const p = placeOf(item, indent, from + gap.length);
  view.dispatch({
    changes: { from, to, insert: gap + p.insert },
    selection: EditorSelection.range(p.anchor, p.head),
    userEvent: "input.complete",
  });
  // A link to a note goes on to the list of notes.
  if (item.label === "Link to a note") startCompletion(view);
}

/**
 * The / menu's Emoji row (docs/emoji-plan.md, section 4), with the emoji piece on: it opens the
 * picker and changes nothing yet; `/emo` stays in the line while the picker is open, and the emoji
 * chosen takes its place in one change, so one Cmd-Z gives back `/emo`.
 */
const EMOJI_ITEM: Item = {
  label: "Emoji",
  shows: ":",
  words: "emoji smiley face icon 表情 符号",
  text: "",
};
function emojiRow(): Completion {
  return {
    label: EMOJI_ITEM.label,
    detail: EMOJI_ITEM.shows,
    type: "pp-smiley",
    apply: (view, _c, from, to) => {
      // The picker (or, the table not fetched, its line) is the menu's next step: the menu goes
      // now, as it does for any row. This row changes no text, so nothing else would close it.
      closeCompletion(view);
      void openEmojiPicker({
        view,
        at: from,
        replace: { from, to, text: view.state.sliceDoc(from, to) },
      });
    },
  };
}

/** The / menu: at the start of a line, or on a new line made by the +; with the Emoji row or not. */
export function slashSourceOf(o: { emoji: boolean }): CompletionSource {
  return (ctx) => {
    const r = slashSource(ctx);
    if (!r || !o.emoji || r instanceof Promise) return r;
    const line = ctx.state.doc.lineAt(ctx.pos);
    const query = /^\s*\/([^\s/]*)$/.exec(ctx.state.sliceDoc(line.from, ctx.pos))?.[1] ?? "";
    return matches(EMOJI_ITEM, query) ? { ...r, options: [...r.options, emojiRow()] } : r;
  };
}

/** The / menu: at the start of a line, or on a new line made by the +. */
export const slashSource: CompletionSource = (ctx: CompletionContext): CompletionResult | null => {
  if (ctx.view?.composing) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = ctx.state.sliceDoc(line.from, ctx.pos);
  const typed = /^(\s*)\/([^\s/]*)$/.exec(before);
  const blank = ctx.explicit && /^\s*$/.test(before);
  if (!typed && !blank) return null;
  if (inCode(ctx.state, ctx.pos) || ctx.pos <= propertiesEnd(ctx.state)) return null;
  const query = typed?.[2] ?? "";
  const options = ITEMS.filter((i) => matches(i, query)).map(write);
  if (!options.length && !(query && matches(EMOJI_ITEM, query))) return null;
  return {
    from: typed ? line.from + (typed[1] as string).length : ctx.pos,
    options,
    filter: false,
  };
};

/**
 * The row Enter means when it comes before the / menu will take it: while the menu is still to show,
 * or in its first moments, when CodeMirror refuses every row (its interactionDelay). "/rule" and a
 * quick Enter was a new line and the words "/rule" (17 December 2026). The rows need no answer from
 * anywhere, so nothing waits: the same row a slower Enter would take. A "/" alone names no row, and
 * a menu closed with Escape stays closed.
 */
export function slashRowNow(
  state: EditorState,
  source: CompletionSource,
  status: ReturnType<typeof completionStatus>,
): { row: Completion; from: number; to: number } | null {
  const { main, ranges } = state.selection;
  if (status === null || state.readOnly || !main.empty || ranges.length > 1) return null;
  const line = state.doc.lineAt(main.head);
  if (!/^\s*\/[^\s/]+$/.test(state.sliceDoc(line.from, main.head))) return null;
  const r = source(new CompletionContext(state, main.head, false));
  if (!r || r instanceof Promise) return null;
  // The menu showing is this very list, so its chosen row is the one seen.
  const row = (status === "active" ? selectedCompletion(state) : null) ?? r.options[0];
  return row ? { row, from: r.from, to: main.head } : null;
}

/** Enter in the / menu, however quickly it comes. Before the completion keys. */
export const slashKeys = (source: CompletionSource) =>
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(e, view) {
        // The Enter that confirms an input method's words is its own, also where it comes after the
        // composition ended (Safari's keyCode 229).
        if (e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
        if (e.isComposing || e.keyCode === 229 || view.composing) return false;
        const now = slashRowNow(view.state, source, completionStatus(view.state));
        if (!now || typeof now.row.apply !== "function") return false;
        e.preventDefault();
        if (acceptCompletion(view)) return true;
        closeCompletion(view);
        now.row.apply(view, now.row, now.from, now.to);
        return true;
      },
    }),
  );

/** The + beside a block: a new line after the block, and the menu open on it. */
export function openMenuOn(view: EditorView, after: number, sibling: { indent: string } | null) {
  if (view.state.readOnly) return;
  const line = view.state.doc.lineAt(after);
  const indent = sibling?.indent ?? "";
  // A list item's neighbour follows it at once; any other block, a blank line between.
  const insert = sibling ? `\n${indent}` : `\n\n${indent}`;
  view.dispatch({
    changes: { from: line.to, insert },
    selection: { anchor: line.to + insert.length },
    userEvent: "input",
    scrollIntoView: true,
    // At rest too: writing starts on the new line. A step of its own in the history.
    annotations: [control.of(true), isolateHistory.of("full")],
  });
  view.focus();
  startCompletion(view);
}

/** The menu of what to add, on an empty line that is already there: writing starts on it. */
export function openMenuAt(view: EditorView, at: number) {
  if (view.state.readOnly) return;
  view.dispatch({
    selection: { anchor: view.state.doc.lineAt(at).from },
    userEvent: "select",
    annotations: [control.of(true)],
  });
  view.focus();
  startCompletion(view);
}

// ---------------------------------------------------------------------------------------------
// The hint.

// The hint names the Mac's own key there, Cmd-Enter (20 October 2026); Ctrl-Enter works too.
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const HINT = `Type / to add something, [[ to link a note, ${MAC ? "Cmd" : "Ctrl"}-Enter for a task`;
const hint = Decoration.line({ class: "cm-lp-hint", attributes: { "data-hint": HINT } });

/**
 * Today's editor alone: its note opened with no words and has had none since. Its hamster shows by
 * the class (styles.css, .day-quiet), and is not back while you write, even with it all deleted.
 */
const isBlank = (state: EditorState) =>
  state.doc.length < 4000 && !/\S/.test(state.sliceDoc(propertiesEnd(state)).replace("\uFEFF", ""));
const blankDay = StateField.define<boolean>({
  create: isBlank,
  update: (was, tr) => was && (!tr.docChanged || isBlank(tr.state)),
});
/**
 * `note new` leaves a blank line above the one written on. The first letter puts it out of sight
 * (rhythm.ts), so in a day with no words it is never drawn, or the line would jump; nor does the
 * cursor go to it. Where it starts; -1 for none.
 */
const blankAbove = (state: EditorState): number => {
  if (!state.field(blankDay, false)) return -1;
  const at = propertiesEnd(state);
  return at > 0 && at < state.doc.length && state.doc.lineAt(at).length === 0 ? at : -1;
};
const notDrawn = Decoration.line({ class: "cm-day-above" });
export const blankToday = [
  blankDay,
  EditorView.editorAttributes.compute(
    [blankDay],
    (s): Record<string, string> => (s.field(blankDay) ? { class: "is-blank" } : {}),
  ),
  EditorView.decorations.compute(["doc", blankDay], (s) => {
    const at = blankAbove(s);
    return at < 0 ? Decoration.none : Decoration.set([notDrawn.range(at)]);
  }),
  // Enter before any word: the lines it opens stay once there are words, or the first letter would
  // take them away and jump up to the top.
  EditorState.transactionExtender.of((tr) => {
    if (!tr.docChanged || !tr.isUserEvent("input") || blankAbove(tr.startState) < 0) return null;
    const doc = tr.newDoc;
    const last = doc.lineAt((tr.newSelection ?? tr.startState.selection).main.head).number;
    const effects = [];
    for (let n = doc.lineAt(blankAbove(tr.startState)).number + 1; n < last; n++)
      if (doc.line(n).length === 0) effects.push(openedFirst.of(doc.line(n).from));
    return { effects };
  }),
  EditorState.transactionFilter.of((tr) => {
    if (tr.docChanged || !tr.selection) return tr;
    const at = blankAbove(tr.startState);
    const { head, empty } = tr.selection.main;
    return at >= 0 && empty && head === at ? [tr, { selection: { anchor: at + 1 } }] : tr;
  }),
];

function hintFor(view: EditorView): DecorationSet {
  const { state } = view;
  const r = state.selection.main;
  if (!view.hasFocus || !r.empty || state.readOnly) return Decoration.none;
  const line = state.doc.lineAt(r.head);
  // A byte order mark alone on the first line is no words: the line is empty to look at.
  const empty = line.length === 0 || (line.from === 0 && line.text === "\uFEFF");
  // So is the line drawn empty where the note ends at its properties (afterProperties.ts).
  if (closingLine(state)) return Decoration.set([hint.range(line.from)]);
  if (!empty || line.from < propertiesEnd(state) || inCode(state, line.from))
    return Decoration.none;
  return Decoration.set([hint.range(line.from)]);
}

/** The faint words on the empty line being written: drawn by the line's style, never in the text. */
export const writingHint = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = hintFor(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.focusChanged) this.decorations = hintFor(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------------------------------------------------------------------------------------------
// The @ menu: dates and notes.

export interface AtDeps {
  findNotes(query: string): Promise<LinkTarget[]>;
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nice = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
});
const niceDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return nice.format(new Date(y, m - 1, d));
};

/** Today, tomorrow and next Monday, by this Mac's own clock. */
function nearDays(): { label: string; day: string }[] {
  const now = new Date();
  const plus = (n: number) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  const toMonday = (1 - now.getDay() + 7) % 7 || 7;
  return [
    { label: "Today", day: plus(0) },
    { label: "Tomorrow", day: plus(1) },
    { label: "Next Monday", day: plus(toMonday) },
  ];
}

/** Offered by the @ menu, and which of them Enter may take. */

/**
 * The @ menu: `@` after a space or at the start of a line, then what is wanted. It ends at the first
 * space unless what follows `@` reads as a date (the `when read` command), so a sentence after an
 * @ is left alone and nothing is asked per word of it.
 */
/** A reminder bracket at a task line's end, before a block anchor: "(@2026-12-25 09:00)". */
const REMINDER_AT_END =
  /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)(?=\s*(?:\^[A-Za-z0-9-]+\s*)?$)/;
const TASK_LINE = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s/;
/**
 * Where Enter takes the caret when it stands inside a task's reminder bracket: the line's end. A
 * new line there would cut the bracket in two and the reminder would be gone (15 December 2026).
 */
export function pastReminder(state: EditorState): number | null {
  const { main, ranges } = state.selection;
  if (!main.empty || ranges.length > 1) return null;
  const line = state.doc.lineAt(main.head);
  const m = TASK_LINE.test(line.text) ? REMINDER_AT_END.exec(line.text) : null;
  if (!m || inCode(state, main.head)) return null;
  const at = main.head - line.from;
  return at > m.index && at < m.index + m[0].length ? line.to : null;
}

export function atSource(deps: AtDeps): CompletionSource {
  return async (ctx) => {
    if (ctx.view?.composing) return null;
    const m = ctx.matchBefore(/@[^\n@[\]]{0,40}$/);
    if (!m) return null;
    const prev = m.from === 0 ? "" : ctx.state.sliceDoc(m.from - 1, m.from);
    if (prev && !/[\s(（]/.test(prev)) return null;
    const raw = m.text.slice(1);
    if (/^\s/.test(raw)) return null;
    // A reminder's own bracket, "(@2026-12-23 09:00)", typed or changed: its date is no link, and a
    // row taken there broke the bracket, so the reminder was lost (15 December 2026).
    if (prev === "(" && /^\d{4}(?:-|$)/.test(raw)) return null;
    if (inCode(ctx.state, ctx.pos)) return null;
    const query = raw.trimEnd();
    const spaced = query !== raw || /\s/.test(query);
    const lower = query.toLowerCase();
    const apply =
      (inside: string): Completion["apply"] =>
      (view, _c, from, to) => {
        const text = `[[${inside}]]`;
        view.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          userEvent: "input.complete",
        });
      };
    const options: Completion[] = [];
    const seen = new Set<string>();
    const add = (c: Completion, exact: boolean) => {
      menuRow(c, { exact });
      options.push(c);
    };
    // A day is linked by its note's place, as a reminder's offer writes it, so a task is due that day
    // whether or not its note is made yet, and with another note of that name in the vault
    // (15 December 2026: the bare date gave the task no reminder, and nothing said so).
    const day = (label: string, d: string, exact: boolean) => {
      if (seen.has(d)) return;
      seen.add(d);
      add(
        { label, detail: `${niceDay(d)}  ·  ${d}`, type: "pp-day", apply: apply(`Daily/${d}`) },
        exact,
      );
    };
    for (const n of nearDays())
      if (!query || n.label.toLowerCase().startsWith(lower))
        day(n.label, n.day, n.label.toLowerCase() === lower);
    if (query) {
      // Typing waits a moment before the date reader and the note search are asked.
      await new Promise((r) => setTimeout(r, 150));
      if (ctx.aborted) return null;
      const [when, notes] = await Promise.all([
        call<{ found: boolean; choices: { date: string; matched: string }[] }>("when read", {
          text: query.slice(0, 200),
        }).catch(() => ({ found: false, choices: [] })),
        spaced ? [] : deps.findNotes(query).catch(() => [] as LinkTarget[]),
      ]);
      if (ctx.aborted) return null;
      for (const c of when.choices)
        day(c.matched || query, c.date, (c.matched || query).toLowerCase() === lower);
      for (const t of notes.slice(0, 6))
        add(
          {
            label: t.target,
            ...(t.detail ? { detail: t.detail } : {}),
            type: "pp-note",
            apply: apply(t.target),
          },
          t.target.toLowerCase() === lower,
        );
    }
    if (!options.length) return null;
    return { from: m.from, options, filter: false };
  };
}

/** Whether the arrows have moved to an option since the @ menu opened or its words changed. */
const arrowed = ViewPlugin.fromClass(
  class {
    moved = false;
    update(u: ViewUpdate) {
      if (u.docChanged || completionStatus(u.state) !== "active") this.moved = false;
    }
  },
);

/** How long an Enter pressed while the @ menu is still asking waits for its answer (Desk, 3 Dec). */
export const AT_ENTER_WAIT = 300;
/** The wait, lengthened only by a test (`__pompomAtWait`) so a loaded machine cannot flake it. */
const atEnterWait = () =>
  (globalThis as { __pompomAtWait?: number }).__pompomAtWait ?? AT_ENTER_WAIT;
/** Just past the time CodeMirror refuses a row after its menu first shows (its interactionDelay). */
const ACCEPT_AGAIN = MENU_INTERACTION_DELAY + 5;

/**
 * Enter pressed while the @ menu is still asking the date reader ("@明天" and Enter at once, Windows
 * blocker 3, 3 December 2026): it waits for the answer, at most AT_ENTER_WAIT ms. The exact row
 * that comes is taken; otherwise Enter does at the place it was pressed what it does with no menu.
 * One change either way, so one Cmd-Z. Any key, click, paste or input method that comes during the
 * wait ends it first, before itself (atWaitFirst), so the Enter always goes in before what followed
 * it, nothing is swallowed, and nothing is dispatched while an input method composes. Focus leaving
 * the editor (a click on another note) and the note closing end it too (endAtWait), so the Enter is
 * in what is saved.
 */
const atWait = ViewPlugin.fromClass(
  class {
    pos = -1;
    timer: ReturnType<typeof setTimeout> | undefined;
    again: ReturnType<typeof setTimeout> | undefined;
    /** The wait's time is up: a row refused for the moment is tried once more, then a new line. */
    overdue = false;
    /** A press or a drop ends the wait: the place it put the caret wins, even at the waiting place. */
    pointer = false;
    /** The Enter's own changes, gathered while it is dispatched, to carry the selection over them. */
    enterChanges: ChangeSet | null = null;
    dead = false;
    constructor(readonly view: EditorView) {}
    start(pos: number) {
      this.finish();
      this.pos = pos;
      this.overdue = false;
      // Time up: an answer that has come is still taken (refused only for CodeMirror's first
      // moments, it is tried once more, just after them); otherwise a new line.
      this.timer = setTimeout(() => {
        this.overdue = true;
        this.end(true);
      }, atEnterWait());
      // The answer is already in but CodeMirror refused its row (the first moments after the menu
      // shows): taken as soon as it may be, within the wait.
      if (completionStatus(this.view.state) === "active") this.retry();
    }
    /** Asked again just after CodeMirror's refusal ends; a retry already set is kept, not moved later. */
    retry() {
      if (this.again !== undefined) return;
      this.again = setTimeout(() => {
        this.again = undefined;
        this.end(true, this.overdue);
      }, ACCEPT_AGAIN);
    }
    update(u: ViewUpdate) {
      if (this.enterChanges) this.enterChanges = this.enterChanges.compose(u.changes);
      if (this.pos < 0) return;
      // Changed by other code meanwhile (a person's own keys end the wait before they act).
      if (u.docChanged) {
        // A row of the menu clicked meanwhile: what the Enter asked for is done, with no new line.
        if (
          u.transactions.some((tr) => tr.isUserEvent("input.complete")) &&
          u.changes.touchesRange(this.pos)
        )
          return this.finish();
        // Words that replaced the place (a merge from outside): the new line after them, not before.
        let assoc = -1;
        u.changes.iterChangedRanges((fromA, toA) => {
          if (fromA < this.pos && toA >= this.pos) assoc = 1;
        });
        this.pos = u.changes.mapPos(this.pos, assoc);
        queueMicrotask(() => this.end(false));
      } else if (completionStatus(u.state) !== "pending") queueMicrotask(() => this.end(true));
    }
    /**
     * `answered`: the menu has its answer, so its exact row may be taken. `now`: something else
     * comes next, so a row CodeMirror refuses for the moment is not waited for.
     */
    end(answered: boolean, now = false) {
      if (this.pos < 0 || this.dead) return;
      const { view } = this;
      const pos = this.pos;
      const pointer = this.pointer;
      const c = answered || now ? selectedCompletion(view.state) : null;
      if (c && exactRows.has(c) && view.state.selection.main.head === pos) {
        if (acceptCompletion(view)) return this.finish();
        // Refused just after the menu showed (the menu closed while an input method composed and
        // opened again with the answer): asked again shortly, still within the wait.
        if (!now) return this.retry();
      }
      this.finish();
      closeCompletion(view);
      const { anchor, head } = view.state.selection.main;
      const moved = anchor !== pos || head !== pos;
      if (moved) view.dispatch({ selection: { anchor: pos } });
      this.enterChanges = ChangeSet.empty(view.state.doc.length);
      // Enter's own keys, as with no menu open (the old Enter also fell through to them).
      try {
        runScopeHandlers(
          view,
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter" }),
          "editor",
        );
      } finally {
        const changes = this.enterChanges;
        this.enterChanges = null;
        if (moved || pointer) {
          // Back to where the selection had got to, carried over the Enter's own changes; a place
          // pressed exactly where the Enter went stays before the new line, where it was pressed.
          const map = (p: number) => changes.mapPos(p, -1);
          view.dispatch({ selection: EditorSelection.single(map(anchor), map(head)) });
        }
      }
    }
    finish() {
      this.pos = -1;
      this.pointer = false;
      clearTimeout(this.timer);
      clearTimeout(this.again);
      this.again = undefined;
    }
    destroy() {
      this.dead = true;
      this.finish();
    }
  },
);

/** Whatever comes during the wait ends it first: the Enter goes in, then this. Never swallowed. */
const ending = (_e: Event, view: EditorView) => {
  endAtWait(view);
  return false;
};
/**
 * A press or a drop: the Enter goes in just after CodeMirror has read where the pointer is, so the
 * new line cannot move the words under it; the place pressed is carried over the Enter (end()).
 */
const endingAfter = (_e: Event, view: EditorView) => {
  const w = view.plugin(atWait);
  if (w && w.pos >= 0) {
    w.pointer = true;
    queueMicrotask(() => endAtWait(view));
  }
  return false;
};

/**
 * Ends the @ menu's waiting Enter now, if one is waiting: the Enter goes in (or the exact row the
 * answer brought). Called before a note's words are taken to be saved at close.
 */
export function endAtWait(view: EditorView) {
  const w = view.plugin(atWait);
  if (w && w.pos >= 0) w.end(false, true);
}
const atWaitFirst = Prec.highest(
  EditorView.domEventHandlers({
    keydown: (e, view) => {
      // Modifier keys alone change nothing.
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return false;
      return ending(e, view);
    },
    beforeinput: ending,
    compositionstart: ending,
    mousedown: endingAfter,
    paste: ending,
    drop: endingAfter,
    // Focus leaves (a click on another note, Today, the graph) before that closes this note.
    focusout: ending,
  }),
);

const WEEKDAY =
  "(?:mon|tues?|weds?|thu(?:rs?)?|fri|sat|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)day)";
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const NTH = "\\d{1,2}(?:st|nd|rd|th)?";
const COUNT_ZH = "(?:\\d{1,3}|[一二两三四五六七八九十]{1,3})";
/** One word of English that is a day, or a time of one, from its start to its end. */
const DAY_EN = new RegExp(
  `^(?:${[
    "today|tonight|tomorrow|tmrw|tmr|tmw|2moro|2morrow|yesterday|now|noon|midday|midnight",
    `(?:this|next|last)?(?:${WEEKDAY}|weekend)|(?:next|last)(?:week|month|year)`,
    `${MONTH}-?${NTH}(?:-?\\d{4})?|${NTH}-?${MONTH}(?:-?\\d{4})?`,
    "\\d{1,2}|\\d{1,4}(?:[-/.]\\d{1,4}){1,2}",
    "\\d{1,2}(?::\\d{2})?(?:am|pm)|\\d{1,2}:\\d{2}",
    "(?:in)?\\d{1,3}(?:d|w|days?|weeks?|months?|years?)",
  ].join("|")})$`,
  "i",
);
/** The same in Chinese, with the time that may follow the day (明天下午三点). */
const DAY_ZH = new RegExp(
  `^(?:${[
    "[今明昨后][天日晚早晨夜]|大?[前后]天",
    "(?:下下|[下上本这])?个?(?:周|星期|礼拜)[一二三四五六日天末]|下下?个?(?:周|星期|礼拜)",
    `(?:下个?|这个?|本)?月[底末]|下个?月(?:${COUNT_ZH}[日号])?`,
    `${COUNT_ZH}个?(?:天|日|周|星期|礼拜|月)(?:以后|之后|后)`,
    `(?:\\d{4}年)?${COUNT_ZH}月${COUNT_ZH}[日号]|${COUNT_ZH}[日号]`,
  ].join(
    "|",
  )})(?:(?:凌晨|清晨|早上|上午|中午|下午|傍晚|晚上)?${COUNT_ZH}[点时](?:半|[一三]刻|${COUNT_ZH}分?)?)?$`,
);

/**
 * Whether a word after @ may name a day, as the date reader reads one whole (core's dates.ts, which
 * the tests hold this to). Enter waits for the reader only then: after any other word (@alice,
 * @Nextcloud, @7zip) it is a new line at once, since a key that waits is a bug (rule 15; 4 December
 * 2026).
 */
export const mayNameDay = (word: string): boolean => DAY_EN.test(word) || DAY_ZH.test(word);

/** The @ menu's words end at the caret and may be a day: its own question, not another menu's. */
const atBefore = (state: EditorState) => {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const word = /(?:^|[\s(（])@([^\n@[\]\s]{1,40})$/.exec(state.sliceDoc(line.from, pos))?.[1];
  return word !== undefined && mayNameDay(word);
};

/**
 * Enter in the @ menu, and the heading menu after `[[Note#`, takes an option only if the arrows moved
 * to it (or, in the @ menu, it is the exact word typed); otherwise Enter is a new line, as it was
 * meant ("met @t" and Enter). Tab takes the heading menu's chosen row. Before the completion keys.
 */
export const atKeys = [
  arrowed,
  atWait,
  atWaitFirst,
  Prec.highest(
    keymap.of([
      ...(["ArrowDown", "ArrowUp", "PageDown", "PageUp"] as const).map((key) => ({
        key,
        run(view: EditorView) {
          const c = selectedCompletion(view.state);
          const mine = view.plugin(arrowed);
          if (c && mine && guardedRows.has(c)) mine.moved = true;
          return false;
        },
      })),
      {
        key: "Enter",
        run(view: EditorView) {
          // An input method's Enter is its own (CodeMirror sends it no key while composing).
          if (view.composing) return false;
          const past = pastReminder(view.state);
          if (past !== null) {
            closeCompletion(view);
            view.dispatch({ selection: { anchor: past }, scrollIntoView: true });
            return true;
          }
          const waiting = view.plugin(atWait);
          if (completionStatus(view.state) === "pending" && atBefore(view.state) && waiting) {
            waiting.start(view.state.selection.main.head);
            return true;
          }
          const c = selectedCompletion(view.state);
          // The exact word's row, pressed for just as the answer showed: CodeMirror refuses a row
          // for its first moments (interactionDelay), and the Enter would become a new line (a
          // Windows PC, 3 December 2026). Taken now, or as soon as it may be, within the wait.
          if (c && exactRows.has(c) && waiting && completionStatus(view.state) === "active") {
            if (acceptCompletion(view)) return true;
            waiting.start(view.state.selection.main.head);
            return true;
          }
          if (!c || !guardedRows.has(c) || view.plugin(arrowed)?.moved || exactRows.has(c))
            return false;
          closeCompletion(view);
          return false;
        },
      },
      {
        // Tab takes the chosen row of the tag, value and heading menus (15.2).
        key: "Tab",
        run(view: EditorView) {
          const c = selectedCompletion(view.state);
          return !!c && tabRows.has(c) && acceptCompletion(view);
        },
      },
    ]),
  ),
];
