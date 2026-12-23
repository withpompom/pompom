// Fixing clear typos as you type, and completing words (docs/spelling-plan.md, sections 2 and 3).
// Both are off until switched on in Writing settings, since rule 15 shows nothing while writing that
// was not asked for or set.
//
// A fix is asked of core (`spell fix`) when a word is finished by a space or a mark, and applied
// only if nothing has happened since: it is its own step in the undo history, so one Cmd-Z puts
// back what was typed and keeps the space; Backspace as the very next key does the same. The fixed
// word glows blue for a moment. A word put back is not fixed again in this note.
//
// A completion is asked for (`spell complete`) when typing pauses with the caret at the end of a
// line, after three letters of a word, or after the start of a note's name of up to four words: the
// rest shows in blue after the caret, drawn over the space there so nothing moves, and Tab writes
// it. In a list item too, where Tab indents only while no rest shows; never in a table cell, where
// Tab moves on; never in code, links or properties; never while an input method composes or a menu
// or card is open. An answer is used only if nothing happened since it was asked.
//
// The next words of your phrases (docs/completion-plan.md, section 1) are asked for too, when that
// is switched on: after a space that follows a word, once typing has paused for about 400 ms (never
// in a list item, where Tab indents), and with letters of the next word begun. Tab takes the whole
// ghost, but only once it has shown for 150 ms: before then Tab keeps its usual meaning and the
// ghost goes. Typing the ghost's own letters shrinks it on the same frame, with no new request.
// After an input method commits, nothing is asked until a Latin letter is typed outside one.
//
// A name that Tab completed can become a link (docs/completion-plan.md, section 4): when the answer
// names exactly one note, a small blue "Tab: link" follows the name for two seconds, taking no room
// and settling as a ghost does. Tab again, or a click on it, makes the name `[[a link]]`: one
// change, one Cmd-Z back to the plain name. Anything else lets it go. Never in a list item.
//
// Your own abbreviations (docs/completion-plan.md, 15.5): a long form begun with two of its words
// completes like a name ("world m" then "odel"), and once Tab has taken it, in a note where
// neither form is written yet, "Tab: add (WM)" follows for two seconds, also a button, never in a
// list item; Tab writes " (WM)". A short form typed, then a space and the pause, offers its
// definition as a ghost, "(world model) ", once per note, where the note does not define it, never
// in a list item. Cmd-Z right after Tab took either counts as turning it down.
//
// What became of each ghost (docs/completion-plan.md, sections 5 and 6) is sent a few at a time to
// `spell complete record`: taken, turned down (Escape once it has shown for a second; sooner, it
// counts for nothing), typed in full, typed past, or left. An answer turned down twice is not
// offered again for 30 days; core keeps that, by the answer's key, a salted hash.

import { completionStatus } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  Facet,
  Prec,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { call } from "../api.ts";
import { triggerAt } from "./emoji.ts";
import { isResting } from "./resting.ts";
import { nextInSequence } from "./sequence.ts";
import { cardOpen, spellHeld, spellNote } from "./spelling.ts";

/** Switch fixing and completing on or off (the settings, as the page has them). */
export const setAssist = StateEffect.define<{
  fix: boolean;
  complete: boolean;
  phrases: boolean;
}>();

/**
 * The note as saved, for leaving its own words out of its phrases while they are being written
 * (docs/completion-plan.md, section 2): its hash as last saved or read, and whether the editor
 * holds changes not yet saved.
 */
export interface Saved {
  revision?: string | undefined;
  dirty: boolean;
}

/** A ghost has shown this long before Tab takes it. */
export const SETTLE_MS = 150;
/** How long "Tab: link" stays after a name is completed. */
export const LINK_HINT_MS = 2000;
/** The pause after a space before the next word is asked for. */
const AFTER_SPACE_MS = 400;

interface Fixed {
  from: number;
  /** What was typed, and what it became. */
  typed: string;
  fix: string;
}

type Kind = "word" | "name" | "abbreviation" | "sequence" | "phrase" | "date" | "pinyin";
interface GhostState {
  at: number;
  rest: string;
  kind: Kind;
  /** When it first appeared, kept while it is typed through. */
  shown: number;
  /** For a name naming one note: the link's target, and where the name starts. */
  link?: { target: string; from: number };
  /**
   * Pinyin's only (15.3): how many letters before the caret the rest replaces, since the rest is
   * the Chinese term they stand for; the letters are marked in dashed blue while it shows.
   */
  replace?: number;
  /**
   * For an abbreviation (15.5): its short form, the long form, and where the long form starts (or,
   * for a definition after a short form, the caret); `add` when "Tab: add" may follow it.
   */
  abbrev?: { short: string; long: string; from: number; define?: boolean; add?: boolean };
  /** This ghost's own id, kept while it is typed through, for what became of it. */
  id: string;
  /** The answer's key, sent back with a turn-down. */
  key?: string;
  /** A phrase's counts, hashed, sent back if Tab takes it, so they are not counted as yours. */
  taken?: Taken;
}

/** A phrase's note and counts, as salted hashes `spell complete` gave, word by word. */
interface Taken {
  note: string;
  keys: string[][];
}

/** A ghost shown this long is turned down by Escape; one gone sooner is not counted against. */
export const DECLINE_MS = 1000;
/** Outcomes wait this long to go together, a few at a time. */
const REPORT_MS = 1500;
/** And after a batch that did not reach the server, this long before trying again. */
const RETRY_MS = 30_000;

type Outcome = "taken" | "declined" | "typed" | "past" | "left";
interface Report {
  id: string;
  kind: Kind;
  outcome: Outcome;
  letters: number;
  key?: string;
  taken?: { note: string; keys: string[] };
}
/** What became of ghosts, waiting to be sent; and the ghosts already reported by a key. */
let reports: Report[] = [];
let reportTimer: ReturnType<typeof setTimeout> | undefined;
const reported = new Set<string>();
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/**
 * Note what became of a ghost (docs/completion-plan.md, section 6), once: sent with others a moment
 * later, in batches of at most 50. Counted on this computer, never sent anywhere else.
 */
function report(g: GhostState, outcome: Outcome | null) {
  if (reported.has(g.id)) return;
  if (reported.size > 500) reported.clear();
  reported.add(g.id);
  if (!outcome) return;
  const wrote = outcome === "taken" && g.kind === "phrase" ? tabWrote(g) : undefined;
  reports.push({
    id: g.id,
    kind: g.kind,
    outcome,
    letters: outcome === "taken" ? g.rest.length : 0,
    ...(outcome === "declined" && g.key ? { key: g.key } : {}),
    ...(wrote ? { taken: wrote } : {}),
  });
  // A phrase taken goes at once, before the note's save (about a second) could count it as yours.
  if (reports.length >= 50 || (outcome === "taken" && g.kind === "phrase")) sendReports();
  else if (!reportTimer) reportTimer = setTimeout(sendReports, REPORT_MS);
}
/** The counts of the words Tab wrote: the ghost's words left, those typed through by hand not. */
function tabWrote(g: GhostState): { note: string; keys: string[] } | undefined {
  if (!g.taken) return undefined;
  const left = g.rest.trim().split(/\s+/).length;
  const keys = g.taken.keys.slice(-left).flat();
  return keys.length ? { note: g.taken.note, keys } : undefined;
}

function sendReports() {
  clearTimeout(reportTimer);
  reportTimer = undefined;
  const events = reports.splice(0, 50);
  // Not reached (the server restarting): kept to try again a little later, by their own ids so
  // nothing counts twice, up to 200 waiting.
  if (events.length)
    void call("spell complete record", { events }).catch(() => {
      reports = [...events, ...reports].slice(0, 200);
      if (!reportTimer) reportTimer = setTimeout(sendReports, RETRY_MS);
    });
  if (reports.length) reportTimer = setTimeout(sendReports, REPORT_MS);
}

// Leaving the page sends what is waiting, as far as the page still can.
if (typeof window !== "undefined") window.addEventListener("pagehide", () => sendReports());

/**
 * What became of a ghost that went in this update without a key taking it: typed all through by
 * hand, typed past with other letters, or left.
 */
function endOf(g: GhostState, u: ViewUpdate): Outcome {
  for (const tr of u.transactions) {
    if (!tr.docChanged) continue;
    if (!tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose")) return "left";
    let typed = "";
    let here = true;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
      if (fromA !== g.at || toA !== g.at) here = false;
      typed += text.toString();
    });
    // All of it typed by hand, whatever came after it: typed in full.
    if (here && typed.startsWith(g.rest)) return "typed";
    // Its own letters typed, and something after them took it away: left.
    if (here && typed && g.rest.startsWith(typed)) return "left";
    return "past";
  }
  return "left";
}

/**
 * The offer to make words a link: a name just completed (section 4), or words naming a day
 * (docs/completion-plan.md, 15.1).
 */
interface LinkHint {
  from: number;
  to: number;
  /** The words as they stood when offered: linked only if the text there is still this. */
  text: string;
  target: string;
  shown: number;
  /** A day's only: where the hint is drawn (the caret, after one space or mark perhaps). */
  at?: number;
  /** A day's only: the day as said ("Wed 4 Nov"), the answer's key, and no Tab in a list item. */
  day?: { label: string; key?: string; para: number };
  /** An abbreviation's only: the short form Tab adds after its long form, " (WM)" (15.5). */
  add?: string;
  /** And its long form, to ask core again before writing. */
  long?: string;
}

/** Where a hint is drawn, and where the caret must be for Tab to take it. */
const hintPlace = (h: LinkHint) => h.at ?? h.to;

const setGhost = StateEffect.define<GhostState | null>();
/** The ghost goes and any answer on its way is dropped. */
const hideGhost = StateEffect.define<null>();
const setHint = StateEffect.define<LinkHint | null>();
const didFix = StateEffect.define<Fixed>();
const unfix = StateEffect.define<string>();
const endGlow = StateEffect.define<null>();
/** A paragraph, by where it starts, whose date was offered. */
const markDated = StateEffect.define<number>();
/** A short form whose definition was offered after it: not again in this note (15.5). */
const markDefined = StateEffect.define<string>();

interface AssistState {
  fix: boolean;
  complete: boolean;
  phrases: boolean;
  ghost: GhostState | null;
  hint: LinkHint | null;
  /** The fix just made, while nothing else has happened: Backspace puts it back. */
  last: Fixed | null;
  /** Words put back after a fix, in lower case: not fixed again in this note. */
  kept: ReadonlySet<string>;
  /** The glow on a fixed word. */
  glow: DecorationSet;
  /** Where paragraphs start whose date was offered: no other date of theirs is (15.1). */
  dated: readonly number[];
  /** Short forms whose definition was offered in this note (15.5). */
  defined: ReadonlySet<string>;
}

const glowMark = Decoration.mark({ class: "cm-fixed" });

const assistField = StateField.define<AssistState>({
  create: () => ({
    fix: false,
    complete: false,
    phrases: false,
    ghost: null,
    hint: null,
    last: null,
    kept: new Set(),
    glow: Decoration.none,
    dated: [],
    defined: new Set(),
  }),
  update(v, tr) {
    let { fix, complete, phrases, ghost, hint, last, kept, glow, dated, defined } = v;
    if (tr.docChanged && dated.length) dated = dated.map((p) => tr.changes.mapPos(p, -1));
    // Any change or move lets the hint go; the one that brings it carries its own effect.
    if (hint && (tr.docChanged || tr.selection)) hint = null;
    let fixedNow = false;
    // Typing the ghost's own letters moves it on; anything else takes it away. A new one comes
    // with its own effect.
    if (ghost && (tr.docChanged || tr.selection)) ghost = typedThrough(ghost, tr);
    glow = glow.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setAssist)) {
        fix = e.value.fix;
        complete = e.value.complete;
        phrases = e.value.phrases;
        ghost = null;
        hint = null;
      } else if (e.is(setGhost)) {
        ghost = e.value;
        // A ghost asked for after a date's hint replaces it; a hint gone before it could be read
        // leaves its paragraph free to offer again.
        if (ghost && hint) {
          const gone = hint;
          if (gone.day && Date.now() - gone.shown < DECLINE_MS)
            dated = dated.filter((p) => p !== gone.day?.para);
          hint = null;
        }
      } else if (e.is(markDated)) dated = [...dated, e.value];
      else if (e.is(markDefined)) defined = new Set([...defined, e.value]);
      else if (e.is(hideGhost)) {
        ghost = null;
        hint = null;
      } else if (e.is(setHint)) hint = e.value;
      else if (e.is(didFix)) {
        last = e.value;
        fixedNow = true;
        const to = e.value.from + e.value.fix.length;
        glow = Decoration.set([glowMark.range(e.value.from, to)]);
      } else if (e.is(endGlow)) glow = Decoration.none;
      else if (e.is(unfix)) {
        kept = new Set([...kept, e.value.toLowerCase()]);
        glow = Decoration.none;
      }
    }
    // The fix can be put back by Backspace only as the very next thing.
    if (!fixedNow && (tr.docChanged || tr.selection)) last = null;
    return { fix, complete, phrases, ghost, hint, last, kept, glow, dated, defined };
  },
  provide: (f) => [
    EditorView.decorations.from(f, (s) => s.glow),
    EditorView.decorations.from(f, (s) =>
      s.ghost?.replace
        ? Decoration.set([
            pinyinMark.range(s.ghost.at - s.ghost.replace, s.ghost.at),
            ghostAt(s.ghost.rest).range(s.ghost.at),
          ])
        : s.ghost
          ? Decoration.set([ghostAt(s.ghost.rest).range(s.ghost.at)])
          : s.hint
            ? Decoration.set([hintAt(s.hint).range(hintPlace(s.hint))])
            : Decoration.none,
    ),
  ],
});

/**
 * The ghost after a change: moved on and shorter when the change typed its first letters at its
 * place and left the caret after them, otherwise gone.
 */
function typedThrough(g: GhostState, tr: Transaction): GhostState | null {
  // Pinyin's rest takes the letters' place rather than following them: typing on lets it go (15.3).
  if (g.replace) return null;
  if (!tr.docChanged || !tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose"))
    return null;
  let typed: string | null = null;
  let ok = true;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
    if (typed !== null || fromA !== g.at || toA !== g.at) ok = false;
    typed = text.toString();
  });
  const t = typed as string | null;
  if (!ok || !t || !g.rest.startsWith(t)) return null;
  const at = g.at + t.length;
  const sel = tr.newSelection.main;
  if (!sel.empty || sel.head !== at) return null;
  const rest = g.rest.slice(t.length);
  return rest ? { ...g, at, rest } : null;
}

class Ghost extends WidgetType {
  constructor(readonly rest: string) {
    super();
  }
  eq(o: Ghost) {
    return o.rest === this.rest;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-ghost";
    s.setAttribute("aria-hidden", "true");
    s.textContent = this.rest;
    return s;
  }
  ignoreEvent() {
    return true;
  }
}
const ghostAt = (rest: string) => Decoration.widget({ widget: new Ghost(rest), side: 1 });
/** Pinyin letters a ghost would replace (15.3): underlined in the agent's dashed blue. */
const pinyinMark = Decoration.mark({ class: "cm-pinyin-typed" });

/**
 * "Tab: link", after a name just completed, or "Tab: link to Wed 4 Nov" after words naming a day
 * (in a list item too, where Tab otherwise indents: the hint says what Tab does, and Escape puts
 * Tab back to indenting): a button too, so a key is never the only way.
 */
class Hint extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: Hint) {
    return o.text === this.text;
  }
  toDOM(view: EditorView) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cm-link-hint";
    b.textContent = this.text;
    b.tabIndex = -1;
    const h = view.state.field(assistField).hint;
    const said = h?.day
      ? `Link to ${h.day.label}`
      : h?.add
        ? `Add ${h.add} after ${h.text}`
        : h
          ? `Link to ${h.target}`
          : "";
    if (said) {
      b.title = said;
      b.setAttribute("aria-label", said);
    }
    // Pressed, the focus stays in the note; the click makes the link.
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      makeLink(view, true);
    });
    return b;
  }
  ignoreEvent() {
    return true;
  }
}
const hintText = (h: LinkHint) =>
  h.day ? `Tab: link to ${h.day.label}` : h.add ? `Tab: add (${h.add})` : "Tab: link";
const hintAt = (h: LinkHint) => Decoration.widget({ widget: new Hint(hintText(h)), side: 1 });

/** A list item's line, where Tab indents: no hint there. */
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * Make the hinted name a link, once the hint has settled (a click needs no settling), only if the
 * text there is still the name. One change, its own step in the undo history.
 */
function makeLink(v: EditorView, clicked: boolean): boolean {
  const h = v.state.field(assistField).hint;
  if (!h) return false;
  // Held for a move, or read only: nothing is written.
  if (v.state.readOnly || v.state.facet(spellHeld)()) {
    v.dispatch({ effects: setHint.of(null) });
    return false;
  }
  const place = hintPlace(h);
  if (!clicked && (v.state.selection.main.head !== place || !v.state.selection.main.empty))
    return false;
  if (!clicked && Date.now() - h.shown < SETTLE_MS) {
    v.dispatch({ effects: setHint.of(null) });
    return false;
  }
  if (v.state.doc.sliceString(h.from, h.to) !== h.text) {
    v.dispatch({ effects: setHint.of(null) });
    return false;
  }
  if (h.add) {
    // The short form after its long form, so its first use defines it: " (WM)", as one change,
    // once core still gives it for the note's words as they are now.
    const short = h.add;
    const doc = v.state.doc;
    void stillGiven(v, short, h.long ?? h.text).then((ok) => {
      if (!ok || v.state.doc !== doc || v.state.field(assistField).hint !== h) return;
      const added = ` (${short})`;
      v.dispatch({
        changes: { from: h.to, insert: added },
        selection: { anchor: h.to + added.length },
        userEvent: "input.complete.add",
        annotations: isolateHistory.of("full"),
      });
      announce(`Added (${short}).`);
    });
    return true;
  }
  const link = h.target === h.text ? `[[${h.target}]]` : `[[${h.target}|${h.text}]]`;
  // The caret where it was: after the link, and after the space or mark that followed the words.
  const after = place - h.to;
  v.dispatch({
    changes: { from: h.from, to: h.to, insert: link },
    selection: { anchor: h.from + link.length + after },
    userEvent: "input.complete.link",
    annotations: isolateHistory.of("full"),
  });
  if (h.day) {
    reportHint(h, "taken");
    v.plugin(assistPlugin)?.tookDay(h, link);
  }
  announce(`Linked to ${h.day?.label ?? h.target}.`);
  return true;
}

/** What became of a day's hint (counted as the kind "date"), with its key for a turn-down. */
function reportHint(h: LinkHint, outcome: "taken" | "declined") {
  if (!h.day) return;
  reports.push({
    id: newId(),
    kind: "date",
    outcome,
    letters: 0,
    ...(h.day.key ? { key: h.day.key } : {}),
  });
  if (!reportTimer) reportTimer = setTimeout(sendReports, REPORT_MS);
}

/** The polite region a screen reader hears the completion from, once typing has paused. */
let region: HTMLElement | null = null;
export function announce(text: string) {
  if (!region) {
    region = document.createElement("div");
    region.className = "assist-announce";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    document.body.append(region);
  }
  region.textContent = text;
}

/**
 * Nodes in which no word is completed: code, links, properties and tables, where Tab moves to the
 * next cell. List items complete: Tab takes the rest while it shows, and indents when it does not
 * (2 November 2026).
 */
const NO_COMPLETE =
  /^(FencedCode|CodeBlock|InlineCode|CodeText|Link|URL|Autolink|HTMLBlock|HTMLTag|Table|TableCell|TableRow|Frontmatter|YAMLFrontMatter|Comment)$/;
const NO_FIX =
  /^(FencedCode|CodeBlock|InlineCode|CodeText|Link|URL|Autolink|HTMLBlock|HTMLTag|Frontmatter|YAMLFrontMatter|Comment)$/;

function inside(state: EditorState, pos: number, names: RegExp): boolean {
  for (
    let n: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, -1);
    n;
    n = n.parent as typeof n
  )
    if (names.test(n.name)) return true;
  // Properties at the note's start: a first line of ---, closed by another within the first lines.
  if (state.doc.lines > 1 && /^---\s*$/.test(state.doc.line(1).text)) {
    for (let n = 2; n <= Math.min(state.doc.lines, 200); n++) {
      const line = state.doc.line(n);
      if (/^(---|\.\.\.)\s*$/.test(line.text)) return pos <= line.to;
    }
  }
  return false;
}

/** The word of Latin letters just before a place, and where it starts. */
function wordBefore(state: EditorState, pos: number): { from: number; word: string } | null {
  const line = state.doc.lineAt(pos);
  // Only the line's end is searched, so a long line costs no more than a short one; a word longer
  // than that is never fixed (the command takes 64 characters).
  const before = line.text.slice(Math.max(0, pos - line.from - 130), pos - line.from);
  const m = /(\p{Script=Latin}[\p{Script=Latin}\p{M}'’]*)$/u.exec(before);
  const found = m?.[1];
  if (!found) return null;
  const from = pos - found.length;
  // A word joined to something before it (a path, a number, a #tag, an @) is not a word to touch.
  const prev = state.doc.sliceString(from - 1, from);
  // A letter before it: the search began inside a word too long to touch.
  if (/[\p{N}_/\\@#.[`\p{Script=Latin}]/u.test(prev)) return null;
  return { from, word: found.replace(/['’]+$/, "") };
}

/**
 * What a completion goes on from: up to the last six words before the caret on its line, joined by
 * single spaces, so a note's name can complete whole ("Ye W"); the last word alone completes as a
 * word when it has three letters. Null when neither could.
 */
function startBefore(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos);
  const whole = line.text.slice(0, pos - line.from);
  // Only the line's end is searched (the command takes 64 characters), so a long line of letters
  // costs no more than a short one.
  const before = whole.slice(-130);
  const m = /((?:[\p{Script=Latin}\p{M}\p{N}]+ ){0,5}[\p{Script=Latin}\p{M}\p{N}]+)$/u.exec(before);
  let found = m?.[1];
  if (!found) return null;
  // Joined to something before it (a path, a #tag, an @, a link) is not a start to touch: the
  // run begins after that word.
  const prev = whole.slice(0, whole.length - found.length).slice(-1);
  // A letter before it: the search began inside a long word, so that word is not whole.
  if (/[\p{N}_/\\@#.[`'’\p{Script=Latin}\p{M}-]/u.test(prev)) {
    if (!found.includes(" ")) return null;
    found = found.slice(found.indexOf(" ") + 1);
  }
  const last = found.slice(found.lastIndexOf(" ") + 1);
  const word = /^\p{Script=Latin}[\p{Script=Latin}\p{M}]{2,}$/u.test(last);
  // A name is asked for only while its last word is begun with a capital or a digit ("Ye W",
  // "Apollo 1"), so not at every pause in a sentence ("I am"); with three letters the last word is
  // asked for as a word, and a name in lower case still completes from there.
  const name =
    found.includes(" ") && [...found.replace(/ /g, "")].length >= 3 && /^[\p{Lu}\p{N}]/u.test(last);
  // Two words or more, the last begun: an abbreviation's long form may go on ("world m", 15.5).
  const longForm = found.includes(" ") && /^\p{Script=Latin}/u.test(last);
  if (!word && !name && !longForm) return null;
  // The command takes 64 characters: a longer run keeps its last words.
  let start = found;
  while ([...start].length > 64 && start.includes(" ")) start = start.slice(start.indexOf(" ") + 1);
  return [...start].length > 64 ? null : start;
}

/**
 * Pinyin with an apostrophe between syllables, "xi'an" or "zhang’san" (15.3), which a word's start
 * never holds: the letters alone, after a space, punctuation, a Chinese character or the line's start.
 */
function pinyinStart(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos);
  const whole = line.text.slice(Math.max(0, pos - line.from - 40), pos - line.from);
  const m = /(?<![\p{Script=Latin}\p{M}\p{N}_/\\@#.[`'’=&%+~-])([a-z]+(?:['’][a-z]+)+)$/u.exec(
    whole,
  );
  // An English contraction ("don't", "it's", "we'll") is not asked: no syllable is t, s, d, m, ll or ve.
  if (!m?.[1] || /['’](?:t|s|d|m|ll|ve)$/.test(m[1])) return null;
  return m[1];
}

/**
 * What a phrase goes on from (docs/completion-plan.md, section 2): the end of the line before the
 * caret, up to 200 characters begun at a word, when it ends in a space after a word (`space`) or
 * in letters of a word after a space and a word. Null otherwise. A ghost after a space is never
 * asked in a list item or right after a list or task marker, where Tab indents.
 */
function phraseStart(state: EditorState, pos: number): { start: string; space: boolean } | null {
  const line = state.doc.lineAt(pos);
  const whole = line.text.slice(0, pos - line.from);
  const space = /\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]* $/u.test(whole);
  const letters =
    /\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]*[ \t]+\p{Script=Latin}[\p{Script=Latin}\p{M}]*$/u.test(
      whole,
    );
  if (!space && !letters) return null;
  if (space && (/^\s*([-*+]|\d+[.)])(\s+\[[ xX]\])?\s+$/.test(whole) || inside(state, pos, LIST)))
    return null;
  let start = whole.slice(-200);
  // Begun at a word: a cut word at the front is dropped.
  if (start.length < whole.length) start = start.slice(start.search(/\s/) + 1);
  return start.trim() ? { start, space } : null;
}

const LIST = /^(ListItem|BulletList|OrderedList|Task)$/;

/** A heading's marker, or a list item's, where a sequence may go on. */
const SEQUENCE_LINE = /^(#{1,6}[ \t]|[ \t]*([-*+]|\d{1,9}[.)])[ \t])/;

/**
 * Words ending in a day word, perhaps then one space or mark: only then is a date's hint asked for
 * (15.1), so a pause in ordinary prose costs nothing.
 */
const DAY_END =
  /(?:(?:^|[^\p{L}\p{N}])(?:\p{N}+(?:st|nd|rd|th)?|(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?|wednesday|thursday|saturday|tuesday|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|tomorrow|yesterday|next)|[天日号]|(?:周|星期|礼拜)[一二三四五六日天])[ \u00a0.,;:!?，。；：！？、]?$/iu;

/** Where the caret's paragraph starts: its first line after a blank one, or its list item's. */
function paragraphStart(state: EditorState, pos: number): number {
  let line = state.doc.lineAt(pos);
  while (line.number > 1 && !LIST_LINE.test(line.text)) {
    const prev = state.doc.line(line.number - 1);
    if (!/\S/.test(prev.text)) break;
    line = prev;
  }
  return line.from;
}

/** Whether a ghost fits on the line after the caret, so nothing wraps. */
function fits(v: EditorView, at: number, rest: string): boolean {
  const caret = v.coordsAtPos(at);
  const box = v.contentDOM.getBoundingClientRect();
  // A Chinese, Japanese or Korean character takes about two Latin ones (a Pinyin ghost, 15.3).
  const wide =
    rest.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/gu,
    )?.length ?? 0;
  return !caret || caret.left + (rest.length + wide) * v.defaultCharacterWidth <= box.right - 8;
}

/** A key that finishes a word: a space or a mark after letters. */
const FINISHES = /^[\s.,;:!?)\]}"'”’»，。；：！？、]$/u;

const assistPlugin = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    said: ReturnType<typeof setTimeout> | undefined;
    /** Takes "Tab: link" away after its two seconds. */
    hintTimer: ReturnType<typeof setTimeout> | undefined;
    /** Asks for a date's hint once typing has paused (15.1). */
    dateTimer: ReturnType<typeof setTimeout> | undefined;
    /** A day's link just made: Cmd-Z back to the plain words counts as turning it down. */
    took: { hint: LinkHint; link: string } | null = null;
    /** An abbreviation Tab just wrote: Cmd-Z right after counts as turning it down (15.5). */
    tookAbbrev: { at: number; rest: string; key?: string | undefined } | null = null;
    /** Goes up with everything that happens: an answer for an older count is dropped. */
    count = 0;
    /**
     * An input method committed: nothing is asked for until a Latin letter is typed outside one,
     * so a space that ends a Chinese word never calls up a phrase.
     */
    afterIme = false;
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      // A ghost gone, or another in its place: what became of it, unless a key said already.
      const was = u.startState.field(assistField).ghost;
      const is = u.state.field(assistField).ghost;
      if (was && is?.id !== was.id) report(was, endOf(was, u));
      const hint = u.state.field(assistField).hint;
      if (hint !== u.startState.field(assistField).hint) {
        clearTimeout(this.hintTimer);
        // A name's hint goes after two seconds; a day's stays until something else happens.
        if (hint && !hint.day)
          this.hintTimer = setTimeout(() => {
            const v = this.view;
            if (v.dom.isConnected && v.state.field(assistField).hint === hint)
              v.dispatch({ effects: setHint.of(null) });
          }, LINK_HINT_MS);
      }
      const hidden = u.transactions.some((t) => t.effects.some((e) => e.is(hideGhost)));
      if (u.docChanged) {
        this.undidDay(u);
        this.undidAbbrev(u);
      }
      if (!u.docChanged && !u.selectionSet && !u.focusChanged && !hidden) return;
      this.count++;
      clearTimeout(this.timer);
      clearTimeout(this.said);
      clearTimeout(this.dateTimer);
      const s = u.state.field(assistField);
      if (u.docChanged) this.noteIme(u);
      if (isResting(u.state) || u.view.composing) return;
      // A word just finished by a typed space or mark: ask for its fix.
      if (s.fix && u.docChanged) {
        const typed = u.transactions.find((t) => t.isUserEvent("input.type"));
        if (typed) this.maybeFix(typed);
      }
      if (!s.complete || !u.docChanged) return;
      // Only after the writer's own typing: a change Pompom or an agent made (a put, Move all to
      // today, a reload) asks for nothing, so no ghost appears where no one was writing. A word Tab
      // just completed ("next Fri" to "next Friday") may still be a day to link.
      if (!u.transactions.some((t) => t.isUserEvent("input.type") || t.isUserEvent("delete"))) {
        const took = u.transactions.some(
          (t) =>
            t.isUserEvent("input.complete") &&
            !t.isUserEvent("input.complete.link") &&
            !t.isUserEvent("input.complete.add"),
        );
        if (took) this.dateTimer = setTimeout(() => this.maybeDate(), AFTER_SPACE_MS);
        return;
      }
      // Typed through: the ghost moved on with no request; heard again after the next pause.
      const g = s.ghost;
      if (g && u.startState.field(assistField).ghost) {
        const mine = this.count;
        this.said = setTimeout(() => {
          if (mine === this.count) announce(`Completion: ${g.rest}. Tab to take it.`);
        }, 1000);
        return;
      }
      const head = u.state.selection.main.head;
      const afterSpace = head > 0 && u.state.doc.sliceString(head - 1, head) === " ";
      this.timer = setTimeout(() => this.maybeComplete(), afterSpace ? AFTER_SPACE_MS : 150);
      this.dateTimer = setTimeout(() => this.maybeDate(), AFTER_SPACE_MS);
    }
    /** A day's link Tab or a click just made, undone by Cmd-Z: turned down (15, "Undoing"). */
    undidDay(u: ViewUpdate) {
      const took = this.took;
      if (!took) return;
      this.took = null;
      if (!u.transactions.some((t) => t.isUserEvent("undo"))) return;
      const { from, text } = took.hint;
      if (u.state.doc.sliceString(from, from + text.length) === text)
        reportHint(took.hint, "declined");
    }
    /** An abbreviation Tab wrote, undone by Cmd-Z as the very next change: turned down. */
    undidAbbrev(u: ViewUpdate) {
      const took = this.tookAbbrev;
      if (!took) return;
      this.tookAbbrev = null;
      if (!took.key || !u.transactions.some((t) => t.isUserEvent("undo"))) return;
      if (u.state.doc.sliceString(took.at, took.at + took.rest.length) === took.rest) return;
      reports.push({
        id: newId(),
        kind: "abbreviation",
        outcome: "declined",
        letters: 0,
        key: took.key,
      });
      if (!reportTimer) reportTimer = setTimeout(sendReports, REPORT_MS);
    }
    tookGhost(g: GhostState) {
      if (g.kind !== "abbreviation") return;
      queueMicrotask(() => {
        this.tookAbbrev = { at: g.at, rest: g.rest, key: g.key };
      });
    }
    tookDay(hint: LinkHint, link: string) {
      // Set after the link's own update has passed, so only the next change is looked at.
      queueMicrotask(() => {
        this.took = { hint, link };
      });
    }
    /**
     * The date hint (docs/completion-plan.md, 15.1): asked of core once typing has paused, at a
     * line's end after words that end in a day word, when no ghost shows; drawn after the caret.
     * Not in a heading, a task line (core's rule), code, a link, the properties or a table; once
     * per paragraph; after an input method's commit too, since it offers no text, never while one
     * composes.
     */
    maybeDate() {
      const v = this.view;
      const state = v.state;
      const s = state.field(assistField);
      const sel = state.selection.main;
      if (!s.complete || s.ghost || s.hint || !sel.empty || v.composing || cardOpen()) return;
      if (completionStatus(state) !== null || state.facet(spellHeld)() || isResting(state)) return;
      const line = state.doc.lineAt(sel.head);
      if (sel.head !== line.to || /^#{1,6}\s/.test(line.text)) return;
      const start = line.text.slice(-200);
      if (!DAY_END.test(start)) return;
      if (inside(state, sel.head, NO_COMPLETE)) return;
      const para = paragraphStart(state, sel.head);
      if (s.dated.includes(para)) return;
      const mine = this.count;
      void call<{
        key?: string;
        day?: { date: string; words: string; from: number; target: string; label: string };
      }>("spell complete", { start, note: state.facet(spellNote)(), date: true })
        .then((r) => {
          const day = r.day;
          if (!day || mine !== this.count || v.composing || cardOpen()) return;
          if (v.state.doc !== state.doc || !v.state.selection.main.eq(sel)) return;
          const now = v.state.field(assistField);
          if (now.ghost || now.hint) return;
          const from = sel.head - start.length + day.from;
          const to = from + day.words.length;
          if (from < line.from || state.doc.sliceString(from, to) !== day.words) return;
          // A link cannot hold these as words.
          if (/[|[\]\n]/.test(day.words)) return;
          const hint: LinkHint = {
            from,
            to,
            text: day.words,
            target: day.target,
            shown: Date.now(),
            at: sel.head,
            day: { label: day.label, para, ...(r.key ? { key: r.key } : {}) },
          };
          if (!fits(v, sel.head, hintText(hint))) return;
          v.dispatch({ effects: [setHint.of(hint), markDated.of(para)] });
          this.said = setTimeout(() => {
            if (mine === this.count) announce(`Link to ${day.label}: Tab, or the button.`);
          }, 1000);
        })
        .catch(() => {});
    }
    /** Whether an input method has just committed, or a Latin letter has been typed since. */
    noteIme(u: ViewUpdate) {
      for (const t of u.transactions) {
        if (!t.docChanged) continue;
        if (t.isUserEvent("input.type.compose")) this.afterIme = true;
        else if (t.isUserEvent("input.type")) {
          let latin = false;
          t.changes.iterChanges((_a, _b, _c, _d, text) => {
            if (/\p{Script=Latin}/u.test(text.toString())) latin = true;
          });
          if (latin) this.afterIme = false;
        }
      }
    }
    maybeFix(tr: Transaction) {
      let inserted = "";
      let at = -1;
      tr.changes.iterChanges((_fa, _ta, _fb, tb, text) => {
        inserted = text.toString();
        at = tb;
      });
      if (!FINISHES.test(inserted) || at < 1) return;
      const state = this.view.state;
      const w = wordBefore(state, at - inserted.length);
      if (!w || [...w.word].length < 3) return;
      if (state.field(assistField).kept.has(w.word.toLowerCase())) return;
      if (inside(state, w.from, NO_FIX)) return;
      // A name after a `:` trigger, or a short name `:tada:` just closed, is never fixed (live/emoji.ts).
      if (triggerAt(state, at - inserted.length)) return;
      if (state.facet(spellHeld)()) return;
      const mine = this.count;
      const doc = state.doc;
      void call<{ fix?: string }>("spell fix", { word: w.word, note: state.facet(spellNote)() })
        .then((r) => {
          const v = this.view;
          if (!r.fix || mine !== this.count || v.state.doc !== doc || v.composing) return;
          if (v.state.doc.sliceString(w.from, w.from + w.word.length) !== w.word) return;
          v.dispatch({
            changes: { from: w.from, to: w.from + w.word.length, insert: r.fix },
            effects: didFix.of({ from: w.from, typed: w.word, fix: r.fix }),
            userEvent: "input.fix",
            annotations: isolateHistory.of("full"),
          });
          setTimeout(() => {
            if (v.dom.isConnected) v.dispatch({ effects: endGlow.of(null) });
          }, 1200);
        })
        .catch(() => {});
    }
    maybeComplete() {
      const v = this.view;
      const state = v.state;
      const sel = state.selection.main;
      if (!sel.empty || v.composing || cardOpen() || completionStatus(state) !== null) return;
      if (this.afterIme || state.facet(spellHeld)()) return;
      const line = state.doc.lineAt(sel.head);
      if (sel.head !== line.to) return;
      if (inside(state, sel.head, NO_COMPLETE)) return;
      // No ghost for a name after a `:` trigger, even before the emoji menu opens.
      if (triggerAt(state, sel.head)) return;
      const mine = this.count;
      // The next item of a sequence (docs/completion-plan.md, 15.6), from the note's own words
      // with no request: after a heading's marker, or a letter of a list item.
      const sequence = SEQUENCE_LINE.test(line.text)
        ? nextInSequence(state.doc.toString(), line.number)
        : null;
      if (sequence) {
        if (!fits(v, sel.head, sequence.rest)) return;
        v.dispatch({
          effects: setGhost.of({
            at: sel.head,
            rest: sequence.rest,
            kind: "sequence",
            shown: Date.now(),
            id: newId(),
          }),
        });
        this.said = setTimeout(() => {
          if (mine === this.count) announce(`Completion: ${sequence.item}. Tab to take it.`);
        }, 1000);
        return;
      }
      const phrase = state.field(assistField).phrases ? phraseStart(state, sel.head) : null;
      // A short form just typed and a space (15.5), asked for its definition when phrases are off.
      const short = phrase ? null : shortStart(state, sel.head);
      const start =
        phrase?.start ?? short ?? startBefore(state, sel.head) ?? pinyinStart(state, sel.head);
      if (!start) return;
      const saved = state.facet(assistSaved)();
      // A short form whose definition is not wanted here is named, so the next kind may answer.
      const typedShort = shortBefore(start);
      const skip = typedShort && !definitionWanted(state, typedShort, "") ? [typedShort] : [];
      const ask = (without: string[]) =>
        call<{
          rest?: string;
          kind?: Kind;
          key?: string;
          taken?: Taken;
          link?: { path: string; target: string; length: number };
          abbrev?: { short: string; long: string; define?: boolean; private?: boolean };
          replace?: number;
        }>("spell complete", {
          start,
          note: state.facet(spellNote)(),
          ...(without.length ? { skip: without } : {}),
          ...(phrase
            ? {
                next: true,
                dirty: saved.dirty,
                line: line.number,
                ...(saved.revision ? { revision: saved.revision } : {}),
              }
            : {}),
        });
      const show = (r: Awaited<ReturnType<typeof ask>>) => {
        if (!r.rest || mine !== this.count || v.composing || cardOpen()) return;
        if (v.state.doc !== state.doc || !v.state.selection.main.eq(sel)) return;
        if (!fits(v, sel.head, r.rest)) return;
        const a = r.kind === "abbreviation" ? r.abbrev : undefined;
        // A definition where the note writes its long form already: asked again without it, so
        // the next kind may answer (Codex review).
        if (a?.define && !definitionWanted(v.state, a.short, a.long)) {
          if (!skip.includes(a.short)) void ask([...skip, a.short]).then(show, () => {});
          return;
        }
        const longFrom = a && !a.define ? sel.head - (a.long.length - r.rest.length) : -1;
        const ghostAbbrev =
          a && (a.define || longFrom >= line.from)
            ? {
                short: a.short,
                long: a.long,
                from: a.define ? sel.head : longFrom,
                ...(a.define ? { define: true } : {}),
                // Whether "Tab: add" may follow, worked out now rather than inside the Tab.
                ...(!a.define && neitherWritten(v.state, a.short, a.long, longFrom, sel.head)
                  ? { add: true }
                  : {}),
              }
            : undefined;
        if (a && !ghostAbbrev) return;
        // Pinyin (15.3): the letters it replaces lie on this line, just before the caret.
        const replace = r.kind === "pinyin" ? r.replace : undefined;
        if (r.kind === "pinyin" && (!replace || sel.head - replace < line.from)) return;
        // Joined to what is before it on the line ("q=liucixin"), as core's Tab check reads it:
        // the ghost would show and Tab refuse it (Codex r3, 10 November 2026).
        if (r.kind === "pinyin" && replace) {
          const prev = v.state.sliceDoc(sel.head - replace - 1, sel.head - replace);
          if (
            prev &&
            !/\s/u.test(prev) &&
            !/\p{Script=Han}/u.test(prev) &&
            /[\p{L}\p{N}_\-./@#\\~+=&%'’]/u.test(prev)
          )
            return;
        }
        v.dispatch({
          effects: [
            ...(a?.define ? [markDefined.of(a.short)] : []),
            setGhost.of({
              at: sel.head,
              rest: r.rest,
              kind: r.kind ?? "word",
              shown: Date.now(),
              id: newId(),
              ...(r.key ? { key: r.key } : {}),
              ...(r.kind === "phrase" && r.taken ? { taken: r.taken } : {}),
              ...(r.kind === "name" && r.link && r.link.length > 0 && r.link.length <= sel.head
                ? { link: { target: r.link.target, from: sel.head - r.link.length } }
                : {}),
              ...(replace ? { replace } : {}),
              // A Chinese name of a note: its link hint follows it, from where the letters start.
              ...(replace && r.link
                ? { link: { target: r.link.target, from: sel.head - replace } }
                : {}),
              ...(ghostAbbrev ? { abbrev: ghostAbbrev } : {}),
            }),
          ],
        });
        // All that Tab writes, every word of a name: "San Francisco Bay Area"; for a phrase,
        // the words it goes on from too: "dark forest theory".
        const words = start.trimEnd().split(" ");
        const word =
          r.kind === "phrase"
            ? `${words.slice(-2).join(" ")}${start.endsWith(" ") ? " " : ""}${r.rest}`
            : (start.split(" ").pop() ?? "") + r.rest;
        const said = replace
          ? `Completion: ${r.rest}, for ${v.state.sliceDoc(sel.head - replace, sel.head)}. Tab to take it.`
          : `Completion: ${word}. Tab to take it.`;
        this.said = setTimeout(() => {
          if (mine === this.count) announce(said);
        }, 1000);
      };
      void ask(skip).then(show, () => {});
    }
    destroy() {
      // A ghost still showing as the editor goes: left.
      const g = this.view.state.field(assistField, false)?.ghost;
      if (g) report(g, "left");
      clearTimeout(this.timer);
      clearTimeout(this.said);
      clearTimeout(this.hintTimer);
      clearTimeout(this.dateTimer);
    }
  },
  {
    eventHandlers: {
      // An input method starting, or the focus leaving: the ghost goes at once, and no late
      // answer brings it back.
      compositionstart(_e, view) {
        this.afterIme = true;
        if (view.state.field(assistField).ghost) view.dispatch({ effects: hideGhost.of(null) });
        else this.count++;
      },
      // An input method's commit: a day it wrote may be offered once typing pauses.
      compositionend() {
        clearTimeout(this.dateTimer);
        this.dateTimer = setTimeout(() => this.maybeDate(), AFTER_SPACE_MS);
      },
      blur(_e, view) {
        const s = view.state.field(assistField);
        if (s.ghost || s.hint) view.dispatch({ effects: hideGhost.of(null) });
        else this.count++;
      },
    },
  },
);

/** Write the ghost, with the hint that may follow it: one change, its own step in the undo history. */
function takeGhost(v: EditorView, g: GhostState) {
  // Pinyin's rest takes the place of the letters typed (15.3); every other kind goes after them.
  const from = g.at - (g.replace ?? 0);
  const to = from + g.rest.length;
  const hint = g.link ? linkHint(v, g, to) : g.abbrev ? addHint(v, g, to) : null;
  report(g, "taken");
  v.dispatch({
    changes: { from, to: g.at, insert: g.rest },
    selection: { anchor: to },
    userEvent: "input.complete",
    annotations: isolateHistory.of("full"),
    ...(hint ? { effects: setHint.of(hint) } : {}),
  });
  v.plugin(assistPlugin)?.tookGhost(g);
  if (hint) announce(hint.add ? `Tab to add (${hint.add}).` : `Tab to link to ${hint.target}.`);
}

/**
 * Whether core still gives an abbreviation for this note, judged by its words as they are now
 * (`spell abbreviations` with the note's text), before Tab writes any of it (15.5).
 */
async function stillGiven(v: EditorView, short: string, long: string): Promise<boolean> {
  try {
    const r = await call<{ abbreviations: { short: string; long: string }[] }>(
      "spell abbreviations",
      { start: short, note: v.state.facet(spellNote)(), text: v.state.doc.toString() },
    );
    const want = long.toLowerCase();
    return r.abbreviations.some((a) => a.short === short && a.long.toLowerCase() === want);
  } catch {
    return false;
  }
}

/**
 * Whether core still gives this Pinyin's term for the note's words as they are now (`spell pinyin`
 * with the note's text: a private tag added and not yet saved), before Tab writes it (15.3).
 */
async function stillPinyin(v: EditorView, g: GhostState): Promise<boolean> {
  if (!g.replace) return false;
  const line = v.state.doc.lineAt(g.at);
  const start = v.state.sliceDoc(Math.max(line.from, g.at - 200), g.at);
  try {
    const r = await call<{
      rest?: string;
      kind?: string;
      replace?: number;
      link?: { target: string };
    }>("spell pinyin", {
      start,
      note: v.state.facet(spellNote)(),
      text: v.state.doc.toString(),
    });
    // The link too, since the note's privacy as it stands now decides which notes it may name.
    return (
      r.kind === "pinyin" &&
      r.rest === g.rest &&
      r.replace === g.replace &&
      r.link?.target === g.link?.target
    );
  } catch {
    return false;
  }
}

/** Tab takes the ghost, Escape hides it, Backspace puts back a fix just made. */
const assistKeys = Prec.highest(
  keymap.of([
    {
      key: "Tab",
      run: (v) => {
        if (v.state.field(assistField).hint) return makeLink(v, false);
        const g = v.state.field(assistField).ghost;
        if (!g || v.state.selection.main.head !== g.at) return false;
        // Not settled yet: Tab keeps its usual meaning (an indent, a tab), and the ghost goes.
        if (Date.now() - g.shown < SETTLE_MS) {
          v.dispatch({ effects: hideGhost.of(null) });
          return false;
        }
        // An abbreviation or a Pinyin term is written only once core still gives it, for the note's words as they
        // are now (a private tag dropped and not yet saved, a source made private): Codex review.
        if ((g.kind === "abbreviation" && g.abbrev) || g.kind === "pinyin") {
          const doc = v.state.doc;
          const still = g.abbrev ? stillGiven(v, g.abbrev.short, g.abbrev.long) : stillPinyin(v, g);
          void still.then((ok) => {
            const now = v.state.field(assistField).ghost;
            if (v.state.doc !== doc || now?.id !== g.id) return;
            if (!ok) v.dispatch({ effects: hideGhost.of(null) });
            else takeGhost(v, now);
          });
          return true;
        }
        takeGhost(v, g);
        return true;
      },
    },
    {
      key: "Escape",
      run: (v) => {
        const s = v.state.field(assistField);
        if (!s.ghost && !s.hint) return false;
        // Turned down, once it has shown long enough to be read; sooner, it counts for nothing.
        if (s.ghost) report(s.ghost, Date.now() - s.ghost.shown >= DECLINE_MS ? "declined" : null);
        else if (s.hint?.day && Date.now() - s.hint.shown >= DECLINE_MS)
          reportHint(s.hint, "declined");
        v.dispatch({ effects: hideGhost.of(null) });
        return true;
      },
    },
    {
      key: "Backspace",
      run: (v) => {
        const last = v.state.field(assistField).last;
        if (!last) return false;
        const to = last.from + last.fix.length;
        if (v.state.doc.sliceString(last.from, to) !== last.fix) return false;
        v.dispatch({
          changes: { from: last.from, to, insert: last.typed },
          effects: unfix.of(last.typed),
          userEvent: "input.unfix",
          annotations: isolateHistory.of("full"),
        });
        return true;
      },
    },
  ]),
);

/**
 * The hint for a name Tab is completing: none in a list item (where Tab indents), none where it
 * would not fit on the line, and none unless the name's start is still where it was asked.
 */
function linkHint(v: EditorView, g: GhostState, to: number): LinkHint | null {
  const link = g.link;
  if (!link) return null;
  const line = v.state.doc.lineAt(g.at);
  if (link.from < line.from || LIST_LINE.test(line.text) || inside(v.state, g.at, LIST))
    return null;
  const caret = v.coordsAtPos(g.at);
  const box = v.contentDOM.getBoundingClientRect();
  if (caret && caret.left + (g.rest.length + 11) * v.defaultCharacterWidth > box.right - 8)
    return null;
  // Pinyin's term replaces its letters, so the name is the term alone (15.3).
  const text = g.replace ? g.rest : v.state.doc.sliceString(link.from, g.at) + g.rest;
  // A name a link cannot hold as it stands is left as words.
  if (/[|[\]\n]/.test(text) || /[|[\]#^\n]/.test(link.target)) return null;
  return { from: link.from, to, text, target: link.target, shown: Date.now() };
}

/**
 * "Tab: add (WM)" after a long form Tab is completing (15.5): only where neither form is written
 * elsewhere in the note, not in a list item (where Tab indents), and only where it fits.
 */
function addHint(v: EditorView, g: GhostState, to: number): LinkHint | null {
  const a = g.abbrev;
  if (!a?.add) return null;
  const state = v.state;
  const line = state.doc.lineAt(g.at);
  if (a.from < line.from || LIST_LINE.test(line.text) || inside(state, g.at, LIST)) return null;
  const text = state.doc.sliceString(a.from, g.at) + g.rest;
  if (text.toLowerCase() !== a.long.toLowerCase()) return null;
  const hint: LinkHint = {
    from: a.from,
    to,
    text,
    target: "",
    shown: Date.now(),
    add: a.short,
    long: a.long,
  };
  const caret = v.coordsAtPos(g.at);
  const box = v.contentDOM.getBoundingClientRect();
  const width = g.rest.length + hintText(hint).length;
  if (caret && caret.left + width * v.defaultCharacterWidth > box.right - 8) return null;
  return hint;
}

/** Whether a short form is written in a text as a word of its own (perhaps with a plural "s"). */
function wordIn(text: string, short: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${short}s?(?![\\p{L}\\p{N}])`, "u").test(text);
}

/** A short form just typed and a space (15.5): "WM ", "LLMs ". */
const SHORT_SPACE = /(?<![\p{L}\p{N}_/\\@#.[`'’-])(\p{Lu}{2,6})s? $/u;

/** The short form a start ends in, followed by a space. */
const shortBefore = (start: string) => SHORT_SPACE.exec(start)?.[1] ?? null;

/**
 * What a definition after a short form goes on from: the line's end before the caret when it ends
 * in a short form and a space; never in a list item, where Tab indents.
 */
function shortStart(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos);
  const whole = line.text.slice(0, pos - line.from);
  if (!SHORT_SPACE.test(whole)) return null;
  if (LIST_LINE.test(line.text) || inside(state, pos, LIST)) return null;
  let start = whole.slice(-200);
  if (start.length < whole.length) start = start.slice(start.search(/\s/) + 1);
  return start.trim() ? start : null;
}

/**
 * Whether a short form's definition may be offered (15.5): once per note, not in a list item, and
 * not where the note already defines it or writes its long form.
 */
function definitionWanted(state: EditorState, short: string, long: string): boolean {
  if (state.field(assistField).defined.has(short)) return false;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  if (LIST_LINE.test(line.text) || inside(state, pos, LIST)) return false;
  const doc = state.doc.toString();
  if (long && doc.toLowerCase().includes(long.toLowerCase())) return false;
  return !new RegExp(`[(（]\\s*${short}s?\\s*[)）]`, "u").test(doc);
}

/**
 * Whether neither form of an abbreviation is written in the note outside the long form being
 * completed (from `from` to `to`), for "Tab: add" (15.5).
 */
function neitherWritten(state: EditorState, short: string, long: string, from: number, to: number) {
  const doc = state.doc.toString();
  const rest = `${doc.slice(0, from)}\n${doc.slice(to)}`;
  return !rest.toLowerCase().includes(long.toLowerCase()) && !wordIn(rest, short);
}

/** How the note stands against its saved file (LiveEditor supplies it). */
export const assistSaved = Facet.define<() => Saved, () => Saved>({
  combine: (v) => v[0] ?? (() => ({ dirty: true })),
});

/** Fixing and completing, starting on or off as the settings are. */
export function assist(o: {
  fix: boolean;
  complete: boolean;
  phrases: boolean;
  saved: () => Saved;
}): Extension {
  return [
    assistSaved.of(o.saved),
    assistField.init(() => ({
      fix: o.fix,
      complete: o.complete,
      phrases: o.phrases,
      ghost: null,
      hint: null,
      last: null,
      kept: new Set(),
      glow: Decoration.none,
      dated: [],
      defined: new Set(),
    })),
    assistPlugin,
    assistKeys,
  ];
}
