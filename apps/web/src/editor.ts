// Pieces the note editor shares: how long it waits to save, link completion after `[[`, Tab, and
// marks typed over a selection.

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { indentLess, indentMore, insertTab, isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Line } from "@codemirror/state";
import { EditorView, keymap, tooltips } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { linkHeading } from "./anchors.ts";
import { blockOf, fenceLine, treeTo } from "./live/fences.ts";
import { listImeKey } from "./live/listKeys.ts";
import { listWriting } from "./live/listMarks.ts";
import { menuIcon } from "./live/menuIcons.ts";
import { MENU_INTERACTION_DELAY, menuRow } from "./live/menuRows.ts";
import { changeLevel } from "./live/numbers.ts";
import { plainHeading } from "./live/plain.ts";
import { propertiesEnd } from "./live/rhythm.ts";
import { loneDashLine } from "./live/setext.ts";
import { dayOfLink } from "./route.ts";

/** How long after the last keystroke the note is saved. */
export const SAVE_AFTER_MS = 1000;

/**
 * The renderer counts positions in the note's text as the parser saw it: Windows line endings made
 * `\n`. This maps them back to the text as it is on disk, so a task's box ticked in Reading finds
 * its place. Text not in composed Unicode form cannot be mapped safely.
 */
export function originalOffsets(text: string): ((i: number) => number) | undefined {
  if (text.normalize("NFC") !== text) return undefined;
  if (!text.includes("\r")) return (i) => i;
  const back: number[] = [];
  for (let i = 0; i < text.length; i++) {
    back.push(i);
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
  }
  back.push(text.length);
  return (i) => back[i] ?? text.length;
}

/** Link completion, in the page's own look. */
export const completionTheme = EditorView.theme({
  ".cm-tooltip.cm-tooltip-autocomplete": {
    font: "400 14px / 1.35 var(--sans)",
    border: "1px solid var(--line)",
    borderRadius: "6px",
    background: "var(--card)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    background: "var(--ground)",
    color: "var(--ink)",
  },
  ".cm-completionDetail": { color: "var(--muted-2)", marginLeft: "8px" },
});

/** A note a link can point to, as completion offers it. */
export interface LinkTarget {
  /** What goes inside `[[ ]]`. */
  target: string;
  /** Where the note is, shown beside it. */
  detail?: string;
}

/** A heading the `[[Note#` menu offers (`note headings`, or the note's own text for `[[#`). */
export interface LinkHeading {
  level: number;
  text: string;
  /** What the link writes after `#`. */
  anchor: string;
  /** An earlier heading has the same words: shown, not taken. */
  same: boolean;
  /** The section's first words. */
  words: string;
}

/**
 * Where a link's headings come from: core, by the name typed and the note being written as it is
 * now, so its privacy is judged with its unsaved changes.
 */
export interface HeadingSource {
  /** The headings of the note `name` reaches from the note being written, whose words are `text`. */
  find: (name: string, text: string) => Promise<LinkHeading[]>;
}

/** Before a heading row's words, unseen, its level for a screen reader. */
function headingLevelLabel(c: Completion): Node | null {
  const level = (c as Completion & { level?: number }).level;
  if (!level) return null;
  const span = document.createElement("span");
  span.className = "pp-sr";
  span.textContent = `Heading ${level}: `;
  return span;
}

/** Heading words as the menu compares them with what was typed. */
const typedKey = (s: string) => linkHeading(s).toLowerCase();

/** A section's first words, as core gives them: its first line of words, cut at about 60. */
function firstWords(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= 60) return t;
  const cut = t.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60)}…`;
}

/**
 * The character references a heading may hold, read as the parser reads them: outside inline code
 * only, where the words are kept as written.
 */
function entities(s: string): string {
  return s
    .split(/(`+[^`]*`+)/)
    .map((part, i) => (i % 2 ? part : part.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, read)))
    .join("");
}
// Where there is no page (the tests), the commonest names.
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  middot: "·",
  euro: "€",
};
function read(all: string, e: string): string {
  if (e[0] === "#") {
    const code =
      e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  }
  if (typeof document === "undefined") return NAMED[e.toLowerCase()] ?? all;
  // The page's own table of names (a textarea runs nothing it is given).
  const t = document.createElement("textarea");
  t.innerHTML = all;
  return t.value;
}

/**
 * The headings of the note being written, from the editor's own text, so one written a moment ago
 * is there before it is saved (`[[#`). As the editor's contents read them: the properties' closing
 * `---` and a lone `-` underline make no heading, code holds none, and the words are the reader's
 * (markup left out), as core's are. A section's words are its first paragraph's.
 */
export function ownHeadings(state: EditorState): LinkHeading[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const skip = propertiesEnd(state);
  const found: { level: number; text: string; to: number }[] = [];
  const paragraphs: { from: number; text: string }[] = [];
  tree.iterate({
    enter: (n) => {
      if (n.from < skip && n.name !== "Document") return false;
      if (n.name === "Paragraph") {
        paragraphs.push({ from: n.from, text: state.sliceDoc(n.from, n.to) });
        return false;
      }
      const m = /^(?:ATXHeading|SetextHeading)(\d)$/.exec(n.name);
      if (!m) return undefined;
      if (n.name.startsWith("Setext") && loneDashLine(state.doc.lineAt(n.to).text)) return false;
      // The heading's own words, between its marks, from the tree: not the line's quote marks or
      // list marker, and a Setext heading's every line.
      const marks = n.node.getChildren("HeaderMark");
      const setext = n.name.startsWith("Setext");
      const start = setext ? n.from : (marks[0]?.to ?? n.from);
      const closing = setext
        ? marks[marks.length - 1]
        : marks.length > 1
          ? marks[marks.length - 1]
          : undefined;
      const words = state
        .sliceDoc(start, closing?.from ?? n.to)
        .split("\n")
        .map((l) => l.replace(/^\s*(?:>\s?)*/, ""))
        .join(" ");
      found.push({ level: Number(m[1]), text: plainHeading(entities(words)), to: n.to });
      return false;
    },
  });
  const seen = new Set<string>();
  return found.map((h, i) => {
    const key = typedKey(h.text);
    const same = seen.has(key);
    seen.add(key);
    const end = found[i + 1]?.to ?? Number.POSITIVE_INFINITY;
    const p = paragraphs.find((q) => q.from > h.to && q.from < end && q.text.trim() !== "");
    return {
      level: h.level,
      text: h.text,
      anchor: linkHeading(h.text),
      same,
      words: p ? firstWords(plainHeading(p.text)) : "",
    };
  });
}

/**
 * After `[[Note#` (or `![[Note#`) and nothing or a few letters, offer that note's headings that hold
 * what was typed, in the note's order; after `[[#`, the note's own (docs/completion-plan.md, 15.4).
 * A note's headings are fetched once while the menu stays on its name, and filtered here as you
 * type. Taking one is checked again in core first: the link is written only if core still gives the
 * heading and nothing was typed or moved meanwhile, so a heading never reaches the note unchecked;
 * then `[[Note#Heading]]`, closing the link, the caret after it, as one change. The keys are the @
 * menu's (insert.ts): the arrows choose, Tab takes, Enter takes only once the arrows have moved.
 */
export function headingCompletion(source: HeadingSource): CompletionSource {
  // One note's headings, kept while the menu is open for its name; a failed fetch is not kept.
  let held: { name: string; rows: Promise<LinkHeading[]> } | undefined;
  return async (ctx: CompletionContext) => {
    const typed = ctx.matchBefore(/\[\[([^[\]|#\n]*)#([^[\]|#\n]*)$/);
    if (!typed) {
      held = undefined;
      return null;
    }
    const hash = typed.text.indexOf("#");
    const name = typed.text.slice(2, hash).trim();
    const query = typedKey(typed.text.slice(hash + 1));
    let rows: LinkHeading[];
    if (name === "") rows = ownHeadings(ctx.state);
    else {
      if (held?.name !== name) {
        const asked: { name: string; rows: Promise<LinkHeading[]> } = {
          name,
          rows: source.find(name, ctx.state.doc.toString()).catch(() => {
            if (held === asked) held = undefined;
            return [];
          }),
        };
        held = asked;
      }
      rows = await held.rows;
    }
    if (ctx.aborted) return null;
    const from = typed.from + 2;
    const offered = rows.filter((h) => h.anchor !== "" && typedKey(h.text).includes(query));
    if (!offered.length) return null;
    return {
      from: typed.from + hash + 1,
      filter: false,
      options: offered.map((h) =>
        menuRow(
          {
            label: h.text,
            detail: h.same ? "same as above" : h.words,
            type: `pp-h${Math.min(h.level, 6)}`,
            level: h.level,
            same: h.same,
            apply: (view: EditorView, _c: Completion, _from: number, to: number) => {
              if (h.same) return;
              const target = view.state.sliceDoc(from, typed.from + hash);
              const after = view.state.sliceDoc(to, to + 2);
              // A `]]` already there is used; before `|` (your own words follow) none is added.
              const close = after === "]]" || after.startsWith("|") ? "" : "]]";
              const insert = `${target}#${h.anchor}${close}`;
              const caret = after.startsWith("|")
                ? from + insert.length
                : from + insert.length + (after === "]]" ? 2 : 0);
              const write = () =>
                view.dispatch({
                  changes: { from, to, insert },
                  selection: { anchor: caret },
                  userEvent: "input.complete",
                });
              if (name === "") return write();
              // Asked again in core, the note as it is now: its headings, and whether this note
              // may be given them. Anything typed or moved meanwhile wins, and nothing is written.
              const doc = view.state.doc;
              const sel = view.state.selection;
              void source
                .find(name, doc.toString())
                .catch(() => [] as LinkHeading[])
                .then((now) => {
                  if (!view.dom.isConnected) return;
                  if (view.state.doc !== doc || !view.state.selection.eq(sel)) return;
                  if (now.some((g) => g.anchor === h.anchor && !g.same)) write();
                });
            },
          },
          { tab: true },
        ),
      ),
    };
  };
}

/**
 * After `[[` and a few letters, offer notes to link to. Accepting one writes its name and closes
 * the link, unless the `]]` is already there, and puts the cursor after the `]]`.
 */
export function linkCompletion(
  find: (query: string) => Promise<LinkTarget[]>,
  /** Other sources for the same list: the / and @ menus, and a note's headings after `#`. */
  extra: CompletionSource[] = [],
  /**
   * Make the note a Create row names, at once (25 November 2026: "a, make it right away"):
   * the list's last row when no note found has exactly the name typed. None in an opened file.
   */
  create?: (target: string) => void,
  /**
   * Whether a name already reaches a note, by core's resolver (aliases, file names, any note, not
   * only search's first rows): true means no Create row. Asked beside the search.
   */
  reaches?: (target: string) => Promise<boolean>,
) {
  return [
    // The list is drawn on the page itself: the note card clips whatever is drawn inside it, which
    // cut the list short on a short note.
    tooltips({ parent: document.body }),
    autocompletion({
      activateOnTyping: true,
      // Its keys are in the editor's own key list instead, after Escape: installed here they would
      // come first and take an Escape meant to leave the editor.
      defaultKeymap: false,
      // A row is refused for this long after the menu first shows; the @ menu's waiting Enter
      // retries just after it (live/insert.ts), so it is set here rather than left to the default.
      interactionDelay: MENU_INTERACTION_DELAY,
      // Each row's own icon, before its name (live/menuIcons.ts), in place of CodeMirror's.
      icons: false,
      // A heading's row says its level to a screen reader: "Heading 2: Results".
      addToOptions: [
        { render: menuIcon, position: 20 },
        { render: headingLevelLabel, position: 45 },
      ],
      // A heading's row is indented by its level, and one with the same words as an earlier one
      // shown fainter.
      optionClass: (c) => {
        const h = c as Completion & { level?: number; same?: boolean };
        return h.level ? `pp-hl-${h.level}${h.same ? " pp-hl-same" : ""}` : "";
      },
      override: [
        // Decided at once whether there is a link to complete, so the completer is busy only after
        // `[[`: while busy it takes Escape, which otherwise leaves the editor.
        (ctx: CompletionContext) => {
          const typed = ctx.matchBefore(/\[\[[^[\]|#\n]*$/);
          if (!typed) return null;
          const query = typed.text.slice(2).trim();
          if (query === "" && !ctx.explicit) return null;
          // `![[`: an embed names a file to show, never a note to make.
          const embed = ctx.state.sliceDoc(typed.from - 1, typed.from) === "!";
          return complete(typed.from, query, embed);
        },
        ...extra,
      ],
    }),
  ];

  async function complete(at: number, query: string, embed: boolean) {
    const offer = create && !embed && createName(query) !== null;
    const [found, reached] = await Promise.all([
      query === "" ? Promise.resolve([]) : find(query),
      offer && reaches ? reaches(query).catch(() => true) : Promise.resolve(false),
    ]);
    const row = create && offer && !reached ? createRow(query, found, create) : null;
    return {
      from: at + 2,
      // No validFor: it would keep the first letter's list while the rest is typed (28 October
      // 2026), so each change of the typed text asks again.
      filter: false,
      options: [
        ...found.map(
          (t): Completion => ({
            label: t.target,
            ...(t.detail ? { detail: t.detail } : {}),
            type: "pp-note",
            apply: (view, _c, from, to) => writeLink(view, from, to, t.target),
          }),
        ),
        ...(row ? [row] : []),
      ],
    };
  }
}

/**
 * A chosen name written into `[[`, closing the link unless its `]]` is there (closeBrackets often
 * put it), the caret after it. When the words typed are the name already, only the caret moves: a
 * change that changes nothing would be a Cmd-Z that seems to do nothing.
 */
function writeLink(view: EditorView, from: number, to: number, name: string) {
  const closed = view.state.sliceDoc(to, to + 2) === "]]";
  const anchor = from + name.length + 2;
  // The link its own undo step either way: words typed straight after it are not joined to it, so
  // Cmd-Z takes them back first, then the link.
  const apart = isolateHistory.of("full");
  if (closed && view.state.sliceDoc(from, to) === name)
    return view.dispatch({ selection: { anchor }, userEvent: "select", annotations: apart });
  view.dispatch({
    changes: { from, to, insert: closed ? name : `${name}]]` },
    selection: { anchor },
    annotations: apart,
  });
}

/**
 * The note a Create row would make for the words typed after `[[`: the name without a closing
 * `.md`, as a link reads it; null for words `note new` would refuse, a heading's part, or a file of
 * another kind (`photo.png`), which render never offers to make either.
 */
export function createName(query: string): string | null {
  const name = query.trim();
  if (!name || /[\\:*?"<>|]|^\.|\/$|^\//.test(name)) return null;
  if (/\.[a-z0-9]{1,5}$/i.test(name) && !/\.md$/i.test(name)) return null;
  return name.replace(/\.md$/i, "") || null;
}

/**
 * The `[[` list's Create row: `Create "Plan"` when no note found has exactly that name (a title,
 * or a path's end, compared without case), and core's resolver finds none either (`reaches`, asked
 * by the list). Choosing it writes `[[Plan]]`, the caret after it so writing goes on, and makes the
 * note at once; Cmd-Z takes back the row's change and the note stays. A file is never made by
 * typing alone, only by choosing the row. A day is offered as a link to it instead.
 */
export function createRow(
  query: string,
  found: LinkTarget[],
  create: (target: string) => void,
): Completion | null {
  const typed = query.trim();
  const name = createName(query);
  if (name === null) return null;
  // As core compares names: by NFC, without case.
  const key = (t: string) => t.normalize("NFC").toLowerCase();
  const end = (t: string) => key(t.slice(t.lastIndexOf("/") + 1));
  const has = (t: LinkTarget) =>
    name.includes("/")
      ? // A link with a folder: a note at that path, by its target or its folder and name.
        key(t.target) === key(name) ||
        (t.detail !== undefined && key(`${t.detail}/${end(t.target)}`) === key(name))
      : // A bare name: any note it reaches, in whatever folder.
        end(t.target) === key(name);
  if (found.some(has)) return null;
  // A day: linked by its note's place, and nothing made (a click opens the day's page, which starts
  // its note). Made here it could land in Private, and a bare date gives a task no day until then.
  const day = dayOfLink(name);
  if (day)
    return {
      label: day,
      detail: "The day's note",
      type: "pp-day",
      boost: -99,
      apply: (view, _c, from, to) => writeLink(view, from, to, `Daily/${day}`),
    };
  return {
    label: `Create "${name}"`,
    type: "pp-note-new",
    // Last, whatever its letters: CodeMirror sorts by boost before its own order.
    boost: -99,
    apply: (view, _c, from, to) => {
      // The link as typed (`Plan.md` stays so); the note by its name.
      writeLink(view, from, to, typed);
      create(name);
    },
  };
}

/** Marks that go around selected text when typed over it, with the mark that closes each. */
const WRAP: Record<string, string> = {
  "*": "*",
  _: "_",
  "~": "~",
  "=": "=",
  "`": "`",
  $: "$",
  '"': '"',
  "[": "]",
  "(": ")",
  "{": "}",
};

/** A list item or a task: `-`, `*`, `+` or `1.`, after any indent. */
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
/** The same, inside a quote or callout too (the list-writing piece, docs/list-writing-plan.md 3.11). */
const QUOTED_ITEM = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])\s/;

/**
 * Whether the words of a line are source, where a tab is the writer's own: code, and the lines of an
 * HTML block or a comment after its first (a tab before that one makes it code). Never a code
 * block's fence: moved in, the rest of the note is in the code.
 */
function inSource(state: EditorState, line: Line, lead: number): boolean {
  const code = blockOf(state, line);
  if (code?.name === "FencedCode") return !fenceLine(state, code, line);
  for (const side of [1, -1] as const)
    for (
      let n: SyntaxNode | null = treeTo(state, line).resolveInner(line.from + lead, side);
      n;
      n = n.parent
    ) {
      if (n.name === "CodeBlock") return !inFootnote(state, line);
      if (n.name === "HTMLBlock" || n.name === "CommentBlock")
        return state.doc.lineAt(n.from).number < line.number;
    }
  return false;
}

/**
 * Whether a line is a later paragraph of a footnote, four to seven columns in: the editor's parser
 * knows no footnotes and takes it for code. Code between fences in the footnote is code, also when
 * it opens on the footnote's own line; its fences are not.
 */
function inFootnote(state: EditorState, at: Line): boolean {
  if (!/^ {4,7}\S/.test(at.text)) return false;
  let n = at.number - 1;
  while (n >= 1 && !/^\S/.test(state.doc.line(n).text)) n--;
  const own = n >= 1 ? /^\[\^[^\]\s]+\]:[ \t]*(.*)$/.exec(state.doc.line(n).text) : null;
  if (!own) return false;
  // The fence that is open, line by line: words in backticks are none, nor another kind inside it.
  let open = "";
  const read = (text: string): boolean => {
    const m = /^(`{3,}(?!.*`)|~{3,})(.*)$/.exec(text);
    if (!m?.[1]) return false;
    if (!open) open = m[1];
    else if (m[1].startsWith(open) && !m[2]?.trim()) open = "";
    else return false;
    return !open;
  };
  read(own[1] ?? "");
  for (n++; n < at.number; n++) {
    const text = state.doc.line(n).text;
    if (/^ {4,7}\S/.test(text)) read(text.trimStart());
  }
  return !open || read(at.text.trimStart());
}

/** Tab indents, as in Obsidian: a list item, or the lines selected, move in a level; elsewhere a
 * tab is typed. Shift-Tab moves them back out. Escape still leaves the editor. */
export const tabKeys = keymap.of([
  {
    key: "Tab",
    run: (v) => {
      const sel = v.state.selection.main;
      const line = v.state.doc.lineAt(sel.head).text;
      const on = v.state.facet(listWriting);
      // Tab while composing is the input method's (some pick candidates with it).
      if (on && (v.composing || listImeKey())) return false;
      const item = on ? QUOTED_ITEM : LIST_ITEM;
      // Before a line's words a tab would make them code: the key is taken and writes nothing. In
      // code it is the code's own.
      const at = v.state.doc.lineAt(sel.head);
      const lead = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line)?.[0].length ?? 0;
      if (
        on &&
        sel.empty &&
        !item.test(line) &&
        sel.head - at.from <= lead &&
        !inSource(v.state, at, lead)
      )
        return true;
      return sel.empty && !item.test(line) ? insertTab(v) : changeLevel(true)(v);
    },
    shift: (v) => (v.state.facet(listWriting) && listImeKey() ? false : changeLevel(false)(v)),
  },
  { key: "Mod-]", run: changeLevel(true) },
  { key: "Mod-[", run: changeLevel(false) },
]);

/**
 * Tab in a file opened from outside the vault: the same keys, but a numbered list keeps its numbers
 * as written, since only what is typed changes there (docs/markdown-reader-plan.md, Editing).
 */
export const plainTabKeys = keymap.of([
  {
    key: "Tab",
    run: (v) => {
      const sel = v.state.selection.main;
      const line = v.state.doc.lineAt(sel.head).text;
      return sel.empty && !LIST_ITEM.test(line) ? insertTab(v) : indentMore(v);
    },
    shift: indentLess,
  },
  { key: "Mod-]", run: indentMore },
  { key: "Mod-[", run: indentLess },
]);

/** A markdown mark typed over selected text goes around it instead of replacing it. */
export const wrapSelection = EditorView.inputHandler.of((v, _from, _to, text) => {
  const close = WRAP[text];
  if (!close || v.state.selection.ranges.every((r) => r.empty)) return false;
  v.dispatch(
    v.state.changeByRange((r) =>
      r.empty
        ? {
            changes: { from: r.from, insert: text },
            range: EditorSelection.cursor(r.from + text.length),
          }
        : {
            changes: [
              { from: r.from, insert: text },
              { from: r.to, insert: close },
            ],
            range: EditorSelection.range(r.from + text.length, r.to + text.length),
          },
    ),
    { userEvent: "input.type" },
  );
  return true;
});
