// Find and replace in the note (docs/one-page-plan.md, 2.5; docs/find-replace-plan.md): the
// browser's own find sees only the lines the editor has drawn, so Pompom has its own, a small bar
// under the title, opened by Cmd-F, at rest and while writing. It matches the words as they are
// shown, not the source: a link's words and not its address, the words in tables and callouts, from
// the render map's runs of text; Chinese as plain text. A match inside a block drawn whole is marked
// inside the drawing. Enter and Shift-Enter go from match to match, Escape closes the bar.
//
// Replace (plan 4.1 and 4.3): a Replace button before the arrows (a chevron before the field until
// 22 November 2026) shows a second line with the replacement
// field, Replace and Replace all; Cmd-Option-F opens the bar with it. Three switches inside the
// field (Match case, Whole words, Pattern) stay as set while Pompom is open. Replacing loads core's
// checked replacing (`@pompom/core/find/replace`) only when used, and makes each Replace and each
// Replace all one undo step; a pattern runs in a Web Worker within one limit (findPattern.ts).

import { isolateHistory, undo } from "@codemirror/commands";
import {
  type EditorState,
  type Extension,
  MapMode,
  StateEffect,
  StateField,
  type Text,
  type TransactionSpec,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  type Panel,
  showPanel,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import {
  expandReplacement,
  type FindOptions,
  findInSegments,
  type LeftReason,
  type Match,
  matchText,
  placeMatch,
  type Segment,
  type ShownRun,
  segmentsOf,
  wholeAt,
} from "@pompom/core/find";
import { pieceKnown, pieceOn } from "../api.ts";
import { sheetOpen } from "../handover.ts";
import { keysHere } from "../keysHere.ts";
import { changeIndex } from "./changeIndex.ts";
import { cursorField, setCursor } from "./cursorState.ts";
import { renderMap, wholeRanges } from "./drawn.ts";
import { type PatternHit, runPattern } from "./findPattern.ts";
import { plan as planIn, readAhead } from "./findReplaceRunner.ts";
import { renderNow } from "./focus.ts";
import { control, focusOwner, isResting } from "./resting.ts";
import { inTitleLine, noteTitle, titleHeld, titleLine } from "./rhythm.ts";
import { echoRuns, openBlock } from "./stay.ts";

/**
 * What the Title field lights for the bar (docs/links-drawn-plan.md, card T): matches in a first line
 * that repeats the title are shown in the field, since the line itself is folded. Its words, the
 * switches, and which of the field's matches is current (-1 for none); null to light nothing.
 */
export interface TitleFind {
  /** The note's title the matches are in, so another title never lights them. */
  title: string;
  /** Where in the title, as the field shows it. */
  ranges: { from: number; to: number }[];
  current: number;
}
export const TITLE_FIND = "pompom-title-find";

/** Open with a query (and which match is current), or close (null). */
export const setFind = StateEffect.define<{ query: string; current: number } | null>();

/** How the words are matched: the bar's three switches. */
interface Toggles {
  matchCase: boolean;
  wholeWords: boolean;
  pattern: boolean;
}

/**
 * The switches stay as set while Pompom is open and start off each time it starts (plan 4.1): a
 * pattern left on by accident never changes what a later search means, and no setting is added.
 */
let toggles: Toggles = { matchCase: false, wholeWords: false, pattern: false };
/** The switches changed: searched again. */
const setToggles = StateEffect.define<Toggles>();

/** A match on the bar, in the editor's positions. */
interface BarMatch {
  from: number;
  to: number;
  /** Found and counted, never replaced (a tag, a note's name, across formatting). */
  left?: LeftReason;
  /** A pattern's: the words it matched, and its groups, for the preview. */
  shown?: string;
  groups?: (string | undefined)[];
}

interface Find {
  query: string;
  current: number;
  matches: BarMatch[];
  /** The matches were found in the note as it is now (not carried through typing since). */
  fresh: boolean;
  /** A pattern is being matched. */
  searching: boolean;
  /** Why a pattern found nothing it could show ("This pattern finds too much"). */
  problem?: string;
  /** After a replacement: the current match is the first at or after this place. */
  after?: number;
}

/** A pattern's answer, for the note as it was when asked. */
const patternFound = StateEffect.define<{
  doc: Text;
  query: string;
  matches: BarMatch[];
  problem?: string;
}>();

/** After a replacement, the next match to go to is the first from here (in the new text). */
const goAfter = StateEffect.define<number>();

/** A title line's words, after its marks (`# ` and a closing `#`s run left out). */
const TITLE_WORDS = /^\uFEFF?#\s+(.*?)(?=(?:\s+#+)?\s*$)/;

/**
 * The matches in a first line that repeats the title (card T) are found and counted but never
 * replaced here: the title is renamed in the Title field, and replacing its words would unfold the
 * line and part the file from its name.
 */
function leaveTitle(state: EditorState, matches: BarMatch[]): BarMatch[] {
  const t = titleLine(state);
  if (!t) return matches;
  return matches.map((m) =>
    inTitleLine(t, m.from, m.to) && !m.left ? { ...m, left: "name" as const } : m,
  );
}

/** A code block's fence, in a quote or a list item too. */
const FENCE = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:```|~~~)/;

/** How long typing pauses before the note is searched again. */
const RESEARCH_MS = 300;
/** How long the keys must pause before the replace worker reads the note ahead. */
const AHEAD_MS = 400;

/** Search again, the note having changed (a pause after typing, docs/find-replace-plan.md 4.2). */
const research = StateEffect.define<null>();

/**
 * The note's shown words, as segments, in the editor's positions: its paragraphs, headings and
 * tables as last rendered, a line or a cell at a time; code as written, without its fences. A
 * block changed since the last render is not searched until it is rendered again (asked for as
 * the bar's words change), so markup is never found as words (docs/find-replace-plan.md, 4.2).
 */
function shownSegments(state: EditorState): Segment[] {
  const blocks = state.field(renderMap, false) ?? [];
  const runs: ShownRun[] = [];
  let coveredTo = -1;
  for (const b of blocks) {
    if (b.from < coveredTo) continue;
    if (
      b.fresh &&
      b.runs &&
      (b.kind === "paragraph" || b.kind === "heading" || b.kind === "table")
    ) {
      // Moved with the text since it was rendered (an edit above it): its runs move as much.
      const by = b.from - b.origin;
      b.runs.forEach((r, i) => {
        runs.push(by || i === 0 ? { ...r, at: r.at + by, ...(i === 0 ? { seg: true } : {}) } : r);
      });
      coveredTo = b.to;
    } else if (b.kind === "code") {
      // As written, changed or not: its lines inside the fences, each a segment, one character
      // for one, after a quote's marks.
      const first = state.doc.lineAt(b.from);
      const last = state.doc.lineAt(Math.max(b.from, b.to - 1));
      const fenced = FENCE.test(first.text);
      for (let n = first.number + (fenced ? 1 : 0); n <= last.number; n++) {
        const line = state.doc.line(n);
        if (fenced && n === last.number && n > first.number && FENCE.test(line.text)) break;
        const marks = /^(?:[ \t]*>[ \t]?)*/.exec(line.text)?.[0].length ?? 0;
        runs.push({ at: line.from + marks, text: line.text.slice(marks), seg: true, code: true });
      }
      coveredTo = b.to;
    }
  }
  return segmentsOf(runs);
}

const options = (t: Toggles): FindOptions => ({
  matchCase: t.matchCase,
  wholeWords: t.wholeWords,
});

/** Where plain words are found in what the note shows, in the text's positions. */
function matchesOf(state: EditorState, query: string): BarMatch[] {
  if (!query.trim()) return [];
  return findInSegments(shownSegments(state), query, options(toggles));
}

/** A pattern's hits in the bar's segments, as the bar's matches. */
function placeHits(
  segments: readonly Segment[],
  hits: readonly { segment: number; from: number; to: number; groups?: (string | undefined)[] }[],
): BarMatch[] {
  const out: BarMatch[] = [];
  for (const h of hits) {
    const s = segments[h.segment];
    if (!s) continue;
    // Whole words is Pompom's own test, never JavaScript's `\b` (plan 4.2).
    if (toggles.wholeWords && !wholeAt(s.text, h.from, h.to)) continue;
    const m = placeMatch(s, h.from, h.to);
    if (!m) continue;
    out.push({
      from: m.from,
      to: m.to,
      ...(m.left ? { left: m.left } : {}),
      shown: s.text.slice(h.from, h.to),
      ...(h.groups ? { groups: h.groups } : {}),
    });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Whether a block the bar searches has changed since it was last rendered. */
const staleText = (state: EditorState) =>
  (state.field(renderMap, false) ?? []).some(
    (b) => !b.fresh && (b.kind === "paragraph" || b.kind === "heading" || b.kind === "table"),
  );

/** Which match is current: the one asked for, or the first at or after a place. */
function currentOf(matches: readonly BarMatch[], current: number, after?: number): number {
  if (!matches.length) return 0;
  if (after !== undefined) {
    const i = matches.findIndex((m) => m.from >= after);
    return i < 0 ? 0 : i;
  }
  return Math.min(current, matches.length - 1);
}

/**
 * Searched afresh: plain words at once; a pattern is marked as being searched, and asked of its
 * worker by the plugin below. A place to go to after a replacement is used once and let go.
 */
function searched(state: EditorState, query: string, current: number, after?: number): Find {
  if (toggles.pattern && query) {
    return {
      query,
      current,
      matches: [],
      fresh: false,
      searching: true,
      ...(after !== undefined ? { after } : {}),
    };
  }
  const matches = leaveTitle(state, matchesOf(state, query));
  return {
    query,
    current: currentOf(matches, current, after),
    matches,
    fresh: !staleText(state),
    searching: false,
  };
}

const findField = StateField.define<Find | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(setFind)) {
        if (!e.value) return null;
        // With Pattern, the same words on the same note keep their matches: Next, Previous and
        // Cmd-F again only move the current one. Searching again would wait for an answer the
        // plugin never asks for, as nothing it searches has changed (Claude's review of step 6).
        if (value && toggles.pattern && e.value.query === value.query && !tr.docChanged)
          return value.searching
            ? { ...value, current: e.value.current }
            : { ...value, current: currentOf(value.matches, e.value.current) };
        return searched(tr.state, e.value.query, e.value.current);
      }
    if (!value) return value;
    for (const e of tr.effects) {
      if (e.is(setToggles)) return searched(tr.state, value.query, 0);
      if (e.is(patternFound)) {
        if (e.value.doc !== tr.state.doc || e.value.query !== value.query || !toggles.pattern)
          continue;
        const matches = leaveTitle(tr.state, e.value.matches);
        return {
          query: value.query,
          matches,
          current: currentOf(matches, value.current, value.after),
          fresh: !staleText(tr.state),
          searching: false,
          ...(e.value.problem ? { problem: e.value.problem } : {}),
        };
      }
    }
    let after = value.after;
    const set = tr.effects.find((e) => e.is(goAfter));
    if (set) after = set.value as number;
    else if (after !== undefined && tr.docChanged) after = tr.changes.mapPos(after, 1);
    // Typing: the marks are carried through the change, any it touched let go, and the note is
    // searched again after a pause, so each key keeps its budget.
    if (tr.docChanged) {
      const matches: BarMatch[] = [];
      // Indexed: after Replace all, a thousand matches against a thousand changes.
      const changes = changeIndex(tr.changes);
      for (const m of value.matches) {
        if (changes.touchesRange(m.from, m.to)) continue;
        const from = changes.mapPos(m.from, 1, MapMode.TrackDel);
        const to = changes.mapPos(m.to, -1, MapMode.TrackDel);
        if (from === null || to === null || to - from !== m.to - m.from) continue;
        matches.push({ ...m, from, to });
      }
      return {
        ...value,
        matches,
        current: Math.min(value.current, Math.max(0, matches.length - 1)),
        fresh: false,
        after,
      };
    }
    // After the pause, or a render come in: searched again.
    if (
      tr.effects.some((e) => e.is(research)) ||
      tr.state.field(renderMap, false) !== tr.startState.field(renderMap, false)
    )
      return searched(tr.state, value.query, value.current, after);
    return after === value.after ? value : { ...value, after };
  },
  provide: (f) => [
    showPanel.from(f, (v) => (v ? findPanel : null)),
    EditorView.decorations.from(f, (v) => {
      if (!v) return Decoration.none;
      return Decoration.set(
        v.matches.map((m, i) =>
          Decoration.mark({
            class: i === v.current ? "cm-find-hit cm-find-current" : "cm-find-hit",
          }).range(m.from, m.to),
        ),
        true,
      );
    }),
  ],
});

/** Why the current match is never replaced, in its tip (plan 4.3). */
const LEFT_TIP: Record<LeftReason, string> = {
  name: "A note's name: use Rename",
  tag: "A tag: never replaced here",
  across: "Across formatting: change it in the note",
};

/** The bar's small drawings: Previous, Next and Close. */
const svg = (size: number, path: string) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="${path}"/></svg>`;
/** Replace's words under it: what it does and its key. */
const REPLACE_TIP = keysHere("Show replace (Cmd-Option-F)");

const ICON = {
  up: svg(14, "M3.5 8.5 7 5l3.5 3.5"),
  down: svg(14, "M3.5 5.5 7 9l3.5-3.5"),
  close: svg(14, "M4 4l6 6M10 4l-6 6"),
};

/** Whether the next bar to open shows Replace (Cmd-Option-F), for the panel being made. */
let openWithReplace = false;
/** Bars made, so each one's second line has an id of its own. */
let bars = 0;
/** The replacement words, kept while Pompom is open, as the find words are. */
let lastWith = "";

/** What a replacement said, and the text it left, so Undo shows only until anything else changes it. */
interface Done {
  after: Text;
  said: string;
}

type Bar = Panel & { showReplace: (on: boolean) => void; replaceShown: () => boolean };

/** The bar: the words to find, how many, the way between them, Replace, and closing. */
function findPanel(view: EditorView): Panel {
  const doc = view.dom.ownerDocument;
  const dom = doc.createElement("div");
  dom.className = "find-bar";
  dom.setAttribute("role", "search");
  const button = (label: string, title: string, run: () => void, icon?: string) => {
    const b = doc.createElement("button");
    b.type = "button";
    if (icon) {
      b.innerHTML = icon;
      b.setAttribute("aria-label", label);
    } else b.textContent = label;
    // The page's own tip (tooltip.ts): the browser's title is not drawn for buttons in the editor's
    // bar (22 November 2026, through Desk: "the tooltip of the icons do not show").
    b.dataset.tooltip = title;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", run);
    return b;
  };
  const state = () => view.state.field(findField, false);
  /** What the bar last did ("Replaced 12"), said until the note or the search changes. */
  let said: Done | null = null;
  /** A replacement on its way: the buttons wait. */
  let busy = false;
  /** Replace (false) or Replace all (true) pressed while the matches were being found. */
  let pending: boolean | null = null;
  /** The bar is closed: an answer still on its way writes nothing (Codex review of step 7). */
  let gone = false;
  /**
   * Counts each change to the words, the replacement or the switches: an answer asked before one
   * writes nothing, even if the words come back the same (Codex recheck of step 7).
   */
  let asks = 0;
  /** The matches are on their way (a pattern matched, a block drawn again, a replacement made). */
  const waiting = () => {
    const f = state();
    return !!f && !view.state.readOnly && (busy || f.searching || (!f.fresh && !f.problem));
  };

  // The first line: the field with its switches, the count, Replace, Previous, Next, Close. Replace
  // is a word, not a bare chevron, so it is found (22 November 2026, through Desk: "the replace
  // switch is not easy to find (>)"); it reads Hide replace while the second line shows.
  const line1 = doc.createElement("div");
  line1.className = "find-line";
  const disc = button("Replace", REPLACE_TIP, () => showReplace(!replaceShown, true));
  disc.className = "find-show-replace";
  disc.setAttribute("aria-expanded", "false");
  const lineId = `find-replace-line-${++bars}`;
  disc.setAttribute("aria-controls", lineId);
  const field = doc.createElement("div");
  field.className = "find-field";
  const input = doc.createElement("input");
  input.type = "search";
  input.className = "find-query";
  input.placeholder = "Find in this note";
  input.setAttribute("aria-label", "Find in this note");
  const switches = doc.createElement("span");
  switches.className = "find-toggles";
  const toggle = (key: keyof Toggles, label: string, name: string, tip: string) => {
    const b = button(name, tip, () => {
      toggles = { ...toggles, [key]: !toggles[key] };
      asks++;
      said = null;
      pending = null;
      view.dispatch({ effects: setToggles.of(toggles) });
    });
    b.textContent = label;
    b.className = `find-toggle find-toggle-${key}`;
    b.setAttribute("role", "switch");
    b.setAttribute("aria-label", name);
    return b;
  };
  const caseSwitch = toggle("matchCase", "Aa", "Match case", "Match case");
  const wordsSwitch = toggle(
    "wholeWords",
    "ab",
    "Whole words",
    // True for mixed text too: an English word is matched whole beside Chinese characters, and
    // Chinese itself is found as without it (23 November 2026, through Desk).
    "Match whole words only (not for Chinese)",
  );
  const patternSwitch = toggle("pattern", ".*", "Pattern", "Pattern");
  switches.append(caseSwitch, wordsSwitch, patternSwitch);
  field.append(input, switches);
  // Replacing and the switches are the `find-replace` piece (plan, "Switches for new features"):
  // off, the bar is the fixed find bar alone, plain words found as typed. Hidden until the server
  // has said, so they never show and then vanish.
  let replacing = pieceKnown("find-replace") === true;
  const offerReplacing = (on: boolean) => {
    replacing = on;
    disc.hidden = !on;
    switches.hidden = !on;
    if (!on && (toggles.matchCase || toggles.wholeWords || toggles.pattern)) {
      toggles = { matchCase: false, wholeWords: false, pattern: false };
      view.dispatch({ effects: setToggles.of(toggles) });
    }
    if (!on && replaceShown) showReplace(false, false);
  };
  disc.hidden = !replacing;
  switches.hidden = !replacing;
  void pieceOn("find-replace").then((on) => {
    if (on !== replacing) offerReplacing(on);
  });
  const pair1 = doc.createElement("div");
  pair1.className = "find-pair";
  pair1.append(field);
  const count = doc.createElement("span");
  count.className = "find-count";
  count.setAttribute("aria-live", "polite");
  const close = () => {
    const writing = !isResting(view.state);
    shut(view);
    // Writing goes on; at rest the focus goes back to the note's column.
    if (writing) view.focus();
    else focusOwner(view);
  };
  const go = (by: number) => {
    const f = state();
    if (!f || !f.matches.length) return;
    said = null;
    const current = (f.current + by + f.matches.length) % f.matches.length;
    const m = f.matches[current] as { from: number };
    view.dispatch({
      effects: [setFind.of({ query: f.query, current }), ...intoView(view, m.from, "center")],
    });
  };
  const acts1 = doc.createElement("div");
  acts1.className = "find-acts";
  acts1.append(
    count,
    disc,
    button("Previous", "Previous match (Shift-Enter)", () => go(-1), ICON.up),
    button("Next", "Next match (Enter)", () => go(1), ICON.down),
    button("Close", "Close (Escape)", close, ICON.close),
  );
  line1.append(pair1, acts1);
  dom.append(line1);

  /** Why Replace (one) or Replace all cannot run now, or null. */
  const blocked = (one: boolean): string | null => {
    const f = state();
    if (!f || !f.query.trim()) return "Type the words to find";
    if (view.state.readOnly) return "The note is held for a moment: replace when it is free";
    if (busy) return "Replacing…";
    if (f.searching) return "Searching…";
    if (f.problem) return f.problem;
    if (!f.matches.length) return "No matches";
    if (!f.fresh) return "Finding the matches again…";
    if (one) {
      const left = f.matches[f.current]?.left;
      if (left) return LEFT_TIP[left];
    } else if (f.matches.every((m) => m.left)) return "None of these can be replaced here";
    return null;
  };

  // The second line, made when first shown: the replacement field, Undo, Replace, Replace all.
  let replaceShown = false;
  let line2: HTMLElement | null = null;
  let withInput: HTMLInputElement | null = null;
  let undoButton: HTMLButtonElement | null = null;
  let replaceButton: HTMLButtonElement | null = null;
  let allButton: HTMLButtonElement | null = null;
  let preview: HTMLElement | null = null;

  /**
   * Replace the current match, or all: core finds the note's matches again on the editor's text,
   * checks the new words on a scratch copy and gives back the changes, made here as one undo step.
   * The note must be as it was when asked, or nothing is written (plan 4.2, "After a change").
   */
  const replace = async (all: boolean) => {
    if (blocked(!all)) {
      // Pressed while the matches are still being found: done once they are.
      if (waiting()) pending = all;
      return;
    }
    pending = null;
    const f = state() as Find;
    const words = withInput?.value ?? "";
    const asked = view.state.doc;
    const current = f.matches[f.current] as BarMatch;
    const opts = { ...toggles };
    const pressed = toggles;
    const ask = asks;
    busy = true;
    show();
    try {
      // Planned in the replace worker, which has usually read this very text already (readAhead).
      const text = asked.toString();
      const onlyAt = all ? undefined : current.from;
      let find: { words: string } | { hits: PatternHit[] } = { words: f.query };
      if (opts.pattern) {
        const segs = await planIn({ kind: "segments", text });
        if (!("segments" in segs) || view.state.doc !== asked) return;
        const r = await runPattern(f.query, opts.matchCase, segs.segments);
        if (!("matches" in r)) {
          // Its run cancelled by the bar's own search: done once the matches are in, as a press
          // while they are being found is.
          if ("stopped" in r && r.stopped === "cancelled") {
            // Only for the words and switches it was pressed with (Claude's review of step 7).
            if (view.state.doc === asked && toggles === pressed && state()?.query === f.query)
              pending = all;
            return;
          }
          said = {
            after: asked,
            said: "error" in r ? "Not a pattern Pompom can read" : "This pattern finds too much",
          };
          return;
        }
        find = { hits: r.matches };
      }
      let plan = await planIn({
        kind: "plan",
        text,
        find,
        with: words,
        options: options(opts),
        ...(onlyAt !== undefined ? { onlyAt } : {}),
      });
      if ("notFound" in plan) {
        view.dispatch({ effects: research.of(null) });
        return;
      }
      if ("tooMuch" in plan) {
        said = { after: asked, said: "This pattern finds too much" };
        return;
      }
      if (!("changes" in plan)) return;
      // Never the title line's words (card T): found and counted, left as a note's name is. Nor the
      // Echoes section's own, which are read-only (daysSection.ts).
      const tl = titleLine(view.state);
      const held = echoRuns(view.state);
      if (tl || held.length) {
        const kept = plan.changes.filter(
          (c) =>
            !(tl && inTitleLine(tl, c.from, c.to)) &&
            !held.some((h) => c.from < h.to && c.to > h.from),
        );
        const dropped = plan.changes.length - kept.length;
        if (dropped)
          plan = {
            ...plan,
            changes: kept,
            replaced: plan.replaced - dropped,
            left: plan.left + dropped,
          };
      }
      // Checked once more just before it is written: the same note, this bar still open, and the
      // words and switches it was pressed with (Codex review of step 7).
      if (
        gone ||
        asks !== ask ||
        view.state.doc !== asked ||
        view.state.readOnly ||
        toggles !== pressed ||
        state()?.query !== f.query
      )
        return;
      if (!plan.changes.length) {
        said = {
          after: asked,
          said: all ? `None replaced, ${plan.left} left` : "This one cannot be replaced here",
        };
        return;
      }
      const changes = view.state.changes(plan.changes);
      const first = plan.changes[0] as { from: number; insert: string };
      const tr = view.state.update({
        changes,
        // One step of its own, made at rest too, as a control's (plan 4.3, "One undo step").
        annotations: [isolateHistory.of("full"), control.of(true)],
        // Replace goes on to the first match after the new words; the changed blocks are drawn
        // again at once, so the matches come back with them.
        effects: [
          ...(all ? [] : [goAfter.of(changes.mapPos(first.from, -1) + first.insert.length)]),
          renderNow.of(null),
        ],
        // Not typing: the guards for keys and pasting (drawn blocks, hidden ids) are not for it;
        // core has checked every change.
        userEvent: "replace",
      });
      // Written exactly as planned, or not at all: what is said and undone is what was made.
      if (!tr.newDoc.eq(changes.apply(asked))) {
        said = { after: asked, said: "This could not be replaced here" };
        return;
      }
      view.dispatch(tr);
      const verb = words ? "Replaced" : "Deleted";
      said = {
        after: view.state.doc,
        said: plan.left
          ? `${verb} ${plan.replaced}, ${plan.left} left`
          : `${verb} ${plan.replaced}`,
      };
    } catch {
      // The plan failed in the worker and on the page alike: nothing is written.
      said = { after: asked, said: "This could not be replaced: try again" };
    } finally {
      busy = false;
      show();
      // A pattern search cancelled by this one's run is asked again.
      const f = state();
      if (opts.pattern && f?.searching && view.dom.isConnected)
        view.dispatch({ effects: research.of(null) });
    }
  };

  /** The bar's Undo: exactly the replacement, through the page's own undo at rest. */
  const undoReplace = () => {
    if (!said || said.after !== view.state.doc) return;
    // Nothing has changed since, so the history's last step is the replacement: undone by the
    // history itself, at rest or writing, however the note has come and gone from rest since; the
    // steps counted at rest follow the undo (resting.ts) (Codex review and recheck of step 7).
    undo(view);
    if (view.state.doc === said.after) {
      show();
      return;
    }
    said = null;
    show();
  };

  /** The keys of both fields (plan 4.1). */
  const keys = (e: KeyboardEvent, inWith: boolean) => {
    // An input method's keys are its own: the Enter that picks a candidate only picks it.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (replaceShown) void replace(true);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (inWith) void replace(false);
      else go(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab" && !e.shiftKey && !inWith && replaceShown && withInput) {
      // From the find field on to the replacement, past the buttons; Shift-Tab goes back through
      // every control in its order, so each can be reached (Codex review and recheck of step 7).
      e.preventDefault();
      const to = inWith ? input : withInput;
      to.focus();
      to.select();
    }
  };

  const makeLine2 = () => {
    const line = doc.createElement("div");
    line.className = "find-line find-replace-line";
    line.id = lineId;
    const f = doc.createElement("div");
    f.className = "find-field";
    const w = doc.createElement("input");
    w.type = "text";
    w.className = "find-with";
    w.placeholder = "Replace with";
    w.setAttribute("aria-label", "Replace with");
    w.value = lastWith;
    w.addEventListener("input", () => {
      lastWith = w.value;
      asks++;
      show();
    });
    w.addEventListener("keydown", (e) => keys(e, true));
    f.append(w);
    const pair = doc.createElement("div");
    pair.className = "find-pair";
    pair.append(f);
    const acts = doc.createElement("div");
    acts.className = "find-acts";
    undoButton = button("Undo", "Undo the replacement", undoReplace);
    undoButton.className = "find-do find-undo";
    replaceButton = button("Replace", "", () => void replace(false));
    replaceButton.className = "find-do find-replace";
    allButton = button("Replace all", "", () => void replace(true));
    allButton.className = "find-do find-replace-all";
    acts.append(undoButton, replaceButton, allButton);
    preview = doc.createElement("div");
    preview.className = "find-preview";
    line.append(pair, acts, preview);
    line2 = line;
    withInput = w;
  };
  const showReplace = (asked: boolean, focus: boolean) => {
    // With `find-replace` off there is no second line, whatever key asks for it.
    const on = asked && replacing;
    replaceShown = on;
    if (on && !line2) makeLine2();
    if (on) dom.append(line2 as HTMLElement);
    else line2?.remove();
    disc.setAttribute("aria-expanded", String(on));
    disc.textContent = on ? "Hide replace" : "Replace";
    disc.dataset.tooltip = on ? "Hide replace" : REPLACE_TIP;
    dom.classList.toggle("find-replacing", on);
    show();
    ahead();
    if (focus) {
      const to = on ? withInput : input;
      to?.focus();
      to?.select();
    }
  };

  // With the Replace line shown, the note is read ahead in the replace worker once the keys pause,
  // so a press plans from it at once (docs/find-replace-plan.md, step 7).
  let aheadTimer: ReturnType<typeof setTimeout> | undefined;
  let readFor: Text | null = null;
  const ahead = () => {
    if (!replaceShown || readFor === view.state.doc) return;
    clearTimeout(aheadTimer);
    aheadTimer = setTimeout(() => {
      if (!replaceShown || !view.dom.isConnected || readFor === view.state.doc) return;
      readFor = view.state.doc;
      readAhead(readFor.toString());
    }, AHEAD_MS);
  };

  // The first match of words just typed, if it comes only with a render asked for: brought into
  // view when it comes, unless the note is written in meanwhile.
  let scrollWhenFound = false;
  input.addEventListener("input", () => {
    asks++;
    said = null;
    pending = null;
    view.dispatch({
      effects: [
        setFind.of({ query: input.value, current: 0 }),
        // Blocks changed since the last render are rendered now, and searched once they are.
        ...(staleText(view.state) ? [renderNow.of(null)] : []),
      ],
    });
    const f = state();
    const m = f?.matches[0];
    scrollWhenFound = !m && !!f?.query.trim();
    if (m) view.dispatch({ effects: intoView(view, m.from, "center") });
  });
  input.addEventListener("keydown", (e) => keys(e, false));

  function show() {
    const f = state();
    if (!f) return;
    if (input.value !== f.query) input.value = f.query;
    for (const [b, on] of [
      [caseSwitch, toggles.matchCase],
      [wordsSwitch, toggles.wholeWords],
      [patternSwitch, toggles.pattern],
    ] as const) {
      b.setAttribute("aria-checked", String(on));
      b.classList.toggle("on", on);
    }
    const saying = said && said.after === view.state.doc ? said.said : "";
    count.textContent = saying
      ? saying
      : !f.query.trim()
        ? ""
        : f.searching
          ? "Searching…"
          : f.problem
            ? f.problem
            : f.matches.length
              ? `${f.current + 1} of ${f.matches.length}`
              : "No matches";
    if (!replaceShown || !withInput) return;
    const empty = withInput.value === "";
    const one = blocked(true);
    const every = blocked(false);
    const r = replaceButton as HTMLButtonElement;
    const a = allButton as HTMLButtonElement;
    // Replacing with nothing deletes: the buttons say so (plan 4.3).
    r.textContent = empty ? "Delete" : "Replace";
    a.textContent = empty ? "Delete all" : "Replace all";
    r.disabled = one !== null;
    a.disabled = every !== null;
    r.dataset.tooltip = one ?? `${empty ? "Delete" : "Replace"}, then go to the next (Enter)`;
    a.dataset.tooltip = every ?? keysHere(`${empty ? "Delete all" : "Replace all"} (Cmd-Enter)`);
    // A greyed button's reason stays in its title too: a disabled button takes no focus, and not
    // every engine sends it the pointer's events the page's tip waits for (Claude's review).
    if (one) r.title = one;
    else r.removeAttribute("title");
    if (every) a.title = every;
    else a.removeAttribute("title");
    (undoButton as HTMLButtonElement).hidden = !(
      said &&
      said.after === view.state.doc &&
      /^(Replaced|Deleted) [1-9]/.test(said.said)
    );
    // With Pattern on, what the current match would become, so `$1` explains itself.
    const cur = f.matches[f.current];
    const p = preview as HTMLElement;
    if (toggles.pattern && cur?.shown !== undefined && !f.searching) {
      p.hidden = false;
      p.textContent = "";
      const to = doc.createElement("span");
      to.className = "find-preview-to";
      to.textContent = ` → ${expandReplacement(withInput.value, cur.shown, cur.groups)}`;
      p.append(cur.shown, to);
    } else p.hidden = true;
  }
  // Over the note's column, wherever the page has scrolled; narrow, the buttons wrap under.
  const place = () => {
    const r = view.contentDOM.getBoundingClientRect();
    const width = Math.min(r.width + 16, window.innerWidth - 16);
    dom.style.left = `${Math.max(8, r.left - 8)}px`;
    dom.style.width = `${width}px`;
    dom.classList.toggle("find-narrow", width < 560);
  };
  // The note moves down while the bar is open, so the bar never covers its first line (23
  // November 2026, through Desk: the title was half hidden behind it). Room is made above the title
  // only as far as the bar reaches into it; what is read further down stays where it was.
  const card = view.dom.closest<HTMLElement>(".note-card");
  let spacer: HTMLElement | null = null;
  const makeRoom = (px: number) => {
    if (!card) return;
    const before = spacer?.offsetHeight ?? 0;
    if (px === before) return;
    // Scrolled into the note, what is being read keeps its place: the words' own move is measured
    // and undone, whatever the browser did (a page shortened at its end, scroll anchoring).
    const scrolled = window.scrollY > 0;
    const wordsAt = view.contentDOM.getBoundingClientRect().top;
    if (px > 0 && !spacer) {
      spacer = doc.createElement("div");
      spacer.className = "find-room";
      spacer.setAttribute("aria-hidden", "true");
      card.prepend(spacer);
    }
    if (spacer) spacer.style.height = `${px}px`;
    if (!px) {
      spacer?.remove();
      spacer = null;
    }
    if (scrolled) window.scrollBy(0, view.contentDOM.getBoundingClientRect().top - wordsAt);
  };
  // While the bar is open the room only grows (a line of the bar shown and hidden as matches are
  // searched again must never move the note being written); it is fitted afresh on a resize.
  const fit = (fresh = false) => {
    const first = card?.querySelector<HTMLElement>(".note-title") ?? view.contentDOM;
    if (!dom.isConnected) return;
    const had = spacer?.offsetHeight ?? 0;
    // Where the first line would be with no room made and the page at its top.
    const top = first.getBoundingClientRect().top + window.scrollY - had;
    const need = Math.max(0, Math.ceil(dom.getBoundingClientRect().bottom + BAR_GAP - top));
    makeRoom(fresh ? need : Math.max(had, need));
  };
  const refit = () => fit(true);
  const room = new ResizeObserver(() => fit());
  // Scrolled, the note passes under the bar as under the page's top bar: the strip between the two
  // is filled, so no line shows half cut between them (the title did, in the pictures).
  const band = () => {
    const top = doc.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
    const at = dom.getBoundingClientRect().top;
    const under = (card?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY) < at;
    dom.classList.toggle("find-over", under && at > top);
    dom.style.setProperty("--find-band", `${Math.max(0, Math.ceil(at - top))}px`);
  };
  // The bar itself lives on the page, outside the editor, whose boxes would carry a fixed bar
  // along as the note scrolls; the editor keeps only a mark of its place.
  const holder = doc.createElement("div");
  holder.className = "find-holder";
  const bar: Bar = {
    dom: holder,
    top: true,
    mount() {
      doc.body.append(dom);
      place();
      barDom.set(view, dom);
      window.addEventListener("resize", place);
      window.addEventListener("resize", refit);
      window.addEventListener("scroll", band, { passive: true });
      room.observe(dom);
      band();
      const withReplace = openWithReplace;
      openWithReplace = false;
      if (withReplace) showReplace(true, false);
      show();
      // Without the second line (the piece off, or not known yet), the find field.
      const to = withReplace && input.value && withInput ? withInput : input;
      to?.focus();
      to?.select();
    },
    update(u: ViewUpdate) {
      place();
      band();
      show();
      // A Replace pressed while matches were being found is let go once the note itself changes:
      // what was shown when it was pressed is no longer what it would replace.
      // Only a Replace's own change keeps it (a second press waiting for the first), busy or not.
      if (u.transactions.some((t) => t.docChanged && !t.isUserEvent("replace"))) pending = null;
      if (pending !== null && !busy) {
        const all = pending;
        // Let go as it is queued, so a second update before it runs does not queue it twice.
        if (!blocked(!all)) {
          pending = null;
          queueMicrotask(() => void replace(all));
        } else if (!waiting()) pending = null;
      }
      if (u.docChanged) scrollWhenFound = false;
      // Only the render asked for may bring a match into view: one that comes later never jumps.
      const rendered = u.startState.field(renderMap, false) !== u.state.field(renderMap, false);
      const f = state();
      // After Replace, the next match is shown once it is found again.
      const moved =
        u.startState.field(findField, false)?.after !== undefined && f?.after === undefined;
      const m = moved ? f?.matches[f.current] : f?.matches[0];
      if ((scrollWhenFound || moved) && m) {
        scrollWhenFound = false;
        // Not inside the update: dispatched once it is over.
        queueMicrotask(() => {
          if (view.state.field(findField, false))
            view.dispatch({
              effects: intoView(view, m.from, moved ? "nearest" : "center"),
            });
        });
      }
      if (rendered && !staleText(u.state)) scrollWhenFound = false;
      ahead();
    },
    destroy() {
      gone = true;
      pending = null;
      clearTimeout(aheadTimer);
      window.removeEventListener("resize", place);
      window.removeEventListener("resize", refit);
      window.removeEventListener("scroll", band);
      room.disconnect();
      barDom.delete(view);
      dom.remove();
      makeRoom(0);
      if (barOf.get(view) === bar) barOf.delete(view);
    },
    showReplace: (on: boolean) => showReplace(on, true),
    replaceShown: () => replaceShown,
  };
  barOf.set(view, bar);
  return bar;
}

/** Space kept between the bar and the words under it. */
const BAR_GAP = 8;

/** The open bar's own element, for the room it takes at the top of the window. */
const barDom = new WeakMap<EditorView, HTMLElement>();

/**
 * Where Find took you is where you are: when the bar closes with the cursor out of sight and the
 * current match in sight (Find went to a far match), the cursor moves to the match, so the next key
 * never scrolls back to where it was before Find (the nothing-moves sweep, 7 December 2026). A
 * cursor still in sight stays, and so does one whose match is out of sight too (you scrolled on).
 *
 * In a block drawn whole, the block opens to its source here: the bar has the focus, so the filter
 * that opens one for a jump (stayKeys.ts) sees no writing, and a cursor left inside a closed block
 * would take no key. At rest it is the block cursor that moves, as shown or hidden as it was; one
 * never placed starts from what is in view already.
 */
function landing(view: EditorView): TransactionSpec {
  const { state } = view;
  const f = state.field(findField, false);
  const m = f ? f.matches[f.current] : undefined;
  if (!m || m.to > state.doc.length) return {};
  const block = wholeRanges(state).find((r) => m.to > r.from && m.to <= r.to);
  const resting = isResting(state);
  const at = resting ? state.field(cursorField, false)?.at : state.selection.main.head;
  if (at === undefined || at === null || inSight(view, at)) return {};
  if (!(block ? inSight(view, block.from, block.to) : inSight(view, m.from, m.to))) return {};
  if (resting)
    return { selection: { anchor: m.from }, effects: setCursor.of({ at: m.from, anchor: null }) };
  return { selection: { anchor: m.to }, ...(block ? { effects: openBlock.of(block) } : {}) };
}

/** Whether any of a stretch of the note is on screen now, below the page's top bar. */
function inSight(view: EditorView, from: number, to = from): boolean {
  const a = view.coordsAtPos(from);
  const b = to === from ? a : view.coordsAtPos(to);
  if (!a || !b) return false;
  const box = view.scrollDOM.getBoundingClientRect();
  const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
  const top = Math.max(0, bar, box.top);
  const bottom = Math.min(window.innerHeight, box.bottom);
  return Math.max(a.bottom, b.bottom) > top && Math.min(a.top, b.top) < bottom;
}

/** Closes the bar, the cursor where Find took you. */
function shut(view: EditorView) {
  const { effects, ...rest } = landing(view);
  view.dispatch({
    ...rest,
    effects: [setFind.of(null), ...(effects ? [effects].flat() : [])] as StateEffect<unknown>[],
  });
}

/** Where the words begin below the bar while it is open (0 when closed). */
const belowBar = (view: EditorView) => {
  const d = barDom.get(view);
  return d ? d.getBoundingClientRect().bottom + BAR_GAP : 0;
};

/** Words scrolled to are never brought under the bar. */
const clearOfBar = EditorView.scrollMargins.of((view) => {
  const below = belowBar(view);
  return below ? { top: below } : null;
});

/** Lines kept in sight past a match the page scrolls to, so it is never at the very edge. */
const MATCH_ROOM = 64;

/**
 * Scrolls to a match only when it is not already in sight below the bar, and then as little as
 * brings it into sight (a match far away is centred): the page stays still, and the note's first
 * line is not pushed under the bar to centre a match that was nearly in view.
 */
function intoView(view: EditorView, pos: number, y: "center" | "nearest") {
  const r = view.coordsAtPos(pos);
  if (!r) return [EditorView.scrollIntoView(pos, { y })];
  const top = belowBar(view);
  const bottom = window.innerHeight - BAR_GAP;
  if (r.top >= top && r.bottom <= bottom) return [];
  const far = r.bottom < top - window.innerHeight || r.top > bottom + window.innerHeight;
  return [EditorView.scrollIntoView(pos, { y: far ? y : "nearest", yMargin: MATCH_ROOM })];
}

/** The open bar of each editor, so Cmd-Option-F can show Replace on a bar already open. */
const barOf = new WeakMap<EditorView, Bar>();

/** Close the bar if it is open (Escape at rest, with the focus elsewhere). */
export function closeFind(view: EditorView): boolean {
  if (!view.state.field(findField, false)) return false;
  shut(view);
  focusOwner(view);
  return true;
}

/** The bar's find field, if it is open: for Cmd-F to take the focus there again. */
const inputOf = (view: EditorView) =>
  view.dom.ownerDocument.querySelector<HTMLInputElement>(".find-bar .find-query") ?? null;

/** Words as a pattern that finds exactly them. */
// No `-`: it needs no escape outside a class, and with the `u` flag `\-` there is an error.
const escapePattern = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * Open the bar, or take the focus back into it: with the words selected in the note as the query,
 * else the last query. Cmd-F does this anywhere, and `/` at rest (restKeys.ts); Cmd-Option-F opens
 * it with Replace shown, the focus in the find field if it is empty, else in the replacement field.
 */
export function openFind(view: EditorView, how: { replace?: boolean } = {}) {
  const sel = view.state.selection.main;
  const picked = sel.empty ? "" : view.state.sliceDoc(sel.from, sel.to);
  const open = view.state.field(findField, false);
  // With Pattern on, the words selected are escaped so they find themselves.
  const query =
    picked && !picked.includes("\n")
      ? toggles.pattern
        ? escapePattern(picked)
        : picked
      : (open?.query ?? "");
  openWithReplace = !!how.replace && !open;
  view.dispatch({
    effects: [
      setFind.of({ query, current: 0 }),
      ...(staleText(view.state) ? [renderNow.of(null)] : []),
    ],
  });
  openWithReplace = false;
  const bar = barOf.get(view);
  if (open && how.replace && bar) {
    bar.showReplace(true);
    if (query) return;
  } else if (how.replace && bar?.replaceShown()) return;
  inputOf(view)?.focus();
  inputOf(view)?.select();
}

/**
 * Cmd-F from anywhere on the page opens the bar, with the words selected in the note; the matches
 * inside blocks drawn whole are marked there, with the page's own highlights. A pattern is asked of
 * its worker here, once for each note, words and switches.
 */
const findKeys = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      view.dom.ownerDocument.addEventListener("keydown", this.key, true);
    }
    key = (e: KeyboardEvent) => {
      // By the key's place as well as its letter, so Cmd-F works whatever the keyboard's layout;
      // with Option by its place only, since Option-F types a letter of its own.
      const f = e.code === "KeyF" || (!e.altKey && e.key.toLowerCase() === "f");
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || !f) return;
      // Copy for another AI's sheet over the note keeps its keys.
      if (sheetOpen()) return;
      if (!this.view.dom.isConnected || !this.view.dom.getClientRects().length) return;
      e.preventDefault();
      e.stopPropagation();
      openFind(this.view, { replace: e.altKey });
    };
    timer: ReturnType<typeof setTimeout> | undefined;
    /** The pattern search asked last: the note, its last render, the words and the switches. */
    asked: { doc: Text; map: unknown; query: string; toggles: Toggles } | null = null;
    update(u: ViewUpdate) {
      if (u.transactions.length || u.viewportChanged) this.mark();
      const f = u.state.field(findField, false);
      if (!f) this.asked = null;
      // Typing with the bar open: searched again once the keys pause.
      if (u.docChanged && f) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          // A block still waiting for its render is searched when the render comes, never before:
          // its carried marks would go and come back.
          if (this.view.state.field(findField, false) && !staleText(this.view.state))
            this.view.dispatch({ effects: research.of(null) });
        }, RESEARCH_MS);
      }
      if (f?.searching) this.askPattern(u.state, f);
    }
    askPattern(state: EditorState, f: Find) {
      const a = this.asked;
      // A render come in changes the shown words though the text is the same: asked again.
      const map = state.field(renderMap, false);
      if (a && a.doc === state.doc && a.map === map && a.query === f.query && a.toggles === toggles)
        return;
      const asked = { doc: state.doc, map, query: f.query, toggles };
      this.asked = asked;
      const segments = shownSegments(state);
      void runPattern(
        f.query,
        toggles.matchCase,
        segments.map((s) => s.text),
      ).then((r) => {
        if (this.asked !== asked || !this.view.state.field(findField, false)) return;
        // Answered or cancelled, nothing is asked any more: a later search of the same note and
        // words (the pause after typing, a Replace that cancelled this one) asks again rather than
        // wait for an answer already given (the flaky "Searching…", 17 November 2026).
        this.asked = null;
        if ("stopped" in r && r.stopped === "cancelled") return;
        const problem =
          "matches" in r
            ? undefined
            : "error" in r
              ? "Not a pattern Pompom can read"
              : "This pattern finds too much";
        this.view.dispatch({
          effects: patternFound.of({
            doc: asked.doc,
            query: asked.query,
            matches: "matches" in r ? placeHits(segments, r.matches) : [],
            ...(problem ? { problem } : {}),
          }),
        });
      });
    }
    /** Matches inside drawings, marked with the CSS Highlight API: their DOM is not the editor's. */
    mark() {
      this.markTitle();
      const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
      const Highlight = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
      if (!reg || !Highlight) return;
      const f = this.view.state.field(findField, false);
      // A pattern never runs on the page's own thread, so its matches inside drawings are not
      // marked there (docs/find-replace-plan.md, step 6).
      const q = f?.query.trim() && !toggles.pattern ? f.query : "";
      const ranges: Range[] = [];
      const current: Range[] = [];
      if (f && q) {
        const cur = f.matches[f.current];
        const drawn = wholeRanges(this.view.state);
        const inDrawn = cur ? drawn.find((r) => cur.from >= r.from && cur.from <= r.to) : undefined;
        // Which of the block's matches is the current one, by its order in the block.
        const nth = inDrawn
          ? f.matches.filter(
              (m) => m.from >= inDrawn.from && m.from < (cur as { from: number }).from,
            ).length
          : -1;
        for (const box of this.view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-drawn")) {
          const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
          let k = 0;
          const isCurrent = inDrawn !== undefined && Number(box.dataset.from) === inDrawn.from;
          for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            // The same matcher and switches as the bar's, so both find the same words.
            for (const m of matchText(n.textContent ?? "", q, options(toggles))) {
              const r = document.createRange();
              r.setStart(n, m.from);
              r.setEnd(n, m.to);
              (isCurrent && k === nth ? current : ranges).push(r);
              k++;
            }
          }
        }
      }
      reg.set("pompom-find", new Highlight(...ranges));
      reg.set("pompom-find-current", new Highlight(...current));
    }
    /** The bar's matches in the folded title line, lit in the Title field (card T). */
    titled = "null";
    markTitle() {
      const state = this.view.state;
      const f = state.field(findField, false);
      // Not while the line is shown as written: its matches are lit there.
      const t = f?.query.trim() && !state.field(titleHeld, false) ? titleLine(state) : null;
      let detail: TitleFind | null = null;
      if (f && t) {
        const inTitle = f.matches.filter((m) => m.from >= t.from && m.to <= t.to);
        const title = state.facet(noteTitle);
        const line = state.sliceDoc(t.from, t.to);
        const words = TITLE_WORDS.exec(line);
        if (inTitle.length && words) {
          // The heading's words as the field shows them: where they are, by the same places.
          const at = t.from + (words.index ?? 0) + (words[0].length - (words[1] ?? "").length);
          const plain = words[1] === title;
          const ranges = plain
            ? inTitle.map((m) => ({ from: m.from - at, to: m.to - at }))
            : toggles.pattern
              ? []
              : matchText(title, f.query, options(toggles));
          const cur = f.matches[f.current];
          const nth = cur ? inTitle.indexOf(cur) : -1;
          if (ranges.length)
            detail = { title, ranges, current: ranges.length === inTitle.length ? nth : -1 };
        }
      }
      const key = JSON.stringify(detail);
      if (key === this.titled) return;
      this.titled = key;
      this.view.dom.ownerDocument.dispatchEvent(new CustomEvent(TITLE_FIND, { detail }));
    }
    destroy() {
      clearTimeout(this.timer);
      this.view.dom.ownerDocument.removeEventListener("keydown", this.key, true);
      const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
      reg?.delete("pompom-find");
      reg?.delete("pompom-find-current");
      if (this.titled !== "null")
        this.view.dom.ownerDocument.dispatchEvent(new CustomEvent(TITLE_FIND, { detail: null }));
    }
  },
);

/** Find in the note: its state, bar, marks and key. */
export function findInNote(): Extension {
  return [findField, findKeys, clearOfBar];
}

/** How many matches the bar has now, for the tests and the note's menu. */
export function findCount(state: EditorState): number {
  return state.field(findField, false)?.matches.length ?? 0;
}
