// A note's icon, set and removed in the open editor (docs/emoji-plan.md, section 6, "How it is
// written"): one change to the properties block, the `icon:` line changed, added or taken out, or
// the block made when the note has none. One automatic change, undone by one Cmd-Z; made at rest,
// one change at rest. The editor's own save writes the file, so the editor never sees a change it
// did not make. The first line in view keeps its place on screen as lines are added above it.

import { isolateHistory } from "@codemirror/commands";
import { Text } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { plainLines, propertiesAt, withoutBlock } from "@pompom/core/properties-at";
import { iconOf } from "@pompom/emoji";
import { openEmojiPicker } from "./emojiPicker.ts";
import { keepPlace } from "./keep-place.ts";
import { control, isResting } from "./resting.ts";
import { propertiesEnd, propertiesShown } from "./rhythm.ts";

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** The top-level `icon` key's line, its key quoted or not. */
const LINE = /^(?:icon|"icon"|'icon')[ \t]*:.*$/m;

/** The value as YAML writes it: quoted when a plain scalar would read otherwise (`#️⃣` a comment). */
function scalar(icon: string): string {
  return /^[#*&!|>'"%@`\-?:,[\]{}]/.test(icon) ? JSON.stringify(icon) : icon;
}

/** A value that opens a `|` or `>` block: its words are the deeper lines under it. */
const BLOCK_VALUE = /^[ \t]*(?:[&!]\S*[ \t]+)*[|>][-+\d]{0,2}[ \t]*(?:#.*)?$/;

/** The quote a value opens and leaves open at the line's end. */
function openQuote(value: string): '"' | "'" | null {
  const v = value.replace(/^(?:[ \t]|- |[&!]\S*[ \t])+/, "");
  if (/^"(?:[^"\\]|\\.)*\\?$/.test(v)) return '"';
  return /^'(?:[^']|'')*$/.test(v) ? "'" : null;
}

/** Whether a line inside quotes holds the one that closes them. */
const closes = (line: string, quote: '"' | "'") =>
  quote === '"' ? /^(?:[^"\\]|\\.)*"/.test(line) : /^(?:[^']|'')*'(?!')/.test(line);

/**
 * Where the icon's entry ends in the body: its line, and the lines under it that belong to its value
 * (indented, or a list's `- ` items), so a list or block value is replaced whole, never half. A
 * comment under it is the writer's own and stays, but for one between two lines of the value; in a
 * `|` or `>` value, a list's item among them, or inside quotes, a `#` is the value's own word.
 */
function entryEnd(body: string, lineEnd: number, value: string): number {
  let quote = openQuote(value);
  // How far in the line stands that opened a `|` or `>` value, then its first line of words, which
  // every later one is at least as far in as; null outside one.
  let over: number | null = !quote && BLOCK_VALUE.test(value) ? 0 : null;
  let begun = false;
  let end = lineEnd;
  let at = lineEnd;
  for (;;) {
    const next = body.indexOf("\n", at);
    if (next < 0) return end;
    const line = (body.slice(next + 1).split("\n")[0] ?? "").replace(/\r$/, "");
    at = next + 1 + line.length;
    // A blank line inside a block value (`|` with a gap): it belongs if an indented line follows.
    if (/^[ \t]*$/.test(line)) continue;
    const inset = (/^[ \t]*/.exec(line) as RegExpExecArray)[0].length;
    if (over !== null && (begun ? inset < over : inset <= over)) over = null;
    else if (over !== null && !begun) {
      over = inset;
      begun = true;
    }
    const words = quote !== null || over !== null;
    if (!words && /^[ \t]*#/.test(line)) continue;
    if (!/^([ \t]+\S|- |-$)/.test(line)) return end;
    end = at;
    if (quote) {
      if (closes(line, quote)) quote = null;
    } else if (over === null) {
      const item = line.replace(/^[ \t]*(?:- +)*(?:[^\s"'#][^:]*:[ \t]+)?/, "");
      quote = openQuote(item);
      if (!quote && BLOCK_VALUE.test(item)) {
        over = inset;
        begun = false;
      }
    }
  }
}

/**
 * The one change that gives the note `icon` (or none, for null), or null when there is nothing
 * to change or the properties are not plain lines (a `{...}` map: left to be edited by hand).
 * Every other byte of the note stays as written, a comment after the value included.
 */
export function iconEdit(text: string, icon: string | null): TextChange | null {
  const at = propertiesAt(text);
  if (at.kind !== "block") {
    // Properties this cannot read (opened and never closed): nothing goes above them, where a
    // private tag among them would read as words.
    if (icon === null || at.kind !== "none") return null;
    const bom = text.startsWith("\uFEFF") ? 1 : 0;
    const br = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
    return { from: bom, to: bom, insert: `---${br}icon: ${scalar(icon)}${br}---${br}` };
  }
  const br = at.eol;
  const body = text.slice(at.from, at.to).replace(/(?:\r\n|\n|\r)$/, "");
  // A lone CR is no line end to this reader, nor is a line put into an indented map part of it.
  if (/\r(?!\n)/.test(body) || br === "\r" || !plainLines(body)) return null;
  const start = at.from;
  const line = LINE.exec(body);
  const lineText = line ? line[0].replace(/\r$/, "") : "";
  const lineEnd = line ? line.index + lineText.length : 0;
  const end = line ? entryEnd(body, lineEnd, lineText.replace(/^[^:]*:/, "")) : 0;
  // An anchor in the value may be what a tag refers to: taken out, the tag would mean another's, and a
  // private note could read as public. Core's `editIcon` refuses it too.
  if (line && /(?:^|[\s:,[{])&[^\s,[\]{}]/.test(body.slice(line.index, end))) return null;
  if (icon === null) {
    if (!line) return null;
    // An indented comment left under another property, blank lines between or not, could become that
    // one's words.
    if (line.index > 0 && /^(?:\r?\n[ \t]*)*\r?\n[ \t]+#/.test(body.slice(end))) return null;
    // The icon was all the block held: the block goes too, as setting it had made it.
    // Unless the words start with a fence line: kept empty then, so they stay words.
    if (
      line.index === 0 &&
      body.slice(end).replace(/\r$/, "") === "" &&
      withoutBlock(text, at) === text.slice(0, at.start) + text.slice(at.end)
    )
      return { from: at.start, to: at.end, insert: "" };
    const from = start + line.index;
    // The entry and its line break: the one after it, or, as the body's last, the one before.
    const after = text.slice(start + end).match(/^\r?\n/)?.[0] ?? "";
    return end === body.replace(/\r$/, "").length && from > start
      ? { from: from - (text[from - 2] === "\r" ? 2 : 1), to: start + end, insert: "" }
      : { from, to: start + end + after.length, insert: "" };
  }
  const want = `icon: ${scalar(icon)}`;
  if (line) {
    const from = start + line.index;
    // A comment after a one-line value is kept: `icon: 📝 # mine` becomes `icon: 🚀 # mine`.
    const comment =
      end === lineEnd ? (/\s#.*$/.exec(lineText.replace(/^[^:]*:/, ""))?.[0] ?? "") : "";
    const now = lineText.slice(0, lineText.length - comment.length).trimEnd();
    if (end === lineEnd && now === want) return null;
    return { from, to: start + end, insert: `${want}${comment}` };
  }
  // No icon line: added as the block's last line, or as its only line when it is empty.
  return body === ""
    ? { from: start, to: start, insert: `${want}${br}` }
    : { from: start + body.length, to: start + body.length, insert: `${br}${want}` };
}

/**
 * A change worked out on the note's text with `\n` line ends, for the editor: as a string it would be
 * split by the file's own line break only, and a bare `\n` left inside a Windows file's line.
 */
export const inLines = (c: TextChange) => ({ ...c, insert: Text.of(c.insert.split("\n")) });

/** Set or remove the note's icon in the open editor, as one change of its own. */
export function setIcon(view: EditorView, icon: string | null): boolean {
  const change = iconEdit(view.state.doc.toString(), icon);
  if (!change) return false;
  // What is read below keeps its place on screen as lines are added or taken out above it.
  const place = keepPlace(view, change);
  const tr = view.state.update({
    changes: inLines(change),
    // Not "input": typing is kept out of hidden properties (rhythm.ts, keepPropertiesWhole), and
    // this is Pompom's own change to them, which passes like undo.
    userEvent: "icon",
    annotations: [isolateHistory.of("full"), ...(isResting(view.state) ? [control.of(true)] : [])],
  });
  view.dispatch(tr);
  place?.(tr.changes);
  return true;
}

/** The note's icon as its properties hold it, unquoted; undefined when there is none. */
export function iconIn(text: string): string | undefined {
  const at = propertiesAt(text);
  const line = at.kind === "block" ? LINE.exec(text.slice(at.from, at.to)) : null;
  if (!line) return undefined;
  const v = line[0]
    .replace(/^(?:icon|"icon"|'icon')[ \t]*:/, "")
    .replace(/\s#.*$/, "")
    .trim();
  const q = /^"(.*)"$|^'(.*)'$/.exec(v);
  const out = q ? (q[1] ?? q[2] ?? "") : v;
  return out || undefined;
}

/**
 * The picker for the note's icon (the title's button, the note's menu): a choice sets it, and
 * with an icon set, Remove icon at the card's top takes it away. The focus goes back to `back`.
 */
export function pickIcon(view: EditorView, anchor: HTMLElement, back?: HTMLElement) {
  const now = iconIn(view.state.doc.toString());
  void openEmojiPicker({
    view,
    at: 0,
    anchor,
    choose: (e) => setIcon(view, e),
    ...(now ? { remove: { label: "Remove icon", run: () => setIcon(view, null) } } : {}),
    // Without scrolling: picked from the note's menu further down, the place stays where it is.
    ...(back ? { onClose: () => back.isConnected && back.focus({ preventScroll: true }) } : {}),
  });
}

/** The start of a note read for its icon: a properties block longer than this is not read. */
const HEAD = 20000;
/** The icon as drawn: only a value that is one emoji, as core reads it (`iconOf`). */
const iconNow = (view: EditorView) => iconOf(iconIn(view.state.sliceDoc(0, HEAD)));

/**
 * Tells `told` the note's icon when the note opens and whenever it changes: read again only when
 * a change reaches the note's start, so typing in the text below costs nothing.
 */
export function iconWatch(told: (icon: string | undefined) => void) {
  return ViewPlugin.fromClass(
    class {
      icon: string | undefined;
      constructor(view: EditorView) {
        this.icon = iconNow(view);
        told(this.icon);
      }
      update(u: ViewUpdate) {
        if (!u.docChanged) return;
        let near = false;
        u.changes.iterChangedRanges((from) => {
          if (from <= HEAD) near = true;
        });
        if (!near) return;
        const now = iconNow(u.view);
        if (now !== this.icon) {
          this.icon = now;
          told(now);
        }
      }
    },
  );
}

class IconHint extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-icon-hint";
    span.textContent = "An icon is one emoji";
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

/** Where the quiet line goes: the end of an `icon:` line whose value is not one emoji. */
function hintAt(view: EditorView): number | undefined {
  if (!propertiesShown(view.state)) return undefined;
  const end = Math.min(propertiesEnd(view.state), HEAD);
  const head = view.state.sliceDoc(0, end);
  const m = /^(?:icon|"icon"|'icon')[ \t]*:(.*)$/m.exec(head);
  if (!m) return undefined;
  const raw = (m[1] ?? "").replace(/\r$/, "").trim();
  const v = /^"(.*)"$|^'(.*)'$/.exec(raw);
  const value = v ? (v[1] ?? v[2] ?? "") : raw;
  if (!value || iconOf(value)) return undefined;
  const line = view.state.doc.lineAt(m.index);
  // Not while the cursor is on the line: the words are still being typed.
  const at = view.state.selection.main.head;
  if (at >= line.from && at <= line.to) return undefined;
  return line.to;
}

/**
 * With the properties open, a quiet note after an `icon` that is not one emoji (emoji-plan
 * section 6): the note shows no icon, and the property stays as written.
 */
export const iconHint = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.make(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.transactions.length)
        this.decorations = this.make(u.view);
    }
    make(view: EditorView): DecorationSet {
      const at = hintAt(view);
      return at === undefined
        ? Decoration.none
        : Decoration.set([Decoration.widget({ widget: new IconHint(), side: 1 }).range(at)]);
    }
  },
  { decorations: (v) => v.decorations },
);
