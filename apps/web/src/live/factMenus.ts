// The tag and property menus (docs/completion-plan.md, 15.2). After `#` and a letter, where Pompom
// reads a tag, your tags that begin with what was typed, or have a part after `/` that does; in the
// note's properties, while they are open to edit, the keys used before at a line's start, and after
// `key: ` or a list's `- ` the values used before for that key. The rows come from core
// (`tags list`, `properties keys`, `properties values`), the most used first; the keys are the @
// menu's (insert.ts, atKeys): the arrows choose, Tab takes, Enter takes only once the arrows have
// moved. Taking a row asks core again first, with the note's words as they are now, and writes only
// if the row is still given and nothing was typed or moved meanwhile, as one change.

import {
  type Completion,
  type CompletionContext,
  type CompletionSource,
  startCompletion,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { type EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { ADDRESS_ENDS } from "@pompom/core/address-end";
import { inCode } from "./insert.ts";
import { menuRow } from "./menuRows.ts";
import { propertiesEnd, propertiesShown } from "./rhythm.ts";

export interface TagRow {
  tag: string;
  notes?: number;
  private: boolean;
  /** As written in the properties' `tags` list. */
  write: string;
}
export interface KeyRow {
  key: string;
  notes: number;
  /** The key as written before `: `, quoted when it needs to be. */
  write: string;
}
export interface ValueRow {
  value: string;
  kind: string;
  notes: number;
  write: string;
}

/**
 * Where the rows come from: core, for the note being written (`text`, its words now: when a row is
 * taken, so its privacy counts unsaved changes; and with each tag menu, with where the tag being
 * typed is, so a half-typed tag autosaved is not offered back).
 */
export interface FactSource {
  /** At most `limit` rows: the menu's eight, and as many more as it leaves out as already held. */
  tags: (
    start: string,
    limit: number,
    text?: string,
    typing?: { from: number; to: number },
  ) => Promise<TagRow[]>;
  keys: (start: string, limit: number, text?: string) => Promise<KeyRow[]>;
  values: (key: string, start: string, limit: number, text?: string) => Promise<ValueRow[]>;
}

/** At most this many rows in a menu. */
const ROWS = 8;
/** Rows to ask core for, when the menu leaves out `held` of them: never past its cap of 50. */
const asking = (held: number) => Math.min(50, ROWS + held);
/** Typing waits this long before core is asked, so a run of keys asks once. */
const PAUSE_MS = 60;

const pause = () => new Promise((r) => setTimeout(r, PAUSE_MS));
const notesLabel = (n: number) => (n === 1 ? "1 note" : `${n} notes`);
/** The keys whose values the parser reads as tags (parse.ts, TAGS_PROPERTY): in any capitals. */
const TAG_KEYS = /^tags?$/i;

/**
 * A tag being typed before the caret, as the parser reads a tag (remark-obsidian.ts, TAG): `#` at
 * a line's start or after a space, a bracket or a quotation mark, then letters, digits, `_`, `-` or
 * `/`, with a letter among them. A `#` followed by a space is a heading's, and opens nothing.
 */
const TAG_BEFORE = /(?:^|[\s(（“"'])#([\p{L}\p{M}\p{N}_\-/]*)$/u;

/**
 * Writes `insert` over `from`..`to` once core still gives the row for the note as it would be with
 * the row written (so a tag that takes away the private tag being typed is judged as the note it
 * leaves), if nothing was typed, moved or begun in an input method meanwhile. One change, kept
 * apart in the history, so one Cmd-Z takes it back alone.
 */
function takeChecked(
  view: EditorView,
  from: number,
  to: number,
  insert: string,
  still: (text: string) => Promise<boolean>,
  then?: (view: EditorView) => void,
) {
  const doc = view.state.doc;
  const sel = view.state.selection;
  const after = doc.replace(from, to, Text.of(insert.split("\n"))).toString();
  void still(after)
    .catch(() => false)
    .then((ok) => {
      if (!ok || !view.dom.isConnected) return;
      if (view.state.doc !== doc || !view.state.selection.eq(sel)) return;
      if (view.composing || view.compositionStarted) return;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: "input.complete",
        annotations: isolateHistory.of("full"),
      });
      then?.(view);
    });
}

/** The tag menu after `#` (15.2). */
export function tagCompletion(source: FactSource): CompletionSource {
  return async (ctx: CompletionContext) => {
    if (ctx.view?.composing) return null;
    const m = ctx.matchBefore(TAG_BEFORE);
    if (!m) return null;
    const hash = m.text.lastIndexOf("#");
    const typed = m.text.slice(hash + 1);
    // As the parser reads a tag: a letter among its characters, and not begun with `/`.
    if (!/\p{L}/u.test(typed) || typed.startsWith("/")) return null;
    // In the properties `#` begins a comment; their own menus are below.
    if (ctx.pos < propertiesEnd(ctx.state) || inCode(ctx.state, ctx.pos)) return null;
    if (inLinkOrAddress(ctx.state, ctx.pos)) return null;
    await pause();
    if (ctx.aborted) return null;
    const from = m.from + hash + 1;
    // The note's words as written, and where the tag being typed is in them: its privacy is these
    // words', and core leaves the tag out of what it counts for this note, whose saved copy may
    // hold it half typed (autosaved while thinking).
    const rows = await source
      .tags(typed, ROWS, ctx.state.doc.toString(), { from: from - 1, to: ctx.pos })
      .catch(() => [] as TagRow[]);
    if (ctx.aborted || !rows.length) return null;
    return {
      from,
      filter: false,
      options: rows.slice(0, ROWS).map((r) =>
        menuRow(
          {
            label: r.tag,
            detail: r.private
              ? "makes this note private"
              : r.notes !== undefined
                ? notesLabel(r.notes)
                : "",
            type: r.private ? "pp-tag-private" : "pp-tag",
            apply: (view: EditorView, _c: Completion, f: number, to: number) =>
              takeChecked(view, f, to, r.tag, async (text) =>
                (await source.tags(typed, ROWS, text)).some((g) => g.tag === r.tag),
              ),
          },
          { tab: true },
        ),
      ),
    };
  };
}

const IN_ADDRESS = new RegExp(`<https?://[^\\s<>]*$|(?:https?://|www\\.)[^\\s${ADDRESS_ENDS}]*$`);

/** Whether the caret is in a link or a web address, where `#` is part of it. */
function inLinkOrAddress(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  // Inside a link's words `[...` or `[[...` not yet closed (the parser reads no tag there), a
  // `](...` link's address, or a bare address.
  if (/(?<!\\)\[[^\]]*$/.test(before)) return true;
  if (/\]\([^)]*$/.test(before)) return true;
  if (IN_ADDRESS.test(before)) return true;
  return false;
}

/** Where the caret is in the properties: a key being typed, or a value after a key or a `- `. */
type InProps =
  | { kind: "key"; from: number; start: string; have: Set<string> }
  | { kind: "value"; key: string; from: number; start: string; have: Set<string> };

/**
 * Reads the properties' line the caret is at the end of, while they are open to edit: a key at a
 * line's start (no indent, no colon yet), a value after `key: `, or a list item `  - ` under a key.
 * A value already quoted or in brackets, or holding a comment, is the YAML's own, and opens nothing.
 */
export function inProperties(state: EditorState, pos: number): InProps | undefined {
  const end = propertiesEnd(state);
  if (!end || pos >= end) return undefined;
  const line = state.doc.lineAt(pos);
  if (line.number === 1 || pos !== line.to) return undefined;
  const closing = state.doc.lineAt(end - 1);
  if (line.number >= closing.number && /^---/.test(line.text)) return undefined;
  const text = line.text;
  const lines: string[] = [];
  for (let n = 2; n < state.doc.lineAt(end - 1).number; n++) lines.push(state.doc.line(n).text);
  const keysHeld = new Set(
    lines
      .map((l) => /^([^\s#:-][^:]*):/.exec(l)?.[1])
      .filter((k): k is string => !!k)
      .map(unquote),
  );
  const plain = (v: string) => !/^["'[{|>&*!%@`]/.test(v) && !/\s#/.test(v);
  const keyed = /^([^\s#:-][^:]*):( +)(.*)$/.exec(text);
  if (keyed) {
    const [, key = "", , start = ""] = keyed;
    if (!plain(start)) return undefined;
    return {
      kind: "value",
      key: unquote(key),
      from: line.to - start.length,
      start,
      have: new Set(),
    };
  }
  const item = /^(\s*)- (.*)$/.exec(text);
  if (item) {
    const start = item[2] ?? "";
    if (!plain(start)) return undefined;
    // The key the list is under, and the values it already holds.
    const have = new Set<string>();
    for (let n = line.number - 1; n > 1; n--) {
      const l = state.doc.line(n).text;
      const above = /^\s*- (.*)$/.exec(l);
      if (above) {
        have.add(unquote(above[1] ?? ""));
        continue;
      }
      const k = /^([^\s#:-][^:]*):\s*$/.exec(l);
      if (!k) return undefined;
      for (let a = line.number + 1; a < closing.number; a++) {
        const below = /^\s*- (.*)$/.exec(state.doc.line(a).text);
        if (!below) break;
        have.add(unquote(below[1] ?? ""));
      }
      return { kind: "value", key: unquote(k[1] ?? ""), from: line.to - start.length, start, have };
    }
    return undefined;
  }
  if (/^[\p{L}\p{N}_][^:#]*$/u.test(text))
    return { kind: "key", from: line.from, start: text, have: keysHeld };
  return undefined;
}

/** A key or value as YAML reads it from one line: quotes taken off, a double-quoted one's escapes read. */
function unquote(v: string): string {
  const t = v.trim();
  if (/^".*"$/.test(t))
    try {
      return JSON.parse(t) as string;
    } catch {
      return t.slice(1, -1);
    }
  return t.replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
}

/** The keys and values menus in the properties (15.2). */
export function propertyCompletion(source: FactSource): CompletionSource {
  return async (ctx: CompletionContext) => {
    if (ctx.view?.composing) return null;
    if (!propertiesShown(ctx.state)) return null;
    const at = inProperties(ctx.state, ctx.pos);
    if (!at) return null;
    // A value menu opens after `key: ` on its own; a key's needs a letter typed first.
    if (at.kind === "key" && at.start === "" && !ctx.explicit) return null;
    await pause();
    if (ctx.aborted) return null;
    if (at.kind === "key") {
      const rows = (
        await source.keys(at.start, asking(at.have.size)).catch(() => [] as KeyRow[])
      ).filter((r) => !at.have.has(r.key) || r.key === at.start);
      if (ctx.aborted || !rows.length) return null;
      return {
        from: at.from,
        filter: false,
        options: rows.slice(0, ROWS).map((r) =>
          menuRow(
            {
              label: r.key,
              detail: notesLabel(r.notes),
              type: "pp-key",
              apply: (view: EditorView, _c: Completion, f: number, to: number) =>
                takeChecked(
                  view,
                  f,
                  to,
                  `${r.write}: `,
                  async (text) =>
                    (await source.keys(at.start, asking(at.have.size), text)).some(
                      (g) => g.key === r.key,
                    ),
                  // The values used before for it, at once.
                  (v) => startCompletion(v),
                ),
            },
            { tab: true },
          ),
        ),
      };
    }
    const tagsKey = TAG_KEYS.test(at.key);
    const rows: { label: string; write: string; detail: string; type: string; notes?: number }[] =
      tagsKey
        ? (
            await source
              .tags(at.start.replace(/^#/, ""), asking(at.have.size))
              .catch(() => [] as TagRow[])
          ).map((t) => ({
            label: t.tag,
            write: t.write,
            detail: t.private
              ? "makes this note private"
              : t.notes !== undefined
                ? notesLabel(t.notes)
                : "",
            type: t.private ? "pp-tag-private" : "pp-tag",
          }))
        : (
            await source
              .values(at.key, at.start, asking(at.have.size))
              .catch(() => [] as ValueRow[])
          ).map((v) => ({
            label: v.value,
            write: v.write,
            detail: notesLabel(v.notes),
            type: "pp-text",
            notes: v.notes,
          }));
    const offered = rows.filter((r) => !at.have.has(r.label));
    if (ctx.aborted || !offered.length) return null;
    // Opened on its own after `key: `, the menu waits for a value used in two notes or more: a key
    // whose every value is its note's own (a title, a date) offers nothing until a letter is typed.
    if (at.start === "" && !ctx.explicit && !tagsKey && !offered.some((r) => (r.notes ?? 0) >= 2))
      return null;
    return {
      from: at.from,
      filter: false,
      options: offered.slice(0, ROWS).map((r) =>
        menuRow(
          {
            label: r.label,
            detail: r.detail,
            type: r.type,
            apply: (view: EditorView, _c: Completion, f: number, to: number) =>
              takeChecked(view, f, to, r.write, async (text) =>
                tagsKey
                  ? (
                      await source.tags(at.start.replace(/^#/, ""), asking(at.have.size), text)
                    ).some((g) => g.tag === r.label)
                  : (await source.values(at.key, at.start, asking(at.have.size), text)).some(
                      (g) => g.value === r.label && g.write === r.write,
                    ),
              ),
          },
          { tab: true },
        ),
      ),
    };
  };
}
