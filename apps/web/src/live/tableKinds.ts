// Smart tables, step 2 (docs/smart-table-plan.md, "1. Columns that know what they hold"): each
// column's kind, read by core from the cells' own words, drawn over the table the editor draws.
// Nothing is written and nothing is kept: the words stay the cell's own text, so a click, a
// selection, a copy and search see them as they are ("The words are the truth"). The only change
// to the note is a tick, which is the user's own: one change, one Cmd-Z.
//
// Drawn once when the table is drawn (Drawn.toDOM), never while a cell is typed in: an edited
// table stays drawn as it was until the cell is left, so a column never flips under the caret.
import { isolateHistory } from "@codemirror/commands";
import { type EditorState, Transaction } from "@codemirror/state";
import { type EditorView, type PluginValue, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import {
  type ColumnKind,
  cellOf,
  choiceTones,
  columnKinds,
  moneyParts,
  readNumber,
  readTable,
  type Table,
  tableCells,
  valueKey,
} from "../../../../packages/core/src/tables/index.ts";
import { pieceKnown } from "../api.ts";
import { control } from "./focus.ts";
import { heldTable, holdTable, maxRows } from "./tableCell.ts";
import { kindsSource } from "./tableKindsSource.ts";
import { rowOfTr, setViewKinds } from "./tableView.ts";

/** Kinds by the table's own text: a table drawn again unchanged is not read again. */
const read = new Map<string, ColumnKind[]>();
const READ_KEPT = 64;

/** The table a drawn box shows, read from the note where the box says it starts. */
function tableAtBox(state: EditorState, box: HTMLElement): Table | null {
  const from = Number(box.dataset.from);
  if (!Number.isFinite(from) || from > state.doc.length) return null;
  return readTable(state.doc, state.doc.lineAt(from).number);
}

/** Each column's kind for the table at the box; cached by the table's text. */
export function kindsAt(state: EditorState, table: Table): ColumnKind[] {
  const text = state.sliceDoc(table.from, table.to);
  const known = read.get(text);
  if (known) {
    read.delete(text);
    read.set(text, known);
    return known;
  }
  const kinds = columnKinds(tableCells(state.doc.toString(), table));
  read.set(text, kinds);
  if (read.size > READ_KEPT) read.delete(read.keys().next().value as string);
  return kinds;
}

/**
 * The kinds of the table starting at `tableFrom`, for the cell editor's values list and quick sums
 * (steps 3 and 4): read as a cell opens or cells are selected, never while keys come.
 */
kindsSource.get = (state, tableFrom) => {
  if (tableFrom > state.doc.length) return null;
  const table = readTable(state.doc, state.doc.lineAt(tableFrom).number);
  if (!table || table.body.length > maxRows()) return null;
  return kindsAt(state, table);
};

/** The kinds for a table's view (smart tables, step 5): sorting and Show only read them. */
setViewKinds((state, table) => (table.body.length > maxRows() ? null : kindsAt(state, table)));

// The bench forgets what was read before each opening, so it times a first opening every time.
(globalThis as { __pompomKindsForget?: () => void }).__pompomKindsForget = () => read.clear();

/** A table's delimiter row: dashes, colons and bars only, a bar among them. */
const DELIMITER = /^[\s>|:-]*-[\s>|:-]*$/;

/**
 * The note's tables the editor draws whose kinds are not read yet, in the note's order, leaving out
 * those read in this pass already (`done`, so a note of more tables than the cache keeps is read
 * once, not round and round) and the one the caret is in (a cell being typed in is read when it is
 * drawn again, never while keys may be waiting).
 */
function unread(state: EditorState, done: Set<string>): Table[] {
  const out: Table[] = [];
  const doc = state.doc;
  const caret = state.selection.main.head;
  for (let n = 2; n <= doc.lines; n++) {
    const text = doc.line(n).text;
    if (!text.includes("|") || !DELIMITER.test(text)) continue;
    const table = readTable(doc, n - 1);
    if (!table) continue;
    n = doc.lineAt(table.to).number;
    if (table.body.length > maxRows() || (caret >= table.from && caret <= table.to)) continue;
    const words = state.sliceDoc(table.from, table.to);
    if (!read.has(words) && !done.has(words)) out.push(table);
  }
  return out;
}

/** A read takes a few milliseconds: only an idle moment with at least this much left is used. */
const IDLE_ROOM = 8;

/**
 * Run when the browser is idle with room for a read; never forced by a timeout, so a read never
 * stands in front of a key (rule 15). Without idle callbacks, after the current task.
 */
const idle = (run: () => void): (() => void) => {
  if (typeof requestIdleCallback === "function") {
    let id = 0;
    const wait = (d: IdleDeadline) => {
      if (d.timeRemaining() < IDLE_ROOM) id = requestIdleCallback(wait);
      else run();
    };
    id = requestIdleCallback(wait);
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
};

/** After a change, the pause before the tables are read again: typing in a cell reads nothing. */
const READ_PAUSE = 600;

/**
 * Each table's kinds read ahead, one table per idle moment, while the note's drawing is on its way
 * from the server: the drawing then finds them read, and adds only its own few milliseconds
 * (docs/smart-table-plan.md, Speed: at most 5 ms added at 400 rows). A table drawn before its turn
 * is read as it is drawn, as before.
 */
class ReadAhead implements PluginValue {
  timer: ReturnType<typeof setTimeout> | null = null;
  cancel: (() => void) | null = null;
  /** The tables read in this pass, by their words; a change starts a new pass. */
  done = new Set<string>();
  constructor(readonly view: EditorView) {
    this.later(0);
  }
  update(u: ViewUpdate) {
    if (!u.docChanged) return;
    // A note opened or put back is read at once; the user's own typing, after a pause.
    const typed = u.transactions.some((t) => t.annotation(Transaction.userEvent) !== undefined);
    this.later(typed ? READ_PAUSE : 0);
  }
  later(pause: number) {
    if (this.timer) clearTimeout(this.timer);
    this.cancel?.();
    this.cancel = null;
    this.done.clear();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.next();
    }, pause);
  }
  next() {
    this.cancel = idle(() => {
      this.cancel = null;
      const { view } = this;
      if (!view.dom.isConnected || !pieceKnown("tables")) return;
      // Never while an input method composes: asked again once it has ended.
      if (view.composing || view.compositionStarted) return this.later(READ_PAUSE);
      const [table, ...rest] = unread(view.state, this.done);
      if (!table) return;
      const started = performance.now();
      this.done.add(view.state.sliceDoc(table.from, table.to));
      kindsAt(view.state, table);
      (globalThis as { __pompomKindsAhead?: number[] }).__pompomKindsAhead?.push(
        performance.now() - started,
      );
      if (rest.length) this.next();
    });
  }
  destroy() {
    if (this.timer) clearTimeout(this.timer);
    this.cancel?.();
  }
}
export const readKindsAhead = ViewPlugin.fromClass(ReadAhead);

const FIGURES = new Set(["number", "money", "percent"]);

/** The fraction's figures after the column's decimal mark, or -1 where the value is not a figure. */
function fractionOf(value: string, column: ColumnKind): number {
  const style = column.numberStyle;
  if (!style) return -1;
  const figure = column.kind === "money" ? moneyParts(value)?.number : value;
  if (!figure || !/\d$/.test(value.trim())) return -1;
  if (readNumber(figure, style) === null) return -1;
  const at = figure.lastIndexOf(style.decimal);
  return at < 0 ? 0 : figure.length - at - 1;
}

/** A figure, from 0 up, for a percent's bar; null where the cell is not one. */
export function percentOf(value: string, column: ColumnKind): number | null {
  if (!column.numberStyle || !value.endsWith("%")) return null;
  const n = readNumber(value.slice(0, -1), column.numberStyle);
  return n === null ? null : Number(n);
}

/** The cell's only child, when it is words alone: what a chip may wrap without changing them. */
function onlyText(cell: HTMLElement): Text | null {
  const nodes = cell.childNodes;
  return nodes.length === 1 && nodes[0]?.nodeType === Node.TEXT_NODE ? (nodes[0] as Text) : null;
}

/** A starting emoji, flag or sequence included; null if the words do not start with one. */
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function leadingEmoji(text: string): string | null {
  // Nothing below © starts an emoji: most cells are known at a glance (speed).
  if (!text || text.charCodeAt(0) < 0xa9) return null;
  const first = graphemes.segment(text)[Symbol.iterator]().next().value?.segment;
  return first && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(first) ? first : null;
}

/** A site's name from its address, without `www.`; null for what is not a web address. */
export function siteName(address: string): string | null {
  try {
    const url = new URL(address);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

const span = (className: string, text: string) => {
  const s = document.createElement("span");
  s.className = className;
  s.textContent = text;
  return s;
};

/** A choice cell's words as chips: each part its own, the commas kept as words but not shown. */
function chips(cell: HTMLElement, column: ColumnKind, tones: Map<string, number>, parts: string[]) {
  const text = onlyText(cell);
  if (!text) return;
  const words = text.data;
  // One value, the cell's words exactly: one chip, with nothing more to look at (speed).
  if (parts.length < 2) {
    const tone = tones.get(valueKey(words));
    if (tone === undefined || words !== words.trim()) return;
    // The cell's own words move into the chip: nothing is made but the chip (speed).
    const chip = made().chip.cloneNode(false) as HTMLElement;
    chip.setAttribute("data-tone", String(tone));
    cell.appendChild(chip).appendChild(text);
    cell.className += " is-choice";
    return;
  }
  const pieces = words.split(/(\s*,\s*)/);
  const out: Node[] = [];
  for (const [i, piece] of pieces.entries()) {
    if (i % 2 === 1) {
      out.push(span("cm-tk-sep", piece));
      continue;
    }
    const lead = /^\s*/.exec(piece)?.[0] ?? "";
    const trail = /\s*$/.exec(piece)?.[0] ?? "";
    const word = piece.slice(lead.length, piece.length - trail.length);
    if (lead) out.push(document.createTextNode(lead));
    const tone = tones.get(valueKey(word));
    if (word && tone !== undefined) {
      const chip = span("cm-tk-chip", word);
      chip.dataset.tone = String(tone);
      out.push(chip);
    } else out.push(document.createTextNode(word));
    if (trail) out.push(document.createTextNode(trail));
  }
  cell.replaceChildren(...out);
  cell.classList.add("is-choice");
  if (column.multiSelect) cell.classList.add("is-multi");
}

/** The emoji a first-column cell starts with, in a slot of its own width (in a link's label too). */
function emojiSlot(cell: HTMLElement) {
  const lead = cell.firstChild;
  const holder =
    lead instanceof HTMLElement && lead.matches("a, .link") ? lead : (cell as HTMLElement);
  const first = holder.firstChild;
  let slot: HTMLElement;
  if (first instanceof HTMLElement && first.classList.contains("pp-emoji")) {
    // Already drawn in the emoji fonts (with the emoji piece): that drawing takes the slot.
    if (!leadingEmoji(first.textContent ?? "")) return;
    slot = first;
    slot.classList.add("cm-tk-emoji");
  } else if (first?.nodeType === Node.TEXT_NODE) {
    const text = first as Text;
    const emoji = leadingEmoji(text.data);
    if (!emoji) return;
    text.splitText(emoji.length);
    slot = span("cm-tk-emoji", emoji);
    holder.replaceChild(slot, text);
  } else return;
  // The space after the emoji is the slot's gap now: kept as words, not shown twice.
  const rest = slot.nextSibling;
  if (rest?.nodeType === Node.TEXT_NODE && /^ /.test((rest as Text).data)) {
    (rest as Text).splitText(1);
    holder.replaceChild(span("cm-tk-sep", " "), rest);
  }
}

const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3.5 10.5h-.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';

/** The buttons, made once and copied: a 400-row table holds hundreds (speed, the 5 ms gate). */
let templates: {
  copy: HTMLButtonElement;
  tick: HTMLButtonElement;
  chip: HTMLSpanElement;
  hidden: HTMLSpanElement;
} | null = null;
function made() {
  if (templates) return templates;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "cm-tk-copy";
  copy.dataset.tooltip = "Copy";
  copy.innerHTML = COPY_ICON;
  const tick = document.createElement("button");
  tick.type = "button";
  tick.className = "cm-tk-tick";
  tick.setAttribute("role", "checkbox");
  const chip = document.createElement("span");
  chip.className = "cm-tk-chip";
  const hidden = document.createElement("span");
  hidden.className = "cm-tk-hidden";
  templates = { copy, tick, chip, hidden };
  return templates;
}

/**
 * The copy button: one per table, put in the identifier cell under the pointer (shown on the row's
 * hover, as the plan asks), not one in every cell: a 400-row table would hold hundreds.
 */
function copyInto(box: HTMLElement, cell: HTMLElement) {
  const own = box as HTMLElement & { copyButton?: HTMLButtonElement };
  if (!own.copyButton) own.copyButton = made().copy.cloneNode(true) as HTMLButtonElement;
  const button = own.copyButton;
  if (button.parentElement === cell || cell.querySelector(".cm-table-cell")) return;
  if (button.dataset.copied !== undefined) return;
  const value = (cell.textContent ?? "").trim();
  button.setAttribute("aria-label", `Copy ${value}`);
  button.dataset.value = value;
  cell.append(button);
}

const copyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
function copied(button: HTMLElement) {
  const say = (words: string) => {
    clearTimeout(copyTimers.get(button));
    button.dataset.copied = words;
    button.dataset.tooltip = words;
    copyTimers.set(
      button,
      setTimeout(() => {
        delete button.dataset.copied;
        button.dataset.tooltip = "Copy";
      }, 1400),
    );
  };
  const write = navigator.clipboard?.writeText(button.dataset.value ?? "");
  if (!write) return say("Could not copy");
  void write.then(
    () => say("Copied"),
    () => say("Could not copy"),
  );
}

/** The words a tick becomes, in the column's own style. */
export function ticked(now: string, style: ColumnKind["tickStyle"]): string | null {
  if (style === "symbols") return now === "✓" ? "✗" : now === "✗" ? "✓" : null;
  if (/^\[[xX]\]$/.test(now)) return "[ ]";
  return now === "[ ]" ? "[x]" : null;
}

/** A tick cell's box: ticking writes the cell's words in the column's style, as one undo step. */
function tickBox(
  readOnly: boolean,
  cell: HTMLElement,
  column: ColumnKind,
  on: boolean,
  row: string,
) {
  const button = made().tick.cloneNode(false) as HTMLButtonElement;
  button.setAttribute("aria-checked", String(on));
  // Named by its row, so a screen reader says what is done: "Done: Tea, checkbox, checked".
  button.setAttribute("aria-label", `${column.header || "Done"}: ${row || "this row"}`);
  if (readOnly) button.disabled = true;
  // The words stay, for copying and for the cell's editor; the box is what is seen. The cell's own
  // words move into the hidden span: nothing is made but the box and the span (speed).
  const text = onlyText(cell);
  if (text) {
    const hidden = made().hidden.cloneNode(false) as HTMLElement;
    hidden.appendChild(text);
    cell.append(button, hidden);
  } else cell.prepend(button);
  cell.className += " is-tick";
}

function tick(view: EditorView, box: HTMLElement, button: HTMLElement) {
  if (view.state.readOnly) return;
  const cell = button.closest<HTMLTableCellElement>("td");
  const tr = cell?.parentElement as HTMLTableRowElement | null;
  const tableEl = cell?.closest("table");
  const table = tableAtBox(view.state, box);
  if (!cell || !table || !tr || !tableEl) return;
  // The column's style is its header's, not each box's (speed: one attribute, not 400).
  const th = tableEl.tHead?.rows[0]?.cells[cell.cellIndex];
  const style = (th?.dataset.tickStyle ?? "brackets") as ColumnKind["tickStyle"];
  const found = cellOf(table, rowOfTr(tr), cell.cellIndex);
  if (!found || found.missing) return;
  const now = view.state.sliceDoc(found.cell.textFrom, found.cell.textTo);
  const next = ticked(now, style);
  // The note changed under the drawing: nothing is written over words that are not a tick.
  if (next === null) return;
  // The table stays drawn as it is until its fresh drawing comes (as while a cell is edited),
  // so a tick never shows the table's source for a moment, however long the table.
  const html = (box as HTMLElement & { drawnHtml?: string }).drawnHtml;
  const held = view.state.field(heldTable, false);
  view.dispatch({
    changes: { from: found.cell.textFrom, to: found.cell.textTo, insert: next },
    ...(html !== undefined && !held
      ? {
          effects: holdTable.of({
            from: table.from,
            to: table.to,
            html,
            shift: Number(box.dataset.shift),
            composing: false,
            editing: false,
          }),
        }
      : {}),
    // As a task's tick: no typing event, so the guard on drawn blocks lets it through; at rest
    // too, a step of its own in the history.
    annotations: [control.of(true), isolateHistory.of("full")],
  });
  // Shown at once, where the cell is still drawn; the fresh drawing that follows draws the same.
  if (!button.isConnected) return;
  const nowOn = next === "[x]" || next === "✓";
  button.setAttribute("aria-checked", String(nowOn));
  const hidden = cell.querySelector(".cm-tk-hidden");
  if (hidden) hidden.textContent = next;
  const count = th?.dataset.count?.match(/^(\d+) of (\d+)$/);
  if (th && count) th.dataset.count = `${Number(count[1]) + (nowOn ? 1 : -1)} of ${count[2]}`;
}

/**
 * The drawing's own buttons, answered by one listener on the table's box, in the capture phase so
 * the box's own handlers (a cell opened for typing, the cursor moved) never see the press.
 */
const listening = new WeakSet<HTMLElement>();
function listen(view: EditorView, box: HTMLElement) {
  if (listening.has(box)) return;
  listening.add(box);
  const own = (e: Event) =>
    (e.target as Element | null)?.closest?.<HTMLElement>(".cm-tk-copy, .cm-tk-tick") ?? null;
  box.addEventListener("mouseover", (e) => {
    const cell = (e.target as Element | null)?.closest?.<HTMLElement>("td.is-identifier");
    if (cell && box.contains(cell)) copyInto(box, cell);
  });
  box.addEventListener(
    "mousedown",
    (e) => {
      if (!own(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  box.addEventListener(
    "click",
    (e) => {
      const button = own(e);
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      if (button.matches(":disabled")) return;
      if (button.classList.contains("cm-tk-copy")) copied(button);
      else tick(view, box, button);
    },
    true,
  );
}

/**
 * Draw each column's kind over the table in `box`. Cells that do not fit their column are left as
 * they are; a column the writer aligned keeps its alignment.
 */
export function drawKinds(view: EditorView, box: HTMLElement) {
  // The consistency suite compares the editor's drawing with the plain render: kinds left out there,
  // as the countdown is.
  if ((globalThis as { __pompomPlainTables?: boolean }).__pompomPlainTables) return;
  const tableEl = box.querySelector("table");
  if (!tableEl) return;
  const table = tableAtBox(view.state, box);
  // Over the editor's limit the table opens as text, and gets none of this (plan, Speed).
  if (!table || table.body.length > maxRows()) return;
  const started = performance.now();
  const kinds = kindsAt(view.state, table);
  (globalThis as { __pompomKindsRead?: number[] }).__pompomKindsRead?.push(
    performance.now() - started,
  );
  const head = tableEl.tHead?.rows[0];
  const body = Array.from(tableEl.tBodies).flatMap((b) => Array.from(b.rows));
  // The drawing and the note disagree (an old drawing): draw nothing rather than the wrong cells.
  if (!head || head.cells.length !== kinds.length || body.length !== table.body.length) return;
  listen(view, box);
  const readOnly = view.state.readOnly;
  /** Each row's name, its first cell's words, for what a screen reader says of its tick. */
  const column0 = kinds[0]?.cells.map((c) => c.value) ?? [];
  for (const column of kinds) {
    const th = head.cells[column.column];
    if (!th) continue;
    const figures = FIGURES.has(column.kind);
    const writerAligned = column.align !== null;
    const cells = body.map((tr) => tr.cells[column.column]);
    if (column.column === 0) for (const cell of cells) if (cell) emojiSlot(cell);
    if (column.kind === "text" || column.kind === "date") continue;
    if (figures && !writerAligned) th.classList.add("cm-tk-end");
    const tones = new Map(choiceTones(column).map((t) => [t.key, t.tone]));
    // Each figure's fraction read once, for the widest and for its own pad.
    const fractions = figures
      ? column.cells.map((c) => (c.fits ? fractionOf(c.value, column) : -1))
      : [];
    const widest = Math.max(0, ...fractions);
    // A tick's class comes with its box (tickBox): a marked tick has none.
    const classes =
      column.kind === "tick"
        ? " cm-tk"
        : figures && !writerAligned
          ? ` cm-tk is-${column.kind} cm-tk-end`
          : ` cm-tk is-${column.kind}`;
    let done = 0;
    let ticks = 0;
    column.cells.forEach((kc, row) => {
      const cell = cells[row];
      if (!cell || !kc.fits) return;
      // One class change per cell, as words (speed: thousands of cells at 400 rows).
      cell.className += classes;
      switch (column.kind) {
        case "number":
        case "money":
        case "percent": {
          const own = fractions[row] ?? -1;
          // Lined up on the decimal point: the missing figures kept as an unseen pad after them.
          if (own >= 0 && own < widest && !writerAligned && column.kind !== "percent")
            cell.dataset.pad = `${own === 0 ? (column.numberStyle?.decimal ?? ".") : ""}${"0".repeat(widest - own)}`;
          if (column.kind === "percent") {
            const p = percentOf(kc.value, column);
            if (p !== null)
              cell.style.setProperty("--tk-percent", `${Math.min(100, Math.max(0, p))}%`);
          }
          break;
        }
        case "tick": {
          ticks++;
          const on = /^(?:\[[xX]\]|✓)$/.test(kc.value);
          if (on) done++;
          // A tick written with marks around it (`**[x]**`) is counted, but its words are not a
          // plain tick to rewrite: no box that would do nothing.
          if (ticked(kc.source.trim(), column.tickStyle) === null || !onlyText(cell)) break;
          tickBox(readOnly, cell, column, on, column0[row] ?? "");
          break;
        }
        case "choice":
          chips(cell, column, tones, kc.parts);
          break;
        case "identifier":
          // Its copy button comes with the pointer (copyInto).
          break;
        case "web": {
          const link = cell.querySelector<HTMLAnchorElement>("a.external");
          const site =
            link && link.textContent === link.getAttribute("href") && siteName(link.href);
          if (link && site) {
            link.dataset.site = site;
            link.classList.add("cm-tk-site");
            // Read once, by the name shown; the address stays the link's words for copying.
            link.setAttribute("aria-label", site);
            link.replaceChildren(span("cm-tk-hidden", link.textContent ?? ""));
          }
          break;
        }
        case "note":
        case "tags":
          break;
      }
    });
    if (column.kind === "tick" && ticks) {
      th.dataset.count = `${done} of ${ticks}`;
      th.dataset.tickStyle = column.tickStyle ?? "brackets";
    }
  }
  // What the drawing costs, for `pnpm bench:tables` (the 5 ms gate at 400 rows).
  (globalThis as { __pompomKindsTimes?: number[] }).__pompomKindsTimes?.push(
    performance.now() - started,
  );
}
