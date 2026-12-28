// The living margin (docs/living-margin-plan.md, part 1): beside each block, one quiet mark for its
// story, and one small card for the whole of it. The facts come from the `margin` command, worked
// out when the note is saved, never per key; here they are drawn and carried along as the text
// changes. While you type the marks fade and nothing is measured or drawn: one class and one timer
// are all a key costs (principle 15). They come back when you pause or move the mouse.
//
// Two lanes in the 56 px beside the words: the handle's (blocks.ts) and, outside it, this one. A
// drag down this outer lane selects whole blocks, as a line-number gutter does.
import {
  Annotation,
  type ChangeSet,
  EditorSelection,
  type EditorState,
  type Extension,
  Facet,
  StateEffect,
  type Text,
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { noteHref, notePageHref } from "../route.ts";
import type { PropertyChange } from "./agentProperties.ts";
import { type BlockSpan, blockSpans, knownBlockSpans, spanAt } from "./blocks.ts";
import { hint } from "./cursor.ts";
import { lookDecision } from "./firstLook.ts";
import { MarginHint } from "./marginHint.ts";
import { noteDay } from "./noteDay.ts";
import { offerAt } from "./offer.ts";
import { pointerMoved } from "./pointer.ts";
import { repeatStory } from "./repeatStory.ts";
import { fullTree, isTaskLine, repeatingOn } from "./repeatTick.ts";
import { focusOwner, isResting } from "./resting.ts";

/** Where the browser remembers that the margin's first look was shown (once per browser). */
export const FIRST_LOOK_KEY = "pompom.margin.firstLook";
/** The first look's length, its stagger included (styles.css, margin-first-look). */
const FIRST_LOOK_MS = 700;

/** How long a story asked for before the facts came may wait for them. */
const STORY_WAIT_MS = 5000;

/** A change taken in from elsewhere: already on disk, so not saved again, and not an edit. */
export const remote = Annotation.define<boolean>();

/**
 * Who wrote a version taken in from disk, when Pompom's records say: only "another app" or an
 * unknown writer is marked as an outside edit. You and Pompom's own commands are not; an agent's
 * change is shown from history by the margin data asked for right after.
 */
export const writtenBy = Annotation.define<"you" | "agent" | "another app" | "unknown">();

/**
 * How a block is put back: by the `margin put-back` command, which the editor calls, never by an
 * ordinary write of text worked out here. It answers whether the note now holds the change.
 */
export interface PutBackAsk {
  /** The block's lines, from-to, as the margin gave them. */
  block: string;
  /** The note's hash the marks were worked out on. */
  base: string;
  /** The checkpoint the marks were compared with. */
  since: string;
  /** For an older change of an agent's: the end of the saves it came from. */
  until?: string;
  /** What the card said comes back, as the margin gave it: nothing else is written. */
  back?: string;
  /**
   * What the put-back will do in the editor's text, shown at once while the command writes it, so
   * the click is answered within a frame; taken back if the command refuses.
   */
  shown?: { from: number; to: number; insert: string };
}
export type PutBackAnswer = { ok: true } | { ok: false; message: string };

/**
 * Told the agents' property changes each time the margin takes in its facts: at open and at rest,
 * never while a key may be waiting, so the line under the title is drawn when the margin's marks
 * are (docs/props-agent-line-plan.md, section 3).
 */
export const propertiesTo = Facet.define<
  (data: MarginData) => void,
  ((data: MarginData) => void) | undefined
>({ combine: (v) => v[0] });
export const putBackVia = Facet.define<
  (ask: PutBackAsk) => Promise<PutBackAnswer>,
  ((ask: PutBackAsk) => Promise<PutBackAnswer>) | undefined
>({ combine: (v) => v[0] });

/** What the `margin` command says (packages/core/src/commands/margin-command.ts). */
export interface MarginData {
  path: string;
  base: string;
  checkpoint: { commit: string; at: number } | null;
  tip: string | null;
  /** Older changes of agents' are still to come: ask again. */
  more?: boolean;
  changes: {
    line: number;
    lines: { from: number; to: number };
    kind: "added" | "changed" | "moved";
    by: "you" | "another app" | "agent" | "unknown";
    name?: string;
    /** For a change not yours: the same for as long as it stands. */
    id?: string;
    /** The older checkpoint this one is compared with: saves after it have not hidden it. */
    from?: { commit: string; at: number; until: string };
    before: string | null;
    after: string;
    /** What a put-back of it writes, as a hash. */
    back?: string;
    /** The Private rule's reason this may not be put back. */
    refused?: string;
  }[];
  linksHere: {
    line: number;
    count: number;
    notes: { path: string; title: string; private: boolean }[];
  }[];
  reminders: { line: number; time: string; due: number; late: boolean; answered: boolean }[];
  privateEmbeds: { line: number; from: string }[];
  /** In a daily note, its passages other notes show by an embed, with the line of each entry. */
  filed?: { line: number; notes: ShownIn[] }[];
  /** The note's properties agents changed since the checkpoint (the line under the title). */
  properties?: PropertyChange[];
  /** The Private rule's reason the line's Undo may not put them back. */
  propertiesRefused?: string;
}

/** A note that shows a daily passage by an embed, and where its entry is. */
export interface ShownIn {
  path: string;
  title: string;
  private: boolean;
  at: number;
}

/** The marks, in the order one is chosen for a block when it has several. */
export type Kind = "other" | "reminder" | "repeat" | "change" | "private" | "filed" | "links";
const ORDER: Kind[] = ["other", "reminder", "repeat", "change", "private", "filed", "links"];

/** One fact about one block. */
export interface Item {
  kind: Kind;
  /** The block's range, carried along as the text changes; `from` is where its first line starts. */
  from: number;
  to: number;
  /** For a change: the lines it owns, whole, including the line ending. */
  ownFrom: number;
  ownTo: number;
  /** Edited here since the facts were worked out: what they say about it may be out of date. */
  dirty: boolean;
  /** Why the last try at a put-back was refused, in plain words. */
  problem?: string;
  change?: MarginData["changes"][number];
  /** What the margin said when the change was drawn: its put-back is of that text alone. */
  told?: MarginData;
  /** An agent's change you have looked at. */
  seen?: boolean;
  reminder?: {
    time: string;
    due: number;
    late: boolean;
    answered: boolean;
    /** What the card says of the task's repeat, after the reminder (repeatStory.ts). */
    repeat?: string;
  };
  /** For a repeating task with no reminder on the card (done, or with no time): its story. */
  story?: string;
  links?: { count: number; notes: { path: string; title: string; private: boolean }[] };
  embed?: { from: string };
  /** The notes a daily passage is also in (night filing). */
  filed?: ShownIn[];
}

/** What is known about one block, for the card. */
export interface Group {
  from: number;
  to: number;
  items: Item[];
}

/** Tell the margin what the command said, for the text as it stands (nothing typed since). */
export const setMargin = StateEffect.define<{ data: MarginData; doc: Text }>();
/**
 * Whether the Escape being handled just closed the margin's hint: the note's own Escape then leaves
 * the note as it is, since the key's one job was the hint (WCAG 1.4.13). Asked after anything else
 * the key closes in the note has had its turn.
 */
export function marginHintTookEscape(view: EditorView): boolean {
  return view.plugin(marginPlugin)?.hint.tookEscape() ?? false;
}

/** Open the card for the block at a position. */
export const openStory = StateEffect.define<number>();

const TYPING_MS = 700;
/** A mouse move ends the fade only this long after the last key, so a nudge mid-burst costs nothing. */
const MOUSE_AFTER_KEY_MS = 300;
const WORDS = {
  other: "Changed by another app while this note was open",
  private: "Shows text from a private note",
};

const seenKey = (path: string) => `pompom.margin.seen.${path}`;
/** The most changes kept one by one for a note: past it the oldest show again. */
const SEEN_KEPT = 500;
/** What you have looked at of a note's agent changes, on this Mac only. */
export interface Seen {
  /** Every one up to this checkpoint: how it was kept until 17 December 2026, still honoured. */
  tip?: string;
  /** The property changes up to this checkpoint: their line goes once the note was looked at. */
  properties?: string;
  /** These, one by one, by the ids the margin gave them. */
  ids: string[];
}
/** The record as kept: a checkpoint alone is the older way. */
export function readSeen(kept: string | null): Seen {
  if (!kept) return { ids: [] };
  if (!kept.startsWith("{")) return { tip: kept, properties: kept, ids: [] };
  try {
    const r = JSON.parse(kept) as { tip?: unknown; properties?: unknown; ids?: unknown };
    return {
      ...(typeof r.tip === "string" ? { tip: r.tip } : {}),
      ...(typeof r.properties === "string" ? { properties: r.properties } : {}),
      ids: Array.isArray(r.ids) ? r.ids.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return { ids: [] };
  }
}
/**
 * The record once the changes `now` are looked at: added to what is kept, never in place of it, so
 * neither another window's nor one still waiting is lost.
 */
export function seenAfter(was: Seen, now: string[], tip: string | null): Seen {
  return {
    ...was,
    ...(tip ? { properties: tip } : {}),
    ids: [...new Set([...was.ids, ...now])].slice(-SEEN_KEPT),
  };
}
/** What was looked at of a note's agent changes, on this Mac only. */
export function seenOf(path: string): Seen {
  try {
    return readSeen(localStorage.getItem(seenKey(path)));
  } catch {
    return { ids: [] };
  }
}
function keepSeen(path: string, seen: Seen) {
  try {
    localStorage.setItem(seenKey(path), JSON.stringify(seen));
  } catch {
    // Not kept: the changes show again next time.
  }
}
const UNSEEN_KEY = "pompom.margin.unseen-from";
const WEEK_MS = 7 * 86_400_000;
/**
 * From when an agent's change waits to be looked at, whatever is saved after it: the week before this
 * browser first asked, so a note's long story does not turn blue at once. None where nothing is kept.
 */
export function unseenFrom(now = Date.now()): number | undefined {
  try {
    const kept = Number(localStorage.getItem(UNSEEN_KEY));
    if (Number.isSafeInteger(kept) && kept > 0) return kept;
    localStorage.setItem(UNSEEN_KEY, String(now - WEEK_MS));
    return now - WEEK_MS;
  } catch {
    return undefined;
  }
}
/** A note renamed or moved keeps what was seen of it: the record follows it to its new path. */
export function carrySeen(from: string, to: string) {
  try {
    const kept = localStorage.getItem(seenKey(from));
    if (kept && from !== to) {
      localStorage.setItem(seenKey(to), kept);
      localStorage.removeItem(seenKey(from));
    }
  } catch {
    // Not carried: the changes show again.
  }
}

/** What a change looked at is remembered by: its id, or its words where it has none. */
const seenAs = (c: { id?: string; after: string }) => c.id ?? c.after;

/** A change that is not yours, or whose author could not be told: shown as an agent's until looked at. */
const notYours = (c: { by: string }) => c.by === "agent" || c.by === "unknown";

/**
 * Whether a reminder is late now. The server's answer counts (it knows about answers); a time that
 * has passed since it was asked is the only thing worked out here.
 */
export const isLate = (r: { due: number; late: boolean; answered: boolean }, now = Date.now()) =>
  r.late || (!r.answered && r.due < now);

// Made once: a formatter costs far more to make than to use, and the strip names every tick.
const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
/** A reminder's day, "Mon 2 Nov", with the year when it is not this one. */
export const dayOf = (ms: number, now = Date.now()) =>
  (new Date(ms).getFullYear() === new Date(now).getFullYear() ? DAY : DAY_YEAR)
    .format(new Date(ms))
    .replace(",", "");

/** Words as a sentence: a full stop, unless they end with one. */
export const sentence = (words: string) => (/[.!?。！？]$/.test(words) ? words : `${words}.`);

/** The words for one fact: the tooltip, and the card's line. */
export function wordsFor(it: Item, data: MarginData | null, now = Date.now()): string {
  switch (it.kind) {
    case "other":
      return WORDS.other;
    case "reminder": {
      const r = it.reminder as NonNullable<Item["reminder"]>;
      const at = `Reminder at ${r.time} on ${dayOf(r.due, now)}`;
      const words = isLate(r, now) ? `${at}: its time has passed and it is not answered yet` : at;
      return r.repeat ? `${words}. ${r.repeat}` : words;
    }
    case "repeat":
      return it.story ?? "";
    case "change":
      return changeWords(it.change as MarginData["changes"][number], data, now);
    case "private":
      return `${WORDS.private} (${(it.embed as { from: string }).from.replace(/\.md$/i, "")})`;
    case "links": {
      const n = (it.links as { count: number }).count;
      return `${n} note${n === 1 ? "" : "s"} link here`;
    }
    case "filed":
      return `Also in ${listed((it.filed as ShownIn[]).map((n) => n.title))}`;
  }
}

/**
 * A change's words. The time is the version the margin compares against, never when the words
 * were written, so it says so: "New since the version saved at 09:05 today. You added it"
 * (7 December 2026, who read "Added by you since 7 Dec, 09:05" as the time of writing).
 */
export function changeWords(
  c: MarginData["changes"][number],
  data: MarginData | null,
  now = Date.now(),
): string {
  const lead = c.kind === "added" ? "New" : c.kind === "moved" ? "Moved" : "Changed";
  const did = c.kind === "added" ? "added" : c.kind === "moved" ? "moved" : "changed";
  const at = (c.from ?? data?.checkpoint)?.at;
  const since =
    at === undefined ? "" : ` since the version saved at ${clock(at)} ${dayWords(at, now)}`;
  // Not told apart from the saves kept: said plainly, not credited to you.
  if (c.by === "unknown") return `${lead}${since}; who ${did} it is not known`;
  const who =
    c.by === "agent" ? (c.name ?? "An agent") : c.by === "another app" ? "Another app" : "You";
  return `${lead}${since}. ${who} ${did} it`;
}

const CLOCK = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const clock = (ms: number) => CLOCK.format(new Date(ms));
const SHORT_DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const SHORT_DAY_YEAR = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
/** "today", "yesterday", else "on 7 Dec" (with the year when it is not this one). */
export function dayWords(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  const f = new Date(ms).getFullYear() === new Date(now).getFullYear() ? SHORT_DAY : SHORT_DAY_YEAR;
  return `on ${f.format(new Date(ms))}`;
}

/** "Gripper", "Gripper and Arm", "Gripper, Arm and Pads". */
const listed = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

const SVG = {
  filed:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3.5H4.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V9M9.5 3.5h3v3M12.5 3.5 7.5 8.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  bell: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6v2.3L3 10.6h10l-1.4-2.5V5.8A3.6 3.6 0 0 0 8 2.2Zm-1.4 9.9a1.5 1.5 0 0 0 2.8 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.6" y="7" width="8.8" height="6.2" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The one mark a group shows, and the order its facts are told in. */
export function primary(items: Item[]): Item {
  return [...items].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))[0] as Item;
}

/** A mark as drawn: a bar for changes, a bell, a lock or a count for the rest. */
export function drawMark(
  group: Group,
  data: MarginData | null,
  now = Date.now(),
): HTMLButtonElement {
  const first = primary(group.items);
  const b = el("button", `margin-mark margin-${first.kind}`);
  b.type = "button";
  const facts = [...group.items]
    .sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind))
    .map((i) => wordsFor(i, data, now));
  // Pompom's own hint shows the facts one per line (marginHint.ts); a screen reader hears them once,
  // as the mark's name, and the hint is hidden from it.
  b.dataset.facts = facts.join("\n");
  b.setAttribute("aria-label", `${facts.join(". ")}. Open the story`);
  b.setAttribute("aria-haspopup", "dialog");
  if (first.kind === "change") {
    const c = first.change as MarginData["changes"][number];
    b.classList.add(notYours(c) && !first.seen ? "is-agent" : "is-you");
  }
  if (first.kind === "reminder" && isLate(first.reminder as NonNullable<Item["reminder"]>, now))
    b.classList.add("is-late");
  b.dataset.from = String(group.from);
  if (first.kind === "reminder") b.innerHTML = SVG.bell;
  else if (first.kind === "private") b.innerHTML = SVG.lock;
  else if (first.kind === "filed") b.innerHTML = SVG.filed;
  else if (first.kind === "repeat") b.textContent = "↻";
  else if (first.kind === "links") b.textContent = String((first.links as { count: number }).count);
  else b.append(el("span", "margin-bar-line"));
  return b;
}

/**
 * The card for one block: its whole story in plain words, with what can be done about it. `put`
 * is given where the note can be changed from here (the editor); Reading shows no button.
 */
export function drawCard(
  group: Group,
  data: MarginData | null,
  o: { put?: (item: Item) => void; close(): void; now?: number },
): HTMLDivElement {
  const now = o.now ?? Date.now();
  const card = el("div", "margin-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "This block's history");
  card.append(el("p", "margin-card-title", "This block's history"));
  const items = [...group.items].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  if (items.length === 0)
    card.append(
      el(
        "p",
        "margin-card-empty",
        "Nothing to tell here yet. Recent changes, notes that link here and reminders show here.",
      ),
    );
  for (const it of items) {
    const row = el("section", `margin-card-row margin-card-${it.kind}`);
    if (it.kind === "change" && notYours(it.change as { by: string }) && !it.seen)
      row.classList.add("is-agent");
    row.append(el("p", "margin-card-line", sentence(wordsFor(it, data, now))));
    if (it.kind === "links") {
      const list = el("ul", "margin-card-notes");
      for (const n of (it.links as NonNullable<Item["links"]>).notes) {
        const li = el("li");
        const a = el("a", undefined, n.title);
        a.href = noteHref(n.path);
        li.append(a);
        if (n.private) li.append(el("span", "margin-card-private", " (private)"));
        list.append(li);
      }
      const more = (it.links as NonNullable<Item["links"]>).count - list.children.length;
      if (more > 0) list.append(el("li", "margin-card-more", `and ${more} more`));
      row.append(list);
    }
    if (it.kind === "filed") {
      // Each note opens at the entry that shows the passage.
      const list = el("ul", "margin-card-notes");
      for (const n of it.filed as ShownIn[]) {
        const li = el("li");
        const a = el("a", undefined, `Open in ${n.title}`);
        a.href = notePageHref(n.path, `L${n.at}`);
        li.append(a);
        if (n.private) li.append(el("span", "margin-card-private", " (private)"));
        list.append(li);
      }
      row.append(list);
    }
    if (it.kind === "change" && it.change) {
      const c = it.change;
      if (c.kind === "changed" && c.before !== null) {
        const was = c.before.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
        row.append(
          el("p", "margin-card-was-label", "It was:"),
          el("blockquote", "margin-card-was", was.length > 280 ? `${was.slice(0, 277)}…` : was),
        );
      }
      if (it.dirty)
        row.append(
          el(
            "p",
            "margin-card-note",
            "You have changed this since. History has the earlier version.",
          ),
        );
      else if (it.problem) row.append(el("p", "margin-card-note", it.problem));
      else if (c.refused) row.append(el("p", "margin-card-note", c.refused));
      else if (o.put && (c.kind === "added" || c.before !== null)) {
        const b = el(
          "button",
          "margin-card-put",
          c.kind === "added" ? "Take this out" : "Put it back",
        );
        b.type = "button";
        b.addEventListener("click", () => o.put?.(it));
        row.append(b);
      } else if (c.kind === "moved")
        row.append(el("p", "margin-card-note", "It was moved; its words are as they were."));
      else if (!o.put)
        row.append(el("p", "margin-card-note", "Click into the note, then put it back."));
      else row.append(el("p", "margin-card-note", "This one is long: History puts it back."));
    }
    card.append(row);
  }
  const done = el("button", "margin-card-close", "Close");
  done.type = "button";
  done.addEventListener("click", () => o.close());
  card.append(done);
  return card;
}

/**
 * Put a card under its block, or over it when the page ends below: whole inside the note's card,
 * which clips what falls outside. `top` and `height` are the block's, in the card's own offsets.
 */
export function fitCard(card: HTMLElement, host: HTMLElement, top: number, height: number) {
  const bound = (host.closest(".note-card") ?? host).getBoundingClientRect();
  const origin = host.getBoundingClientRect().top;
  const h = card.getBoundingClientRect().height;
  let y = top + height + 6;
  if (origin + y + h > bound.bottom - 8) y = top - h - 6;
  if (origin + y < bound.top + 8) y = bound.top + 8 - origin;
  card.style.top = `${Math.round(y)}px`;
}

/** The facts as items, for the text as it stands. */
function itemsFrom(state: EditorState, data: MarginData): Item[] {
  const doc = state.doc;
  const spans = blockSpans(state);
  const blockOf = (line: number): BlockSpan => {
    const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
    return (spans && spanAt(spans, l.from)) || { from: l.from, to: l.to };
  };
  const out: Item[] = [];
  const add = (kind: Kind, line: number, rest: Partial<Item>) => {
    const b = blockOf(line);
    out.push({ kind, from: b.from, to: b.to, ownFrom: b.from, ownTo: b.to, dirty: false, ...rest });
  };
  for (const c of data.changes) {
    const first = doc.line(Math.max(1, Math.min(c.lines.from, doc.lines)));
    const last = doc.line(Math.max(1, Math.min(c.lines.to, doc.lines)));
    const b = blockOf(c.line);
    out.push({
      kind: c.by === "another app" ? "other" : "change",
      from: b.from,
      to: b.to,
      ownFrom: first.from,
      // Through the line ending, as the lines a block owns are.
      ownTo: last.to < doc.length ? last.to + 1 : last.to,
      dirty: false,
      change: c,
      told: data,
    });
  }
  for (const l of data.linksHere)
    add("links", l.line, { links: { count: l.count, notes: l.notes } });
  // What the card says of a repeat (docs/recurring-tasks-plan.md, section 7): after a reminder,
  // or, for a repeating task with none (done, or with no time), as its own fact.
  let lines: string[] | undefined;
  const story = (line: number, withReminder: boolean) => {
    lines ??= doc.toJSON();
    const from = doc.line(Math.max(1, Math.min(line, doc.lines))).from;
    return (
      repeatStory({
        lines,
        line,
        on: state.facet(repeatingOn),
        noteDay: state.facet(noteDay),
        withReminder,
        offered: offerAt(state, from)?.says.startsWith("Repeat ") === true,
        refused: offerAt(state, from)?.problem,
      }) ?? undefined
    );
  };
  const reminded = new Set<number>();
  for (const r of data.reminders) {
    reminded.add(r.line);
    const repeat = story(r.line, true);
    add("reminder", r.line, {
      reminder: {
        time: r.time,
        due: r.due,
        late: r.late,
        answered: r.answered,
        ...(repeat ? { repeat } : {}),
      },
    });
  }
  if (state.facet(repeatingOn) && doc.toString().includes("🔁")) {
    // Only real task lines: an example in a code block gets no mark.
    const tree = fullTree(state);
    for (let n = 1; n <= doc.lines; n++) {
      if (reminded.has(n) || !doc.line(n).text.includes("🔁")) continue;
      if (!isTaskLine(state, tree, n)) continue;
      const said = story(n, false);
      if (said) add("repeat", n, { story: said });
    }
  }
  for (const e of data.privateEmbeds) add("private", e.line, { embed: { from: e.from } });
  for (const f of data.filed ?? []) add("filed", f.line, { filed: f.notes });
  return out;
}

/** The margin's marks, card and strip; the facts are set from outside with `setMargin`. */
const marginPlugin = ViewPlugin.fromClass(
  class {
    layer = el("div", "margin-layer");
    /** Where the open card's block starts, for the focus to go back to its mark. */
    cardFrom = -1;
    select = el("div", "margin-select");
    strip = el("div", "margin-strip");
    card: HTMLDivElement | null = null;
    hint: MarginHint;
    /** From the command, and from changes taken in from elsewhere. */
    served: Item[] = [];
    local: Item[] = [];
    data: MarginData | null = null;
    /** Text changes not yet carried through the marks: only a mapping, done when it is needed. */
    pending: ChangeSet[] = [];
    /** When a key last changed the text: the pause is judged from it with one timer, not one per key. */
    lastKey = 0;
    typing = false;
    idle: ReturnType<typeof setTimeout> | undefined;
    frame = 0;
    minute: number | undefined;
    /** The agents' changes looked at, by their ids. */
    seenIds = new Set<string>();
    /** Facts that came while typing, shown at the pause if the text is still what they were worked out on. */
    waiting: { data: MarginData; doc: Text } | null = null;
    /**
     * A story asked for before the facts came (Option-Shift-I just after the note opened): it opens
     * when they do, if the text and the caret are as they were. Until then the card would only say
     * there is nothing to tell.
     */
    wanted: { at: number; head: number; resting: boolean; since: number } | null = null;
    sizes: ResizeObserver | undefined;
    drag: { anchor: BlockSpan; startY: number; moved: boolean } | null = null;
    dragMove = (e: PointerEvent) => this.move(e);
    dragEnd = (e: PointerEvent) => this.end(e);
    outside = (e: MouseEvent) => {
      if (
        this.card &&
        !this.card.contains(e.target as Node) &&
        !this.layer.contains(e.target as Node)
      )
        this.closeCard(false);
    };
    constructor(readonly view: EditorView) {
      this.layer.setAttribute("role", "group");
      this.layer.setAttribute("aria-label", "What each block has been through");
      view.dom.append(this.select, this.layer);
      // Never while a key may be waiting, nor over the open card.
      this.hint = new MarginHint(this.layer, () => !this.typing && !this.card);
      document.body.append(this.strip);
      this.strip.hidden = true;
      this.strip.setAttribute("aria-hidden", "true");
      this.select.title = "Drag down to select whole blocks";
      this.select.addEventListener("pointerdown", (e) => this.begin(e));
      this.layer.addEventListener("pointerdown", (e) => {
        if (e.target !== this.layer) this.begin(e);
      });
      // Back when the mouse moves: a real move, not the browser's own after a layout change.
      view.dom.addEventListener("mousemove", (e) => {
        if (!pointerMoved(e)) return;
        if (this.typing && performance.now() - this.lastKey > MOUSE_AFTER_KEY_MS) this.rest();
      });
      this.sizes = new ResizeObserver(() => {
        if (!this.typing) this.schedule();
      });
      this.sizes.observe(view.dom);
      window.addEventListener("resize", this.onScroll);
      window.addEventListener("scroll", this.onScroll, { passive: true });
      // An inner scroller's scroll does not reach the window: the hint is fixed and would stay.
      document.addEventListener("scroll", this.hideHint, { capture: true, passive: true });
    }
    hideHint = () => this.hint.hide();
    // Scrolling moves nothing in the strip but its top and whether it shows: the ticks are not
    // made again.
    onScroll = () => {
      this.hint.hide();
      if (!this.strip.hidden) this.syncStrip(false);
    };

    get all(): Item[] {
      return [...this.served, ...this.local];
    }

    update(u: ViewUpdate) {
      // The caret moved on or the text changed: the story asked for is no longer wanted.
      // Also when the note goes from rest to writing or back: the card would take the focus.
      if (
        this.wanted &&
        (u.docChanged ||
          u.state.selection.main.head !== this.wanted.head ||
          isResting(u.state) !== this.wanted.resting)
      )
        this.wanted = null;
      for (const tr of u.transactions) {
        for (const e of tr.effects) {
          if (e.is(setMargin)) this.set(u.state, e.value);
          // Opened once this update is over: the layout cannot be read during one.
          else if (e.is(openStory)) this.story(u.state, e.value);
        }
        if (!tr.docChanged) continue;
        if (tr.annotation(remote)) {
          // Taken in from elsewhere: carry what is marked through it, then mark what it changed.
          this.flush();
          this.carry(tr.changes, false);
          const by = tr.annotation(writtenBy);
          if (by === undefined || by === "another app" || by === "unknown")
            this.takeIn(u.state, tr.changes);
        } else this.pending.push(tr.changes);
      }
      if (u.docChanged && !u.transactions.every((t) => t.annotation(remote))) {
        if (this.card) this.closeCard(false);
        this.fade();
      } else if (u.docChanged || u.viewportChanged || u.geometryChanged) {
        if (!this.typing) this.schedule();
      }
    }

    /** The story of the block at a position: now, or when the facts come. */
    story(state: EditorState, at: number) {
      if (this.data) return void setTimeout(() => this.openCard(at), 0);
      this.wanted = {
        at,
        head: state.selection.main.head,
        resting: isResting(state),
        since: Date.now(),
      };
      setTimeout(() => hint(this.view, "Still reading this note's history"), 0);
    }

    // The facts.
    set(state: EditorState, v: { data: MarginData; doc: Text }) {
      // Facts worked out on another text are not carried over: the next save asks again.
      if (v.doc !== state.doc) return;
      // Reading the note's blocks can take a while on a long one: not while a key may be waiting.
      if (this.typing) {
        this.waiting = v;
        return;
      }
      this.waiting = null;
      this.pending = [];
      this.data = v.data;
      state.facet(propertiesTo)?.(v.data);
      if (this.wanted) {
        const { at, since } = this.wanted;
        this.wanted = null;
        // Asked for long ago: it would be a surprise now.
        if (Date.now() - since < STORY_WAIT_MS) setTimeout(() => this.openCard(at), 0);
      }
      for (const id of seenOf(v.data.path).ids) this.seenIds.add(id);
      this.served = itemsFrom(state, v.data).filter(
        (i) => !(i.change && notYours(i.change) && this.seenIds.has(seenAs(i.change))),
      );
      window.clearInterval(this.minute);
      if (this.served.some((i) => i.kind === "reminder"))
        this.minute = window.setInterval(() => !this.typing && this.schedule(), 60_000);
      if (!this.typing) this.schedule();
    }
    /** What was taken in from elsewhere: its blocks are marked, until you edit them. */
    takeIn(state: EditorState, changes: ChangeSet) {
      // While typing only blocks already known are used; a line stands in for the rest.
      const spans = this.typing ? knownBlockSpans(state) : blockSpans(state);
      const doc = state.doc;
      changes.iterChangedRanges((_a, _b, from, to) => {
        const l = doc.lineAt(Math.min(from, doc.length));
        let b: BlockSpan | undefined = (spans && spanAt(spans, l.from)) || {
          from: l.from,
          to: l.to,
        };
        let count = 0;
        while (b && count++ < 200) {
          const at: BlockSpan = b;
          if (!this.local.some((i) => i.from === at.from))
            this.local.push({
              kind: "other",
              from: at.from,
              to: at.to,
              ownFrom: at.from,
              ownTo: at.to,
              dirty: false,
            });
          if (!spans || at.to >= to) break;
          const next: BlockSpan | undefined = spans.find((s) => s.from > at.to && s.from > at.from);
          b = next && next.from <= to ? next : undefined;
        }
      });
      if (!this.typing) this.schedule();
    }
    /** Carry every mark through text that changed, noting the ones edited here. */
    carry(ch: ChangeSet, typed: boolean) {
      const move = (list: Item[]) => {
        for (const i of list) {
          if (typed && !i.dirty && ch.touchesRange(i.from, i.to)) i.dirty = true;
          i.from = ch.mapPos(i.from, 1);
          i.to = Math.max(i.from, ch.mapPos(i.to, -1));
          i.ownFrom = ch.mapPos(i.ownFrom, 1);
          i.ownTo = Math.max(i.ownFrom, ch.mapPos(i.ownTo, -1));
        }
      };
      move(this.served);
      move(this.local);
      // What you edit has been seen by you.
      if (typed) this.local = this.local.filter((i) => !i.dirty);
    }
    flush() {
      if (this.pending.length === 0) return;
      // Carried through together, once: a key costs only a note of what it changed.
      let ch = this.pending[0] as ChangeSet;
      for (let i = 1; i < this.pending.length; i++) ch = ch.compose(this.pending[i] as ChangeSet);
      this.pending = [];
      this.carry(ch, true);
    }

    // Quiet while typing.
    fade() {
      if (!this.typing) {
        this.hint.hide();
        this.typing = true;
        this.layer.classList.add("is-typing");
        this.strip.classList.add("is-typing");
      }
      this.lastKey = performance.now();
      if (this.idle === undefined) this.idle = setTimeout(this.paused, TYPING_MS);
    }
    paused = () => {
      this.idle = undefined;
      const wait = TYPING_MS - (performance.now() - this.lastKey);
      if (wait > 20) this.idle = setTimeout(this.paused, wait);
      else this.rest();
    };
    rest() {
      clearTimeout(this.idle);
      this.idle = undefined;
      this.typing = false;
      this.flush();
      const later = this.waiting;
      this.waiting = null;
      if (later) this.set(this.view.state, later);
      this.redraw(() => {
        this.layer.classList.remove("is-typing");
        this.strip.classList.remove("is-typing");
      });
    }
    schedule() {
      if (this.frame) return;
      this.frame = window.setTimeout(() => {
        this.frame = 0;
        this.redraw();
      }, 120);
    }

    // Drawing: measured when idle, never per key.
    groups(): Group[] {
      const by = new Map<number, Group>();
      for (const i of this.all) {
        const g = by.get(i.from) ?? { from: i.from, to: i.to, items: [] };
        g.items.push(i);
        g.to = Math.max(g.to, i.to);
        by.set(i.from, g);
      }
      return [...by.values()].sort((a, b) => a.from - b.from);
    }
    /** Where a position's line is drawn, from the page when it is on screen, else from the editor's estimate. */
    place(pos: number, domTop: number): { top: number; bottom: number; lineH: number } {
      const v = this.view;
      const p = Math.max(0, Math.min(pos, v.state.doc.length));
      if (p >= v.viewport.from && p <= v.viewport.to) {
        const node = v.domAtPos(p).node;
        const line = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line");
        if (line) {
          const r = line.getBoundingClientRect();
          const lh = Number.parseFloat(getComputedStyle(line).lineHeight);
          return {
            top: r.top - domTop,
            bottom: r.bottom - domTop,
            lineH: Math.min(r.height, Number.isFinite(lh) ? lh : 28),
          };
        }
      }
      const lb = v.lineBlockAt(p);
      const top = lb.top + v.documentTop - domTop;
      return { top, bottom: top + lb.height, lineH: Math.min(lb.height, v.defaultLineHeight) };
    }
    redraw(after?: () => void) {
      this.flush();
      const view = this.view;
      if (!view.dom.isConnected) return;
      view.requestMeasure({
        read: () => {
          // Hidden (Reading keeps the editor out of sight): nothing to draw.
          if (view.dom.getClientRects().length === 0) return null;
          const domTop = view.dom.getBoundingClientRect().top;
          const wide = Math.max(1, view.contentHeight);
          return this.groups()
            .slice(0, 400)
            .map((g) => {
              const start = this.place(g.from, domTop);
              const end = this.place(Math.max(g.from, g.to), domTop);
              const lineH = start.lineH || 28;
              return {
                g,
                top: start.top,
                height: Math.max(lineH, end.bottom - start.top),
                lineH,
                at: (view.lineBlockAt(g.from).top / wide) as number,
                /** In the window now: only a mark in sight may use up the first look. */
                inSight: domTop + start.top < window.innerHeight && domTop + end.bottom > 0,
              };
            });
        },
        write: (placed) => {
          after?.();
          // A mark that has the focus keeps it through the redraw, found again by its block.
          const active = document.activeElement;
          const keep =
            active && this.layer.contains(active)
              ? (active as HTMLElement).dataset.from
              : undefined;
          this.layer.replaceChildren();
          // The first look is decided at this view's first drawing with any mark, never later
          // (firstLook.ts): not coming back from typing (the layer is still fading in then), with a
          // mark in sight, in a tab in front.
          if (placed) {
            const look = lookDecision(this.lookDecided, {
              marks: placed.length,
              inSight: placed.some((p) => p.inSight),
              fromTyping: after !== undefined,
            });
            this.lookDecided = look.decided;
            if (look.start) this.firstLook();
          }
          const lookAt = this.lookStart ? performance.now() - this.lookStart : FIRST_LOOK_MS;
          if (!placed) {
            this.hint.hide();
            this.strip.hidden = true;
            return;
          }
          const now = Date.now();
          for (const [i, p] of placed.entries()) {
            const m = drawMark(p.g, this.data, now);
            if (lookAt < FIRST_LOOK_MS) {
              // A redraw during the first look carries it on where it is, never from the start.
              m.classList.add("is-first-look");
              m.style.setProperty("--look-delay", `${Math.min(i, 3) * 60 - Math.round(lookAt)}ms`);
            }
            const kind = primary(p.g.items).kind;
            m.style.top = `${Math.round(p.top)}px`;
            if (kind === "change" || kind === "other") m.style.height = `${Math.round(p.height)}px`;
            else m.style.top = `${Math.round(p.top + (p.lineH - 16) / 2)}px`;
            m.addEventListener("click", (e) => {
              // A drag that began on a mark selected blocks; only a plain click opens the card.
              if (this.drag?.moved) return e.preventDefault();
              this.openCard(p.g.from);
            });
            this.layer.append(m);
            if (keep !== undefined && m.dataset.from === keep) m.focus({ preventScroll: true });
          }
          this.hint.redrawn();
          this.drawStrip(placed.map((p) => ({ at: p.at, kind: primary(p.g.items) })));
        },
      });
    }
    /** When the first look started (performance.now()), or 0. */
    lookStart = 0;
    /** Whether this view has drawn any mark yet, and so has had its one chance at the first look. */
    lookDecided = false;
    /**
     * The first look (docs/margin-grows-plan.md, section 1, card 4; 26 November 2026): the first
     * time a note in this browser shows any mark, the marks draw in once with a soft fade from the
     * left, so the eye finds the lane. Never while typing (the marks are hidden then), none with
     * Reduce Motion, nor in a tab behind or with every mark out of sight, so it is not used up unseen;
     * remembered in the browser, a convenience that may be forgotten. Marks drawn again during it
     * carry on where it is (a negative delay), never from the start. Called only from the view's
     * first drawing with any mark (lookDecision), so marks already seen never get it later.
     */
    firstLook() {
      if (this.typing || this.lookStart || document.visibilityState !== "visible") return;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      try {
        if (localStorage.getItem(FIRST_LOOK_KEY)) return;
        localStorage.setItem(FIRST_LOOK_KEY, new Date().toISOString());
      } catch {
        return;
      }
      this.lookStart = performance.now();
    }
    /** The strip by the scrollbar, for a long note: where its changes and late reminders are. */
    ticks: { at: number; kind: Item }[] = [];
    drawStrip(ticks: { at: number; kind: Item }[]) {
      this.ticks = ticks;
      this.syncStrip();
    }
    syncStrip(ticks = true) {
      const long =
        this.view.dom.getClientRects().length > 0 &&
        this.view.contentHeight > window.innerHeight * 2.2;
      const shown = this.ticks.filter(
        (t) =>
          t.kind.kind === "change" ||
          t.kind.kind === "other" ||
          (t.kind.kind === "reminder" && !!t.kind.reminder && isLate(t.kind.reminder)),
      );
      this.strip.hidden = !long || shown.length === 0;
      if (this.strip.hidden) {
        // Nothing to show: no stale ticks kept for when it shows again.
        if (this.strip.childElementCount) this.strip.replaceChildren();
        return;
      }
      const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
      this.strip.style.top = `${Math.max(0, bar)}px`;
      if (!ticks && this.strip.childElementCount) return;
      this.strip.replaceChildren(
        ...shown.map((t) => {
          const k = t.kind;
          const tick = el("button", `margin-tick margin-${k.kind}`);
          tick.type = "button";
          tick.tabIndex = -1;
          tick.style.top = `${(t.at * 100).toFixed(2)}%`;
          if (k.kind === "change")
            tick.classList.add(k.change && notYours(k.change) && !k.seen ? "is-agent" : "is-you");
          if (k.kind === "reminder") tick.classList.add("is-late");
          tick.setAttribute("aria-label", "Go to this block");
          tick.title = wordsFor(k, this.data);
          tick.addEventListener("click", () => {
            this.flush();
            this.view.dispatch({
              effects: EditorView.scrollIntoView(k.from, { y: "center", yMargin: 80 }),
            });
          });
          return tick;
        }),
      );
    }

    /**
     * To the next or previous block that has a mark, wrapping round, with its card open so the
     * story is read where the focus is: the way to find the changes without a mouse.
     */
    jump(dir: 1 | -1): boolean {
      this.flush();
      const all = this.groups();
      if (all.length === 0) return false;
      const state = this.view.state;
      const head = state.selection.main.head;
      const here = spanAt(blockSpans(state) ?? [], head)?.from ?? head;
      const to =
        dir > 0
          ? (all.find((g) => g.from > here) ?? all[0])
          : ([...all].reverse().find((g) => g.from < here) ?? all[all.length - 1]);
      if (!to) return false;
      this.view.dispatch({
        selection: { anchor: to.from },
        effects: EditorView.scrollIntoView(to.from, { y: "center", yMargin: 80 }),
      });
      // Once the scroll has settled: the card is placed from the layout.
      setTimeout(() => this.openCard(to.from), 0);
      return true;
    }

    // The card.
    openCard(pos: number) {
      this.flush();
      this.closeCard(false);
      this.hint.hide();
      const spans = blockSpans(this.view.state);
      const start = (spans && spanAt(spans, pos)?.from) ?? pos;
      const group =
        this.groups().find((g) => g.from === start) ??
        ({ from: start, to: start, items: [] } as Group);
      const domTop = this.view.dom.getBoundingClientRect().top;
      const at = this.place(group.from, domTop);
      const readOnly = this.view.state.readOnly;
      const card = drawCard(group, this.data, {
        close: () => this.closeCard(true),
        ...(readOnly ? {} : { put: (item: Item) => this.putBack(item) }),
      });
      card.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          this.closeCard(true);
        } else if (e.altKey && e.shiftKey && (e.code === "KeyN" || e.code === "KeyP")) {
          e.preventDefault();
          e.stopPropagation();
          this.jump(e.code === "KeyN" ? 1 : -1);
        }
      });
      this.view.dom.append(card);
      fitCard(card, this.view.dom, at.top, at.lineH || 28);
      this.card = card;
      this.cardFrom = group.from;
      // An agent's change looked at: seen, here and on later visits; the note's others still wait.
      const waits = (i: Item) => !!i.change && notYours(i.change) && !i.seen;
      const now = group.items.filter(waits);
      for (const i of now) {
        i.seen = true;
        if (i.change) this.seenIds.add(seenAs(i.change));
      }
      if (this.data && now.length)
        keepSeen(
          this.data.path,
          seenAfter(
            seenOf(this.data.path),
            now.flatMap((i) => i.change?.id ?? []),
            this.data.tip,
          ),
        );
      // The card itself has the focus: Escape works from it, and nothing is pressed by accident.
      card.tabIndex = -1;
      card.focus();
      document.addEventListener("mousedown", this.outside, true);
    }
    closeCard(refocus: boolean) {
      document.removeEventListener("mousedown", this.outside, true);
      if (!this.card) return;
      this.card.remove();
      this.card = null;
      // Writing: back to the words. At rest: back to the mark that opened the card, if it is there,
      // else to the note's column.
      if (refocus && !isResting(this.view.state)) this.view.focus();
      else if (refocus) {
        const mark = this.layer.querySelector<HTMLElement>(
          `.margin-mark[data-from="${this.cardFrom}"]`,
        );
        if (mark) mark.focus({ preventScroll: true });
        else focusOwner(this.view);
      }
      if (!this.typing) this.schedule();
    }
    /**
     * One block put back as it was, or taken out. The core command makes the change and checks the
     * Private rule on the note it would leave; nothing here trusts an earlier flag, and the margin
     * is asked again whatever the answer. The editor shows the result as one change: one Cmd-Z.
     */
    async putBack(item: Item) {
      this.flush();
      const v = this.view;
      const c = item.change;
      // What the card was drawn from, not what came since: its lines belong to that text only.
      const data = item.told;
      const via = v.state.facet(putBackVia);
      if (!c || !data?.checkpoint || !via || item.dirty || v.state.readOnly || this.putting) return;
      const now = v.state.sliceDoc(item.ownFrom, item.ownTo);
      if (now !== c.after.replace(/\r\n?/g, "\n")) {
        item.dirty = true;
        return this.openCard(item.from);
      }
      this.putting = true;
      // Answered at once: the card closes and its mark goes while the command writes; the editor
      // shows the words put back (`shown`), and a refusal opens the card again saying why.
      const at = item.from;
      this.served = this.served.filter((i) => i !== item);
      this.closeCard(true);
      let answer: PutBackAnswer;
      try {
        answer = await via({
          block: `${c.lines.from}-${c.lines.to}`,
          base: data.base,
          since: (c.from ?? data.checkpoint).commit,
          ...(c.from ? { until: c.from.until } : {}),
          ...(c.back ? { back: c.back } : {}),
          shown: {
            from: item.ownFrom,
            to: item.ownTo,
            insert: c.kind === "added" ? "" : (c.before ?? "").replace(/\r\n?/g, "\n"),
          },
        });
      } catch (e) {
        answer = { ok: false, message: (e as Error).message };
      }
      this.putting = false;
      if (this.view !== v || answer.ok) return;
      item.problem = answer.message;
      if (!this.served.includes(item)) this.served.push(item);
      this.openCard(at);
    }
    putting = false;

    // Selecting blocks by dragging down the outer lane.
    blockAt(y: number): BlockSpan | undefined {
      const spans = blockSpans(this.view.state);
      if (!spans) return undefined;
      const x = this.view.contentDOM.getBoundingClientRect().left + 4;
      const pos = this.view.posAtCoords({ x, y }, false);
      return spanAt(spans, pos);
    }
    begin(e: PointerEvent) {
      if (e.button !== 0) return;
      const first = this.blockAt(e.clientY);
      if (!first) return;
      e.preventDefault();
      // At rest the blocks are selected and the note stays at rest.
      if (!isResting(this.view.state)) this.view.focus();
      this.drag = { anchor: first, startY: e.clientY, moved: false };
      window.addEventListener("pointermove", this.dragMove);
      window.addEventListener("pointerup", this.dragEnd, { once: true });
    }
    move(e: PointerEvent) {
      const d = this.drag;
      if (!d) return;
      if (!d.moved && Math.abs(e.clientY - d.startY) < 4) return;
      d.moved = true;
      const b = this.blockAt(e.clientY);
      if (!b) return;
      const from = Math.min(d.anchor.from, b.from);
      const to = Math.max(d.anchor.to, b.to);
      const head = b.from < d.anchor.from ? from : to;
      this.view.dispatch({
        selection: EditorSelection.range(head === from ? to : from, head),
        userEvent: "select.pointer",
        effects: EditorView.scrollIntoView(head, { y: "nearest", yMargin: 60 }),
      });
    }
    end(e: PointerEvent) {
      window.removeEventListener("pointermove", this.dragMove);
      const d = this.drag;
      // A click on the lane itself, not on a mark: that block is selected.
      if (d && !d.moved && e.target === this.select)
        this.view.dispatch({
          selection: EditorSelection.range(d.anchor.from, d.anchor.to),
          userEvent: "select.pointer",
        });
      // Left set a moment so the click that follows a drag opens nothing.
      setTimeout(() => {
        this.drag = null;
      }, 0);
    }

    destroy() {
      clearTimeout(this.idle);
      window.clearTimeout(this.frame);
      window.clearInterval(this.minute);
      window.removeEventListener("pointermove", this.dragMove);
      window.removeEventListener("pointerup", this.dragEnd);
      window.removeEventListener("resize", this.onScroll);
      window.removeEventListener("scroll", this.onScroll);
      document.removeEventListener("scroll", this.hideHint, true);
      document.removeEventListener("mousedown", this.outside, true);
      this.sizes?.disconnect();
      this.card?.remove();
      this.hint.destroy();
      this.layer.remove();
      this.select.remove();
      this.strip.remove();
    }
  },
);

/** The margin as an editor extension. */
export const margin: Extension = [
  marginPlugin,
  // Alt-Shift-N and P: to the next and previous block with a mark (plan: keyboard and screen reader).
  keymap.of([
    { key: "Alt-Shift-n", run: (v) => v.plugin(marginPlugin)?.jump(1) ?? false },
    { key: "Alt-Shift-N", run: (v) => v.plugin(marginPlugin)?.jump(1) ?? false },
    { key: "Alt-Shift-p", run: (v) => v.plugin(marginPlugin)?.jump(-1) ?? false },
    { key: "Alt-Shift-P", run: (v) => v.plugin(marginPlugin)?.jump(-1) ?? false },
  ]),
];

/** Show what the `margin` command said, if the note is still the text it was worked out on. */
export function showMargin(view: EditorView, data: MarginData, doc: Text) {
  view.dispatch({ effects: setMargin.of({ data, doc }) });
}

/** Open the card for the block at a position. */
export function openMarginStory(view: EditorView, pos: number) {
  view.dispatch({ effects: openStory.of(pos) });
}
