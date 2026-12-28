// Live Preview, as Obsidian has it: the note is one editable document that looks typeset. Markdown's
// marks show only on the lines being edited; elsewhere headings are large, emphasis is emphasis,
// links are links, a task's box ticks, and images show. A spike: the user tries it before it replaces
// click-to-edit.

import { completionStatus } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type ChangeDesc,
  EditorState,
  Facet,
  Prec,
  type Range,
  StateEffect,
  StateField,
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
import type { SyntaxNode } from "@lezer/common";
import { TAG_IN_SOURCE } from "@pompom/core/tag-word";
import { pictureCaption, pictureSize } from "../../../../packages/core/src/markdown/pictures.ts";
import { closedTime, LEAD_ENDS, LEAD_TIME } from "../../../../packages/core/src/tasks/lead-time.ts";
import {
  describeLong,
  describeNotice,
  describeRepeat,
  nextScheduled,
} from "../../../../packages/core/src/tasks/repeat.ts";
import { identityOf, repeatOfLine } from "../../../../packages/core/src/tasks/repeat-line.ts";
import { shownWords } from "../../../../packages/core/src/tasks/shown-words.ts";
import { keysHere } from "../keysHere.ts";
import type { LinkPlace } from "./trashCard.ts";

export { pictureSize } from "../../../../packages/core/src/markdown/pictures.ts";

import { tagAt } from "./tagSource.ts";

export { Maths } from "./linkWidgets.ts";

import { revealOrSay, showInLabel } from "../fileActions.ts";
import { showPictures } from "../ImageViewer.tsx";
import { onMac } from "../installApp.ts";
import { dayName } from "../route.ts";
import { siteIconStyle } from "../siteIcons.ts";
import { afterProperties, closingLine } from "./afterProperties.ts";
import { blockIdGuard, POMPOM_ID_END } from "./blockIds.ts";
import { captionPlace } from "./captionPlace.ts";
import { elementAt, goToFootnote, showMarkCard } from "./clicks.ts";
import { codeGuessing, guessAt, setGuess } from "./codeGuess.ts";
import { codeKeys } from "./codeKeys.ts";
import { CodeLang, writtenLanguage } from "./codeLang.ts";
import { fadeDone } from "./doneFade.ts";
import { drawn, moreDrawn, setMap } from "./drawn.ts";
import {
  activeLines,
  composing,
  focusChanged,
  focusIn,
  formOpen,
  openedLink,
  openLink,
  recomposed,
  within,
  writing,
} from "./focus.ts";
import { mathsRanges } from "./inlineMaths.ts";
import { linkedDay } from "./lineDay.ts";
import { linksDrawn, linksDrawnParts, linksIn } from "./linkEdges.ts";
import { linkAt, renderLinks } from "./linkMap.ts";
import { addressOf, isLink, restsOnUnread, unaddressed } from "./linkNode.ts";
import { headingStep, LinkFolder, LinkWords, Maths, SiteMark } from "./linkWidgets.ts";
import { drawnMark, listPrefix, listWriting, spokenAt } from "./listMarks.ts";
import { showSource, sourceAt } from "./listSource.ts";
import { INLINE_MATHS, mathsPreview, typeset } from "./mathsPreview.ts";
import { noteDay, todayIs } from "./noteDay.ts";
import { labelOfMark } from "./numbers.ts";
import { PICTURE_ACT, PICTURE_MENU, type PictureAct, type PictureMenuAsk } from "./pictureMenu.tsx";
import {
  pictureResizing,
  resizeHandle,
  pictureSourceAt as resizeSourceAt,
} from "./pictureResize.ts";
import { repeatingOn, tickChanges } from "./repeatTick.ts";
import { control, isResting, restExt, resting } from "./resting.ts";
import {
  drawnRanges,
  keepOffTitle,
  marginsFromCss,
  openProperties,
  propertiesEnd,
  propertiesOpen,
  rhythm,
} from "./rhythm.ts";
import { seriesIdHidden } from "./seriesId.ts";
import {
  addShapes,
  blocksStay,
  gapAt,
  openBlock,
  openedBlock,
  pick,
  picked,
  pictureShapes,
  picturesIn as picturesOnLines,
  setGap,
} from "./stay.ts";
import { stayDrawn } from "./stayKeys.ts";
import { bracketMoment, timeInLine, timeSpanInLine } from "./taskTime.ts";

export { noteTitle } from "./rhythm.ts";

export interface LiveLinks {
  /** Where a link's target leads, from the note's resolved links; null when there is no such note. */
  resolve(target: string): string | null | undefined;
  /** A link Reading draws as missing although its note exists: a heading or block not in it. */
  missing?(target: string): boolean;
  /** The address of an attachment, keyed. */
  fileHref(path: string): Promise<string>;
  /**
   * Follow a link: open the note, or make it if it does not exist yet. `at`, the link's place in
   * the text, is where the card shows when its note is in the trash (trash plan 4.6).
   */
  open(target: string, to: string | null | undefined, at?: LinkPlace): void;
  /** Open a note core resolved, at a heading path or block (`^id`) when the link names one. */
  go(path: string, anchor?: string): void;
  /**
   * Open a note core resolved in a new window (Cmd-click), where there is one: only the Dock app's
   * window gives this (docs/dock-step3-plan.md, 3.3); without it the link is followed in place.
   */
  goNew?(path: string, anchor?: string): void;
  /** Show a note in the side rail beside this one (Shift-click). */
  peek(path: string): void;
  /**
   * An opened file's link leading outside what was opened: macOS's panel there, from the grant's
   * place (`out`), or at the grant's place for none. Only an opened file's editor has one.
   */
  outside?(out: string | undefined): void;
}

/** Draw again: where links lead has been learnt. */
export const redraw = StateEffect.define<null>();

export { noteDay } from "./noteDay.ts";

/** Whether a task at this time on this day is late, by this Mac's clock now. */
/** A `!` and a time at the start of a task's words, and the same after its box. */
const LEAD = new RegExp(`^\\s*(!\\s*)?(${LEAD_TIME})${LEAD_ENDS}`);
const BOX_LEAD = new RegExp(
  `^\\s*(?:[-*+]|\\d+[.)])\\s+\\[.\\]\\s*(?:!\\s*)?(${LEAD_TIME})(?![\\d:])`,
);
/** A reminder bracket at the end of a line, before a block anchor. */
const BRACKET_AT_END =
  /\s*\(@(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?\)(?=\s*(?:\^[A-Za-z0-9-]+)?\s*$)/;

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayWords = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
};
/** A link to a daily note reads as its day, "Wed 21 Oct", with the year when it is not this one. */
const linkDay = dayName;
/** A link to a daily note, written as its path alone, at the end of the words before a repeat. */
const DAY_LINK_BEFORE = /(\[\[Daily\/\d{4}-\d{2}-\d{2}(?:\.md)?\]\])\s*$/;
/** A daily note's path from a link's words, so a day not made yet still reads as its day. */
const dailyPathOf = (path: string) =>
  /^Daily\/\d{4}-\d{2}-\d{2}(?:\.md)?$/.test(path)
    ? path.endsWith(".md")
      ? path
      : `${path}.md`
    : undefined;

/** A reminder bracket drawn: a bell and when, in ink (your word); plain when it does nothing. */
/**
 * A live repeat suffix at rest (docs/recurring-tasks-plan.md, section 7): "↻ Every Monday", in ink
 * and solid like the time chip, since the repeat is the user's own word; the series id and date are
 * never shown. On the line being written the rule's words show, and the id and date stay hidden.
 */
class RepeatChip extends WidgetType {
  constructor(
    readonly says: string,
    readonly title: string,
    readonly joined = false,
  ) {
    super();
  }
  eq(o: RepeatChip) {
    return o.says === this.says && o.title === this.title && o.joined === this.joined;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.joined ? "cm-lp-repeat cm-lp-repeat-joined" : "cm-lp-repeat";
    s.textContent = `↻ ${this.says}`;
    s.title = this.title;
    s.setAttribute("aria-label", this.title);
    return s;
  }
  ignoreEvent() {
    return false;
  }
}

/** The chip for a line's live repeat, and where its suffix is in the line; null without one. */
function repeatChipOf(
  text: string,
  checked: boolean,
  joined = false,
): { from: number; to: number; chip: RepeatChip } | null {
  if (!text.includes("🔁")) return null;
  const { repeat, bracket } = repeatOfLine(text);
  if (!repeat) return null;
  const lang = /[㐀-鿿]/.test(text.slice(repeat.at.start)) ? "zh" : "en";
  const long = describeLong(repeat.rule, lang);
  const time = BOX_LEAD.exec(text)?.[1];
  const next = nextScheduled(repeat.rule, repeat.scheduled);
  const at = time ? `, at ${closedTime(time).padStart(5, "0")}` : "";
  // A notice before each occurrence, from the suffix (docs/reminders-review-plan.md, A4).
  const notice = repeat.notice ? describeNotice(repeat.notice, "en") : "";
  const ahead = notice ? ` A notice ${notice} each time.` : "";
  const title = checked
    ? `Repeats ${long}${at}. This one is done.`
    : bracket
      ? `Repeats ${long}${at}. This one reminds you as its bracket says; the next ones ${notice ? `${notice}, as the repeat says` : "at their own time"}.`
      : `Repeats ${long}${at}.${ahead}${next ? ` Next after this: ${dayWords(next)}.` : ""}`;
  // Beside the day's chip the weekday is already said, so the rule reads "every 2 weeks" (13 November 2026, "A, but need to add 'every 2 weeks' back").
  const full = describeRepeat(repeat.rule, lang);
  const short = full.replace(/ · (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/, "");
  const says = joined && lang === "en" ? short.charAt(0).toLowerCase() + short.slice(1) : full;
  return {
    from: repeat.at.start,
    to: repeat.at.end,
    chip: new RepeatChip(
      repeat.notice ? `${says} · ${describeNotice(repeat.notice, lang)}` : says,
      title,
      joined,
    ),
  };
}

class BellChip extends WidgetType {
  constructor(
    readonly day: string,
    readonly time: string,
    readonly why: string | undefined,
    readonly eventDay: string | undefined,
    readonly eventTime: string | undefined,
  ) {
    super();
  }
  eq(o: BellChip) {
    return (
      o.day === this.day &&
      o.time === this.time &&
      o.why === this.why &&
      o.eventDay === this.eventDay &&
      o.eventTime === this.eventTime
    );
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.why ? "cm-lp-bell cm-lp-bell-off" : "cm-lp-bell";
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ["M6 9a6 6 0 0 1 12 0v4l2 3H4l2-3z", "M10 19a2 2 0 0 0 4 0"]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    s.append(svg, `Reminder ${dayWords(this.day)}, ${this.time}`);
    s.title =
      this.why ??
      (this.eventDay
        ? `Before the task: ${dayWords(this.eventDay)}${this.eventTime ? `, ${this.eventTime.padStart(5, "0")}` : ""}`
        : "The task's reminder");
    s.setAttribute(
      "aria-label",
      `Reminder ${dayWords(this.day)}, ${this.time}${this.why ? `. ${this.why}` : ""}`,
    );
    return s;
  }
  ignoreEvent() {
    return false;
  }
}

/**
 * A task line's day, for its late time chip: a link to a daily note in it, in a note that is not one
 * or, in a daily note, to a later day (docs/task-reminder-offer-plan.md); otherwise the note's own.
 */
function taskDay(state: EditorState, from: number, line: string): string | undefined {
  const own = state.facet(noteDay);
  return linkedDay(state, from, line, own) ?? own;
}

/** The small bell after a time in a task's words that reminds (part C4), named for a screen reader. */
class RemindsBell extends WidgetType {
  constructor(
    readonly said: string,
    readonly late: boolean,
  ) {
    super();
  }
  eq(o: RemindsBell) {
    return o.said === this.said && o.late === this.late;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = `cm-lp-reminds-bell${this.late ? " cm-lp-late" : ""}`;
    s.setAttribute("role", "img");
    s.setAttribute("aria-label", this.said);
    s.title = this.said;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ["M6 9a6 6 0 0 1 12 0v4l2 3H4l2-3z", "M10 19a2 2 0 0 0 4 0"]) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    s.append(svg);
    return s;
  }
  // A click places the caret, as on the words beside it.
  ignoreEvent() {
    return false;
  }
}

function lateAt(day: string | undefined, time: string): boolean {
  if (!day) return false;
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  const today = `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
  return (
    day < today ||
    (day === today && time.padStart(5, "0") < `${p(n.getHours())}:${p(n.getMinutes())}`)
  );
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)$/i;

/** A list's bullet or number, hanging in the indent before the item's words, as Reading's marker. */
class Bullet extends WidgetType {
  constructor(readonly text = "•") {
    super();
  }
  eq(other: Bullet) {
    return other.text === this.text;
  }
  toDOM() {
    const s = document.createElement("span");
    if (/^[•◦▪]$/.test(this.text)) {
      // A bullet takes the room of a one-figure number, from the same left edge, so a list of
      // either starts at one place.
      s.className = "cm-lp-bullet";
      const dot = document.createElement("span");
      dot.className = "cm-lp-dot";
      dot.textContent = this.text;
      s.append(dot);
    } else {
      s.className = "cm-lp-bullet cm-lp-number";
      // Its space after, as the marker written on the line being edited has, so the two end at
      // the same place before the words.
      s.textContent = `${this.text} `;
    }
    return s;
  }
}

/** A task's words as a screen reader should say them: its line after the box, without marks, a block's
 *  anchor, a repeat's id or a notice's bracket. */
export function taskName(state: EditorState, boxEnd: number): string {
  const words = state
    .sliceDoc(boxEnd, state.doc.lineAt(boxEnd).to)
    .replace(/\s\^[A-Za-z0-9-]+\s*$/, "")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~=]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return shownWords(words) || "Task";
}

class Checkbox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly at: number,
    readonly name: string,
  ) {
    super();
  }
  eq(other: Checkbox) {
    return other.checked === this.checked && other.at === this.at && other.name === this.name;
  }
  /** Only the task's words changed: the same box, named again, so typing never redraws it. */
  updateDOM(dom: HTMLElement, _view: EditorView, from: Checkbox) {
    if (from.checked !== this.checked || from.at !== this.at) return false;
    dom.setAttribute("aria-label", this.name);
    return true;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-lp-task";
    box.checked = this.checked;
    // Named by its task's words, so a screen reader says what is ticked.
    box.setAttribute("aria-label", this.name);
    box.disabled = view.state.readOnly;
    // A stop for Tab in WebKit too: Safari and Pompom's Mac window pass over a checkbox unless it
    // names its place in the order, or the Mac's keyboard navigation is on.
    box.tabIndex = 0;
    // A task ticks only by a click on its box. A press that moves becomes a drag that selects
    // text from the start of the words, ticking nothing.
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (view.state.readOnly || e.button !== 0) return;
      const { clientX: x0, clientY: y0 } = e;
      const doc = view.state.doc;
      const words = this.at + (doc.sliceString(this.at + 3, this.at + 4) === " " ? 4 : 3);
      let dragging = false;
      const move = (m: MouseEvent) => {
        if (!dragging && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return;
        dragging = true;
        const head = view.posAtCoords({ x: m.clientX, y: m.clientY }, false);
        view.dispatch({
          selection: { anchor: words, head: head ?? words },
          userEvent: "select.pointer",
        });
        // At rest it selects, and the note stays at rest.
        if (!isResting(view.state)) view.focus();
      };
      const up = (u: MouseEvent) => {
        document.removeEventListener("mousemove", move, true);
        document.removeEventListener("mouseup", up, true);
        if (dragging || u.target !== box || view.state.readOnly) return;
        // The `x` or space between the brackets; at rest too, the note staying at rest.
        view.dispatch({
          changes: tickChanges(view.state, this.at, !this.checked),
          // Its own step in the undo history, at rest too (docs/keyboard-plan.md, section 9).
          annotations: [control.of(true), isolateHistory.of("full")],
        });
        if (!this.checked) fadeDone(view, this.at);
      };
      document.addEventListener("mousemove", move, true);
      document.addEventListener("mouseup", up, true);
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

/** A footnote's mark in the text: its number, raised, as Reading's. */
class FootnoteMark extends WidgetType {
  constructor(
    readonly n: number,
    readonly label: string,
  ) {
    super();
  }
  eq(other: FootnoteMark) {
    return other.n === this.n && other.label === this.label;
  }
  toDOM(view: EditorView) {
    const sup = document.createElement("sup");
    const a = document.createElement("a");
    a.className = "cm-lp-footnote-ref";
    a.title = keysHere("Click for the footnote · Cmd-click to go to it");
    a.href = `#fn-${encodeURIComponent(this.label)}`;
    a.textContent = String(this.n);
    // The widget ignores events, so CodeMirror never sees these: a plain click shows the
    // footnote's card, its text and Go to footnote; Cmd-click goes to the footnote.
    a.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (e.button !== 0) return;
      const hit = elementAt(view.state, view.posAtDOM(sup), true);
      if (hit?.kind !== "footnote") return;
      if (e.metaKey || e.ctrlKey) goToFootnote(view, this.label);
      else showMarkCard(view, hit);
    });
    a.addEventListener("click", (e) => e.preventDefault());
    sup.append(a);
    return sup;
  }
  ignoreEvent() {
    return true;
  }
}

/** Footnotes' numbers, as Reading gives them: in the order their marks first appear in the text. */
const numbered = new WeakMap<object, Map<string, number>>();
function footnoteNumbers(state: EditorState): Map<string, number> {
  const known = numbered.get(state.doc);
  if (known) return known;
  const out = new Map<string, number>();
  const text = state.doc.toString();
  const defined = new Set<string>();
  for (const m of text.matchAll(/^\[\^([^\]\s]+)\]:/gm)) defined.add(m[1] as string);
  // Not inside code: fenced blocks and inline code are blanked out first, keeping positions.
  const plain = text.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, (c) => " ".repeat(c.length));
  for (const m of plain.matchAll(/\[\^([^\]\s]+)\](?!:)/g)) {
    const label = m[1] as string;
    if (defined.has(label) && !out.has(label)) out.set(label, out.size + 1);
  }
  numbered.set(state.doc, out);
  return out;
}

/**
 * A picture in the note. As in Obsidian, it stays shown while the cursor is on its line, under the
 * source; a click on it puts the cursor at the end of that source.
 */
class Picture extends WidgetType {
  constructor(
    readonly path: string,
    readonly alt: string,
    readonly links: LiveLinks,
    readonly size: { width?: number; height?: number },
    /** How far after the widget's own position the source ends: its length when it replaces it. */
    readonly sourceLength: number,
    /** Selected by a click: drawn with its outline. */
    readonly selected = false,
    readonly layout = "",
    /** The file's own width and height, known before it loads (rule 17: nothing jumps). */
    readonly shape?: { width: number; height: number },
  ) {
    super();
  }
  destroy(dom: HTMLElement) {
    const d = dom as HTMLElement & { stopWatching?: () => void; stopHolding?: () => void };
    d.stopWatching?.();
    d.stopHolding?.();
  }
  eq(other: Picture) {
    return (
      other.layout === this.layout &&
      other.shape?.width === this.shape?.width &&
      other.shape?.height === this.shape?.height &&
      other.selected === this.selected &&
      other.path === this.path &&
      other.alt === this.alt &&
      other.size.width === this.size.width &&
      other.size.height === this.size.height &&
      other.sourceLength === this.sourceLength
    );
  }
  /**
   * Selected or let go, it is the same picture: only its ring changes, in place. Drawn again, a new
   * picture starts hidden and fades in once its file says it has loaded, which in WebKit (Safari,
   * Pompom's window on a Mac) took frames: every key that selected a picture flashed it pale.
   */
  updateDOM(dom: HTMLElement, _view: EditorView, from: Picture) {
    if (from.selected === this.selected) return false;
    if (
      !new Picture(
        this.path,
        this.alt,
        this.links,
        this.size,
        this.sourceLength,
        from.selected,
        this.layout,
        this.shape,
      ).eq(from)
    )
      return false;
    dom.classList.toggle("is-selected", this.selected);
    return true;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = `cm-lp-picture${this.selected ? " is-selected" : ""}${this.layout === "alone" || this.layout === "line" ? " is-alone" : ""}`;
    // Its vault path, so a search hit in it finds it to outline its words (pictureOutline.ts).
    box.dataset.path = this.path;
    const stay = view.state.facet(blocksStay);
    if (stay) box.classList.add("cm-lp-picture-controls");
    const caption = this.layout === "alone" ? pictureCaption(this.alt, this.path) : null;
    const img = document.createElement("img");
    img.className = "cm-lp-image";
    img.alt = caption ? "" : this.alt;
    if (this.size.width) img.width = this.size.width;
    if (this.size.height) img.height = this.size.height;
    // Its space held from the first frame: the file's shape, or its written width at that shape.
    const shape = this.shape;
    // The file's own width, for the resize's limit, whatever size of copy is drawn (pictureResize.ts).
    if (shape) img.dataset.own = String(shape.width);
    if (stay && shape && !this.size.height) {
      img.width = this.size.width ?? shape.width;
      img.height = Math.max(1, Math.round((img.width * shape.height) / shape.width));
      img.style.setProperty("--ratio", String(shape.width / shape.height));
      box.style.setProperty("--ratio", String(shape.width / shape.height));
      // Said in CSS too: WebKit takes no shape from width and height until the file arrives, so
      // the space would not be held there (Safari, and Pompom's own window on a Mac).
      // The file's own shape replaces it once loaded (below): "auto" here held no space in WebKit.
      img.style.aspectRatio = `${shape.width} / ${shape.height}`;
    }
    // With no width written, a picture in a row takes its share of one shared height (styles.css).
    if (stay && !this.size.width) box.classList.add("is-free");
    // The calm frame, and a gentle fade in once it has loaded (none with reduced motion).
    if (stay) img.classList.add("pic", "is-loading");
    // With the piece on (rule 17, docs/code-and-pictures-plan.md, section 2, item 9): fetched as it
    // comes into view, and a large one as a preview at the width it is drawn, twice that on a sharp
    // screen; an iPhone picture as the server's copy of it, which the browser can draw.
    if (stay) {
      img.loading = "lazy";
      img.decoding = "async";
    }
    const drawn = Math.min(
      this.size.width ?? Number.POSITIVE_INFINITY,
      view.contentDOM.clientWidth || 720,
    );
    const asked = Math.ceil(drawn * Math.min(2, Math.max(1, window.devicePixelRatio || 1)));
    const preview =
      stay && ((shape && shape.width > asked * 1.15) || /\.(heic|heif)$/i.test(this.path));
    void this.links.fileHref(this.path).then((href) => {
      img.src = preview ? `${href}${href.includes("?") ? "&" : "?"}w=${asked}` : href;
      if (img.complete) img.classList.remove("is-loading");
    });
    // On a small picture the button sits beside it, not over it, so the picture can still be clicked.
    // Too narrow for its controls' words, as drawn now (a resize, a narrower window): they become
    // small marks in its top corner, so a click on the picture always reaches it.
    if (stay && typeof ResizeObserver === "function") {
      const fit = () => {
        const w = img.isConnected ? img.clientWidth : 0;
        box.classList.toggle("is-narrow", w > 0 && w < 240);
        // Too small for even the marks to leave it room to be clicked: none; a click opens it
        // large at rest, a double-click while writing, and Enter shows its source (Codex review).
        box.classList.toggle("is-tiny", w > 0 && (w < 100 || img.clientHeight < 64));
      };
      const watch = new ResizeObserver(fit);
      watch.observe(img);
      (box as HTMLElement & { stopWatching?: () => void }).stopWatching = () => watch.disconnect();
    }
    // A file that will not load: the quiet card in its place, never the browser's broken picture.
    if (stay)
      img.addEventListener("error", () => {
        if (!img.isConnected) return;
        const name = this.path.slice(this.path.lastIndexOf("/") + 1);
        const failed = img.src;
        // An iPhone picture this computer cannot convert (the server says so): said so, with the
        // file shown in its folder; any other failure, the quiet card.
        const cannot = /\.(heic|heif)$/i.test(this.path)
          ? fetch(failed).then(
              (r) => r.status === 415,
              () => false,
            )
          : Promise.resolve(false);
        void cannot.then((phone) => {
          if (img.isConnected)
            img.replaceWith(phone ? phoneCard(name, this.path) : missingCard(name));
        });
      });
    img.addEventListener("load", () => {
      img.classList.remove("is-loading");
      box.classList.toggle("is-small", img.clientWidth < 120 || img.clientHeight < 80);
      // Its shape, so a tall photo is drawn at most about 70% of the window's height (styles.css).
      if (stay && img.naturalHeight) {
        img.style.setProperty("--ratio", String(img.naturalWidth / img.naturalHeight));
        box.style.setProperty("--ratio", String(img.naturalWidth / img.naturalHeight));
        // A shape on record that is out of date (the file cropped since) never stretches it.
        if (img.style.aspectRatio)
          img.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
      }
    });
    // The whole note's pictures, opened large at this one.
    const open = () => {
      const at = view.posAtDOM(box);
      const pictures = picturesIn(view.state.doc.toString(), this.links);
      // This picture by where its own source starts (the widget replaces its source from here, or
      // stands just after it on the cursor's line), never only by place: the note's resolved links
      // can lag behind what is drawn (a capture saved to the open day is drawn from core's render
      // before the links know it), and a place-only search then opened the picture before it (2 December 2026). Missing from the links, it goes in at its place.
      // A source over two lines starts on a line before the one it is drawn on.
      const whole = resizeSourceAt(
        view.state,
        Math.min(at + this.sourceLength, view.state.doc.length),
      );
      const from = this.sourceLength > 0 && !(whole && whole.from < at) ? at : (whole?.from ?? at);
      const here = openedAmong(pictures, from, this.sourceLength, this.path, this.alt);
      void Promise.all(pictures.map((p) => this.links.fileHref(p.path))).then((hrefs) =>
        showPictures(
          pictures.map((p, i) => ({
            src: hrefs[i] as string,
            name: p.path.slice(p.path.lastIndexOf("/") + 1),
            alt: p.alt,
          })),
          here,
        ),
      );
    };
    img.addEventListener("mouseenter", () => {
      img.title = isResting(view.state)
        ? "Click to open large"
        : "Click to select · double-click to open large";
    });
    img.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // A right-click asks for the picture's menu (below), never opens or selects; so does a
      // Ctrl-click on a Mac, which is a right-click there. Elsewhere a Ctrl-click is a click.
      if (e.button !== 0 || (e.ctrlKey && onMac(navigator.platform))) return;
      // At rest a click opens it large, as on a page. While writing a click selects the picture,
      // its source showing under it, and a double-click opens it large.
      if (isResting(view.state) || e.detail >= 2) return open();
      const at = Math.min(view.posAtDOM(box) + this.sourceLength, view.state.doc.length);
      const source = stay ? resizeSourceAt(view.state, at) : pictureSourceAt(view.state, at);
      view.dispatch({
        selection: { anchor: at },
        effects: pick.of(source),
        userEvent: "select.pointer",
      });
      view.focus();
    });
    // With the pictures piece, a right-click opens the picture's own hover toolbar at the pointer,
    // held (18 November 2026: one toolbar, never a second menu). Without it, the menu
    // (pictureMenu.tsx): Open full size, Copy the picture, Show in Finder, Copy link, Caption, Used in.
    let hold: ((e: MouseEvent) => void) | undefined;
    box.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (hold) return hold(e);
      const detail: PictureMenuAsk = {
        path: this.path,
        x: e.clientX,
        y: e.clientY,
        open,
        src: img.currentSrc || img.src,
      };
      box.dispatchEvent(new CustomEvent(PICTURE_MENU, { bubbles: true, detail }));
    });
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-lp-expand";
    // Its words under it as the pointer rests (tooltip.ts), sooner than the browser's title.
    button.dataset.tooltip = "Open large (or double-click the picture)";
    button.setAttribute("aria-label", "Open the picture large");
    button.innerHTML =
      '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 3.5h5v5M16.5 3.5 11 9M8.5 16.5h-5v-5M3.5 16.5 9 11"/></svg>';
    button.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      open();
    });
    box.append(img);
    if (caption) {
      box.setAttribute("role", "figure");
      const words = document.createElement("span");
      words.className = "picture-caption";
      words.textContent = words.title = caption;
      box.append(words);
    }
    if (stay) {
      const controls = document.createElement("span");
      controls.className = "cm-lp-drawn-controls cm-lp-picture-toolbar";
      controls.setAttribute("role", "toolbar");
      controls.setAttribute("aria-label", "Picture");
      button.dataset.tooltip = "Open large";
      button.className = "cm-lp-expand";
      const show = document.createElement("button");
      show.type = "button";
      show.className = "cm-lp-picture-source";
      show.textContent = show.title = "Show the source";
      const showSource = () => {
        const at = Math.min(view.posAtDOM(box) + this.sourceLength, view.state.doc.length);
        const range = resizeSourceAt(view.state, at);
        if (!range) return;
        view.dispatch({
          selection: { anchor: range.from },
          effects: [openBlock.of(range), resting.reconfigure(restExt(false))],
          userEvent: "select",
        });
        view.focus();
      };
      // The picture menu's actions, on the toolbar itself (18 November 2026): icons that say
      // their words on hover; Show in Finder, Copy link and Used in only for a file in the vault.
      const tools = document.createElement("span");
      tools.className = "cm-lp-picture-tools";
      tools.append(button);
      if (this.layout === "alone")
        tools.append(
          pictureTool("caption", "Caption", () => captionAt(view, box, this.sourceLength)),
        );
      // Where the held toolbar's button was pressed: the toolbar goes back to its corner as the
      // press lands, so Used in's list opens under the button where it was.
      let pressed: DOMRect | undefined;
      const act = (kind: PictureAct["kind"], from: HTMLElement, e: MouseEvent) => {
        const r = pressed ?? from.getBoundingClientRect();
        pressed = undefined;
        // Enter or Space on the button (no pointer): Used in's list takes the focus.
        const keyboard = e.detail === 0;
        const detail: PictureAct = { kind, path: this.path, x: r.left, y: r.bottom + 4, keyboard };
        box.dispatchEvent(new CustomEvent(PICTURE_ACT, { bubbles: true, detail }));
      };
      // Copy the picture itself, for pasting into another app (20 November 2026: "a"): the
      // full-size view's Copy, its icon too; written within the click (copyPicture.ts).
      const picture = pictureTool("picture", "Copy the picture", () => {
        const detail: PictureAct = { kind: "picture", path: this.path, x: 0, y: 0 };
        detail.src = img.currentSrc || img.src;
        box.dispatchEvent(new CustomEvent(PICTURE_ACT, { bubbles: true, detail }));
      });
      tools.append(picture);
      const used = pictureTool("used", "Used in", (e) => act("used", used, e));
      const copy = pictureTool("copy", "Copy link", (e) => act("copy", copy, e));
      const reveal = pictureTool("reveal", showInLabel, () => revealOrSay(this.path));
      for (const b of [used, copy, reveal]) b.classList.add("cm-lp-picture-vault");
      tools.append(used, copy, reveal);
      show.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      show.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showSource();
      });
      controls.append(tools, show);
      // Held by a right-click: the toolbar at the pointer, until a press outside it, a key, or one
      // of its buttons; Escape closes only the toolbar, the note stays as it was.
      let release: (() => void) | undefined;
      hold = (e) => {
        release?.();
        box.classList.add("is-held");
        const at = box.getBoundingClientRect();
        const w = controls.offsetWidth;
        const h = controls.offsetHeight;
        // Kept inside the picture's line, which clips what runs past it (styles.css), and the window.
        const line = (box.closest(".cm-line") ?? view.contentDOM).getBoundingClientRect();
        const left = Math.max(8, line.left);
        const right = Math.min(window.innerWidth - 8, line.right);
        const x = Math.max(left - at.left, Math.min(e.clientX - at.left, right - w - at.left));
        const y = Math.max(
          8 - at.top,
          Math.min(e.clientY - at.top, window.innerHeight - 8 - h - at.top),
        );
        controls.style.left = `${Math.round(x)}px`;
        controls.style.top = `${Math.round(y)}px`;
        const outside = (ev: MouseEvent) => {
          if (!controls.contains(ev.target as Node)) release?.();
        };
        const key = (ev: KeyboardEvent) => {
          // A modifier alone is not a key pressed yet.
          if (["Shift", "Meta", "Control", "Alt"].includes(ev.key)) return;
          if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
          }
          release?.();
        };
        // A press on one of its buttons closes it before the button acts, so what the button opens
        // (the picture large, the source, Used in's list) never shows the toolbar held.
        const after = (ev: MouseEvent) => {
          pressed = (ev.target as Element).closest("button")?.getBoundingClientRect();
          setTimeout(() => {
            pressed = undefined;
          }, 0);
          release?.();
        };
        document.addEventListener("mousedown", outside, true);
        document.addEventListener("keydown", key, true);
        controls.addEventListener("click", after, true);
        release = () => {
          release = undefined;
          box.classList.remove("is-held");
          controls.style.left = controls.style.top = "";
          document.removeEventListener("mousedown", outside, true);
          document.removeEventListener("keydown", key, true);
          controls.removeEventListener("click", after, true);
        };
      };
      (box as HTMLElement & { stopHolding?: () => void }).stopHolding = () => release?.();
      box.append(controls, resizeHandle(view, box, img, this.sourceLength));
    } else box.append(button);
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

const TOOL_ICONS: Record<string, string> = {
  caption:
    '<rect x="3.5" y="2.5" width="13" height="10" rx="1.5"/><path d="m3.5 10 3.5-3.5 3 3 1.5-1.5 5 4.5M6 16h8M8 18.5h4"/>',
  // The notes it is used in: a list, never two pages, which read as Copy (20 November 2026).
  used: '<path d="M8 5.5h8.5M8 10h8.5M8 14.5h8.5M3.75 5.5h.01M3.75 10h.01M3.75 14.5h.01" stroke-width="1.8"/>',
  // icons.tsx's Copy, as the full-size view shows it.
  picture:
    '<rect x="7" y="7" width="9.5" height="9.5" rx="1.5"/><path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5h-6A1.5 1.5 0 0 0 4 5v6.5A1.5 1.5 0 0 0 5.5 13H7"/>',
  copy: '<path d="M8.6 11.4a3 3 0 0 0 4.2 0l2.5-2.5a3 3 0 0 0-4.2-4.2l-1 1M11.4 8.6a3 3 0 0 0-4.2 0l-2.5 2.5a3 3 0 0 0 4.2 4.2l1-1"/>',
  reveal:
    '<path d="M3 6.2c0-.8.7-1.5 1.5-1.5h3.3l1.6 1.8h6.1c.8 0 1.5.7 1.5 1.5v6.3c0 .8-.7 1.5-1.5 1.5h-11c-.8 0-1.5-.7-1.5-1.5z"/>',
};

/** One of a picture's toolbar buttons: an icon, its words in the tooltip and for screen readers. */
function pictureTool(icon: string, words: string, run: (e: MouseEvent) => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `cm-lp-picture-tool cm-lp-picture-${icon}`;
  b.dataset.tooltip = words;
  b.setAttribute("aria-label", words);
  b.innerHTML = `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOL_ICONS[icon]}</svg>`;
  b.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    run(e);
  });
  return b;
}

/**
 * Caption, from a picture's menu: its source shown, as Show the source does, with the description's
 * words selected to write over, or the cursor where they go (captionPlace.ts). A "|" a wiki embed
 * needs to start a description is the one thing written, as its own undo step.
 */
function captionAt(view: EditorView, box: HTMLElement, sourceLength: number) {
  const at = Math.min(view.posAtDOM(box) + sourceLength, view.state.doc.length);
  const range = resizeSourceAt(view.state, at);
  if (!range) return;
  const place = captionPlace(view.state.sliceDoc(range.from, range.to));
  if (!place) return;
  // Out of rest first: at rest an edit is refused (restGuard), so the bar would never be written
  // and the cursor would land inside the brackets (Codex's review).
  if (isResting(view.state)) view.dispatch({ effects: resting.reconfigure(restExt(false)) });
  let to = range.to;
  if (place.bar !== undefined) {
    const bar = range.from + place.bar;
    const before = view.state.doc.length;
    view.dispatch({ changes: { from: bar, insert: "|" }, userEvent: "input.caption" });
    // Refused for any other reason: nothing more is done, so typing never lands in the brackets.
    if (view.state.doc.length !== before + 1 || view.state.sliceDoc(bar, bar + 1) !== "|") return;
    to += 1;
  }
  view.dispatch({
    selection: { anchor: range.from + place.from, head: range.from + place.to },
    effects: [openBlock.of({ from: range.from, to }), resting.reconfigure(restExt(false))],
    userEvent: "select",
  });
  view.focus();
}

/** A picture core found nothing at, or will not load: its words, as Reading shows them. */
class MissingPicture extends WidgetType {
  constructor(readonly alt: string) {
    super();
  }
  eq(other: MissingPicture) {
    return other.alt === this.alt;
  }
  toDOM(view: EditorView) {
    if (view.state.facet(blocksStay)) return missingCard(this.alt);
    const s = document.createElement("span");
    s.className = "cm-lp-missing";
    s.textContent = `Missing image${this.alt ? `: ${this.alt}` : ""}`;
    return s;
  }
}

/** An iPhone picture this computer has no tool to show: its name, what it is, and where it is. */
function phoneCard(name: string, path: string): HTMLElement {
  const card = missingCard(name);
  const word = card.querySelector(".pic-missing-word") as HTMLElement;
  word.textContent = "iPhone picture: this computer cannot show it here";
  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.className = "pic-missing-reveal";
  reveal.textContent = showInLabel;
  reveal.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  reveal.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    revealOrSay(path);
  });
  card.append(reveal);
  return card;
}

/**
 * A picture beside a file opened alone (docs/markdown-reader-plan.md, Reading): a quiet card with
 * its name and one action, Show pictures from this folder, which asks macOS's panel at the file's
 * folder, so the wider grant is the user's own act.
 */
class OutsidePictures extends WidgetType {
  constructor(
    readonly name: string,
    readonly links: LiveLinks,
  ) {
    super();
  }
  eq(other: OutsidePictures) {
    return other.name === this.name && other.links === this.links;
  }
  toDOM() {
    const card = missingCard(this.name);
    card.classList.add("outside-pictures");
    card.querySelector(".pic-missing-word")?.remove();
    const show = document.createElement("button");
    show.type = "button";
    show.className = "pic-missing-reveal";
    show.textContent = "Show pictures from this folder";
    show.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    show.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.links.outside?.(undefined);
    });
    card.append(show);
    return card;
  }
  ignoreEvent() {
    return true;
  }
}

/** A picture that is not there, or cannot be read: a quiet card with its name (rule 17). */
function missingCard(name: string): HTMLElement {
  const card = document.createElement("span");
  card.className = "pic-missing";
  const n = document.createElement("span");
  n.className = "pic-missing-name";
  n.textContent = name;
  const word = document.createElement("span");
  word.className = "pic-missing-word";
  word.textContent = "Not found";
  card.append(n, word);
  return card;
}

/** A picture from the web: never loaded, as in Reading; a link to open it in the browser instead. */
class RemotePicture extends WidgetType {
  constructor(
    readonly url: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: RemotePicture) {
    return other.url === this.url && other.alt === this.alt;
  }
  toDOM() {
    const a = document.createElement("a");
    a.className = "cm-lp-remote-image";
    a.textContent = `Image from the web, not loaded${this.alt ? `: ${this.alt}` : ""}`;
    if (/^https?:/i.test(this.url)) {
      a.href = this.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer nofollow";
    }
    return a;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * Where the picture drawn from `from` stands among the note's pictures, for opening it large: the
 * one whose source starts there, or, missing from the note's resolved links, put in at its place.
 * Changes `pictures` in place.
 */
export function openedAmong(
  pictures: { from: number; path: string; alt: string }[],
  from: number,
  sourceLength: number,
  path: string,
  alt: string,
): number {
  let here = pictures.findIndex((p) => p.from === from);
  // A widget that replaces more than the embed (spaces before it on its line): the embed inside.
  if (here < 0 && sourceLength > 0)
    here = pictures.findIndex((p) => p.from > from && p.from < from + sourceLength);
  if (here < 0) {
    const after = pictures.findIndex((p) => p.from > from);
    here = after < 0 ? pictures.length : after;
    pictures.splice(here, 0, { from, path, alt });
  } else {
    // Found by place, it opens as the file drawn: the links can name another for a while (a file of
    // the same name added in another folder, or a rename, until the links come back).
    pictures[here] = { ...(pictures[here] as (typeof pictures)[number]), path, alt };
  }
  return here;
}

/** The note's own pictures, in order: embeds and markdown pictures that resolve to a vault file. */
export function picturesIn(
  text: string,
  links: LiveLinks,
): { from: number; path: string; alt: string }[] {
  return embedsIn(text, links).filter((e) => IMAGE.test(e.path));
}

/**
 * Every embed in the text that resolves to a file that is not a note, in order: `![[…]]` and
 * Markdown's `![](…)`, outside code. `fallback` names a file for an embed the note's resolved links
 * do not know yet (just typed, not saved).
 */
export function embedsIn(
  text: string,
  links: LiveLinks,
  fallback?: (target: string) => string | undefined,
): { from: number; path: string; alt: string }[] {
  const out: { from: number; path: string; alt: string }[] = [];
  const find = (target: string) => links.resolve(target) ?? fallback?.(target);
  // Not inside code: fenced blocks and inline code are blanked out first, keeping positions.
  // Comments (%% … %%) and ~~~ fences too, which hold no embed that shows.
  const plain = text.replace(
    /```[\s\S]*?(```|$)|~~~[\s\S]*?(~~~|$)|%%[\s\S]*?(%%|$)|`[^`\n]*`/g,
    (m) => m.replace(/[^\n]/g, " "),
  );
  for (const m of plain.matchAll(WIKILINK)) {
    if (m[1] !== "!") continue;
    const to = find((m[2] ?? "").trim());
    if (to && !/\.md$/i.test(to))
      out.push({ from: m.index ?? 0, path: to, alt: pictureSize(m[3]).alt });
  }
  for (const m of plain.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const url = m[2] ?? "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//")) continue;
    // The note's resolved links know a Markdown picture by its address as written (core's links
    // keep `Shot%201.png`, as Notion exports and many clippings write every name with a space);
    // the decoded name is tried after it, as the first frame's map (pictureTargets) and showFile's
    // fallback key a picture by its decoded name. Keep both.
    let to = find(url);
    if (!to)
      try {
        to = find(decodeURIComponent(url));
      } catch {
        to = undefined;
      }
    if (to && !/\.md$/i.test(to))
      out.push({ from: m.index ?? 0, path: to, alt: pictureSize(m[1]).alt });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** A nested number's drawn label on the line being written, in the typed mark's place. */
class TypedNumber extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: TypedNumber) {
    return other.text === this.text;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-hangmark cm-lp-typed-number";
    s.textContent = this.text;
    return s;
  }
}

class Label extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: Label) {
    return other.text === this.text;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-callout-label";
    s.textContent = this.text;
    return s;
  }
}

/** The words of the code block around a place: its lines inside the fences, their shared indent left out. */
export function codeOfBlock(state: EditorState, pos: number): string | null {
  let node = syntaxTree(state).resolveInner(pos, 1) as SyntaxNodeLike | null;
  while (node && node.name !== "FencedCode" && node.name !== "CodeBlock") node = node.parent;
  if (!node) return null;
  const doc = state.doc;
  let quotes = 0;
  for (let parent = node.parent; parent; parent = parent.parent)
    if (parent.name === "Blockquote") quotes++;
  const withoutQuotes = (line: string) => {
    for (let q = 0; q < quotes; q++) line = line.replace(/^[ \t]*>[ \t]?/, "");
    return line;
  };
  let a = doc.lineAt(node.from).number;
  let b = doc.lineAt(node.to).number;
  const fenced = node.name === "FencedCode";
  if (fenced) {
    a++;
    if (/^\s*(?:>\s*)*(```|~~~)/.test(doc.line(b).text) && b >= a) b--;
  }
  const lines: string[] = [];
  for (let n = a; n <= b; n++) lines.push(withoutQuotes(doc.line(n).text));
  if (!fenced) return lines.map((l) => l.replace(/^(?: {4}|\t)/, "")).join("\n");
  // The fence's own indent (a code block in a list) is the page's, not the code's.
  const indent = /^[ \t]*/.exec(withoutQuotes(doc.lineAt(node.from).text))?.[0] ?? "";
  return lines.map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join("\n");
}

interface SyntaxNodeLike {
  name: string;
  from: number;
  to: number;
  parent: SyntaxNodeLike | null;
}

/**
 * Copy, at the top right of a code block (22 October 2026): its code, without the fences, to
 * the clipboard, saying so for a moment. It never takes the focus or moves the cursor.
 */
class CodeCopy extends WidgetType {
  /** With the piece on, in the band at the box's top, beside the language (codeLang.ts). */
  constructor(readonly band = false) {
    super();
  }
  eq(other: CodeCopy) {
    return other.band === this.band;
  }
  toDOM(view: EditorView) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = this.band ? "cm-lp-code-copy is-band" : "cm-lp-code-copy";
    b.textContent = "Copy";
    b.title = "Copy this code";
    b.tabIndex = -1;
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = codeOfBlock(view.state, view.posAtDOM(b));
      if (text === null) return;
      void navigator.clipboard.writeText(text).then(
        () => {
          b.textContent = "Copied";
          setTimeout(() => {
            if (b.isConnected) b.textContent = "Copy";
          }, 1200);
        },
        () => {
          b.textContent = keysHere("Use Cmd-C");
        },
      );
    });
    return b;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * Backspace just after a drawn link, or Delete just before it, steps into it, so its source shows
 * before anything of it is taken away.
 */
function intoLink(view: EditorView, back: boolean): boolean {
  if (view.state.field(writing, false) !== true) return false;
  const r = view.state.selection.main;
  if (!r.empty || view.state.selection.ranges.length > 1) return false;
  const line = view.state.doc.lineAt(r.head);
  for (const m of line.text.matchAll(WIKILINK)) {
    if (m[1] === "!") continue;
    const start = line.from + (m.index ?? 0);
    const end = start + m[0].length;
    // Inside code it is no link, and nothing of it is drawn: the key does its usual work.
    const node = syntaxTree(view.state).resolveInner(start + 1, 1);
    if (
      /^(InlineCode|CodeText|FencedCode|CodeBlock)$/.test(node.name) ||
      node.parent?.name === "InlineCode"
    )
      continue;
    if (view.state.field(openedLink, false)?.from === start || within(r, start, end)) continue;
    if (back ? r.head === end || r.head === end - 2 : r.head === start || r.head === start + 2) {
      view.dispatch({
        selection: { anchor: back ? end - 2 : start + 2 },
        effects: openLink.of({ from: start, to: end }),
        scrollIntoView: true,
      });
      return true;
    }
  }
  // A Markdown link drawn with the cursor just after it: Backspace shows its words first, at their
  // end, so the hidden `)` is never what goes.
  if (back) {
    for (
      let n: SyntaxNodeLike | null = syntaxTree(view.state).resolveInner(r.head, -1);
      n;
      n = n.parent
    ) {
      if (n.name !== "Link" || n.to !== r.head) continue;
      const opening = view.state.sliceDoc(n.from, n.from + 2);
      if (opening === "[[" || opening === "[!" || opening === "[^") return false;
      const words = view.state.sliceDoc(n.from, n.to).indexOf("](");
      if (words < 0) return false;
      view.dispatch({ selection: { anchor: n.from + words }, scrollIntoView: true });
      return true;
    }
  }
  return false;
}

/**
 * Enter with the cursor among a link's brackets, where it looks beside the link: the cursor goes
 * beside it in fact, so the line break does too and `[[name]]` is never split over two lines. The
 * key then does its usual work.
 */
function besideBrackets(view: EditorView): boolean {
  if (view.state.field(writing, false) !== true || completionStatus(view.state) === "active")
    return false;
  const r = view.state.selection.main;
  if (!r.empty || view.state.selection.ranges.length > 1) return false;
  const line = view.state.doc.lineAt(r.head);
  for (const m of line.text.matchAll(WIKILINK)) {
    if (m[1] === "!") continue;
    const start = line.from + (m.index ?? 0);
    const end = start + m[0].length;
    const beside =
      r.head > start && r.head <= start + 2
        ? start
        : r.head >= end - 2 && r.head < end
          ? end
          : undefined;
    if (beside === undefined) continue;
    const node = syntaxTree(view.state).resolveInner(start + 1, 1);
    if (
      /^(InlineCode|CodeText|FencedCode|CodeBlock)$/.test(node.name) ||
      node.parent?.name === "InlineCode"
    )
      return false;
    view.dispatch({ selection: { anchor: beside } });
    return false;
  }
  return false;
}

/** The picture on a line of its own that the cursor above stands over (gapCursor.ts), if any. */
function gapPicture(state: EditorState): { from: number; to: number } | null {
  const at = state.field(gapAt, false);
  if (at === null || at === undefined) return null;
  const line = state.doc.lineAt(at);
  if (line.from !== at) return null;
  return picturesOnLines(state, line.from, line.to).find((p) => p.from === at) ?? null;
}

/**
 * Enter on a selected picture, with blocks that stay. One alone on its line: a new line after it,
 * the cursor on it, as the thin line under it shows (18 November 2026: "Enter adds a line");
 * its source is shown by the block menu's Show the source or the button on it. One among others on
 * its line: its source shows until the cursor leaves it.
 */
function openPicked(view: EditorView): boolean {
  const p = view.state.field(picked, false);
  if (!p || !view.state.facet(blocksStay) || view.state.readOnly) return false;
  const line = view.state.doc.lineAt(p.from);
  if (line.from === p.from && line.text.trimEnd().length === p.to - p.from) {
    // A paragraph of its own, as typing with it selected makes: a line straight under a picture
    // would join its paragraph (Claude review).
    const brk = view.state.lineBreak;
    view.dispatch({
      changes: { from: line.to, insert: brk + brk },
      selection: { anchor: line.to + 2 * brk.length },
      scrollIntoView: true,
      userEvent: "input",
      annotations: isolateHistory.of("before"),
      filter: false,
    });
    return true;
  }
  view.dispatch({ selection: { anchor: p.to }, effects: openBlock.of(p), userEvent: "select" });
  return true;
}

function removePicked(view: EditorView): boolean {
  const p = view.state.field(picked, false);
  if (!p || view.state.readOnly) return false;
  view.dispatch({ changes: { from: p.from, to: p.to }, userEvent: "delete.selection" });
  return true;
}

/** The source of a picture ending at a position, on its line (the piece off). */
function pictureSourceAt(state: EditorState, end: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(end);
  for (const m of line.text.matchAll(/!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g)) {
    const from = line.from + (m.index ?? 0);
    if (from + m[0].length === end) return { from, to: end };
  }
  return null;
}

/**
 * A click left of a task's words, in the gap or the padding, puts the cursor at the start of the
 * words. The press itself is left to the editor, so a drag from there still selects.
 */
const taskGap = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    if (pos === null) return false;
    const line = view.state.doc.lineAt(pos);
    const m = /^(?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s?/.exec(line.text);
    if (!m) return false;
    const words = line.from + m[0].length;
    if (pos > words) return false;
    document.addEventListener(
      "mouseup",
      () =>
        setTimeout(() => {
          const r = view.state.selection.main;
          if (r.empty && r.head < words && view.state.doc.lineAt(r.head).number === line.number)
            view.dispatch({ selection: { anchor: words }, userEvent: "select.pointer" });
        }, 0),
      { once: true },
    );
    return false;
  },
});

const properties = StateField.define<DecorationSet>({
  create: (state) => foldProperties(state),
  update: (value, tr) =>
    // Drawn again at once when the closing line stops being the line written on.
    composing(tr) && !closingLine(tr.startState)
      ? value.map(tr.changes)
      : tr.docChanged ||
          tr.selection ||
          focusChanged(tr) ||
          recomposed(tr) ||
          tr.effects.some((e) => e.is(openProperties))
        ? foldProperties(tr.state)
        : value,
  provide: (f) => EditorView.decorations.from(f),
});

/** What is out of sight at the top: the properties, unless they are open. */
export function foldProperties(state: EditorState): DecorationSet {
  const end = propertiesEnd(state);
  if (!end || state.field(propertiesOpen, false)) return Decoration.none;
  // Nothing after them, not even a line break: the closing line is the empty line to write on, its
  // dashes out of sight (afterProperties.ts).
  const last = closingLine(state);
  if (last)
    return Decoration.set([
      ...(last.from > 0 ? [Decoration.replace({ block: true }).range(0, last.from - 1)] : []),
      hide.range(last.from, last.to),
    ]);
  // To the end of the closing `---` line, not into the next line: a line that starts inside a
  // block drawn over loses its own look (a heading right after the properties showed as words).
  return Decoration.set([
    Decoration.replace({ block: true }).range(0, state.doc.lineAt(Math.max(0, end - 1)).to),
  ]);
}

/** While hidden, the properties are one step for the cursor: it never stops inside them. */
const propertiesAtomic = EditorView.atomicRanges.of((view) => view.state.field(properties));

const hide = Decoration.replace({});
/** A run of Chinese, with its punctuation, inside emphasis: upright, with emphasis dots under it. */
export const ZH_RUN = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]+/gu;
const zhEm = Decoration.mark({ class: "cm-lp-zh-em" });
const NO_ZH_EM = new Set(["InlineCode", "URL", "Autolink", "HTMLTag", "Comment"]);

/**
 * A drawn [shown](url) hides its marks, so the cursor moving in from above, below, Home or End
 * lands on the shown words' side of them: after the `[`, before the `]`. It stays outside, before
 * the `[` or after the `)`, where it came from. Only a move that begins outside the link; one
 * inside it, an arrow from just before it included, goes where it goes.
 */
const linkEntry = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection || tr.selection.ranges.length !== 1) return tr;
  if (!tr.isUserEvent("select") || tr.isUserEvent("select.pointer")) return tr;
  const range = tr.selection.main;
  if (!range.empty) return tr;
  const head = range.head;
  const tree = syntaxTree(tr.state);
  for (const side of [-1, 1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(head, side); n; n = n.parent) {
      if (n.name !== "Link") continue;
      const marks = n.getChildren("LinkMark");
      const open = marks[0];
      const close = marks[1];
      if (!open || !close || !addressOf(n) || (head !== open.to && head !== close.from)) break;
      // Drawn as `build` draws it: not a `[[wikilink]]`'s inside, a callout's type or a footnote.
      const doc = tr.state;
      if (
        doc.sliceDoc(n.from - 1, n.from) === "[" ||
        doc.sliceDoc(n.to, n.to + 1) === "]" ||
        /^\[[[!^]/.test(doc.sliceDoc(n.from, n.from + 2))
      )
        break;
      // Just after the link it stays drawn (see `touchLink`), so a move from there comes from outside.
      const before = tr.startState.selection.main.head;
      if (before >= n.from && before < n.to) break;
      return [tr, { selection: { anchor: head === open.to ? n.from : n.to } }];
    }
  }
  return tr;
});
/** At rest, drawn links take the Tab key, as on any page. */
const tabAtRest = (state: EditorState): Record<string, string> =>
  isResting(state) ? { tabindex: "0", role: "link" } : {};
const mark = (cls: string, attrs?: Record<string, string>, asDay = false) =>
  Decoration.mark({
    class: cls,
    ...(attrs ? { attributes: attrs } : {}),
    // A day's words, drawn in place of all the mark covers, are inside it only so.
    ...(asDay ? { inclusive: true } : {}),
  });
const line = (cls: string) => Decoration.line({ class: cls });

/** `[[target#heading|shown]]`, and `![[...]]` for an embed. */
const WIKILINK = /(!?)\[\[([^[\]|\n]+?)(?:\|([^[\]\n]*?))?\]\]/g;

/** The text of a line without the pictures a row is made of: blank when they are all it holds. */
export const besidesPictures = (text: string) =>
  text.replace(/!\[\[[^\]\n]*\]\]|!\[(?:\\.|[^\]\\\n])*\]\((?:\\.|[^)\\\n])*\)/g, (source) => {
    if (source.startsWith("![["))
      return IMAGE.test(source.slice(3, -2).split("|")[0]?.trim() ?? "") ? "" : source;
    const url = /\]\(<?([^\s)>]+)/.exec(source)?.[1] ?? "";
    return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//") ? source : "";
  });

/** Only pictures alone in a paragraph, never a table cell, heading or a link's contents. */
function layoutOfPicture(state: EditorState, from: number, to: number): string {
  let node = syntaxTree(state).resolveInner(from, 1);
  while (node.name !== "Paragraph" && node.name !== "Task") {
    if (node.name === "Link" || node.name === "TableCell" || !node.parent) return "";
    node = node.parent;
  }
  if (node.name === "Task") {
    // Under a task's words, a line of pictures is a row; beside its box they stay in the words.
    const at = state.doc.lineAt(from);
    if (at.from <= node.from) return "";
    const said = at.text.replace(/^(?:[ \t]*>[ \t]?)+/, "").trim();
    return said === state.sliceDoc(from, to) || besidesPictures(said).trim() ? "" : "row";
  }
  const paragraph = state.sliceDoc(node.from, node.to);
  if (paragraph.trim() === state.sliceDoc(from, to)) return "alone";
  const line = state.doc.lineAt(from);
  const text = state
    .sliceDoc(Math.max(line.from, node.from), Math.min(line.to, node.to))
    .replace(/^(?:[ \t]*>[ \t]?)+/, "")
    .trim();
  if (text === state.sliceDoc(from, to)) return "line";
  return besidesPictures(text).trim() ? "" : "row";
}

export function build(
  view: Pick<EditorView, "state" | "visibleRanges">,
  links: LiveLinks,
  atoms: Range<Decoration>[] = [],
): DecorationSet {
  const { state } = view;
  const active = activeLines(state);
  // Block marks (#, -, >) show on the lines being edited; inline marks (**, [[ ]], ==) only where
  // the cursor touches their element, as in Obsidian.
  const on = (pos: number) => active.has(state.doc.lineAt(pos).number);
  // Lists' markers drawn on every line, the line being written too (listMarks.ts).
  const lists = state.facet(listWriting);
  const touch = (from: number, to: number) =>
    state.field(writing, false) === true &&
    state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  // A link shows its source only with the cursor inside it: beside it, it stays drawn.
  const opened = state.field(openedLink, false);
  // With links drawn while writing (linkEdges.ts), a link shows its source only when asked.
  const drawnLinks = state.facet(linksDrawn);
  const touchLink = (from: number, to: number) =>
    drawnLinks
      ? opened?.from === from && opened.to === to
      : state.field(writing, false) === true &&
        state.selection.ranges.some((r) => (r.empty ? r.from < to : r.from <= to) && r.to >= from);
  const inside = (from: number, to: number) =>
    state.field(writing, false) === true &&
    ((opened?.from === from && opened.to === to) ||
      (!drawnLinks && state.selection.ranges.some((r) => within(r, from, to))));
  // A picture selected, or the one the cursor above stands over: drawn selected either way.
  const pk = state.field(picked, false) ?? gapPicture(state);
  // With blocks that stay (stay.ts), a picture shows its source only when opened to it by Enter.
  const stay = state.facet(blocksStay);
  const open = stay ? state.field(openedBlock, false) : null;
  const sourceShown = (from: number, to: number) =>
    stay ? !!open && open.from <= from && open.to >= to : touch(from, to);
  const out: Range<Decoration>[] = [];
  const code: Array<[number, number]> = [];
  // Inline HTML, where a `#` is an attribute's (href="#top", style="color:#f00"), never a tag.
  const html: Array<[number, number]> = [];
  const rows = new Set<number>();
  /** The pictures drawn in rows, from and to. */
  const rowPictures: Array<[number, number]> = [];
  const shapes = state.field(pictureShapes, false) ?? {};
  const pictureLayout = (state: EditorState, from: number, to: number) => {
    const layout = layoutOfPicture(state, from, to);
    const openedLine = open && state.doc.lineAt(open.from).number === state.doc.lineAt(from).number;
    if (!openedLine && (layout === "row" || layout === "alone" || layout === "line")) {
      const start = state.doc.lineAt(from).from;
      if (!rows.has(start)) {
        rows.add(start);
        out.push(line(layout === "row" ? "cm-lp-picture-row" : "cm-lp-picture-alone").range(start));
      }
      if (layout === "row") rowPictures.push([from, to]);
    }
    return layout;
  };

  // Properties at the top of the note: quiet, small.
  const doc = state.doc.toString();
  const fm = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(doc);
  if (fm) {
    // Not the closing line when it is the empty line to write on, a line of text's height.
    const last =
      state.doc.lineAt(Math.max(0, fm[0].length - 1)).number - (closingLine(state) ? 1 : 0);
    for (let n = 1; n <= last; n++) out.push(line("cm-lp-props").range(state.doc.line(n).from));
    code.push([0, fm[0].length]);
  }

  const fmEnd = fm ? fm[0].length : 0;
  // Maths in each block an escape is found in, read once per block.
  const maths = new Map<number, Array<[number, number]>>();
  /** Where a $ is never maths: code, HTML, comments and autolinks (as mathsPreview's CODE). */
  const NOT_MATHS = new Set([
    "InlineCode",
    "CodeText",
    "HTMLTag",
    "HTMLBlock",
    "Comment",
    "CommentBlock",
    "Autolink",
    "URL",
  ]);
  const inMaths = (esc: SyntaxNode) => {
    let block: SyntaxNode | null = esc.parent;
    while (block && !/^(?:Paragraph|ATXHeading\d|SetextHeading\d)$/.test(block.name))
      block = block.parent;
    const from = block ? block.from : state.doc.lineAt(esc.from).from;
    const to = block ? block.to : state.doc.lineAt(esc.from).to;
    let spans = maths.get(from);
    if (!spans) {
      // Code, HTML and comments are not maths, nor are their $ signs: masked before the scan, so a
      // $ in inline code never opens or closes a formula (dot's review, 9 December 2026,
      // "Type `$x` then 62\% ... 5$", and "In `$x`: cost ($y\%$)" from its Opus review).
      const chars = state.sliceDoc(from, to).split("");
      syntaxTree(state).iterate({
        from,
        to,
        enter: (n) => {
          if (!NOT_MATHS.has(n.name)) return;
          for (let i = Math.max(n.from, from); i < Math.min(n.to, to); i++)
            // A letter, not a space: a formula around code ("$a `b`$") keeps its closing rule.
            if (chars[i - from] !== "\n") chars[i - from] = "x";
          return false;
        },
      });
      spans = mathsRanges(chars.join(""), from);
      maths.set(from, spans);
    }
    return spans.some(([a, b]) => esc.from >= a && esc.to <= b);
  };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const n = node.name;
        // Properties are not markdown, and a table is drawn whole elsewhere.
        if (node.to <= fmEnd || n === "Table") return false;
        const heading = /^ATXHeading(\d)$/.exec(n);
        // A heading's line class comes from the rhythm, for the whole note.
        if (heading) return;
        switch (n) {
          case "HeaderMark":
            // Hidden by the rhythm, for the whole note.
            return;
          case "Emphasis": {
            out.push(mark("cm-lp-em").range(node.from, node.to));
            // Chinese in it stays upright with emphasis dots (25 November 2026, option b), as
            // the render sets it: not in code, an address or HTML inside it (Claude review).
            const skip: [number, number][] = [];
            const em = { from: node.from, to: node.to };
            syntaxTree(state).iterate({
              from: em.from,
              to: em.to,
              enter: (c) => {
                if (c.from < em.from || c.to > em.to || !NO_ZH_EM.has(c.name)) return;
                skip.push([c.from, c.to]);
                return false;
              },
            });
            const text = state.sliceDoc(node.from, node.to);
            for (const m of text.matchAll(ZH_RUN)) {
              let at = node.from + (m.index as number);
              const end = at + m[0].length;
              for (const [a, b] of skip) {
                if (b <= at || a >= end) continue;
                if (a > at) out.push(zhEm.range(at, a));
                at = Math.max(at, b);
              }
              if (at < end) out.push(zhEm.range(at, end));
            }
            return;
          }
          case "StrongEmphasis":
            out.push(mark("cm-lp-strong").range(node.from, node.to));
            return;
          case "Strikethrough":
            out.push(mark("cm-lp-strike").range(node.from, node.to));
            return;
          case "EmphasisMark":
          case "StrikethroughMark": {
            const whole = node.node.parent ?? node.node;
            if (!touch(whole.from, whole.to)) out.push(hide.range(node.from, node.to));
            return;
          }
          case "Escape":
            // A backslash written so the next character stays a character (`\=`, `62\%`): the
            // render drops it, so the note drawn drops it too; beside the cursor it shows, as a mark
            // does. A link's own are its own (its case returns false, so none is reached; a drawn
            // link's title hides them itself). Never inside maths, whose backslashes are LaTeX's
            // (`$a\_b$`, `a \\ b` in a `$$` block): shown as written while its source is (E's
            // review, 4 December 2026).
            if (inMaths(node.node)) return;
            if (!touch(node.from, node.to)) out.push(hide.range(node.from, node.from + 1));
            return;
          case "HTMLBlock":
          case "CommentBlock":
            // A block of HTML: a `#` in it is an attribute's, never a tag.
            html.push([node.from, node.to]);
            return;
          case "HTMLTag":
          case "Comment":
          case "ProcessingInstruction":
            // Inline HTML as written: quiet, as a broken mark is. Where it closes, it is drawn from
            // the note's render instead (drawn.ts), off the selection.
            out.push(mark("cm-lp-html").range(node.from, node.to));
            html.push([node.from, node.to]);
            return;
          case "InlineCode":
            out.push(mark("cm-lp-code").range(node.from, node.to));
            code.push([node.from, node.to]);
            return;
          case "CodeMark":
            if (
              node.node.parent?.name === "InlineCode" &&
              !touch(node.node.parent.from, node.node.parent.to)
            )
              out.push(hide.range(node.from, node.to));
            return;
          case "FencedCode":
          case "CodeBlock": {
            // Its lines' classes come from the rhythm, for the whole note; Copy sits at the end of
            // its first line of code, drawn at the box's top right.
            code.push([node.from, node.to]);
            const first = state.doc.lineAt(node.from);
            const top =
              n === "FencedCode" && first.number < state.doc.lines
                ? state.doc.line(first.number + 1)
                : first;
            if (
              top.to <= node.to &&
              (n === "CodeBlock" || top.number < state.doc.lineAt(node.to).number)
            ) {
              out.push(
                Decoration.widget({
                  widget: new CodeCopy(stay && n === "FencedCode"),
                  side: 1,
                }).range(top.to),
              );
              // Its language at the top left, with the piece on, while its fence is out of sight.
              if (stay && n === "FencedCode" && !on(first.from))
                out.push(
                  Decoration.widget({
                    widget: new CodeLang(
                      writtenLanguage(first.text),
                      // Offered only while no line of the block is being written in.
                      touch(node.from, node.to) ? null : guessAt(state, node.from),
                    ),
                    side: -1,
                  }).range(top.from),
                );
            }
            return false;
          }
          case "URL": {
            // An address written bare, which Reading makes a link: a link here too.
            const parent = node.node.parent?.name;
            // In a link, its address or its words; in brackets that make no link, a link of its own.
            if (parent === "Image" || parent === "LinkReference") return;
            if (parent === "Link" && isLink(state, node.node.parent as SyntaxNode)) return;
            const url = state.sliceDoc(node.from, node.to);
            // What core made of it, once known: only an address it passed is drawn as one.
            const core = linkAt(state, node.from, node.to, true);
            if (core ? core.kind === "web" : /^(https?:\/\/|www\.)/i.test(url)) {
              const address = url.startsWith("www.") ? `https://${url}` : url;
              out.push(
                mark("cm-lp-link cm-lp-external", {
                  "data-lp-url": address,
                  ...tabAtRest(state),
                }).range(node.from, node.to),
                Decoration.widget({
                  widget: new SiteMark(address, siteIconStyle(address)),
                  side: 1,
                }).range(node.from),
              );
            }
            return;
          }
          case "Link": {
            // `[!note]` at the start of a callout is its type, not a link; `[^1]` is a footnote's.
            const opening = state.sliceDoc(node.from, node.from + 2);
            if (opening === "[!" || opening === "[^") return false;
            // Nor is the inside of a `[[wikilink]]`, which is drawn on its own below.
            if (
              state.sliceDoc(node.from, node.from + 2) === "[[" ||
              state.sliceDoc(node.from - 1, node.from) === "[" ||
              state.sliceDoc(node.to, node.to + 1) === "]"
            )
              return false;
            // [shown](url): the shown text, as a link, until it is being edited; then the source
            // as plain text, words and marks alike, as in Obsidian.
            const urlNode = addressOf(node.node);
            const url = urlNode ? state.sliceDoc(urlNode.from, urlNode.to) : "";
            const marks = node.node.getChildren("LinkMark");
            const open = marks[0];
            const close = marks[1];
            if (!open || !close) return;
            // `[words]` with no address, its name defined nowhere: words, their brackets shown.
            if (!isLink(state, node.node)) return;
            // Just after it, it stays drawn (docs/link-titles-plan.md, section 4.4); anywhere in
            // it, or just before it, the source shows, so no key acts on a hidden mark.
            // One with no address yet, `[words]()`, shows as written on the line being written, so the
            // address has a place to go (docs/links-drawn-plan.md, section 4.10).
            const unfinished =
              drawnLinks && (on(node.from) || on(node.to)) && unaddressed(node.node);
            if (!unfinished && !touchLink(node.from, node.to)) {
              // Drawn as core made it, once known: a link it resolved or an address it passed; a
              // note, heading or file not there, dotted; an address of another kind, plain words.
              const core = linkAt(state, node.from, node.to, true);
              const look = !core
                ? /^(https?:|mailto:)/i.test(url)
                  ? "cm-lp-link cm-lp-external"
                  : "cm-lp-link"
                : core.kind === "web"
                  ? "cm-lp-link cm-lp-external"
                  : core.kind === "note" || core.kind === "file"
                    ? "cm-lp-link"
                    : core.kind === "inert"
                      ? "cm-lp-inert"
                      : core.kind === "outside" && links.outside
                        ? "cm-lp-missing cm-lp-outside"
                        : "cm-lp-missing";
              // A link with no words shows nothing, as in Reading; a mark may not be empty.
              if (open.to < close.from) {
                out.push(
                  mark(look, {
                    "data-lp-url": url,
                    ...tabAtRest(state),
                  }).range(open.to, close.from),
                );
                if (look.includes("cm-lp-external"))
                  out.push(
                    Decoration.widget({
                      widget: new SiteMark(url, siteIconStyle(url)),
                      side: 1,
                    }).range(open.to),
                  );
                // A title's few backslashes are written so its words stay words; drawn, they go.
                syntaxTree(state).iterate({
                  from: open.to,
                  to: close.from,
                  enter(n) {
                    if (n.name !== "Escape") return;
                    out.push(hide.range(n.from, n.from + 1));
                  },
                });
              }
              out.push(hide.range(open.from, open.to));
              out.push(hide.range(close.from, node.to));
              if (drawnLinks) {
                atoms.push(hide.range(open.from, open.to));
                atoms.push(hide.range(close.from, node.to));
              }
            } else {
              // Plain, with the address kept so Cmd-click still opens it.
              out.push(
                mark("cm-lp-editing-link", {
                  "data-lp-url": url,
                  title: keysHere("Click to edit · Cmd-click to open"),
                }).range(node.from, node.to),
              );
            }
            return false;
          }
          case "Image": {
            if (state.sliceDoc(node.from, node.from + 3) === "![[") return false;
            const urlNode = node.node.getChild("URL");
            const url = urlNode ? state.sliceDoc(urlNode.from, urlNode.to) : "";
            const marks = node.node.getChildren("LinkMark");
            const written = marks[0] && marks[1] ? state.sliceDoc(marks[0].to, marks[1].from) : "";
            if (!url) return false;
            const { alt, ...size } = pictureSize(written);
            const touched = sourceShown(node.from, node.to);
            if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//")) {
              const widget = new RemotePicture(url, alt);
              out.push(
                touched
                  ? Decoration.widget({ widget, side: 1 }).range(node.to)
                  : Decoration.replace({ widget }).range(node.from, node.to),
              );
              return false;
            }
            const core = linkAt(state, node.from, node.to, true);
            if (core?.kind === "outside" && links.outside) {
              // Beside a file opened alone: its folder is offered, through macOS's panel.
              if (!touched)
                out.push(
                  Decoration.replace({
                    widget: new OutsidePictures(url.slice(url.lastIndexOf("/") + 1), links),
                  }).range(node.from, node.to),
                );
              return false;
            }
            if (core && core.kind !== "file") {
              // Core found no picture there, or will not load it: its words, as Reading shows.
              if (!touched)
                out.push(
                  Decoration.replace({
                    widget: new MissingPicture(stay ? url.slice(url.lastIndexOf("/") + 1) : alt),
                  }).range(node.from, node.to),
                );
              return false;
            }
            let to = core?.path ?? null;
            try {
              to ??= links.resolve(decodeURIComponent(url)) ?? null;
            } catch {
              // An address that does not decode is no picture.
            }
            if (to) {
              // On the cursor's line the source shows and the picture stays, under it.
              out.push(
                touched
                  ? Decoration.widget({
                      widget: new Picture(
                        to,
                        alt,
                        links,
                        size,
                        0,
                        pk?.from === node.from,
                        stay ? pictureLayout(state, node.from, node.to) : "",
                        shapes[to],
                      ),
                      side: 1,
                    }).range(node.to)
                  : Decoration.replace({
                      widget: new Picture(
                        to,
                        alt,
                        links,
                        size,
                        // From where it is drawn: the last line, of a source over two (onEachLine).
                        node.to - Math.max(node.from, state.doc.lineAt(node.to).from),
                        stay && pk?.from === node.from,
                        stay ? pictureLayout(state, node.from, node.to) : "",
                        shapes[to],
                      ),
                    }).range(node.from, node.to),
              );
              // One piece for the cursor, as every drawn block is.
              if (stay && !touched) atoms.push(hide.range(node.from, node.to));
            }
            return false;
          }
          case "QuoteMark": {
            const ln = state.doc.lineAt(node.from);
            out.push(line("cm-lp-quote").range(ln.from));
            const callout = /^((?:\s*>)+\s*)\[!(\w+)\]([+-]?)\s*(.*)$/.exec(ln.text);
            // Once per line, at its last quote mark, so a callout inside a callout is found too.
            if (callout && node.to === ln.from + (callout[1]?.lastIndexOf(">") ?? -2) + 1) {
              out.push(line("cm-lp-callout-title").range(ln.from));
              if (!on(node.from)) {
                const typeFrom = ln.from + (callout[1]?.length ?? 0);
                const typeTo = typeFrom + 3 + (callout[2]?.length ?? 0) + (callout[3]?.length ?? 0);
                const type = callout[2] ?? "";
                const label = callout[4] ? "" : type.charAt(0).toUpperCase() + type.slice(1);
                out.push(
                  (label ? Decoration.replace({ widget: new Label(label) }) : hide).range(
                    typeFrom,
                    Math.min(ln.to, typeTo + (callout[4] ? 1 : 0)),
                  ),
                );
              }
            }
            {
              const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
              // Off the line being written, the mark gives way to the quote's rule; on it, the mark
              // hangs just left of the words, so they keep their place (22 October 2026).
              out.push((on(node.from) ? mark("cm-lp-qmark") : hide).range(node.from, end));
            }
            return;
          }
          case "ListMark": {
            // Off the lines being edited, the mark, the indent before it and the space after it
            // give way to a bullet or number hanging in the indent (the rhythm pads the line).
            const text = state.sliceDoc(node.from, node.to);
            const task = node.node.parent?.getChild("Task");
            const ln = state.doc.lineAt(node.from);
            const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            const box = task?.firstChild;
            // Show the source (listSource.ts): a task's `- [ ] ` as written, drawn by listMarks.ts.
            const shown = lists && sourceAt(state, ln.from);
            if (task && !shown) {
              // A task's `- [ ] ` is one thing, its box: the dash never shows, so the line never
              // shifts, and the cursor steps over the whole of it in one press. The indent before
              // it gives way too: the rhythm pads the line.
              // (A quote's `>` marks before it stay the quote's.)
              const from = ln.from + (/^(?:\s*>)*/.exec(ln.text)?.[0].length ?? 0);
              out.push(hide.range(from, end));
              const boxEnd = box?.to ?? node.to;
              const after = state.sliceDoc(boxEnd, boxEnd + 1) === " " ? boxEnd + 1 : boxEnd;
              atoms.push(hide.range(from, after));
            } else if (lists) {
              // Drawn on every line by the list-writing piece's own set (listMarks.ts).
            } else if (!on(node.from)) {
              // A disc, then a circle, then a square, a level deeper each, as Reading's lists.
              let depth = 0;
              for (let n = node.node.parent; n; n = n.parent)
                if (n.name === "BulletList" || n.name === "OrderedList") depth++;
              const disc = depth <= 1 ? "•" : depth === 2 ? "◦" : "▪";
              // A number nested in numbered items shows as "2.1", as Reading's (display only).
              const widget = new Bullet(
                /^[-*+]$/.test(text)
                  ? disc
                  : (labelOfMark(node.node, (a, b) => state.sliceDoc(a, b)) ?? text),
              );
              out.push(Decoration.replace({ widget }).range(ln.from, end));
            } else {
              // On the line being written the marker shows as typed, as in Obsidian, but hangs in
              // the indent where the bullet was, so the words never jump left and right as the
              // cursor passes (12 October 2026).
              const from = ln.from + (/^(?:\s*>)*/.exec(ln.text)?.[0].length ?? 0);
              // A number drawn other than as typed (nested in numbered items, "3.3." for the "2."
              // typed; or counted, "2." for a second "1.") keeps its drawn label, hanging where
              // the typed one would, so the number never changes as the cursor arrives (7 November 2026). The label and its space are one step for the cursor and
              // Backspace, as a task's box is, so no key lands unseen inside the typed digits.
              const label = labelOfMark(node.node, (a, b) => state.sliceDoc(a, b));
              if (label && label !== text) {
                if (from < node.from) out.push(mark("cm-lp-hangmark").range(from, node.from));
                out.push(
                  Decoration.replace({
                    widget: new TypedNumber(`${label}${end > node.to ? " " : ""}`),
                  }).range(node.from, end),
                );
                atoms.push(hide.range(node.from, end));
              } else out.push(mark("cm-lp-hangmark").range(from, end));
            }
            return;
          }
          case "TaskMarker": {
            const checked = /x/i.test(state.sliceDoc(node.from, node.to));
            // Show the source (listSource.ts): the box as written; its chips and a done task's
            // line are drawn as ever, so the words keep their place.
            if (!(lists && sourceAt(state, node.from)))
              out.push(
                Decoration.replace({
                  widget: new Checkbox(checked, node.from, taskName(state, node.to)),
                }).range(node.from, node.to),
              );
            const ln = state.doc.lineAt(node.from);
            // A reminder bracket at the line's end (docs/task-reminder-offer-plan.md, part B): a
            // bell chip, except in the line being written, where it shows as typed.
            const br = BRACKET_AT_END.exec(ln.text);
            if (br && !touch(ln.from + br.index, ln.to)) {
              const at = ln.from + br.index + (br[0].length - br[0].trimStart().length);
              const moment = bracketMoment(br[1] as string, br[2], br[3]);
              const body = state.sliceDoc(node.to, ln.from + br.index);
              const taskDayNow = taskDay(state, ln.from, ln.text.slice(0, br.index));
              const eventTime = timeInLine(body);
              const twice =
                (ln.text.match(/\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/g) ?? []).length > 1;
              // After the task's own time when that is known; with no time known, only a later
              // day says so (core reads more times than the editor can).
              const after =
                moment &&
                taskDayNow &&
                (eventTime
                  ? `${moment.day} ${moment.time}` >= `${taskDayNow} ${eventTime}`
                  : moment.day > taskDayNow);
              const why = !moment
                ? "This is not a day and time, so it reminds nothing."
                : checked
                  ? "This task is done, so its reminder does nothing."
                  : twice
                    ? "A line has one reminder: this one does nothing."
                    : after
                      ? "This reminder is after the task's own time, so it does nothing."
                      : undefined;
              out.push(
                Decoration.replace({
                  widget: new BellChip(
                    moment?.day ?? (br[1] as string),
                    moment?.time ?? `${br[2] ?? ""}:${br[3] ?? ""}`,
                    why,
                    taskDayNow && !why ? taskDayNow : undefined,
                    eventTime,
                  ),
                }).range(at, ln.from + br.index + br[0].length),
              );
            }
            // A live repeat suffix: its chip, except in the line being written. With the day's link
            // just before it, the two are one chip, "Thu 26 Nov · ↻ every 2 weeks"; only the open
            // line repeats, so a done one draws its day alone
            // (13 November 2026, option A with the rule's words).
            const repeating = state.facet(repeatingOn);
            const atRest = !touch(ln.from, ln.to);
            const plain = repeating && atRest ? repeatChipOf(ln.text, checked) : null;
            const dayLink = plain ? DAY_LINK_BEFORE.exec(ln.text.slice(0, plain.from)) : null;
            const dayAt = dayLink
              ? {
                  from: ln.from + dayLink.index,
                  to: ln.from + dayLink.index + (dayLink[1] as string).length,
                }
              : null;
            const rc = plain && dayAt && !checked ? repeatChipOf(ln.text, checked, true) : plain;
            if (rc) {
              const suffix = ln.from + rc.from;
              if (checked) out.push(hide.range(dayAt ? dayAt.to : suffix, ln.from + rc.to));
              else {
                if (dayAt && dayAt.to < suffix) out.push(hide.range(dayAt.to, suffix));
                out.push(Decoration.replace({ widget: rc.chip }).range(suffix, ln.from + rc.to));
              }
              if (dayAt)
                out.push(
                  mark(checked ? "cm-lp-daypill cm-lp-daypill-done" : "cm-lp-daypill").range(
                    dayAt.from,
                    dayAt.to,
                  ),
                );
            } else if (repeating && !atRest) {
              // On the line being written the rule's words show; its series id and date stay
              // hidden, kept in the file, even while the rule is part way through being changed
              // (seriesId.ts keeps the keys on the shown side of them).
              const id = identityOf(ln.text);
              if (id) {
                out.push(hide.range(ln.from + id.from, ln.from + id.to));
                atoms.push(hide.range(ln.from + id.from, ln.from + id.to));
              }
            }
            if (checked) {
              // The whole line takes the done grey, as the drawn note's list item does, so what
              // inherits colour there (the tick's border, a time chip) matches here.
              out.push(line("cm-lp-task-done").range(ln.from));
              // A done task keeps its time, and a repeat's day, faded and not struck: only its
              // words are, so the record still says when (13 November 2026, option A).
              const cuts: [number, number][] = [];
              const lead = LEAD.exec(state.sliceDoc(node.to, ln.to));
              if (lead) {
                const from = node.to + lead[0].length - (lead[2] as string).length;
                const to = from + (lead[2] as string).length;
                out.push(mark("cm-lp-time cm-lp-time-done").range(from, to));
                cuts.push([from, to]);
              }
              if (dayAt) cuts.push([dayAt.from, dayAt.to]);
              cuts.push([ln.to, ln.to]);
              let at = node.to;
              for (const [a, b] of cuts) {
                // The struck stretch starts and ends at words, never at the spaces around a chip.
                let from = at;
                let to = a;
                while (from < to && /\s/.test(state.sliceDoc(from, from + 1))) from++;
                while (to > from && /\s/.test(state.sliceDoc(to - 1, to))) to--;
                if (from < to) out.push(mark("cm-lp-done").range(from, to));
                at = Math.max(at, b);
              }
            } else {
              // A time at the start of the task is a small chip, red once late: the note itself
              // says what is due when, so no list needs to repeat it.
              const m = LEAD.exec(state.sliceDoc(node.to, ln.to));
              if (m) {
                const from = node.to + m[0].length - (m[2] as string).length;
                const late = lateAt(taskDay(state, ln.from, ln.text), closedTime(m[2] as string));
                // The ! that lets a reminder through a Focus goes into the chip, unless it is
                // being edited.
                const bang = m[1] ? node.to + (m[0].indexOf("!") as number) : -1;
                const showBang = bang >= 0 && !touch(bang, from);
                if (showBang) out.push(hide.range(bang, from));
                out.push(
                  mark(
                    `cm-lp-time${late ? " cm-lp-late" : ""}${showBang ? " cm-lp-important" : ""}`,
                  ).range(from, from + (m[2] as string).length),
                );
              } else if (!touch(ln.from, ln.to)) {
                // A time in the words of a task with a day already reminds: a quiet mark in ink
                // says so, the words unchanged (docs/task-reminder-offer-plan.md, part C4).
                const day = taskDay(state, ln.from, ln.text);
                const end = br ? ln.from + br.index : ln.to;
                const span = day ? timeSpanInLine(state.sliceDoc(node.to, end), day) : undefined;
                if (day && span && !span.lead) {
                  const late = lateAt(day, span.time);
                  const said = `${late ? "Was due" : "Reminds"} ${day === todayIs() ? "today" : dayWords(day)} at ${span.time}`;
                  out.push(
                    Decoration.mark({
                      class: `cm-lp-reminds${late ? " cm-lp-late" : ""}`,
                      attributes: { title: said },
                    }).range(node.to + span.from, node.to + span.to),
                    Decoration.widget({ widget: new RemindsBell(said, late), side: 1 }).range(
                      node.to + span.to,
                    ),
                  );
                }
              }
            }
            return;
          }
          case "HorizontalRule":
            // Drawn by the rhythm, in place of its line.
            return;
        }
        return undefined;
      },
    });

    // Wikilinks, which the markdown parser does not know; never inside code. Read with one
    // character per line break, as positions count them, whatever the note's line endings.
    const text = state.doc.sliceString(from, to);
    for (const m of text.matchAll(WIKILINK)) {
      const start = from + (m.index ?? 0);
      const end = start + m[0].length;
      if (code.some(([a, b]) => start >= a && start < b)) continue;
      const embed = m[1] === "!";
      const target = (m[2] ?? "").trim();
      // An empty label after the bar shows the note's name, as in Reading.
      const shown = m[3] || undefined;
      const bar = m[3] === "" ? 1 : 0;
      // What core made of it, once known; until then, the note's resolved links.
      const core = linkAt(state, start, end, true);
      const to = core
        ? core.kind === "note" || core.kind === "file"
          ? (core.path ?? null)
          : null
        : links.resolve(target);
      const picture = embed && to && IMAGE.test(to);
      const { alt, ...size } = pictureSize(shown);
      const name = to?.slice(to.lastIndexOf("/") + 1) ?? target;
      const embedShown = () =>
        drawnLinks
          ? (opened?.from === start && opened.to === end) ||
            // An embed on a line of its own keeps its rule: its source on its line.
            (state.doc.lineAt(start).text.trim() === m[0] && touch(start, end))
          : touch(start, end);
      if (embed ? (picture ? sourceShown(start, end) : embedShown()) : inside(start, end)) {
        // Being edited: the source as plain text, not a link; Cmd-click still opens it.
        out.push(
          mark("cm-lp-editing-link", {
            "data-lp-target": target,
            title: keysHere("Click to edit · Cmd-click to open"),
          }).range(start, end),
        );
        // On the cursor's line the source shows and the picture stays, under it.
        if (picture)
          out.push(
            Decoration.widget({
              widget: new Picture(
                to,
                alt || name,
                links,
                size,
                0,
                pk?.from === start,
                stay ? pictureLayout(state, start, end) : "",
                shapes[to],
              ),
              side: 1,
            }).range(end),
          );
        continue;
      }
      if (embed && core?.kind === "outside" && core.picture && links.outside) {
        // Beside a file opened alone: its folder is offered, through macOS's panel.
        out.push(
          Decoration.replace({
            widget: new OutsidePictures(target.slice(target.lastIndexOf("/") + 1), links),
          }).range(start, end),
        );
        if (stay) atoms.push(hide.range(start, end));
        continue;
      }
      if (picture) {
        out.push(
          Decoration.replace({
            widget: new Picture(
              to,
              alt || name,
              links,
              size,
              end - start,
              stay && pk?.from === start,
              stay ? pictureLayout(state, start, end) : "",
              shapes[to],
            ),
          }).range(start, end),
        );
        if (stay) atoms.push(hide.range(start, end));
        continue;
      }
      // An embed among words, drawn while writing too: one piece for the cursor (linkEdges.ts).
      if (drawnLinks && embed) atoms.push(hide.range(start, end));
      const textFrom = start + (embed ? 3 : 2);
      // Without words of its own, a link reads as its note's name: its folder is not drawn.
      const written = state.sliceDoc(textFrom, end - 2 - bar);
      const hashAt = written.indexOf("#");
      const path = hashAt >= 0 ? written.slice(0, hashAt) : written;
      // A path that climbs out ("../README") is shown as written: it names no note of the vault.
      // So is one that ends in "/", which has no name to show (Codex review).
      const slash =
        /(^|\/)\.\.(\/|$)/.test(path) || path.trimEnd().endsWith("/") ? -1 : path.lastIndexOf("/");
      const label = shown ? end - 2 - shown.length : textFrom + slash + 1;
      const asDay = !shown && linkDay(to ?? dailyPathOf(path)) !== undefined;
      out.push(hide.range(start, label));
      if (drawnLinks && label > start) atoms.push(hide.range(start, label));
      out.push(
        mark(
          (core ? to === null : to === null || links.missing?.(target))
            ? core?.kind === "outside" && links.outside
              ? "cm-lp-wikilink cm-lp-missing cm-lp-outside"
              : "cm-lp-wikilink cm-lp-missing"
            : "cm-lp-wikilink",
          {
            "data-lp-target": target,
            ...tabAtRest(state),
          },
          asDay,
        ).range(label, end - 2 - bar),
      );
      // A block anchor (#^abc) is no heading: the day still reads as its day, as in core's render.
      const headed = hashAt >= 0 && written[hashAt + 1] !== "^";
      const day = !shown && !headed && !embed ? linkDay(to ?? dailyPathOf(path)) : undefined;
      if (day && label < end - 2 - bar)
        out.push(Decoration.replace({ widget: new LinkWords(day) }).range(label, end - 2 - bar));
      if (!shown && !embed && core?.folder)
        out.push(
          // After a day's words, past their mark's end: the folder is beside the link, not in it.
          Decoration.widget({ widget: new LinkFolder(core.folder), side: asDay ? 2 : -1 }).range(
            end - 2 - bar,
          ),
        );
      out.push(hide.range(end - 2 - bar, end));
      if (drawnLinks) atoms.push(hide.range(end - 2 - bar, end));
      // Without words of its own, a link reads as Reading words it: its note, then its heading,
      // "World models › Why they matter"; a block's id is not words. A day's words stand for it all.
      if (!shown && !day) {
        const words = state.sliceDoc(label, end - 2 - bar);
        const hash = words.indexOf("#");
        if (hash >= 0) {
          const at = label + hash;
          // A heading in a daily note reads after its day: "Mon 26 Oct › Pompom" (25 October 2026).
          const inDay =
            hash > 0 && words[hash + 1] !== "^" ? linkDay(to ?? dailyPathOf(path)) : undefined;
          if (inDay)
            out.push(Decoration.replace({ widget: new LinkWords(inDay) }).range(label, at));
          // A block in this note reads as its id; in another, as the note.
          if (words[hash + 1] === "^")
            out.push(hide.range(at, hash === 0 ? at + 1 : end - 2 - bar));
          else
            for (let i = hash; i < words.length; i = words.indexOf("#", i + 1)) {
              if (i < 0) break;
              // A link within this note reads as its heading alone.
              out.push(
                (i === 0 ? hide : Decoration.replace({ widget: headingStep })).range(
                  label + i,
                  label + i + 1,
                ),
              );
            }
        }
      }
    }

    // ==Highlights==, marks hidden off the line; #tags, as tags. Never inside code.
    for (const m of text.matchAll(/==([^=\n]+)==/g)) {
      const start = from + (m.index ?? 0);
      const end = start + m[0].length;
      if (code.some(([a, b]) => start >= a && start < b)) continue;
      out.push(mark("cm-lp-highlight").range(start + 2, end - 2));
      if (!touch(start, end)) {
        out.push(hide.range(start, start + 2));
        out.push(hide.range(end - 2, end));
      }
    }
    for (const m of text.matchAll(TAG_IN_SOURCE)) {
      // The one rule core reads tags by (tag-word.ts): no colour codes (#2aa198), no numbered
      // words (#3rd, #4k), at least one letter; never in code or inline HTML.
      const hit = tagAt(state, from, m);
      if (!hit) continue;
      const start = hit.from;
      const end = start + 1 + hit.word.length;
      if (code.some(([a, b]) => start >= a && start < b)) continue;
      if (html.some(([a, b]) => start >= a && start < b)) continue;
      out.push(mark("cm-lp-tag", tabAtRest(state)).range(start, end));
    }

    // Footnotes, as Reading numbers them: a mark in the text is its number, raised; a definition,
    // where it is written, starts with its number in the indent. Never inside code.
    const numbers = footnoteNumbers(state);
    for (const m of text.matchAll(/\[\^([^\]\s]+)\](:?)/g)) {
      const start = from + (m.index ?? 0);
      const end = start + m[0].length;
      if (code.some(([a, b]) => start >= a && start < b)) continue;
      const n = numbers.get(m[1] as string);
      if (n === undefined) continue;
      const ln = state.doc.lineAt(start);
      if (m[2]) {
        // A definition: only at the start of its line.
        if (start !== ln.from || on(start)) continue;
        const after = state.sliceDoc(end, end + 1) === " " ? end + 1 : end;
        out.push(Decoration.replace({ widget: new Bullet(`${n}.`) }).range(start, after));
      } else if (drawnLinks ? !(opened?.from === start && opened.to === end) : !touch(start, end)) {
        if (drawnLinks) atoms.push(hide.range(start, end));
        out.push(
          Decoration.replace({ widget: new FootnoteMark(n, m[1] as string) }).range(start, end),
        );
      }
    }

    // Inline maths, typeset, by Reading's rule (micromark-obsidian.ts): the opening $ is not
    // followed by a space, the closing one not preceded by one nor followed by a digit, so a price
    // such as "$15 and $30" stays words (12 October 2026). A block id at the end of a
    // paragraph, hidden, even on the line being written. Never inside code.
    for (const m of text.matchAll(INLINE_MATHS)) {
      const start = from + (m.index ?? 0);
      const end = start + m[0].length;
      if (code.some(([a, b]) => start >= a && start < b)) continue;
      // With links drawn, it stays drawn as the cursor passes, one piece, until Show the source
      // opens it (card M, docs/links-drawn-plan.md 4.9).
      // Kept drawn only where the link edges know it as a piece (linkEdges.ts, linksIn): not in
      // a link's words, nor inside a link or maths whose source Show the source opened.
      const kept =
        drawnLinks &&
        !(opened && opened.from <= start && end <= opened.to) &&
        linksIn(state, start, start).some(
          (l) => l.kind === "maths" && l.from === start && l.to === end,
        );
      if (kept ? false : touch(start, end) || (opened && opened.from <= start && end <= opened.to))
        continue;
      if (kept) atoms.push(hide.range(start, end));
      out.push(Decoration.replace({ widget: new Maths(m[1] ?? "") }).range(start, end));
    }
    // Pompom's own ids hidden on the line being written too, one step for the caret; any other
    // shows there as written (blockIds.ts).
    for (const m of text.matchAll(/ \^[A-Za-z0-9-]+$/gm)) {
      const start = from + (m.index ?? 0);
      if (code.some(([a, b]) => start >= a && start < b)) continue;
      if (on(start) && !POMPOM_ID_END.test(m[0])) continue;
      out.push(hide.range(start, start + m[0].length));
      atoms.push(hide.range(start, start + m[0].length));
    }
  }
  // With the list-writing piece, `- ` or `1. ` alone under a paragraph's line is drawn, on the
  // line being written only, as the marker it is about to be, so the first word lands where it
  // will stay (docs/list-writing-plan.md, section 3.1). Markdown reads it as the paragraph's
  // underline or more of its words until the line has a word.
  if (lists && state.field(writing, false) === true)
    for (const n of active) {
      if (n < 2 || n > state.doc.lines) continue;
      const ln = state.doc.line(n);
      const m = /^([-*+]|1[.)])[ \t]+$/.exec(ln.text);
      if (!m || !state.doc.line(n - 1).text.trim() || listPrefix(state, ln)) continue;
      let inPara = false;
      let nested = false;
      for (let c: SyntaxNode | null = syntaxTree(state).resolveInner(ln.from, 1); c; c = c.parent) {
        if (c.name === "Paragraph" || c.name === "SetextHeading2") inPara = true;
        if (/^(?:ListItem|Blockquote|FencedCode|CodeBlock|HTMLBlock)$/.test(c.name)) nested = true;
      }
      if (!inPara || nested) continue;
      const label = /^[-*+]$/.test(m[1] as string) ? "•" : (m[1] as string);
      out.push(
        Decoration.line({ class: "cm-lp-li", attributes: { style: "padding-left: 24px" } }).range(
          ln.from,
        ),
      );
      out.push(spokenAt(label, ln.from));
      out.push(drawnMark(label, ln.from, ln.to));
      atoms.push(Decoration.mark({}).range(ln.from, ln.to));
    }
  // The spaces between a row's pictures stay a place in the page for the cursor (styles.css,
  // .cm-lp-row-space).
  rowPictures.sort((a, b) => a[0] - b[0]);
  let past = rowPictures[0]?.[1] ?? 0;
  for (const [from, to] of rowPictures) {
    // A picture written inside another's title is not drawn: the outer one covers it.
    if (to <= past) continue;
    if (from > past && /^[^\S\r\n]+$/.test(doc.slice(past, from)))
      out.push(rowSpace.range(past, from));
    past = to;
  }
  return Decoration.set(
    out.flatMap((r) => onEachLine(state, r)),
    true,
  );
}

/**
 * A piece drawn in place of its source is cut at each line's end, since the editor refuses one over
 * a line break and then draws nothing of the note at all: a picture whose words or title run over
 * two lines, as other apps wrap them (25 December 2026). What is drawn stands on the last line, and
 * the lines before it are hidden.
 */
export function onEachLine(state: EditorState, r: Range<Decoration>): Range<Decoration>[] {
  // A mark over several lines is allowed, and a line's own look has no length.
  if (!r.value.point || r.from === r.to || r.to <= state.doc.lineAt(r.from).to) return [r];
  const out: Range<Decoration>[] = [];
  for (let at = r.from; at <= r.to; ) {
    const ln = state.doc.lineAt(at);
    if (ln.to >= r.to) {
      out.push(
        r.to > at ? r.value.range(at, r.to) : Decoration.widget({ ...r.value.spec }).range(at),
      );
      break;
    }
    if (ln.to > at) out.push(hide.range(at, ln.to));
    at = ln.to + 1;
  }
  return out;
}

/** A space between two pictures of a row. */
const rowSpace = Decoration.mark({ class: "cm-lp-row-space" });

/**
 * What is drawn, moved with a change and not drawn again, as while Chinese is being composed. A
 * day's mark takes in what is put in its place (it is inclusive), so one the change touches goes:
 * words typed over a link are not its words.
 */
export function movedWith(set: DecorationSet, changes: ChangeDesc): DecorationSet {
  return set
    .update({
      filter: (from, to, d) => !d.spec.inclusive || !changes.touchesRange(from, to),
    })
    .map(changes);
}

/** The Live Preview look, redrawn as the text, the selection or the view changes. */
export function livePreview(links: LiveLinks, stay = false, linksOn = false) {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      atoms: DecorationSet = Decoration.none;
      constructor(view: EditorView) {
        this.decorations = this.draw(view);
      }
      draw(view: EditorView) {
        const atoms: Range<Decoration>[] = [];
        const drawn = build(view, links, atoms);
        this.atoms = Decoration.set(atoms, true);
        return drawn;
      }
      update(u: ViewUpdate) {
        // While Chinese is being composed the marks stay as they are, so the input method is
        // never disturbed; they only move with the text (left where they were, a mark could come
        // to cover a line break, which the editor refuses).
        if (u.view.composing) {
          if (u.docChanged) {
            this.decorations = movedWith(this.decorations, u.changes);
            this.atoms = this.atoms.map(u.changes);
          }
          return;
        }
        if (
          u.docChanged ||
          u.selectionSet ||
          u.viewportChanged ||
          (syntaxTree(u.startState) !== syntaxTree(u.state) && restsOnUnread(u.startState)) ||
          u.transactions.some(
            (t) =>
              focusChanged(t) ||
              recomposed(t) ||
              // At rest or writing: drawn links take the Tab key only at rest.
              t.reconfigured ||
              t.effects.some(
                (e) =>
                  e.is(redraw) ||
                  e.is(pick) ||
                  e.is(setGap) ||
                  e.is(setMap) ||
                  e.is(openBlock) ||
                  e.is(addShapes) ||
                  e.is(showSource) ||
                  e.is(setGuess),
              ),
          )
        )
          this.decorations = this.draw(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [
    writing,
    renderLinks,
    openedLink,
    EditorView.focusChangeEffect.of((state, on) =>
      focusIn.of(on || state.field(formOpen, false) === true),
    ),
    plugin,
    EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atoms ?? Decoration.none),
    ...(linksOn ? [] : [linkEntry]),
    linksDrawnParts(linksOn),
    // The title line kept off with links drawn (docs/links-drawn-plan.md, card T, part 2).
    keepOffTitle.of(linksOn),
    blockIdGuard,
    seriesIdHidden,
    propertiesOpen,
    propertiesAtomic,
    properties,
    rhythm(marginsFromCss()),
    afterProperties,
    // Drawn blocks that stay drawn as the cursor passes, with the piece on (stay.ts).
    stayDrawn(stay),
    pictureShapes,
    ...(stay ? pictureResizing : []),
    // While writing in a formula, the formula drawn just above it (mathsPreview.ts).
    ...(stay ? mathsPreview : []),
    // Tab, Shift-Tab and Enter in code keep the block's own indent (codeKeys.ts).
    ...(stay ? [codeKeys] : []),
    // What an unmarked block holds, offered beside its label, guessed at rest (codeGuess.ts).
    ...(stay ? codeGuessing : []),
    drawn(),
    moreDrawn.of(drawnRanges),
    picked,
    taskGap,
    Prec.highest(
      keymap.of([
        {
          key: "Backspace",
          run: (v) => removePicked(v) || (!linksOn && intoLink(v, true)),
        },
        { key: "Delete", run: (v) => removePicked(v) || (!linksOn && intoLink(v, false)) },
        // Before a link's own (linkEdges.ts), and at the note's end, where nothing follows to take.
        { key: "Mod-Delete", run: removePicked },
        { mac: "Alt-Delete", run: removePicked },
        { key: "Enter", run: (v) => openPicked(v) || (!linksOn && besideBrackets(v)) },
      ]),
    ),
  ];
}
