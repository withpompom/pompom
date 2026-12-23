// Smart tables, step 3 (docs/smart-table-plan.md, "2. Typing offers the column's own values"): a
// small list under a cell of a choice column, offering the values the column already holds, most
// used first, narrowed as you type (by the start of a value or of its words, and by Pinyin). It is a
// select without a schema: nothing is stored, the values are simply the ones already there.
//
// The cell editor (tableCell.ts) owns the keys and asks this list first: Down and Up choose in it,
// Enter and Tab take the chosen value, Escape closes it. With nothing chosen, every key does what it
// always did. Never shown while an input method composes; taking a value is one undo step.
import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { matchValues } from "../../../../packages/core/src/tables/values.ts";
import { call } from "../api.ts";

/** A value the column holds, and the Pinyin it is found by (filled in by core when it has Han). */
export interface OfferedValue {
  value: string;
  count: number;
  /** Its chip's tone in the column, as the table draws it. */
  tone?: number;
  pinyin?: string[];
}

/** What a cell's column offers: its values, and whether a cell holds several, comma-separated. */
export interface ColumnOffer {
  values: OfferedValue[];
  multi: boolean;
}

/** At most this many rows show; typing narrows the rest. */
const SHOWN = 8;
const HAN = /\p{Script=Han}/u;

/** Pinyin by value, asked of core once per value (its dictionary stays out of the browser). */
const pinyinKnown = new Map<string, string[]>();
const PINYIN_KEPT = 2000;

/** Where to ask core for the column's values, so it can read their Pinyin. */
export interface PinyinAsk {
  note: string;
  text: string;
  line: number;
  column: number;
}

/** The comma-separated part the caret is in: its range in the cell, without edge spaces. */
export function partAt(text: string, caret: number): { from: number; to: number } {
  // At the very start nothing comes before the caret (lastIndexOf would find a comma at 0).
  let from = caret > 0 ? text.lastIndexOf(",", caret - 1) + 1 : 0;
  let to = text.indexOf(",", caret);
  if (to < 0) to = text.length;
  while (from < to && /\s/.test(text[from] as string)) from++;
  while (to > from && /\s/.test(text[to - 1] as string)) to--;
  return { from, to: Math.max(from, to) };
}

let lists = 0;

export class ValuesList {
  readonly el: HTMLElement;
  /** The values shown now. */
  shown: OfferedValue[] = [];
  /** The chosen row, -1 for none. */
  active = -1;
  /** Closed by Escape or by taking a value, until the cell's words change again. */
  dismissed = false;
  /** Shown when the cell was opened empty; otherwise only once something is typed. */
  typed: boolean;
  /**
   * Down and Up choose in the list only once something has been typed in the cell (Claude review):
   * in an untouched empty cell the list only shows what is there, and the arrows move between
   * rows as always, so walking down a column never stops at each empty cell.
   */
  engaged = false;
  /** Taken out (its cell went): it shows nothing and takes no key, whatever the controller asks. */
  private gone = false;
  /** What was last drawn, so a key that changes nothing in the list costs nothing. */
  private drawnShown: OfferedValue[] | null = null;
  private drawnActive = -2;
  private frame = 0;
  private readonly onScroll = () => this.placeSoon();
  private readonly id = `tk-values-${++lists}`;

  constructor(
    readonly offer: ColumnOffer,
    readonly td: HTMLElement,
    readonly cell: EditorView,
    ask: PinyinAsk | null,
  ) {
    this.typed = cell.state.doc.length === 0;
    const el = document.createElement("div");
    el.className = "tk-values";
    el.id = this.id;
    el.setAttribute("role", "listbox");
    el.setAttribute("aria-label", "Values in this column");
    el.hidden = true;
    // The focus stays in the cell: a press here only chooses.
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const row = (e.target as HTMLElement).closest<HTMLElement>("[data-n]");
      if (row) this.take(Number(row.dataset.n));
    });
    document.body.append(el);
    this.el = el;
    const content = cell.contentDOM;
    // A text box with a list of its own is a combobox to a screen reader.
    content.setAttribute("role", "combobox");
    content.setAttribute("aria-autocomplete", "list");
    window.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("resize", this.onScroll);
    for (const v of offer.values) {
      const known = pinyinKnown.get(v.value);
      if (known) v.pinyin = known;
    }
    if (ask && offer.values.some((v) => !v.pinyin && HAN.test(v.value))) void this.askPinyin(ask);
    this.refresh(false);
  }

  /** Core reads the values' Pinyin; the list is narrowed again with it once it comes. */
  private async askPinyin(ask: PinyinAsk) {
    try {
      const r = await call<{ values: { value: string; pinyin: string[] }[] }>("table values", {
        note: ask.note,
        text: ask.text,
        line: ask.line,
        column: String(ask.column),
      });
      // Empty answers are kept too, so a value with no reading is not asked again (review).
      for (const v of r.values) {
        pinyinKnown.set(v.value, v.pinyin);
        if (pinyinKnown.size > PINYIN_KEPT)
          pinyinKnown.delete(pinyinKnown.keys().next().value as string);
      }
    } catch {
      return; // Without Pinyin, values are still found by their own characters.
    }
    if (this.gone) return;
    for (const v of this.offer.values) v.pinyin = pinyinKnown.get(v.value) ?? v.pinyin;
    this.refresh(false);
  }

  /** The words the list is narrowed by, and the range taking a value replaces. */
  private part(): { typed: string; from: number; to: number; others: Set<string> } {
    const state = this.cell.state;
    const text = state.doc.toString();
    const caret = state.selection.main.head;
    if (!this.offer.multi) return { typed: text, from: 0, to: text.length, others: new Set() };
    const p = partAt(text, caret);
    const others = new Set(
      text
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    const own = text.slice(p.from, p.to).toLowerCase();
    others.delete(own);
    return { typed: text.slice(p.from, Math.max(p.from, Math.min(caret, p.to))), ...p, others };
  }

  /** Narrow the list to the cell's words as they are now. `changed`: the words were just changed. */
  refresh(changed: boolean) {
    if (this.gone) return;
    if (changed) {
      this.typed = true;
      this.engaged = true;
      this.dismissed = false;
    }
    const state = this.cell.state;
    const text = state.doc.toString();
    const { typed, others } = this.part();
    const quiet =
      !this.typed ||
      this.dismissed ||
      this.cell.composing ||
      this.cell.compositionStarted ||
      !state.selection.main.empty ||
      // Link completion wins.
      text.includes("[[");
    let shown = quiet
      ? []
      : matchValues(this.offer.values, typed).filter((v) => !others.has(v.value.toLowerCase()));
    // The one value already written in full offers nothing.
    if (shown.length === 1 && shown[0]?.value.toLowerCase() === typed.trim().toLowerCase())
      shown = [];
    shown = shown.slice(0, SHOWN);
    const same = shown.length === this.shown.length && shown.every((v, i) => v === this.shown[i]);
    if (!same) {
      this.shown = shown;
      this.active = -1;
    }
    this.draw();
  }

  get open(): boolean {
    return !this.gone && this.shown.length > 0;
  }

  /** Down and Up: the next or previous value, through "none" at the ends. */
  move(dir: 1 | -1): boolean {
    if (!this.open || !this.engaged) return false;
    const n = this.shown.length;
    this.active = ((this.active + 1 + dir + n + 1) % (n + 1)) - 1;
    this.draw();
    return true;
  }

  /** Enter and Tab: the chosen value taken. False when nothing is chosen. */
  takeChosen(): boolean {
    if (!this.open || this.active < 0) return false;
    return this.take(this.active);
  }

  /** Escape: the list closed. False when it was not open. */
  escape(): boolean {
    if (!this.open) return false;
    this.dismissed = true;
    this.refresh(false);
    return true;
  }

  /** The value written in place of the cell's words (the part the caret is in): one undo step. */
  take(n: number): boolean {
    const v = this.shown[n];
    if (!v) return false;
    const { from, to } = this.part();
    // Right after a comma ("Red,|"), a space first, as the column's other cells write it.
    const space = this.offer.multi && from > 0 && this.cell.state.sliceDoc(from - 1, from) === ",";
    const insert = space ? ` ${v.value}` : v.value;
    this.cell.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      annotations: isolateHistory.of("full"),
      userEvent: "input.complete",
    });
    this.dismissed = true;
    this.refresh(false);
    return true;
  }

  private draw() {
    if (this.gone) return;
    // Nothing in the list changed (a key that only narrowed to the same values): no work at all.
    if (this.drawnShown === this.shown && this.drawnActive === this.active) return;
    this.drawnShown = this.shown;
    this.drawnActive = this.active;
    const el = this.el;
    const content = this.cell.contentDOM;
    if (!this.open) {
      el.hidden = true;
      content.removeAttribute("aria-controls");
      el.replaceChildren();
      content.setAttribute("aria-expanded", "false");
      content.removeAttribute("aria-activedescendant");
      return;
    }
    const rows = this.shown.map((v, i) => {
      const row = document.createElement("div");
      row.className = `tk-values-row${i === this.active ? " is-active" : ""}`;
      row.id = `${this.id}-${i}`;
      row.dataset.n = String(i);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", i === this.active ? "true" : "false");
      const name = document.createElement("span");
      // As a chip in the column's own tone, as the table draws it.
      name.className = "tk-values-name cm-tk-chip";
      name.dataset.tone = String(v.tone ?? 0);
      name.textContent = v.value;
      const count = document.createElement("span");
      count.className = "tk-values-count";
      count.textContent = String(v.count);
      count.setAttribute("aria-label", `used ${v.count} time${v.count === 1 ? "" : "s"}`);
      row.append(name, count);
      return row;
    });
    el.replaceChildren(...rows);
    el.hidden = false;
    content.setAttribute("aria-controls", this.id);
    content.setAttribute("aria-expanded", "true");
    if (this.active >= 0)
      content.setAttribute("aria-activedescendant", `${this.id}-${this.active}`);
    else content.removeAttribute("aria-activedescendant");
    this.placeSoon();
  }

  /** Placed in the next frame, never inside a key's own update (no layout forced while typing). */
  private placeSoon() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
    });
  }

  /** Under the cell, kept within the window; above it when there is no room below. */
  private place() {
    if (this.gone || this.el.hidden) return;
    if (!this.td.isConnected) return this.destroy();
    const a = this.td.getBoundingClientRect();
    this.el.style.minWidth = `${Math.max(120, a.width)}px`;
    const m = this.el.getBoundingClientRect();
    const left = Math.max(8, Math.min(a.left, window.innerWidth - m.width - 8));
    const below = a.bottom + 2;
    const top =
      below + m.height > window.innerHeight - 8 ? Math.max(8, a.top - m.height - 2) : below;
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  destroy() {
    if (this.gone) return;
    this.gone = true;
    this.shown = [];
    if (this.frame) cancelAnimationFrame(this.frame);
    window.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("resize", this.onScroll);
    this.el.remove();
    const content = this.cell.contentDOM;
    content.setAttribute("role", "textbox");
    for (const a of [
      "aria-autocomplete",
      "aria-controls",
      "aria-expanded",
      "aria-activedescendant",
    ])
      content.removeAttribute(a);
  }
}
