// A task's day, offered from its words (docs/task-reminder-offer-plan.md, part A). The editor keeps,
// for each line typed while writing, when it was last typed in; when the cursor leaves an open task
// line typed in, and once the note comes to rest (and its render, with the links core resolved, has
// come) for any not asked about yet, the line is asked about (core's `task offer`), and one whose
// words name a day to come gets a chip at its end, in blue and dashed: "Remind Tue 20 Oct, 15:00".
// Accepting turns those words into the day's link and a leading time, in one change that one Cmd-Z
// undoes; the day's note is made first if it is missing. The chip never shows on the line being
// written, never takes the focus, and nothing changes unless it is accepted (20 October 2026).
// The one exception (docs/reminders-review-plan.md, A3, 5 November 2026): a line whose own typed
// words ask for a reminder ("remind me", 提醒我), read with certainty, is set by itself at rest or on
// leaving the note, saved as typed first, its confirmation in the chip's slot with Undo.
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  type ChangeSet,
  type EditorState,
  type Extension,
  Facet,
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { call } from "../api.ts";
import { setMap } from "./drawn.ts";
import { control } from "./focus.ts";
import { keepPlace } from "./keep-place.ts";
import { forgetKept } from "./kept.ts";
import { linkedDay } from "./lineDay.ts";
import { noteDay } from "./livePreview.ts";
import { readTypedTime } from "./remindEarlier.ts";
import { dayWords } from "./repeatStory.ts";
import { focusOwner, isResting } from "./resting.ts";
import { typedIn, typedOver, typedWords } from "./typedWords.ts";

/** An open task line: its box and its words. */
const OPEN_TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s/;

/** When a line was last typed in: kept on the line, so it follows the line through undo and redo. */
class TypedAt extends RangeValue {
  /** `pasted`: words brought in at `at`, written at another time; only a fixed date is offered. */
  constructor(
    readonly at: number,
    readonly pasted = false,
  ) {
    super();
  }
  // Kept with the words after it: Enter at a line's start moves the time down with the line.
  override startSide = 1;
  override endSide = 1;
  eq(other: RangeValue) {
    return other instanceof TypedAt && other.at === this.at && other.pasted === this.pasted;
  }
}

/** Put back the typing times some lines had: what undoing a typing change restores. */
const restoreTyped = StateEffect.define<{
  lines: number[];
  ranges: { from: number; at: number; pasted: boolean }[];
}>({
  // Kept within the document mapped from: a line's start can sit at its very end.
  map: (v, ch) => ({
    lines: v.lines.map((p) => ch.mapPos(Math.min(p, ch.length), -1)),
    ranges: v.ranges.map((r) => ({
      from: ch.mapPos(Math.min(r.from, ch.length), -1),
      at: r.at,
      pasted: r.pasted,
    })),
  }),
});

/** Typing times kept from an earlier visit (part C1), put back on their lines when the note opens. */
const restoredTyped = StateEffect.define<{ from: number; at: number }[]>({
  map: (v, ch) => v.map((r) => ({ from: ch.mapPos(r.from, 1), at: r.at })),
});

const isTyping = (tr: Transaction) =>
  tr.docChanged &&
  (tr.isUserEvent("input.type") || tr.isUserEvent("input.complete") || tr.isUserEvent("delete")) &&
  !tr.isUserEvent("input.paste");

/** The starts of the lines a change touched, in a document. */
function touchedLines(doc: Text, ranges: [number, number][]): number[] {
  const lines = new Set<number>();
  for (const [from, to] of ranges)
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      lines.add(line.from);
      pos = line.to + 1;
    }
  return [...lines].sort((a, b) => a - b);
}

/** The typing times of the lines typed in this session. */
const typedField = StateField.define<RangeSet<TypedAt>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects)
      if (e.is(restoreTyped)) {
        const lines = new Set(e.value.lines);
        next = next.update({
          filter: (from) => !lines.has(from),
          add: e.value.ranges
            .filter((r) => r.from <= tr.state.doc.length)
            .sort((a, b) => a.from - b.from)
            .map((r) => new TypedAt(r.at, r.pasted).range(r.from)),
        });
      }
    for (const e of tr.effects)
      if (e.is(restoredTyped))
        next = next.update({
          add: e.value
            .filter((r) => r.from <= tr.state.doc.length)
            .sort((a, b) => a.from - b.from)
            .map((r) => new TypedAt(r.at).range(r.from)),
        });
    // A paste brings words written at another time: its lines are marked pasted, so only a fixed
    // date in them is offered (part C2).
    if (tr.docChanged && tr.isUserEvent("input.paste")) {
      const ranges: [number, number][] = [];
      tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
        ranges.push([fromB, toB]);
      });
      const lines = touchedLines(tr.state.doc, ranges);
      const touched = new Set(lines);
      const now = Date.now();
      return next.update({
        filter: (from) => !touched.has(tr.state.doc.lineAt(from).from),
        filterFrom: lines[0] as number,
        filterTo: tr.state.doc.lineAt(lines[lines.length - 1] as number).to,
        add: lines.map((from) => new TypedAt(now, true).range(from)),
      });
    }
    // Typed or deleted by hand while writing; Pompom's own changes are not typing.
    if (!isTyping(tr)) return next;
    const now = Date.now();
    const ranges: [number, number][] = [];
    tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
      ranges.push([fromB, toB]);
    });
    const lines = touchedLines(tr.state.doc, ranges);
    const touched = new Set(lines);
    const last = tr.state.doc.lineAt(lines[lines.length - 1] as number);
    // A typed line's old time goes, wherever in the line it was left (words typed before it).
    return next.update({
      filter: (from) => !touched.has(tr.state.doc.lineAt(from).from),
      filterFrom: lines[0] as number,
      filterTo: last.to,
      add: lines.map((from) => new TypedAt(now).range(from)),
    });
  },
});

/**
 * Undoing typing puts back the typing times its lines had before, and redoing it puts back the
 * ones undoing replaced (Codex review).
 */
const typedHistory = invertedEffects.of((tr) => {
  let lines: number[];
  const restored = tr.effects.find((e) => e.is(restoreTyped));
  if (isTyping(tr)) {
    const ranges: [number, number][] = [];
    tr.changes.iterChangedRanges((fromA, toA) => {
      ranges.push([fromA, toA]);
    });
    lines = touchedLines(tr.startState.doc, ranges);
  } else if (restored?.is(restoreTyped))
    // The lines undoing set, found where they were before its change.
    lines = restored.value.lines
      .map((p) => tr.changes.invertedDesc.mapPos(Math.min(p, tr.changes.newLength), -1))
      .filter((p) => p <= tr.startState.doc.length);
  else return [];
  const before = tr.startState.field(typedField, false);
  const kept: { from: number; at: number; pasted: boolean }[] = [];
  if (before)
    for (const from of lines)
      before.between(from, from, (f, _t, v) => {
        if (f === from) kept.push({ from, at: v.at, pasted: v.pasted });
      });
  return [restoreTyped.of({ lines, ranges: kept })];
});

export interface Shown {
  /** The line's start, and its text when the offer was made: it must be the same to accept. */
  from: number;
  text: string;
  says: string;
  /** The line the chip would write. */
  line: string;
  day: string;
  time?: string;
  /** A repeat offered: its first dates, said in the chip's tooltip. */
  dates?: string[];
  /** Said in place of the offer when accepting could not be done. */
  problem?: string;
  /** When the line was typed, for a typed line's kept record (part C1). */
  typedAt?: number;
  /** A line not seen typed (part C2): its chip shows only at rest. */
  quiet?: boolean;
  /** Asked for by hand (Remind, R, part C3): Escape leaves it without marking it left. */
  asked?: boolean;
  /** A plain line saying why R found nothing: gone when the cursor moves. */
  transient?: boolean;
  /** Repeat words not taken yet beside the date offered: why, said after the chip (A5). */
  once?: string;
  /** The writer's own ask for a reminder, in the line's text: set by itself if typed here (A3). */
  own?: { start: number; end: number };
  /** Set by itself (A3): the confirmation in the chip's slot, `old` the words it replaced. */
  set?: { old: string };
}

/**
 * Why a line's day or repeat words cannot be taken, at the line's end in quiet type (A5): shown
 * once the cursor leaves the line, gone when its words change, and nothing to accept.
 */
const reasonShown = (from: number, text: string, why: string): Shown => ({
  from,
  text,
  says: "",
  line: text,
  day: "",
  problem: why,
});

/** The open note's path, now (it follows a rename), for the kept records (part C1). */
const offerPath = Facet.define<() => string, (() => string) | undefined>({ combine: (v) => v[0] });

/**
 * Save what is typed now, before a reminder is set by itself (A3), so the note's history holds the
 * words as typed: the note's hash once saved, or null if it could not be.
 */
const offerSave = Facet.define<
  () => Promise<string | null>,
  (() => Promise<string | null>) | undefined
>({ combine: (v) => v[0] });

/** Back to the note: at rest its column holds the focus, while writing the caret's place. */
const backToNote = (view: EditorView) => (isResting(view.state) ? focusOwner(view) : view.focus());

/** Which copy of its words a line is in the note, from 0: identical lines are kept apart. */
function copyOf(doc: Text, from: number): number {
  const text = doc.lineAt(from).text;
  let copy = 0;
  for (let n = 1; n < doc.lineAt(from).number; n++) if (doc.line(n).text === text) copy++;
  return copy;
}

/**
 * Keep a line's offer, or mark it left or answered, in Pompom's records (part C1): so a chip comes
 * back after a reload, and one answered does not. Only hashes and times are kept; losing one loses
 * only a chip.
 */
function record(state: EditorState, op: "keep" | "leave" | "answer", list: Shown[]) {
  const path = state.facet(offerPath)?.();
  if (!path || !list.length) return;
  const lines = list.map((s) => ({
    line: s.text,
    copy: copyOf(state.doc, s.from),
    typedAt: s.typedAt ?? 0,
    day: s.day,
  }));
  void call("task typed", { op, path, lines }).catch(() => undefined);
}

/** Offers to show, by line, beside those already shown; a line's chip goes when its words change. */
const addShown = StateEffect.define<Shown[]>();
/** A line's offer dismissed, by its text: not offered again this session. */
const dismiss = StateEffect.define<string>();
/** Accepting could not be done: the chip says why. */
const setProblem = StateEffect.define<{ text: string; problem: string }>();
/** A chip asked for by hand, left with Escape: taken away, nothing marked. */
const dropShown = StateEffect.define<number>();

/** The line being written, while writing: its chip, if any, waits until the cursor leaves it. */
const writtenLine = (state: EditorState) =>
  isResting(state) ? null : state.doc.lineAt(state.selection.main.head).from;

const shownField = StateField.define<{
  shown: Shown[];
  dismissed: Set<string>;
  hidden: number | null;
  resting: boolean;
}>({
  create: (state) => ({ shown: [], dismissed: new Set(), hidden: null, resting: isResting(state) }),
  update(v, tr) {
    let { shown, dismissed } = v;
    // R's plain line goes when the cursor moves.
    if (
      tr.selection &&
      shown.some((s) => s.transient) &&
      !tr.selection.main.eq(tr.startState.selection.main)
    )
      shown = shown.filter((s) => !s.transient);
    for (const e of tr.effects) {
      if (e.is(dropShown)) shown = shown.filter((s) => s.from !== e.value);
      if (e.is(addShown)) {
        // Asked for by hand, a line left before is shown again: the user asked.
        const fresh = e.value.filter((s) => s.asked || !dismissed.has(s.text));
        const lines = new Set(fresh.map((s) => s.from));
        shown = [...shown.filter((s) => !lines.has(s.from)), ...fresh].sort(
          (a, b) => a.from - b.from,
        );
      }
      if (e.is(dismiss)) {
        dismissed = new Set(dismissed).add(e.value);
        shown = shown.filter((s) => s.text !== e.value);
      }
      if (e.is(setProblem))
        shown = shown.map((s) =>
          s.text === e.value.text ? { ...s, problem: e.value.problem } : s,
        );
    }
    // A line keeps its chip while its words stay as they were offered, moved down with them by an
    // Enter at its start; writing in it takes it away.
    if (shown.length && tr.docChanged)
      shown = shown
        .map((s) => ({ ...s, from: tr.changes.mapPos(s.from, 1) }))
        .filter((s) => {
          const line = tr.state.doc.lineAt(s.from);
          return line.text === s.text && line.from === s.from;
        });
    // The hidden line matters only where a chip is: elsewhere the value, and the chips, stay.
    const head = writtenLine(tr.state);
    const hidden = head !== null && shown.some((s) => s.from === head) ? head : null;
    const resting = isResting(tr.state);
    return shown === v.shown &&
      dismissed === v.dismissed &&
      hidden === v.hidden &&
      resting === v.resting
      ? v
      : { shown, dismissed, hidden, resting };
  },
  provide: (f) =>
    EditorView.decorations.from(
      f,
      (v): DecorationSet =>
        Decoration.set(
          v.shown
            // Asked for by hand (R, while writing too) it shows on the line being written.
            .filter((s) => s.set || s.asked || (s.from !== v.hidden && (v.resting || !s.quiet)))
            .map((s) =>
              Decoration.widget({ widget: new Chip(s), side: 1 }).range(s.from + s.text.length),
            ),
          true,
        ),
    ),
});

/** The offer on the line at `pos`, if one shows. */
export function offerAt(state: EditorState, pos: number): Shown | undefined {
  const line = state.doc.lineAt(pos);
  const v = state.field(shownField, false);
  if (!v) return undefined;
  const s = v.shown.find((x) => x.from === line.from);
  if (v.hidden === line.from && !s?.asked) return undefined;
  return s && !s.problem && !s.set && (v.resting || !s.quiet) ? s : undefined;
}

/**
 * The offer shown now for the same line and words as `s`, wherever writing has moved it: of two
 * lines with the same words, the one nearest where it was.
 */
function offerNow(state: EditorState, s: Shown): Shown | undefined {
  let now: Shown | undefined;
  for (const x of state.field(shownField, false)?.shown ?? [])
    if (x.text === s.text && x.says === s.says && x.line === s.line)
      if (!now || Math.abs(x.from - s.from) < Math.abs(now.from - s.from)) now = x;
  return now && offerAt(state, now.from) === now ? now : undefined;
}

/** Whether an offer's moment, or the reminder before it that it writes, has passed. */
function passed(s: Shown, now = Date.now()): boolean {
  const [y, m, d] = s.day.split("-").map(Number) as [number, number, number];
  if (!s.time && new Date(y, m - 1, d + 1).getTime() <= now) return true;
  if (s.time) {
    const [h, mi] = s.time.split(":").map(Number) as [number, number];
    if (new Date(y, m - 1, d, h, mi).getTime() <= now) return true;
  }
  // A notice it adds: a bracket in the new line that was not in the old one.
  const b = /\(@(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})\)/.exec(s.line);
  if (b && !s.text.includes(b[0])) {
    const [, by, bm, bd, bh, bmi] = b.map(Number) as number[];
    if (new Date(by as number, (bm as number) - 1, bd, bh, bmi).getTime() <= now) return true;
  }
  return false;
}

/**
 * Accept the offer on a line: bound to the editor, the document as it was, and the offer shown, and
 * checked again after each wait and just before the change, so a line that changed meanwhile, a
 * note left, writing begun or a time passed writes nothing (Codex review).
 */
export async function acceptOffer(view: EditorView, s: Shown): Promise<boolean> {
  // Writing elsewhere meanwhile is fine: the line itself must be as it was offered, wherever it
  // has moved, and not the one being written.
  const still = () =>
    view.dom.isConnected && !view.composing && offerNow(view.state, s) !== undefined;
  const fail = (problem: string) => {
    if (view.dom.isConnected) view.dispatch({ effects: setProblem.of({ text: s.text, problem }) });
    return false;
  };
  if (!still()) return false;
  if (passed(s)) return fail("That time has passed");
  try {
    const d = await call<{ exists: boolean }>("daily show", { date: s.day });
    if (!d.exists) await call("note new", { name: s.day, folder: "Daily" });
  } catch {
    // Without the day's note the link would reach nothing and the task would have no day.
    return fail("That day's note could not be made, so nothing changed");
  }
  if (!still()) return fail("The line changed meanwhile, so nothing changed");
  if (passed(s)) return fail("That time has passed");
  const line = view.state.doc.lineAt((offerNow(view.state, s) as Shown).from);
  record(view.state, "answer", [{ ...s, from: line.from }]);
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: s.line },
    // Accepted, then perhaps undone: not offered again.
    effects: dismiss.of(s.text),
    annotations: [control.of(true), isolateHistory.of("full")],
    userEvent: "input.offer",
  });
  // Asked for by hand: the focus goes back to the caret's place.
  if (s.asked) backToNote(view);
  return true;
}

/** Make the day's note if it is missing, so the link reaches it and the task has its day. */
async function dayNoteReady(day: string): Promise<boolean> {
  try {
    const d = await call<{ exists: boolean }>("daily show", { date: day });
    if (!d.exists) await call("note new", { name: day, folder: "Daily" });
    return true;
  } catch {
    return false;
  }
}

/** Lines being set by itself now, by their words: each once. */
const setting = new WeakMap<EditorView, Set<string>>();

/**
 * Set the reminder a line's own words asked for, by itself (A3): only at rest, only when every
 * character of "remind me" was typed here this session, and only while the line is as it was read.
 * The line is saved as typed first, so history holds your words, then read again: changed meanwhile,
 * nothing is set. The rewrite is its own step in the note's history (one Cmd-Z), and its confirmation
 * takes the chip's slot, with Undo, until the line is next edited.
 */
export async function setByItself(view: EditorView, s: Shown): Promise<boolean> {
  const busy = setting.get(view) ?? new Set<string>();
  setting.set(view, busy);
  if (busy.has(s.text) || !mayBeSet(view.state, s)) return false;
  busy.add(s.text);
  try {
    const still = () =>
      view.dom.isConnected &&
      !view.composing &&
      isResting(view.state) &&
      offerNow(view.state, s) !== undefined &&
      mayBeSet(view.state, offerNow(view.state, s) as Shown);
    if (!still() || passed(s)) return false;
    const save = view.state.facet(offerSave);
    if (!save || (await save()) === null) return false;
    if (!still() || passed(s)) return false;
    if (!(await dayNoteReady(s.day))) return false;
    if (!still() || passed(s)) return false;
    const now = offerNow(view.state, s) as Shown;
    const line = view.state.doc.lineAt(now.from);
    const place = keepPlace(view, line);
    record(view.state, "answer", [{ ...s, from: line.from }]);
    const tr = view.state.update({
      changes: { from: line.from, to: line.to, insert: s.line },
      // Set, then perhaps undone: not offered or set again from the same words.
      effects: dismiss.of(s.text),
      annotations: [control.of(true), isolateHistory.of("full")],
      userEvent: "input.offer.set",
    });
    view.dispatch(tr);
    const done: Shown = {
      from: line.from,
      text: s.line,
      says: s.says,
      line: s.line,
      day: s.day,
      ...(s.time ? { time: s.time } : {}),
      set: { old: s.text },
    };
    view.dispatch({ effects: addShown.of([done]) });
    place?.(tr.changes);
    return true;
  } finally {
    busy.delete(s.text);
  }
}

/** Whether a shown offer may be set by itself: the writer's own ask, typed here, not left. */
function mayBeSet(state: EditorState, s: Shown): boolean {
  if (!s.own || s.problem || s.set || s.quiet || s.asked || s.once || s.typedAt === undefined)
    return false;
  if (state.field(shownField, false)?.dismissed.has(s.text)) return false;
  const line = state.doc.lineAt(s.from);
  if (line.from !== s.from || line.text !== s.text) return false;
  return typedOver(state, s.from + s.own.start, s.from + s.own.end);
}

/**
 * Undo, beside a reminder set by itself: the words as typed put back, as their own step; refused,
 * with its reason, once the written words themselves have changed.
 */
function undoSet(view: EditorView, s: Shown) {
  const old = s.set?.old;
  if (old === undefined) return;
  const v = view.state.field(shownField, false);
  const now = v?.shown.find((x) => x.set && x.text === s.text && x.set.old === old);
  const line = now ? view.state.doc.lineAt(now.from) : undefined;
  // The confirmation, and Undo with it, goes as soon as the line's words change; Cmd-Z remains.
  if (!now || !line || line.text !== s.text || line.from !== now.from) return;
  const place = keepPlace(view, line);
  const tr = view.state.update({
    changes: { from: line.from, to: line.to, insert: old },
    effects: [dismiss.of(s.text), dismiss.of(old)],
    annotations: [control.of(true), isolateHistory.of("full")],
    userEvent: "input.offer.undo",
  });
  view.dispatch(tr);
  place?.(tr.changes);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A length of time in plain words: "1 day", "2 hours", "1 hour 30 minutes". */
function lengthWords(minutes: number): string {
  if (minutes % 1440 === 0) return plural(minutes / 1440, "day");
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return plural(m, "minute");
  return m ? `${plural(h, "hour")} ${plural(m, "minute")}` : plural(h, "hour");
}

/** A day and wall time as if in UTC: the clock's own difference, free of clock changes. */
function wallUtc(day: string, time: string): number {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  return Date.UTC(y, mo - 1, d, h, mi);
}

/**
 * How a reminder set by itself read the words, said where it is set (1 December 2026: a
 * typed "remind me 2 hours before" was set for 20:56 on a 22:56 line, and nothing said so):
 * "Reminder 20:56, 2 hours before 22:56", or with its day when the reminder falls on another.
 */
export function setReading(s: Pick<Shown, "line" | "day" | "time" | "says">): string {
  // A repeat (its notice in the 🔁 suffix, "Repeat every year on 13 Dec, 20 days before · from
  // Sun 13 Dec") is said as core said it, never as "Reminder Repeat …".
  if (s.says && !/^Remind/.test(s.says)) return s.says;
  const m = /\(@(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\)/.exec(s.line);
  // No bracket: the reminder is the line's own time on its linked day, as the offer said it
  // ("Remind Thu 3 Dec, 15:00"), so say that, never a bare "Reminder set" with no time.
  if (!m) {
    const said = (s.says.split(" · ")[0] ?? "").replace(/^Remind(er)? /, "").trim();
    return said ? `Reminder ${said}` : "Reminder set";
  }
  const [, day, time] = m as unknown as [string, string, string];
  const at = new Date(`${day}T${time}:00`);
  // dayWords, never toLocaleDateString: WebKit's en-GB puts a comma after the weekday ("Sat, 5
  // Dec"), so in Safari the reminder and its due day were written two ways on one line.
  const onDay = day === s.day ? "" : `${dayWords(day)}, `;
  if (!s.time) return `Reminder ${onDay}${time}`;
  // Days before are counted on the calendar, as core moves them (same wall time, another day):
  // across a clock change "1 day before" is 23 or 25 hours, and is still said as 1 day. A length
  // in hours or minutes is the time that passes, as core counts it.
  const gap =
    time === s.time
      ? (wallUtc(s.day, s.time) - wallUtc(day, time)) / 60_000
      : Math.round((new Date(`${s.day}T${s.time}:00`).getTime() - at.getTime()) / 60_000);
  if (gap <= 0) return `Reminder ${onDay}${time}`;
  return `Reminder ${onDay}${time}, ${lengthWords(gap)} before${onDay ? "" : ` ${s.time}`}`;
}

/** The confirmation of a reminder set by itself, in the chip's slot (A3). */
function setShown(view: EditorView, s: Shown, box: HTMLElement): HTMLElement {
  box.classList.add("cm-offer-done");
  if (s.problem) {
    const said = document.createElement("span");
    said.className = "cm-offer-problem";
    said.setAttribute("role", "status");
    said.textContent = s.problem;
    box.append(said);
    return box;
  }
  const said = document.createElement("span");
  said.className = "cm-offer-set";
  // Said as a status, never in a button's shape: a pill reading "Set" looked like a button that
  // did nothing (1 December 2026). The reminder's own chip on the line shows its time; the
  // whole reading, and the words it came from, are the label and the tooltip. Announced once, by
  // the note's one live region as it is set (setOwn), not by a status re-made on every draw.
  const reading = setReading(s);
  said.textContent = `✓ ${reading}`;
  // Read aloud whole: the reading, then the due day it came from ("· due Tue 1 Dec, 22:56"); a
  // repeat's reading is core's own words already.
  const due = reading === s.says ? undefined : s.says.split(" · ")[1];
  said.setAttribute("aria-label", due ? `${reading} · ${due}` : reading);
  said.title = `${s.says}. Set from your words: “${(s.set?.old ?? "").replace(OPEN_TASK, "").trim()}”`;
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "cm-offer-undo";
  undo.textContent = "Undo";
  undo.setAttribute(
    "aria-label",
    `Undo: put back “${(s.set?.old ?? "").replace(OPEN_TASK, "").trim()}”`,
  );
  undo.addEventListener("mousedown", (e) => e.preventDefault());
  undo.addEventListener("click", (e) => {
    e.preventDefault();
    undoSet(view, s);
  });
  box.append(said, undo);
  return box;
}

class Chip extends WidgetType {
  constructor(readonly s: Shown) {
    super();
  }
  eq(other: Chip) {
    return (
      other.s.text === this.s.text &&
      other.s.says === this.s.says &&
      other.s.from === this.s.from &&
      other.s.problem === this.s.problem &&
      other.s.once === this.s.once &&
      other.s.set?.old === this.s.set?.old
    );
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = "cm-offer";
    const words = this.s.text.replace(OPEN_TASK, "").trim();
    if (this.s.set) return setShown(view, this.s, box);
    if (this.s.problem) {
      const said = document.createElement("span");
      said.className = "cm-offer-problem";
      // Asked for by hand, the answer is announced; a reason at a line's end is read where it is.
      if (this.s.asked) said.setAttribute("role", "status");
      said.textContent = this.s.problem;
      box.append(said);
      return box;
    }
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "cm-offer-chip";
    yes.textContent = this.s.says;
    yes.setAttribute("aria-label", `${this.s.says}: ${words}`);
    const dates = this.s.dates?.length ? ` ${this.s.dates.map(dayWords).join(", ")}.` : "";
    yes.title = `${this.s.says}.${dates} Pompom's suggestion: click, or Enter, to make it so.`;
    yes.tabIndex = 0;
    const no = document.createElement("button");
    no.type = "button";
    no.className = "cm-offer-no";
    no.textContent = "×";
    no.setAttribute("aria-label", `Leave it: ${words}`);
    no.title = "Leave it as written";
    no.tabIndex = -1;
    const accept = (e: Event) => {
      e.preventDefault();
      void acceptOffer(view, this.s);
    };
    const leave = (e: Event) => {
      e.preventDefault();
      record(view.state, "leave", [this.s]);
      view.dispatch({ effects: dismiss.of(this.s.text) });
      if (this.s.asked) backToNote(view);
    };
    // Escape: back to the note; a chip asked for by hand goes, marking nothing (part C3).
    const back = (e: Event) => {
      e.preventDefault();
      if (this.s.asked) view.dispatch({ effects: dropShown.of(this.s.from) });
      backToNote(view);
    };
    for (const el of [yes, no]) el.addEventListener("mousedown", (e) => e.preventDefault());
    yes.addEventListener("click", accept);
    no.addEventListener("click", leave);
    yes.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") accept(e);
      else if (e.key === "Delete" || e.key === "Backspace") leave(e);
      else if (e.key === "Escape") back(e);
    });
    box.append(yes, no);
    if (this.s.once) {
      const once = document.createElement("span");
      once.className = "cm-offer-once";
      once.textContent = `${this.s.once.replace(/[.。]\s*$/, "")}: offered once`;
      box.append(once);
      yes.setAttribute("aria-label", `${this.s.says}, offered once: ${words}`);
    }
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * Whether a line already has a day from a link: a link core resolved to a daily note (an alias
 * included), or plainly written as one; in a daily note, only a later day counts, as the task reader
 * counts it.
 */
function hasDayLink(state: EditorState, from: number, text: string, own: string | undefined) {
  return linkedDay(state, from, text, own) !== undefined;
}

/** What the asker says about a line's day link: whether it has one, and its day. */
function dayLinkOf(state: EditorState, from: number, text: string, own: string | undefined) {
  const day = linkedDay(state, from, text, own);
  return day ? { hasDayLink: true, linkedDay: day } : { hasDayLink: false };
}

/**
 * Asks about a typed task line when the cursor leaves it, and, once the note rests and its render
 * has come, about any typed line not asked about yet.
 */
const asker = ViewPlugin.fromClass(
  class {
    region: HTMLElement;
    said = new Set<string>();
    /** Lines asked about, by their typing time and words: each asked once. */
    asked = new Set<string>();
    waiting = false;
    timer: ReturnType<typeof setTimeout> | undefined;
    /** Lines not seen typed, by their words, asked about once (part C2). */
    untypedAsked = new Set<string>();
    /** The kept records have been looked at, so lines not typed may be asked about. */
    restored = false;
    /** The render, with core's links, has come: a line's day link is known. */
    rendered = false;
    constructor(readonly view: EditorView) {
      this.region = document.createElement("div");
      this.region.className = "cm-offer-said";
      this.region.setAttribute("aria-live", "polite");
      view.dom.append(this.region);
      setTimeout(() => void this.restore(), 0);
    }
    /**
     * The note's kept records, looked at once as it opens (part C1): a line still offered gets its
     * typing time back and is asked about again at rest, not announced again; one left or answered
     * is not offered again.
     */
    async restore() {
      const v = this.view;
      const path = v.state.facet(offerPath)?.();
      const lines: { line: string; copy: number; from: number }[] = [];
      const seen = new Map<string, number>();
      for (let n = 1; n <= v.state.doc.lines; n++) {
        const line = v.state.doc.line(n);
        if (!OPEN_TASK.test(line.text)) continue;
        const copy = seen.get(line.text) ?? 0;
        seen.set(line.text, copy + 1);
        lines.push({ line: line.text, copy, from: line.from });
      }
      if (path && lines.length)
        try {
          const r = await call<{
            lines: { line: string; copy: number; typedAt: number; state: string }[];
          }>("task typed", {
            op: "find",
            path,
            lines: lines.slice(0, 2000).map(({ line, copy }) => ({ line, copy })),
          });
          if (!v.dom.isConnected) return;
          const back: { from: number; at: number }[] = [];
          const effects = [];
          for (const k of r.lines) {
            const l = lines.find((x) => x.line === k.line && x.copy === k.copy);
            if (!l || v.state.doc.lineAt(l.from).text !== l.line) continue;
            if (k.state === "offered") {
              back.push({ from: l.from, at: k.typedAt });
              this.said.add(k.line);
            } else effects.push(dismiss.of(k.line));
          }
          if (back.length || effects.length)
            v.dispatch({ effects: [...effects, ...(back.length ? [restoredTyped.of(back)] : [])] });
          // Already at rest, or rested before the records came: asked now, not at the next rest.
          if (back.length && isResting(v.state)) void this.ask(v.state);
        } catch {
          // Without the records, no chip comes back; nothing else is lost.
        }
      this.restored = true;
      void this.askUntyped(v.state);
    }
    update(u: ViewUpdate) {
      if (!isResting(u.state)) {
        this.waiting = false;
        clearTimeout(this.timer);
        // Writing: the line the cursor has just left is asked about.
        if (u.selectionSet || u.docChanged) {
          const left = u.startState.doc.lineAt(u.startState.selection.main.head).from;
          // Kept with the line's words, as its typing time is: an Enter at its start moves it down.
          const from = u.changes.mapPos(left, 1);
          if (u.state.doc.lineAt(u.state.selection.main.head).from !== from)
            void this.ask(u.state, from);
        }
        return;
      }
      if (!isResting(u.startState)) {
        // Rested: asked once the render that came with it is in, so its links are core's.
        this.waiting = true;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.go(), 1500);
        return;
      }
      if (u.transactions.some((t) => t.effects.some((e) => e.is(setMap)))) {
        // The render, with core's links, is in: lines not typed may be asked about.
        this.rendered = true;
        void this.askUntyped(u.state);
        if (this.waiting) this.go();
      }
    }
    go() {
      if (!this.waiting) return;
      this.waiting = false;
      clearTimeout(this.timer);
      // Offers shown while writing, asked as the cursor left their lines: set at rest (A3).
      this.setOwn();
      void this.ask(this.view.state);
      void this.askUntyped(this.view.state);
    }
    /** At rest, each reminder the writer's own typed words asked for is set, one at a time (A3). */
    setOwn() {
      const v = this.view;
      if (!isResting(v.state)) return;
      const list = (v.state.field(shownField, false)?.shown ?? []).filter((s) =>
        mayBeSet(v.state, s),
      );
      if (!list.length) return;
      void (async () => {
        for (const s of list)
          if ((await setByItself(v, s)) && v.dom.isConnected)
            // Said once, in the note's one live region, as it is set.
            this.region.textContent = `Set: ${setReading(s)}`;
      })();
    }
    /**
     * Asks, in one request, about the open task lines not seen typed whose words may hold a date
     * (part C2): pasted lines read from their paste, others from when the vault's history first has
     * them. Their chips show only at rest.
     */
    async askUntyped(state: EditorState) {
      if (!this.restored || !this.rendered) return;
      const typed = state.field(typedField, false);
      const day = state.facet(noteDay);
      const dismissed = state.field(shownField, false)?.dismissed;
      const asks: { line: string; typed: false; writtenAt?: number; hasDayLink: boolean }[] = [];
      const froms: number[] = [];
      for (let n = 1; n <= state.doc.lines && asks.length < 500; n++) {
        const line = state.doc.line(n);
        if (!OPEN_TASK.test(line.text) || !mayHoldDate(line.text)) continue;
        if (this.untypedAsked.has(line.text) || dismissed?.has(line.text)) continue;
        let at: TypedAt | undefined;
        typed?.between(line.from, line.from, (f, _t, v) => {
          if (f === line.from) at = v;
        });
        // A typed line is asked about as typed.
        if (at && !at.pasted) continue;
        this.untypedAsked.add(line.text);
        asks.push({
          line: line.text,
          typed: false,
          ...(at ? { writtenAt: at.at } : {}),
          hasDayLink: hasDayLink(state, line.from, line.text, day),
        });
        froms.push(line.from);
      }
      if (!asks.length) return;
      const path = state.facet(offerPath)?.();
      try {
        const r = await call<{
          offers: {
            found: boolean;
            says?: string;
            line?: string;
            day?: string;
            time?: string;
            dates?: string[];
            once?: string;
            why?: string;
          }[];
        }>("task offers", {
          ...(path ? { path } : {}),
          ...(day ? { noteDay: day } : {}),
          lines: asks,
        });
        const found: { shown: Shown; key: string }[] = [];
        r.offers.forEach((o, i) => {
          const a = asks[i];
          const from = froms[i];
          if (!a || from === undefined) return;
          if (!o.found) {
            if (o.why)
              found.push({
                key: a.line,
                shown: { ...reasonShown(from, a.line, o.why), quiet: true },
              });
            return;
          }
          if (!o.says || !o.line || !o.day) return;
          found.push({
            key: a.line,
            shown: {
              from,
              text: a.line,
              says: o.says,
              line: o.line,
              day: o.day,
              ...(o.time ? { time: o.time } : {}),
              ...(o.dates ? { dates: o.dates } : {}),
              ...(o.once ? { once: o.once } : {}),
              quiet: true,
            },
          });
        });
        this.show(found, true);
      } catch {
        for (const a of asks) this.untypedAsked.delete(a.line);
      }
    }
    /** Asks about the typed lines not asked about yet: one line, when `only` names its start. */
    async ask(state: EditorState, only?: number) {
      const typed = state.field(typedField, false);
      if (!typed || typed.size === 0) return;
      const day = state.facet(noteDay);
      const asks: Promise<{ shown: Shown; key: string } | null>[] = [];
      const seen = new Set<number>();
      for (let it = only === undefined ? typed.iter() : typed.iter(only); it.value; it.next()) {
        if (only !== undefined && it.from !== only) break;
        if (it.from > state.doc.length || seen.has(it.from)) continue;
        seen.add(it.from);
        const line = state.doc.lineAt(it.from);
        if (line.from !== it.from || !OPEN_TASK.test(line.text) || it.value.pasted) continue;
        const typedAt = it.value.at;
        const text = line.text;
        const key = `${it.value.at} ${text}`;
        if (this.asked.has(key)) continue;
        this.asked.add(key);
        asks.push(
          call<{
            found: boolean;
            says?: string;
            line?: string;
            day?: string;
            time?: string;
            dates?: string[];
            once?: string;
            why?: string;
            own?: { start: number; end: number };
          }>("task offer", {
            line: text,
            typedAt: it.value.at,
            ...(day ? { noteDay: day } : {}),
            ...dayLinkOf(state, line.from, text, day),
          }).then(
            (r) =>
              r.found && r.says && r.line && r.day
                ? {
                    key,
                    shown: {
                      from: line.from,
                      text,
                      says: r.says,
                      line: r.line,
                      day: r.day,
                      ...(r.time ? { time: r.time } : {}),
                      ...(r.dates ? { dates: r.dates } : {}),
                      ...(r.once ? { once: r.once } : {}),
                      ...(r.own ? { own: r.own } : {}),
                      typedAt,
                    },
                  }
                : !r.found && r.why
                  ? { key, shown: reasonShown(line.from, text, r.why) }
                  : null,
            // Not answered: asked again when the cursor next leaves it, or at rest.
            () => {
              this.asked.delete(key);
              return null;
            },
          ),
        );
      }
      if (!asks.length) return;
      const found = (await Promise.all(asks)).filter((s) => s !== null);
      this.show(found);
    }
    /**
     * Shows what was found, each line as it was asked about, and not in the middle of a word from an
     * input method; the line being written shows its chip once the cursor leaves it. A line whose
     * words changed meanwhile shows nothing, and can be asked again.
     */
    show(found: { shown: Shown; key: string }[], untyped = false) {
      const v = this.view;
      if (!found.length || !v.dom.isConnected) return;
      if (v.composing) {
        setTimeout(() => this.show(found, untyped), 300);
        return;
      }
      const now: Shown[] = [];
      for (const { shown: s, key } of found) {
        const line = s.from <= v.state.doc.length ? v.state.doc.lineAt(s.from) : undefined;
        if (line && line.from === s.from && line.text === s.text) now.push(s);
        else if (untyped) this.untypedAsked.delete(key);
        else this.asked.delete(key);
      }
      if (!now.length) return;
      v.dispatch({ effects: addShown.of(now) });
      // At rest, a reminder the writer asked for is set by itself; writing, it waits for rest (A3).
      if (!this.waiting) this.setOwn();
      // A typed line's offer is kept, so it comes back after a reload; one left or answered is
      // not shown, and its record stays as it is.
      const dismissed = v.state.field(shownField).dismissed;
      record(
        v.state,
        "keep",
        now.filter((s) => !s.quiet && s.typedAt !== undefined && !dismissed.has(s.text)),
      );
      // A reason is read where it shows; only suggestions are announced.
      const fresh = now.filter((s) => !s.problem && !this.said.has(s.text));
      for (const s of fresh) this.said.add(s.text);
      if (fresh.length === 1) {
        const one = fresh[0] as Shown;
        this.region.textContent = `A suggestion for ${one.text.replace(OPEN_TASK, "").trim()}: ${one.says}`;
      } else if (fresh.length > 1) this.region.textContent = `${fresh.length} suggestions`;
    }
    destroy() {
      clearTimeout(this.timer);
      this.region.remove();
      this.setOnLeaving();
    }
    /**
     * Leaving the note (A3): each typed task line whose own typed words ask for a reminder, and not
     * set, left or undone here, is set by core once the note is saved as typed. Core reads the line
     * again and checks the typed words itself; anything not certain stays as written, with its chip
     * when the note is next opened.
     */
    setOnLeaving() {
      const state = this.view.state;
      const save = state.facet(offerSave);
      const path = state.facet(offerPath)?.();
      const typed = state.field(typedField, false);
      if (!save || !path || !typed) return;
      const day = state.facet(noteDay);
      const dismissed = state.field(shownField, false)?.dismissed;
      const shownNow = state.field(shownField, false)?.shown ?? [];
      const lines: {
        line: number;
        text: string;
        typedAt: number;
        typed: [number, number][];
        hasDayLink: boolean;
        linkedDay?: string;
      }[] = [];
      const seen = new Set<number>();
      for (let it = typed.iter(); it.value; it.next()) {
        if (it.from > state.doc.length || seen.has(it.from) || it.value.pasted) continue;
        seen.add(it.from);
        const line = state.doc.lineAt(it.from);
        if (line.from !== it.from || !OPEN_TASK.test(line.text) || !/remind|提醒/i.test(line.text))
          continue;
        if (dismissed?.has(line.text) || shownNow.some((x) => x.set && x.text === line.text))
          continue;
        const runs = typedIn(state, line.from, line.to);
        // Asked of core only when some "remind" or 提醒 in it was typed here; core checks the rest.
        const typedAsk = [...line.text.matchAll(/remind|提醒/gi)].some((m) =>
          typedOver(state, line.from + m.index, line.from + m.index + m[0].length),
        );
        if (!typedAsk) continue;
        lines.push({
          line: line.number,
          text: line.text,
          typedAt: it.value.at,
          typed: runs,
          ...dayLinkOf(state, line.from, line.text, day),
        });
      }
      if (!lines.length) return;
      // Core rewrites the note after this editor has gone: Back opens it from disk, not from the
      // state kept for Back, so its undo never replays over the rewritten line.
      forgetKept(path);
      void (async () => {
        let hash = await save();
        for (const l of lines.slice(0, 50)) {
          if (hash === null) return;
          try {
            const r = await call<{ set: boolean; hash?: string }>("task set", {
              path,
              hash,
              ...l,
            });
            if (r.set && r.hash) hash = r.hash;
          } catch {
            // Not set (changed meanwhile, or not certain): the line stays as typed, with its chip.
          }
        }
      })();
    }
  },
);

/**
 * Whether a line's words may hold a fixed date, so it is worth asking core about (part C2): a month
 * named or numbered beside a day. Lets through every line core could offer; most lines never go.
 */
export function mayHoldDate(text: string): boolean {
  return /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4}|月\s?[\d零〇一二三四五六七八九十]/i.test(
    text,
  );
}

/**
 * Remind (R) in the block menu, on any open task line (part C3): the line read as of now, and its
 * chip shown, focused, before anything changes; or a plain line saying why there is none.
 */
export async function askNow(view: EditorView, from: number): Promise<void> {
  const state = view.state;
  const line = state.doc.lineAt(from);
  const text = line.text;
  if (!OPEN_TASK.test(text)) return;
  const day = state.facet(noteDay);
  let r: {
    found: boolean;
    says?: string;
    line?: string;
    day?: string;
    time?: string;
    dates?: string[];
    why?: string;
  };
  try {
    const out = await call<{ offers: (typeof r)[] }>("task offers", {
      ...(day ? { noteDay: day } : {}),
      lines: [
        {
          line: text,
          typed: false,
          asked: true,
          ...dayLinkOf(state, line.from, text, day),
        },
      ],
    });
    r = out.offers[0] ?? { found: false };
  } catch {
    r = { found: false, why: "Pompom could not read it just now" };
  }
  const now = view.state.doc.lineAt(Math.min(line.from, view.state.doc.length));
  if (!view.dom.isConnected || now.from !== line.from || now.text !== text) return;
  const shown: Shown =
    r.found && r.says && r.line && r.day
      ? {
          from: line.from,
          text,
          says: r.says,
          line: r.line,
          day: r.day,
          ...(r.time ? { time: r.time } : {}),
          ...(r.dates ? { dates: r.dates } : {}),
          asked: true,
        }
      : {
          from: line.from,
          text,
          says: "",
          line: text,
          day: "",
          problem: r.why ?? "Nothing to offer for this line",
          asked: true,
          transient: true,
        };
  view.dispatch({ effects: addShown.of([shown]) });
  // Focused and announced: the chip, or its plain line, says what would happen.
  const chip = [
    ...view.dom.querySelectorAll<HTMLElement>(".cm-offer-chip, .cm-offer-problem"),
  ].find((el) => view.state.doc.lineAt(view.posAtDOM(el)).from === line.from);
  if (chip?.classList.contains("cm-offer-chip")) chip.focus();
  // Nothing read: a field for the time in other words, so a reminder is always one key away
  // without the right words in the line (docs/reminders-review-plan.md, Part C).
  else if (!r.found) askTyped(view, line.from, text);
}

/**
 * Remind…'s typed time, under a line whose words gave nothing: "Tomorrow 9am" read as the command bar
 * reads it, then the line read again with that day and time added, so core writes it as it writes
 * any offer (the day's link and a leading time), one Cmd-Z. Escape closes it and changes nothing.
 */
function askTyped(view: EditorView, from: number, text: string): void {
  // One field at a time: Remind earlier's too (they share the look and the class).
  for (const old of document.querySelectorAll(".remind-earlier")) old.remove();
  const coords = view.coordsAtPos(from);
  const box = document.createElement("div");
  box.className = "remind-earlier remind-typed";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "When? Tomorrow 9am";
  input.setAttribute("aria-label", "Remind me when, in words");
  const said = document.createElement("span");
  said.className = "remind-earlier-said";
  said.setAttribute("aria-live", "polite");
  box.append(input, said);
  document.body.append(box);
  if (coords) {
    box.style.left = `${coords.left + window.scrollX}px`;
    box.style.top = `${coords.bottom + window.scrollY + 4}px`;
  }
  const close = () => {
    box.remove();
    backToNote(view);
  };
  // One reading at a time; a field closed meanwhile (a click elsewhere) writes nothing.
  let busy = false;
  input.addEventListener("keydown", async (e) => {
    // An input method's own keys stay its own (rule 15).
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "Enter" || !input.value.trim()) return;
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await readAndWrite();
    } finally {
      busy = false;
    }
  });
  // Read as of now, not the daily note's day: a reminder's time is a moment still to come.
  const readAndWrite = async () => {
    const at = await readTypedTime(input.value);
    if (!box.isConnected) return;
    if ("why" in at) {
      said.textContent = at.why;
      return;
    }
    const state = view.state;
    const line = state.doc.lineAt(Math.min(from, state.doc.length));
    if (!view.dom.isConnected || line.from !== from || line.text !== text) {
      said.textContent = "The line changed meanwhile, so nothing changed.";
      return;
    }
    const day = state.facet(noteDay);
    let r: {
      found: boolean;
      says?: string;
      line?: string;
      day?: string;
      time?: string;
      why?: string;
    };
    try {
      const out = await call<{ offers: (typeof r)[] }>("task offers", {
        ...(day ? { noteDay: day } : {}),
        lines: [
          {
            line: `${text.trimEnd()} ${at.day}${at.time ? ` ${at.time}` : ""}`,
            typed: false,
            asked: true,
            ...dayLinkOf(state, line.from, text, day),
          },
        ],
      });
      r = out.offers[0] ?? { found: false };
    } catch {
      r = { found: false, why: "Pompom could not read it just now" };
    }
    if (!box.isConnected) return;
    if (!r.found || !r.line || !r.says || r.day !== at.day) {
      said.textContent = `${r.why ?? "That is not a time I can set"}.`;
      return;
    }
    const shown: Shown = {
      from: line.from,
      text,
      says: r.says,
      line: r.line,
      day: r.day,
      ...(r.time ? { time: r.time } : {}),
      asked: true,
    };
    // The offer's own state holds it while it is written, as a chip accepted would be.
    view.dispatch({ effects: addShown.of([shown]) });
    box.remove();
    if (!(await acceptOffer(view, shown))) backToNote(view);
  };
  input.addEventListener("blur", () => setTimeout(() => box.isConnected && box.remove(), 150));
  input.focus();
}

/** The offer's state and its asking, for the note's editor; `path` is the open note's, now. */
export function taskOffers(path?: () => string, save?: () => Promise<string | null>): Extension {
  return [
    typedField,
    typedHistory,
    typedWords,
    shownField,
    asker,
    ...(path ? [offerPath.of(path)] : []),
    ...(save ? [offerSave.of(save)] : []),
  ];
}
