// The selection bar (principles 16 and 18): beside selected text, small buttons for what the keys
// do, so no key is the only way: Copy, Bold, Italic, Link, Highlight, Turn into and Ask about this
// (decided 12 October 2026; Copy back 13 October; Turn into in Code's place and
// Copy's small menu with Copy as plain text, 3 November), each naming its key where it has
// one, and a quiet count of the words and characters selected. Copying is only ever Copy, Cmd-C or
// the browser's menu, never the selection itself, so selecting to replace text never changes the clipboard and private words
// reach it only when you choose. Copy's small menu has Copy for another AI too, with the chatbot
// bridge on (docs/chatbot-bridge-plan.md, 4.1).

import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type EditorState,
  Facet,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { pieceKnown } from "../api.ts";
import { openHandover } from "../handover.ts";
import { keysHere } from "../keysHere.ts";
import { turnSelection, turnSelectionOff } from "./blocks.ts";
import { copiedHtml, copiedText } from "./copy.ts";
import { openLink } from "./focus.ts";
import { toggleMark } from "./keys.ts";
import { linkEdit, linksDrawn } from "./linkEdges.ts";
import { plainText } from "./plainCopy.ts";
import { barQuiet, barQuietField } from "./quietBar.ts";
import { isResting } from "./resting.ts";
import { chosen } from "./stay.ts";
import { TURN_KINDS } from "./turn.ts";

/**
 * How many characters of a selection Ask about this sends: the server's limit (`ABOUT_MAX` in
 * ask-commands.ts). The words go as the user chose them, from any note (docs/private-strictness-plan.md,
 * card 3); only a passage longer than this is cut, at a word.
 */
const ABOUT_CHARS = 4000;

const TOKEN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;

/** Words and characters of some text: Chinese, Japanese and Korean count by character. */
export function countOf(text: string): { words: number; characters: number } {
  let words = 0;
  for (const m of text.matchAll(TOKEN)) if (m[0]) words++;
  return { words, characters: [...text.replace(/[\r\n]/g, "")].length };
}

/**
 * How long a note is, for its header: its words (a Chinese character counts as one, as a selection's
 * count does) and characters, its properties and markdown's marks left out (19 October 2026).
 */
export function noteLength(text: string): { words: number; characters: number } {
  const body = text
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~=`]+/g, "");
  return countOf(body);
}

/** The note this editor shows, the place Keep needs to save an answer to its words privately. */
export const askOrigin = Facet.define<() => string, (() => string) | undefined>({
  combine: (v) => v[0],
});

/**
 * The vault note this editor shows, for Copy for another AI; undefined for a file outside the
 * vault, which Pompom does not copy that way.
 */
export const handoverFrom = Facet.define<
  () => string | undefined,
  (() => string | undefined) | undefined
>({ combine: (v) => v[0] });

/** Why Copy for another AI is off for this selection, or undefined when it is on. */
function handoverOff(v: EditorView): string | undefined {
  if (embeddedSelection(v)) return "It is from another note: copy it from that note";
  if (!v.state.facet(handoverFrom)?.()) return "Only notes in your vault are copied this way";
  return undefined;
}

/**
 * Copy for another AI from the selection (docs/chatbot-bridge-plan.md, 4.1): the sheet, started
 * from these words of the note, offsets as the note's text has them.
 */
function copyForAI(v: EditorView) {
  const path = v.state.facet(handoverFrom)?.();
  const r = v.state.selection.main;
  if (!path || r.empty || handoverOff(v)) return;
  openHandover(
    { selection: { path, from: r.from, to: r.to, selected: v.state.sliceDoc(r.from, r.to) } },
    v.contentDOM,
  );
}

/**
 * The words selected inside a passage embedded from another note, as the page shows them, with
 * that note: the editor's own selection there is the whole `![[…]]` it is drawn from (1
 * November 2026: "Ask about this" quoted the link and counted its characters). Undefined when the
 * selection is not inside one embedded passage.
 */
export function embeddedSelection(
  view: EditorView,
): { text: string; path: string | undefined } | undefined {
  // A passage that holds another note's passage (a private one, or one not drawn yet) may carry
  // words from a note other than its own: it is sent with no place, so Keep counts it as unknown
  // and saves the answer privately (Claude's review of card 1, finding 1).
  const of = (a: HTMLElement, text: string) =>
    text.trim()
      ? {
          text,
          // Never kept because the passage's own note is private now: it may be public later,
          // while the passage it holds stays private (Codex's review of card 1).
          path: a.querySelector(".embed, [data-private]") ? undefined : a.dataset.path,
        }
      : undefined;
  const embedOf = (n: Node) =>
    (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>(".embed");
  // Words chosen inside it, where the page lets the browser select them.
  const sel = view.dom.ownerDocument.getSelection();
  if (sel && !sel.isCollapsed && sel.anchorNode && sel.focusNode) {
    const a = embedOf(sel.anchorNode);
    if (a && a === embedOf(sel.focusNode) && view.contentDOM.contains(a))
      return of(a, sel.toString());
  }
  // The passage selected whole, as a drag over a drawn block selects it: the editor's selection is
  // exactly one `![[…]]`, drawn as that passage.
  const r = view.state.selection.main;
  if (r.empty || !/^!\[\[[^\]\n]+\]\]$/.test(view.state.sliceDoc(r.from, r.to).trim()))
    return undefined;
  const shown = [...view.contentDOM.querySelectorAll<HTMLElement>(".embed")].filter((e) => {
    if (e.parentElement?.closest(".embed")) return false;
    try {
      const at = view.posAtDOM(e);
      return at >= r.from && at <= r.to;
    } catch {
      return false;
    }
  });
  if (shown.length !== 1) return undefined;
  const a = shown[0] as HTMLElement;
  const body = a.querySelector<HTMLElement>(".embed-body");
  return of(a, (body ?? a).innerText.trim());
}

/**
 * Open the bar with the words the user chose and the note they came from: words embedded from another
 * note come from that note, as the page shows them. Any note, private or not, and an opened file:
 * they are the user's words to send (card 3); where they came from tells Keep where to save the answer.
 */
export function askAbout(view: EditorView, text: string): void {
  const embedded = embeddedSelection(view);
  if (embedded) {
    window.dispatchEvent(
      new CustomEvent("pompom-ask", {
        detail: {
          about: askWords(embedded.text),
          ...(embedded.path ? { from: embedded.path } : {}),
        },
      }),
    );
    return;
  }
  const from = view.state.facet(askOrigin)?.();
  window.dispatchEvent(
    new CustomEvent("pompom-ask", {
      detail: { about: askWords(text), ...(from ? { from } : {}) },
    }),
  );
}

/**
 * The words Ask about this sends, as the page shows them: Markdown's marks and a list's or task's
 * mark left out (12 November 2026: the chip showed "- [ ] "), on one line, whole up to
 * ABOUT_CHARS and cut at the last word before it beyond that.
 */
export function askWords(markdown: string): string {
  const text = plainText(markdown)
    .replace(/^[ \t]*(?:• |\d+[.)] )/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= ABOUT_CHARS) return text;
  let end = 0;
  for (const m of text.matchAll(TOKEN)) {
    const after = (m.index ?? 0) + m[0].length;
    if (after > ABOUT_CHARS) break;
    end = after;
  }
  return text.slice(0, end || ABOUT_CHARS).trim();
}

/** `[words]()` with the cursor in the address; an address selected becomes `[](address)`. */
function makeLink(view: EditorView) {
  view.dispatch(webLink(view.state));
}

/**
 * Web link's change: the words in brackets with the cursor in the address, or an address selected
 * as the address with the cursor in the words. With links drawn while writing, the new link shows
 * its source until the cursor leaves it, so what is typed goes where the cursor is
 * (docs/links-drawn-plan.md, 4.10).
 */
export function webLink(state: EditorState): TransactionSpec {
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  const address = /^(https?:\/\/|www\.)\S+$/i.test(text.trim());
  const insert = address ? `[](${text.trim()})` : `[${text}]()`;
  return {
    changes: { from: r.from, to: r.to, insert },
    selection: EditorSelection.cursor(r.from + (address ? 1 : insert.length - 1)),
    userEvent: "input",
    // Pompom's own edit: the rewriter lets it pass whole.
    annotations: linkEdit.of(true),
    ...(state.facet(linksDrawn)
      ? { effects: openLink.of({ from: r.from, to: r.from + insert.length }) }
      : {}),
  };
}

const FENCE = /^([ \t]*)(`{3,}|~{3,})/;
const TICKS = "```";

/**
 * A code block: the lines the selection touches go between ``` fences, or leave the block they
 * fill (22 October 2026: "only adds `, not ```"). One Cmd-Z. Turn into's Code block row.
 */
/** The lines the selection touches, a triple click's ending on the line before. */
function linesOf(state: EditorState) {
  const r = state.selection.main;
  const first = state.doc.lineAt(r.from);
  let last = state.doc.lineAt(r.to);
  if (last.number > first.number && r.to === last.from) last = state.doc.line(last.number - 1);
  return { first, last };
}

/** Whether a line lies in a fenced code block, its fences included. */
function inCode(state: EditorState, at: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); n; n = n.parent)
    if (n.name === "FencedCode") return true;
  return false;
}

/**
 * Why Code block is off: lines inside a code block that are not its whole inside would split it.
 * The whole inside takes its fences away.
 */
function codeBlockOff(state: EditorState): string | undefined {
  const { first, last } = linesOf(state);
  const doc = state.doc;
  const above = first.number > 1 ? doc.line(first.number - 1) : null;
  const below = last.number < doc.lines ? doc.line(last.number + 1) : null;
  const open = above ? FENCE.exec(above.text) : null;
  if (above && open && below && below.text.trim() === (open[2] as string)) return undefined;
  for (let n = first.number; n <= last.number; n++)
    if (inCode(state, doc.line(n).from)) return "Already code";
  return undefined;
}

function toggleCodeBlock(view: EditorView) {
  if (codeBlockOff(view.state)) return;
  const { state } = view;
  const r = state.selection.main;
  const doc = state.doc;
  const first = doc.lineAt(r.from);
  let last = doc.lineAt(r.to);
  // A selection up to the start of the next line (a triple click) ends on the line before.
  if (last.number > first.number && r.to === last.from) last = doc.line(last.number - 1);
  const lead = first.text.length - first.text.trimStart().length;
  // Already a block's whole inside: the fences go.
  const above = first.number > 1 ? doc.line(first.number - 1) : null;
  const below = last.number < doc.lines ? doc.line(last.number + 1) : null;
  const open = above ? FENCE.exec(above.text) : null;
  if (above && open && below && below.text.trim() === (open[2] as string)) {
    view.dispatch({
      changes: [
        { from: above.from, to: first.from },
        { from: last.to, to: below.to },
      ],
      userEvent: "delete",
      annotations: isolateHistory.of("full"),
    });
    return;
  }
  const indent = first.text.slice(0, lead);
  // The note's own line break, so a note written on Windows keeps CRLF throughout.
  const br = state.lineBreak;
  const changes = state.changes([
    { from: first.from, insert: `${indent}${TICKS}${br}` },
    { from: last.to, insert: `${br}${indent}${TICKS}` },
  ]);
  view.dispatch({
    changes,
    selection: EditorSelection.range(changes.mapPos(first.from, 1), changes.mapPos(last.to, -1)),
    userEvent: "input",
    annotations: isolateHistory.of("full"),
  });
}

/** Words a note link can hold: on one line, with none of the marks that end or split one. */
const noteLinkable = (text: string) => text.trim() !== "" && !/[\n[\]|]/.test(text.trim());

/**
 * The selected words as a link to the note of that name, `[[words]]`, the cursor after it. A note
 * not made yet is made by one click on the link (22 October 2026).
 */
function makeNoteLink(view: EditorView) {
  const r = view.state.selection.main;
  const text = view.state.sliceDoc(r.from, r.to);
  if (!noteLinkable(text)) return;
  // Spaces at either end stay outside the brackets, where they were.
  const lead = (/^\s*/.exec(text) as RegExpExecArray)[0];
  const tail = (/\s*$/.exec(text) as RegExpExecArray)[0];
  const insert = `${lead}[[${text.trim()}]]${tail}`;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: EditorSelection.cursor(r.from + insert.length - tail.length),
    userEvent: "input",
  });
}

/** Whether the selection lies within one line, where inline code can hold it. */
function oneLine(state: EditorState): boolean {
  const r = state.selection.main;
  return state.doc.lineAt(r.from).number === state.doc.lineAt(r.to).number;
}

/** The selection copied as plain words: no Markdown marks, links as their words (plainCopy.ts). */
function copyPlain(v: EditorView) {
  void navigator.clipboard.writeText(plainText(copiedText(v.state))).then(
    () => said(v, "Copied"),
    () => said(v, keysHere("Use Cmd-C")),
  );
}

/** A row of one of the bar's small menus: what it is called, why it is off, what it does. */
interface Row {
  label: string;
  /** Its tooltip, when more than its label. */
  says?: string;
  off?: string;
  /** A line above it, setting it apart from the rows before. */
  apart?: boolean;
  run: (v: EditorView) => void;
}

/**
 * Turn into: every kind the block menu's Turn into offers, for the lines the selection touches,
 * each off with its reason where none of them can be that kind; inline code too, for words within
 * one line (its key, Cmd-E, was dropped on 19 October 2026: cursor.ts).
 */
function turnRows(v: EditorView): Row[] {
  const rows: Row[] = TURN_KINDS.map(({ kind, label }) =>
    kind === "code"
      ? {
          label,
          says: "The lines between ``` fences, or out of the code block they fill",
          off: codeBlockOff(v.state),
          run: toggleCodeBlock,
        }
      : {
          label,
          off: turnSelectionOff(v, kind),
          run: (w: EditorView) => void turnSelection(w, kind),
        },
  );
  if (oneLine(v.state))
    rows.push({
      label: "Inline code",
      says: "The words as `code`",
      apart: true,
      run: (w) => void toggleMark("`")(w),
    });
  return rows;
}

/**
 * The selection copied formatted, for Mail or a document: its Markdown as plain text and the HTML
 * cut from the note's render beside it (copy.ts). Where the HTML cannot be cut exactly (just after an
 * edit, before the note is drawn again), the Markdown alone, and the button says so.
 */
function copyFormatted(v: EditorView) {
  const text = copiedText(v.state);
  const html = typeof ClipboardItem !== "undefined" ? copiedHtml(v.state) : null;
  const write = html
    ? navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ])
    : navigator.clipboard.writeText(text);
  void write.then(
    () => said(v, html ? "Copied" : "Copied as Markdown"),
    () => said(v, keysHere("Use Cmd-C")),
  );
}

const copyRows = (v: EditorView): Row[] => [
  {
    label: "Copy formatted",
    says: "With bold, links, lists and tables, for Mail or a document",
    run: copyFormatted,
  },
  {
    label: "Copy as plain text",
    says: "Without Markdown's marks: links as their words, lists as • and 1.",
    run: copyPlain,
  },
  // With the chatbot bridge on: the passage, labelled, to paste into another AI.
  ...(pieceKnown("chatbot-bridge") === true
    ? [
        {
          label: "Copy for another AI…",
          says: "See exactly what will be copied, labelled, to paste into ChatGPT, Claude, Gemini or Copilot",
          off: handoverOff(v),
          run: copyForAI,
        },
      ]
    : []),
];

const ACTIONS: {
  label: string;
  key?: string;
  /** What the button's tooltip says, when more than its label. */
  says?: string;
  run: (v: EditorView) => void;
  /** Shown only for a selection it can act on. */
  fits?: (text: string) => boolean;
  /** Shown at rest, held, over a whole block and in an embedded passage: it changes nothing. */
  still?: boolean;
  /** A small menu instead of an action: its rows, read when it opens. */
  menu?: (v: EditorView) => Row[];
  /** What the button says to a screen reader, when not its words. */
  name?: string;
}[] = [
  {
    label: "Copy",
    key: "Cmd-C",
    still: true,
    // The Markdown as written, as Cmd-C copies it (copy.ts); formatted is in the small menu.
    run: (v) =>
      void navigator.clipboard.writeText(copiedText(v.state)).then(
        () => said(v, "Copied"),
        () => said(v, keysHere("Use Cmd-C")),
      ),
  },
  // Copy's small menu, a narrow caret beside it (3 November 2026): rather than a second Copy.
  {
    label: "▾",
    name: "More ways to copy",
    says: "More ways to copy",
    still: true,
    run: () => {},
    menu: copyRows,
  },
  { label: "Bold", key: "Cmd-B", run: (v) => void toggleMark("**")(v) },
  { label: "Italic", key: "Cmd-I", run: (v) => void toggleMark("*")(v) },
  // Two links, told apart by their words and a mark: [[ for a note, ↗ for an address
  // (22 October 2026).
  {
    label: "Link to note",
    says: "Link to the note of this name: [[ ]]. One click on the link opens it, or makes it",
    run: makeNoteLink,
    fits: noteLinkable,
  },
  {
    label: "Web link",
    says: "Link to a web address: the cursor goes where the address is typed",
    run: makeLink,
  },
  { label: "Highlight", run: (v) => void toggleMark("==")(v) },
  {
    label: "Turn into",
    says: "Turn the lines selected into another kind: a heading, a list, a quote, code",
    run: () => {},
    menu: turnRows,
  },
  {
    label: "Ask about this",
    says: "Ask Pompom about these words: they go with your question when you ask, nothing before",
    still: true,
    run: (v) => {
      const r = v.state.selection.main;
      askAbout(v, v.state.sliceDoc(r.from, r.to));
    },
  },
];

/**
 * Open a small menu under one of the bar's buttons. It closes when a row is taken, on Escape, on a
 * click anywhere else, or with the bar; the text keeps the focus and its selection throughout.
 * Returns how to close it.
 */
function openMenu(view: EditorView, bar: HTMLElement, button: HTMLButtonElement, rows: Row[]) {
  const menu = document.createElement("div");
  menu.className = "sel-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", button.getAttribute("aria-label") ?? button.textContent ?? "");
  const items: HTMLButtonElement[] = [];
  for (const row of rows) {
    if (row.apart)
      menu.append(Object.assign(document.createElement("div"), { className: "sel-menu-line" }));
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.textContent = row.label;
    b.dataset.row = row.label;
    if (row.says) b.title = row.says;
    if (row.off) {
      b.setAttribute("aria-disabled", "true");
      b.classList.add("off");
      b.title = row.off;
    }
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      if (row.off) return;
      close();
      row.run(view);
    });
    items.push(b);
    menu.append(b);
  }
  // Why rows are off, said once under them where you look, not only in a tooltip (rule 12).
  const why = [...new Set(rows.flatMap((r) => (r.off ? [r.off] : [])))];
  if (why.length)
    menu.append(
      Object.assign(document.createElement("p"), {
        className: "sel-menu-why",
        textContent: why.join(". "),
      }),
    );
  // Under its button, inside the bar, so it moves with it; above the bar where the window has no
  // room below, and kept inside the window at either side (Claude review, 7 November 2026).
  menu.style.left = `${button.offsetLeft}px`;
  bar.append(menu);
  const win = view.dom.ownerDocument.defaultView ?? window;
  const box = menu.getBoundingClientRect();
  const barBox = bar.getBoundingClientRect();
  if (box.bottom > win.innerHeight - 8 && barBox.top - box.height - 4 > 8) menu.classList.add("up");
  if (box.right > win.innerWidth - 8)
    menu.style.left = `${Math.max(-barBox.left + 8, button.offsetLeft - (box.right - win.innerWidth + 8))}px`;
  button.setAttribute("aria-expanded", "true");
  const doc = view.dom.ownerDocument;
  // Escape and the arrows are the menu's only while the focus is in the text or the menu: Escape
  // elsewhere (the command bar opened over it) is left alone and closes the menu quietly.
  const ours = () => {
    const a = doc.activeElement;
    return !!a && (view.dom.contains(a) || menu.contains(a) || bar.contains(a));
  };
  const keys = (e: KeyboardEvent) => {
    // An input method's Escape is its own (rule 15).
    if (e.isComposing || e.keyCode === 229) return;
    if (!ours()) {
      close();
      return;
    }
    if (e.key === "Escape") {
      // The menu closes; the note stays as it was, writing or at rest.
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    // Arrows step through the rows when one has the focus (at rest, where the bar's buttons can be
    // reached by Tab; while writing the bar goes when the text loses the focus).
    const at = items.indexOf(doc.activeElement as HTMLButtonElement);
    if (at < 0 || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.key === "ArrowDown" ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  };
  const away = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node) && !button.contains(e.target as Node)) close();
  };
  // The focus gone somewhere else, by Tab or a click: the menu goes too.
  const moved = (e: FocusEvent) => {
    const t = e.target as Node;
    if (!menu.contains(t) && !bar.contains(t) && !view.dom.contains(t)) close();
  };
  doc.addEventListener("keydown", keys, true);
  doc.addEventListener("mousedown", away, true);
  doc.addEventListener("focusin", moved, true);
  let open = true;
  function close() {
    if (!open) return;
    open = false;
    doc.removeEventListener("keydown", keys, true);
    doc.removeEventListener("mousedown", away, true);
    doc.removeEventListener("focusin", moved, true);
    button.removeAttribute("aria-expanded");
    const hadFocus = menu.contains(doc.activeElement);
    menu.remove();
    if (hadFocus) button.focus();
  }
  // Opened by a key on the button: the first row that can be taken has the focus.
  if (doc.activeElement === button) items.find((b) => !b.classList.contains("off"))?.focus();
  return close;
}

/** Say on the Copy button what happened, for a moment. */
function said(v: EditorView, text: string) {
  const b = v.dom.ownerDocument.querySelector<HTMLButtonElement>(".sel-bar [data-act='Copy']");
  if (!b) return;
  b.textContent = text;
  setTimeout(() => {
    if (b.isConnected) b.textContent = "Copy";
  }, 1200);
  if (!isResting(v.state)) v.focus();
}

function barFor(state: EditorState): Tooltip | null {
  const r = state.selection.main;
  if (r.empty) return null;
  const pick = state.field(chosen, false);
  const wholeBlock = !!pick && pick.from === r.from && pick.to === r.to;
  return {
    pos: r.from,
    above: true,
    arrow: false,
    create: (view) => {
      const dom = document.createElement("div");
      dom.className = "sel-bar";
      dom.setAttribute("role", "toolbar");
      dom.setAttribute("aria-label", "Selected text");
      // Words inside a passage embedded from another note: counted and asked about as shown,
      // that note deciding whether they may be sent; nothing there to mark up.
      const embedded = embeddedSelection(view);
      // The one menu open, closed when another opens or the bar goes.
      let closeMenu: (() => void) | undefined;
      for (const a of ACTIONS) {
        // Held or at rest, or over a drawn block selected whole (stay.ts), only what changes
        // nothing: a mark around a block's source would change what it is.
        if (!a.still && (view.state.readOnly || isResting(view.state) || wholeBlock || embedded))
          continue;
        if (a.fits && !a.fits(state.sliceDoc(r.from, r.to))) continue;
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = a.label;
        b.title = a.says ?? (a.key ? `${a.label} (${keysHere(a.key)})` : a.label);
        b.dataset.act = a.name ?? a.label;
        if (a.name) b.setAttribute("aria-label", a.name);
        const menu = a.menu;
        if (menu) {
          b.setAttribute("aria-haspopup", "menu");
          b.classList.add("sel-opens");
          b.addEventListener("mousedown", (e) => e.preventDefault());
          b.addEventListener("click", () => {
            const was = b.getAttribute("aria-expanded") === "true";
            closeMenu?.();
            closeMenu = was ? undefined : openMenu(view, dom, b, menu(view));
          });
          dom.append(b);
          continue;
        }
        // The selection stays: the button never takes the focus from the text.
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", () => a.run(view));
        dom.append(b);
      }
      const { words, characters } = countOf(embedded?.text ?? state.sliceDoc(r.from, r.to));
      const count = document.createElement("span");
      count.className = "sel-count";
      count.textContent = `${words} ${words === 1 ? "word" : "words"} · ${characters} ${
        characters === 1 ? "character" : "characters"
      }`;
      dom.append(count);
      return { dom, destroy: () => closeMenu?.() };
    },
  };
}

/** Whether the text has the focus: the bar shows only while you are in it. */
const focused = StateEffect.define<boolean>();

/**
 * Set again as it was, with nothing else changed: the bar on screen stays. Drawn anew, its button
 * under a pressed mouse would be another one by the time it is let go, and the click lost. Not over
 * an embedded passage, whose own words the bar counts: they can change with no change here.
 */
const sameSelection = (tr: Transaction): boolean =>
  !tr.docChanged &&
  tr.startState.selection.eq(tr.state.selection) &&
  tr.startState.field(chosen, false) === tr.state.field(chosen, false) &&
  !/^\s*!\[\[/.test(tr.state.sliceDoc(tr.state.selection.main.from, tr.state.selection.main.to));

const field = StateField.define<{ on: boolean; quiet: boolean; bar: Tooltip | null }>({
  create: () => ({ on: false, quiet: false, bar: null }),
  update: (v, tr) => {
    let on = v.on;
    for (const e of tr.effects) if (e.is(focused)) on = e.value;
    // Quiet while a right-click on a link settles (quietBar.ts).
    const quiet = barQuiet(tr.state);
    const rested = isResting(tr.state) !== isResting(tr.startState);
    if (on === v.on && quiet === v.quiet && !rested && !tr.docChanged)
      if (!tr.selection || sameSelection(tr)) return v;
    // At rest, a selection shows its bar too: Copy and Ask about this.
    return { on, quiet, bar: !quiet && (on || isResting(tr.state)) ? barFor(tr.state) : null };
  },
  provide: (f) => showTooltip.from(f, (v) => v.bar),
});

export const selectionBar = [
  barQuietField,
  field,
  EditorView.focusChangeEffect.of((_state, on) => focused.of(on)),
];
