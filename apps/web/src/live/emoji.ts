// Emoji in the source lines (docs/emoji-plan.md, section 5): each emoji sequence in a `pp-emoji`
// mark, the same class the render gives the blocks drawn at rest, so a block keeps its height and
// line tops as the caret enters and leaves it. Visible lines only; never inside code;
// nothing recomputed while an input method composes, so nothing is redrawn under it.
import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  closeCompletion,
  completionStatus,
  selectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, MapMode, Prec, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  MatchDecorator,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { type EmojiData, loadEmoji } from "@pompom/emoji";
import { loadEmojiUse, toneNow } from "./emojiStore.ts";
import { showEmojiUnfetched } from "./emojiUnfetched.ts";
import { tabRows } from "./menuRows.ts";
import { propertiesEnd } from "./rhythm.ts";

/** Unicode's recommended emoji sequences; a lone ❤ without the selector stays text, as in the render. */
const V_FLAG: string = "gv";
const RGI_EMOJI = new RegExp("\\p{RGI_Emoji}", V_FLAG);

const MARK = Decoration.mark({ class: "pp-emoji" });

/** Syntax nodes whose text keeps its own font, as `code` does in the render. */
const KEEPS_FONT = /^(InlineCode|FencedCode|CodeBlock|CodeText|CommentBlock|Comment)$/;

const decorator = new MatchDecorator({
  regexp: RGI_EMOJI,
  decorate(add, from, to, _match, view) {
    let inCode = false;
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (n) => {
        if (KEEPS_FONT.test(n.name)) inCode = true;
        return !inCode;
      },
    });
    if (!inCode) add(from, to, MARK);
  },
});

export const emojiMarks = ViewPlugin.fromClass(
  class {
    deco: DecorationSet;
    /** An input method composed meanwhile: marks are made afresh once it is done. */
    stale = false;
    constructor(view: ViewUpdate["view"]) {
      this.deco = decorator.createDeco(view);
    }
    update(u: ViewUpdate) {
      if (u.view.composing) {
        // Carried along with the text, never worked out again while composing.
        this.deco = this.deco.map(u.changes);
        this.stale ||= u.docChanged || u.viewportChanged;
        return;
      }
      if (this.stale) {
        this.stale = false;
        this.deco = decorator.createDeco(u.view);
        return;
      }
      this.deco = decorator.updateDeco(u, this.deco);
    }
  },
  { decorations: (p) => p.deco },
);

// ---------------------------------------------------------------------------------------------
// The `:` menu (docs/emoji-plan.md, section 3).

/** The table, once loaded; asked for when the browser is idle after the first screen. */
let table: EmojiData | undefined;
let asked: Promise<EmojiData> | undefined;
/** How many times the table has been asked for: one more try after a failure, then the answer kept. */
let tries = 0;
function ask(): Promise<EmojiData> {
  if (!asked) {
    tries++;
    const p: Promise<EmojiData> = loadEmoji().then(
      (d) => {
        table = d;
        void measure(d);
        return d;
      },
      (e: unknown) => {
        if (asked === p && tries < 2) asked = undefined;
        throw e;
      },
    );
    asked = p;
  }
  return asked;
}
/**
 * The table, for a use (letters after a colon, the picker); `loadEmojiWhenIdle` fetches it ahead.
 * A failed fetch is asked once more, by the use that meets it, and the second failure is kept for
 * the page's life, so letters never ask once each. Today that one more try reaches nothing: Chromium
 * and WebKit keep a module they could not fetch and answer a second `import()` of it at once, with
 * no request (test 9d5, 5 December 2026). It is harmless (one rejected import) and helps only if an
 * engine starts fetching a failed module again; 9d5 says so when it does. A use then shows the line
 * that says to reload (emojiUnfetched.ts); after an update, Vite's preloadError has already asked
 * for the new build (api.ts). A real retry (the table as JSON by fetch(), or import() with a fresh
 * query) is for after Day 0 (docs/emoji-plan.md, Later). Review I2, 4 and 5 December 2026.
 */
export function emojiTable(): Promise<EmojiData> {
  return ask().catch(() => ask());
}
/** The skin tone chosen, 0 for none: `emoji_skin_tone` in pompom.yaml (section 4). */
export const emojiTone = () => toneNow();

/**
 * The newest Unicode Emoji version this machine draws (section 2): an older Mac draws a new single
 * emoji as a box and a new joined sequence as its parts side by side. One sample of each version is
 * drawn once on a hidden canvas: drawn in colour and no wider than a known emoji means drawn.
 * Undefined until measured, and where nothing can be measured.
 */
let drawable: number | undefined;
export const drawableUpTo = () => drawable;
const STACK = '"Apple Color Emoji", "Pompom Emoji", "Segoe UI Emoji", "Noto Color Emoji"';
async function measure(d: EmojiData) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return;
    const versions = [...new Set(d.all.map((e) => e.version))]
      .filter((v) => v >= 13)
      .sort((a, b) => a - b);
    const samples = versions.map((v) => {
      const of = d.all.filter((e) => e.version === v);
      // A single character where there is one: its box is the clearest sign.
      return {
        v,
        e: (of.find((e) => [...e.emoji.replace(/\uFE0F/g, "")].length === 1) ?? of[0])?.emoji,
      };
    });
    if (document.fonts?.load)
      await Promise.all(
        samples.map((s) => (s.e ? document.fonts.load(`32px ${STACK}`, s.e) : null)),
      );
    g.font = `32px ${STACK}`;
    const ref = g.measureText("😀").width;
    const coloured = (s: string) => {
      g.clearRect(0, 0, 64, 64);
      g.fillStyle = "#000";
      g.textBaseline = "top";
      g.fillText(s, 0, 8);
      const px = g.getImageData(0, 0, 64, 64).data;
      for (let i = 0; i < px.length; i += 4)
        if ((px[i + 3] as number) > 0 && (px[i] !== px[i + 1] || px[i + 1] !== px[i + 2]))
          return true;
      return false;
    };
    let ok = 12.1;
    for (const s of samples) {
      if (!s.e) continue;
      if (g.measureText(s.e).width > ref * 1.4 || !coloured(s.e)) break;
      ok = s.v;
    }
    drawable = ok;
  } catch {
    // Not measured: every version is offered.
  }
}

export function loadEmojiWhenIdle() {
  const w = window as Window & { requestIdleCallback?: (f: () => void) => number };
  const go = () => {
    // Fetched ahead when idle; a failure here is not the page's error. The next use asks once more,
    // which today the browser answers from its kept failure (emojiTable).
    ask().catch(() => {});
    void loadEmojiUse();
  };
  if (w.requestIdleCallback) w.requestIdleCallback(go);
  else setTimeout(go, 2000);
}

const HAN_CHAR = /\p{Script=Han}/u;
/** A Chinese, Japanese or Korean character: after one, only a Latin name opens the menu (card 5b). */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** What may come before the colon: nothing (after list or quote marks), a space, an opening bracket. */
const OPENS_AFTER = /^[ \t([（]$/;
/** The name: a letter, digit, `+` or Chinese character first, then those or `_` and `-`. */
const NAME = /^[A-Za-z0-9+\p{Script=Han}][A-Za-z0-9_+\-\p{Script=Han}]*$/u;
/** Where the colon starts no name: link targets, raw HTML, addresses, code. */
const CLOSED_NODES = new Set([
  "InlineCode",
  "FencedCode",
  "CodeBlock",
  "CodeText",
  "URL",
  "Autolink",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
]);

export interface Trigger {
  /** Where the colon is. */
  from: number;
  /** The name typed after it, so far. */
  name: string;
}

/**
 * The `:` trigger the caret is at the end of, if any: one shared rule for the menu, the ghost and
 * the fix as you type (assist.ts), so a word inside a trigger is never completed or fixed.
 */
export function triggerAt(state: EditorState, pos: number): Trigger | null {
  const line = state.doc.lineAt(pos);
  const before = state.sliceDoc(line.from, pos);
  const m = /:([^\s:]*)$/.exec(before);
  if (!m) return null;
  const name = m[1] as string;
  if (!NAME.test(name)) return null;
  const han = HAN_CHAR.test(name);
  if (han ? [...name].length < 1 : name.length < 2) return null;
  const at = before.length - name.length - 1;
  const prev = before.slice(0, at);
  const last = [...prev].at(-1) ?? "";
  // The line's start: after any list, task or quote marks.
  const lineStart = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|>\s*)*$/.test(prev);
  if (!lineStart && !OPENS_AFTER.test(last)) {
    if (!CJK.test(last) || han) return null;
  }
  const from = line.from + at;
  if (from < propertiesEnd(state)) return null;
  // Inside an open `[[` on this line, or a table's delimiter row.
  if (prev.lastIndexOf("[[") > prev.lastIndexOf("]]")) return null;
  if (/^\s*\|?[\s:|-]*$/.test(line.text) && line.text.includes("|")) return null;
  for (let n = syntaxTree(state).resolveInner(from, 1); n; n = n.parent as typeof n)
    if (CLOSED_NODES.has(n.name)) return null;
  // Maths between dollar signs on this line.
  if (((prev.match(/(?<!\\)\$/g) ?? []).length & 1) === 1) return null;
  return { from, name };
}

/** Where Escape closed the menu: it stays closed for that trigger until the trigger is left. */
const dismiss = StateEffect.define<number>();
const dismissed = StateField.define<number | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(dismiss)) return e.value;
    if (v === null) return v;
    const at = tr.changes.mapPos(v, 1, MapMode.TrackDel);
    if (at === null) return null;
    // Left: a new trigger, or the caret elsewhere.
    const t = triggerAt(tr.state, tr.state.selection.main.head);
    return t && t.from === at ? at : null;
  },
});

/** The emoji rows: Enter and Tab take one at once. */
const emojiRows = new WeakSet<Completion>();

export interface EmojiMenuOptions {
  /** The skin tone chosen (section 4), 0 for none. */
  tone: () => number;
  /** Your own use of each emoji, for the order within a tier (step 6). */
  use?: (emoji: string) => number;
  /** The newest Unicode Emoji version this machine draws. */
  upTo?: () => number | undefined;
}

export function emojiSource(o: EmojiMenuOptions): CompletionSource {
  return (ctx: CompletionContext): CompletionResult | null => {
    if (ctx.view?.composing) return null;
    const t = triggerAt(ctx.state, ctx.pos);
    if (!t || ctx.state.field(dismissed, false) === t.from) return null;
    if (!table) {
      // Until it arrives the menu simply does not open; once it does, it opens where it is wanted.
      const view = ctx.view;
      const from = t.from;
      emojiTable().then(
        () => {
          if (view && triggerAt(view.state, view.state.selection.main.head)) startCompletion(view);
        },
        // Not fetched: the line that says to reload, in the menu's place, once for this colon
        // (rule 12: never a menu that silently does not open). The colon is then dismissed as
        // Escape dismisses a menu, so letters after it do not show the line again, while a colon
        // typed anew (after deleting back past it, or Cmd-Z) shows it again (review N1).
        () => {
          if (!view?.dom.isConnected) return;
          const now = triggerAt(view.state, view.state.selection.main.head);
          if (!now || now.from !== from || view.state.field(dismissed, false) === from) return;
          view.dispatch({ effects: dismiss.of(from) });
          showEmojiUnfetched({ view, at: from });
        },
      );
      return null;
    }
    const upTo = o.upTo?.();
    const found = table.search(t.name, {
      limit: 8,
      ...(o.use ? { use: o.use } : {}),
      ...(upTo !== undefined ? { upTo } : {}),
    });
    if (!found.length) return null;
    const tone = o.tone();
    const han = HAN_CHAR.test(t.name);
    const data = table;
    return {
      from: t.from,
      filter: false,
      options: found.map((e) => {
        const char = data.withTone(e, tone);
        const c: Completion & { emoji: string } = {
          label: `:${t.name}`,
          displayLabel: e.name,
          // The Chinese name only when the query is Chinese (12 November 2026); else the short name.
          detail: (han && e.zhName) || (e.shortNames[0] ? `:${e.shortNames[0]}:` : ""),
          type: "pp-emoji",
          emoji: char,
          apply: (view, _c, from, to) => {
            view.dispatch({
              changes: { from, to, insert: char },
              selection: { anchor: from + char.length },
              userEvent: "input.complete",
            });
          },
        };
        emojiRows.add(c);
        tabRows.add(c);
        return c;
      }),
    };
  };
}

/** The emoji a row puts in, for its icon (menuIcons.ts). */
export function rowEmoji(c: Completion): string | undefined {
  return emojiRows.has(c) ? (c as Completion & { emoji?: string }).emoji : undefined;
}

/**
 * Escape closes the menu and leaves the text as typed, before Escape's other meanings; the closing
 * colon of an exact short name puts its emoji in at once, as a step of its own in the history, so
 * one Cmd-Z gives back `:rocket:` as typed (card 4).
 */
export const emojiKeys = [
  dismissed,
  Prec.highest(
    keymap.of([
      {
        key: "Escape",
        run(view) {
          const c = selectedCompletion(view.state);
          if (!c || !emojiRows.has(c) || completionStatus(view.state) !== "active") return false;
          const t = triggerAt(view.state, view.state.selection.main.head);
          closeCompletion(view);
          if (t) view.dispatch({ effects: dismiss.of(t.from) });
          return true;
        },
      },
    ]),
  ),
  EditorView.inputHandler.of((view, from, to, text) => {
    if (text !== ":" || from !== to || view.composing || !table) return false;
    const c = selectedCompletion(view.state);
    if (!c || !emojiRows.has(c) || completionStatus(view.state) !== "active") return false;
    const t = triggerAt(view.state, from);
    if (!t || t.from + 1 + t.name.length !== from) return false;
    const e = table.all.find((x) => x.shortNames.includes(t.name));
    if (!e) return false;
    // The tone the row showed, when the row is that emoji.
    const shown = (c as Completion & { emoji: string }).emoji;
    const char = table.byChar(shown) === e ? shown : e.emoji;
    // The colon as typed, then the emoji in its place, a step of its own.
    view.dispatch({
      changes: { from, insert: ":" },
      selection: { anchor: from + 1 },
      userEvent: "input.type",
    });
    view.dispatch({
      changes: { from: t.from, to: from + 1, insert: char },
      selection: { anchor: t.from + char.length },
      userEvent: "input.complete",
      annotations: isolateHistory.of("full"),
    });
    closeCompletion(view);
    return true;
  }),
];
