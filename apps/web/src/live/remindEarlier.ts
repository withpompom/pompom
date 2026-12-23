// Remind earlier (docs/task-reminder-offer-plan.md, part B3): for an open task with a day, the block
// menu offers a reminder before it, written as a bracket at the line's end, `(@2026-10-20 09:00)`,
// in one change that one Cmd-Z undoes: the day before at 9:00, an hour before, a week before, or a
// moment in words. A choice already past is an off row, as a passed time is never offered.
import { isolateHistory } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  describeNotice,
  type Notice,
  noticeMoment,
  noticeRefusal,
} from "../../../../packages/core/src/tasks/repeat.ts";
import { repeatOfLine } from "../../../../packages/core/src/tasks/repeat-line.ts";
import { call } from "../api.ts";
import { control } from "./focus.ts";
import { noteDay } from "./livePreview.ts";
import { focusOwner, isResting } from "./resting.ts";
import { timeInLine } from "./taskTime.ts";

const OPEN_TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s/;
const BRACKET = /\s*\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)(?=\s*(?:\^[A-Za-z0-9-]+)?\s*$)/;
const DAY_LINK = /\[\[(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:[|#][^\]]*)?\]\]/;

const p2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const hm = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const local = (day: string, time: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  return new Date(y, m - 1, d, h, mi);
};

/**
 * The task on a line, if it is open and has a day: its day (its daily note's, or the first link to a
 * later one, a link back to where it came from left out) and its time, at the start or in its words.
 */
export function taskWhen(
  state: EditorState,
  pos: number,
): { from: number; text: string; day: string; time?: string } | undefined {
  const line = state.doc.lineAt(pos);
  if (!OPEN_TASK.test(line.text)) return undefined;
  const own = state.facet(noteDay);
  const plain = line.text.replace(BRACKET, "").replace(/\(\[\[[^\]]*\]\]\)/g, " ");
  let day = own;
  for (const m of plain.matchAll(new RegExp(DAY_LINK.source, "g"))) {
    const d = m[1] as string;
    if (!own || d > own) {
      day = d;
      break;
    }
  }
  if (!day) return undefined;
  const time = timeInLine(plain.replace(OPEN_TASK, ""));
  return { from: line.from, text: line.text, day, ...(time ? { time } : {}) };
}

export interface EarlierChoice {
  id: "day" | "hour" | "week" | "words";
  label: string;
  /** The moment it writes, or why it cannot. */
  at?: { day: string; time: string };
  off?: string;
}

/** The choices for a task, each worked out on the clock and written as a wall-clock time. */
export function earlierChoices(
  t: { day: string; time?: string },
  now = Date.now(),
): EarlierChoice[] {
  const event = local(t.day, t.time ?? "00:00");
  const make = (id: EarlierChoice["id"], label: string, at: Date | null, noTime?: string) => {
    if (noTime) return { id, label, off: noTime };
    if (!at) return { id, label };
    if (at.getTime() <= now) return { id, label, off: "Already past" };
    return { id, label, at: { day: ymd(at), time: hm(at) } };
  };
  const dayBefore = new Date(event);
  dayBefore.setDate(dayBefore.getDate() - 1);
  dayBefore.setHours(9, 0, 0, 0);
  const hourBefore = new Date(event.getTime() - 3600_000);
  const weekBefore = new Date(event);
  weekBefore.setDate(weekBefore.getDate() - 7);
  if (!t.time) weekBefore.setHours(9, 0, 0, 0);
  return [
    make("day", "The day before at 9:00", dayBefore),
    make("hour", "An hour before", hourBefore, t.time ? undefined : "The task has no time"),
    make("week", "A week before", weekBefore),
    { id: "words", label: "At a time you type…" },
  ];
}

/** A notice for every occurrence of a repeating task, kept in its suffix (A4). */
export interface EveryChoice {
  id: "day" | "hour" | "week" | "none";
  label: string;
  /** The notice it writes; null takes the suffix's notice out. */
  notice: Notice | null;
  /** When it would ring for this occurrence, as a hint. */
  at?: { day: string; time: string };
  off?: string;
  /** The suffix has this notice now. */
  current?: true;
}

const same = (a: Notice | undefined, b: Notice | null) =>
  JSON.stringify(a ?? null) === JSON.stringify(b);

/**
 * "Every one" for a repeating task (docs/reminders-review-plan.md, A4): the day before at 9:00, an
 * hour before, a week before, each as a length in the suffix, and "No notice" when it has one. A
 * length as long as the repeat's period, or in hours with no time, is an off row with its reason.
 * `day` is the occurrence's own day (moved off its scheduled date, it rings from there).
 */
export function everyChoices(text: string, time?: string, day?: string): EveryChoice[] {
  const { repeat, bracket } = repeatOfLine(text);
  if (!repeat) return [];
  const make = (id: EveryChoice["id"], label: string, notice: Notice): EveryChoice => {
    const why = noticeRefusal(repeat.rule, notice, time);
    // With this one's own bracket, the suffix's notice starts from the next one: no hint for this.
    const at =
      why || bracket ? null : noticeMoment(repeat.rule, notice, day ?? repeat.scheduled, time);
    return {
      id,
      label,
      notice,
      ...(why
        ? { off: "hours" in notice && !time ? "The task has no time" : "Too long for this repeat" }
        : {}),
      ...(at ? { at } : {}),
      ...(same(repeat.notice, notice) ? { current: true as const } : {}),
    };
  };
  const out = [
    make("day", "The day before at 9:00", { dayBefore: "09:00" }),
    make("hour", "An hour before", { hours: 1 }),
    make("week", "A week before", { days: 7 }),
  ];
  if (repeat.notice) out.push({ id: "none", label: "No notice", notice: null });
  return out;
}

/** Write the suffix's notice for every occurrence, or take it out: one change, one Cmd-Z. */
export function writeEvery(view: EditorView, from: number, text: string, notice: Notice | null) {
  const line = view.state.doc.lineAt(from);
  if (line.from !== from || line.text !== text) return false;
  const { repeat } = repeatOfLine(text);
  if (!repeat) return false;
  const old = text.slice(repeat.at.start, repeat.at.end);
  const lang = /[㐀-鿿]/.test(old) ? "zh" : "en";
  // Only the notice part changes: the rule's own words stay as the line has them, in whichever
  // form they were written (the Claude review, 6 November 2026).
  const words = /^🔁 ([^·]+) · /.exec(old)?.[1];
  if (words === undefined) return false;
  const cut = /, |，/.exec(words);
  const ruleWords = cut ? words.slice(0, cut.index) : words;
  const after = notice ? `${lang === "zh" ? "，" : ", "}${describeNotice(notice, lang)}` : "";
  const suffix = `🔁 ${ruleWords}${after} · ${repeat.id} · ${repeat.scheduled}`;
  // The row already set: nothing to write, and no empty Cmd-Z step.
  if (suffix === old) return true;
  view.dispatch({
    changes: { from: line.from + repeat.at.start, to: line.from + repeat.at.end, insert: suffix },
    annotations: [control.of(true), isolateHistory.of("full")],
    userEvent: "input.remind",
  });
  return true;
}

/** Write or replace the line's bracket: one change, one Cmd-Z, at rest too. */
export function writeEarlier(
  view: EditorView,
  from: number,
  text: string,
  at: { day: string; time: string },
) {
  const line = view.state.doc.lineAt(from);
  if (line.from !== from || line.text !== text) return false;
  const bracket = `(@${at.day} ${at.time})`;
  let next: string;
  if (BRACKET.test(text)) next = text.replace(BRACKET, ` ${bracket}`);
  else {
    const anchor = /\s+\^[A-Za-z0-9-]+\s*$/.exec(text);
    const main = anchor ? text.slice(0, anchor.index) : text.trimEnd();
    next = `${main.trimEnd()} ${bracket}${anchor ? anchor[0] : ""}`;
  }
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: next },
    annotations: [control.of(true), isolateHistory.of("full")],
    userEvent: "input.remind",
  });
  return true;
}

/**
 * A moment typed in words ("Tuesday 9am", 明天上午九点), read as a whole by `when read`: one day,
 * with its time if it names one; two readings, a repeat, or words left over give a reason instead.
 * (`task when` reads a day only, so a field that said "Tuesday 9am" could not read its own example.)
 */
export async function readTypedTime(
  words: string,
): Promise<{ day: string; time?: string } | { why: string }> {
  const unread = { why: "That is not a time I can read." };
  try {
    const r = await call<{
      found: boolean;
      choices: { date: string; time?: string; matched: string }[];
      repeat?: unknown;
    }>("when read", { text: words });
    if (!r.found || r.repeat || r.choices.length === 0) return unread;
    if (r.choices.length > 1) return { why: "That could mean more than one time; say which." };
    const c = r.choices[0] as { date: string; time?: string; matched: string };
    const bare = (t: string) => t.toLowerCase().replace(/[\s,，。.]+/g, "");
    if (bare(c.matched) !== bare(words)) return unread;
    return { day: c.date, ...(c.time ? { time: c.time } : {}) };
  } catch {
    return unread;
  }
}

/**
 * A small field under the line for a moment in words ("Tuesday 9am"), read as the command bar reads
 * one; Enter writes it if it comes before the task, Escape closes it.
 */
export function askEarlier(
  view: EditorView,
  t: { from: number; text: string; day: string; time?: string },
) {
  const coords = view.coordsAtPos(t.from);
  for (const old of document.querySelectorAll(".remind-earlier")) old.remove();
  const box = document.createElement("div");
  box.className = "remind-earlier";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "When? Tuesday 9am";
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
  // The focus goes back where the menu was opened from: the note's column at rest, the text while
  // writing, as Change repeat's field does.
  const close = () => {
    box.remove();
    if (isResting(view.state)) focusOwner(view);
    else view.focus();
  };
  input.addEventListener("keydown", async (e) => {
    // An input method's own keys stay its own (rule 15): Escape while composing cancels the
    // composition, not the field.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      const w = await readTypedTime(input.value);
      if (!box.isConnected) return;
      if ("why" in w) {
        said.textContent = w.why;
        return;
      }
      const at = { day: w.day, time: w.time ?? "09:00" };
      const event = local(t.day, t.time ?? "00:00").getTime();
      const moment = local(at.day, at.time).getTime();
      if (moment >= event) said.textContent = "That is not before the task.";
      else if (moment <= Date.now()) said.textContent = "That time has passed.";
      else {
        writeEarlier(view, t.from, t.text, at);
        close();
      }
    }
  });
  input.addEventListener("blur", () => setTimeout(() => box.isConnected && box.remove(), 150));
  input.focus();
}
