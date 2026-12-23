// Smart tables, step 6 (docs/smart-table-plan.md, "6. Add a row from anywhere"): + New row opens a
// row of fields under the table, one per column and as wide as it: a field with a small calendar for
// a date column, the column's own values offered for a choice column, a box for a tick column, a
// field for the rest. Add writes the row once, through core's `table row add`, in its place when the
// table is in order and otherwise at its foot, and says where it went ("Added in Renewal date order
// · Show"). Escape leaves nothing written. The row of fields is never part of the note: nothing is
// written until Add, and the whole row is one undo step.
//
// The fields are small editors of their own, so input methods, the values list (tableValues.ts) and
// the keys behave as in a cell. The open row is kept by the note's editor, not by the drawing, so a
// table drawn again (a change elsewhere in the note) gets it back with its words.
import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { ChangeSet, EditorSelection, EditorState, Text } from "@codemirror/state";
import { EditorView, keymap, placeholder, type ViewUpdate } from "@codemirror/view";
import {
  type ColumnKind,
  cellDate,
  choiceTones,
  columnValues,
  dateLike,
  readTable,
} from "../../../../packages/core/src/tables/index.ts";
import { call } from "../api.ts";
import { announce } from "./assist.ts";
import { control, focusOwner, isResting } from "./resting.ts";
import { spellNote } from "./spelling.ts";
import { fromCell } from "./stay.ts";
import { drawingInStep, heldTable, holdTable } from "./tableCell.ts";
import { kindsSource } from "./tableKindsSource.ts";
import { type PinyinAsk, ValuesList } from "./tableValues.ts";
import { setTableView, trOf, viewAt } from "./tableView.ts";

/** Said when the note is held (a save from elsewhere being taken in). */
const HELD = "Held while the note changes";
const EMPTY = "Type in a field to add a row";

interface Field {
  /** Zero-based column. */
  col: number;
  kind: ColumnKind["kind"] | "text";
  wrap: HTMLElement;
  /** A small editor, or a tick's box. */
  editor: EditorView | null;
  tick: HTMLButtonElement | null;
  values: ValuesList | null;
}

/** What a row of fields holds, kept when its fields are made again. */
export interface RowState {
  words: string[];
  ticks: boolean[];
  focus: number;
}

/**
 * Where a row of fields lives: under a table in the note (here), or under the command bar ("Add to
 * …", BarAddRow.tsx). The host knows the columns and writes the row; the fields are the same.
 */
export interface RowHost {
  /** The columns' kinds as they are now. */
  kinds(): ColumnKind[];
  /** Where the values list asks core for a value's Pinyin, if anywhere. */
  ask(col: number): PinyinAsk | null;
  /** Writes the row; what to say under the fields if it was not written. */
  submit(cells: string[]): Promise<string | undefined>;
  /** Escape or Cancel: the row of fields taken away, nothing written. */
  cancelled(): void;
  /** Placed in the page. */
  mount(el: HTMLElement): void;
  /** The table drawn above the fields, so each field is as wide as its column; none in the bar. */
  table(): HTMLTableElement | null;
}

/** The open row of fields, one per note's editor at most. */
interface Open extends RowState {
  from: number;
  panel: NewRow | null;
}
const opened = new WeakMap<EditorView, Open>();

const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The column's latest written date, so a picked day is written in the same form. */
function dateSample(column: ColumnKind | undefined): string | undefined {
  if (!column) return undefined;
  for (let i = column.cells.length - 1; i >= 0; i--) {
    const w = column.cells[i]?.value ?? "";
    if (cellDate(w)) return w;
  }
  return undefined;
}

/** The words a tick writes in the column's own style. */
function tickWords(on: boolean, style: ColumnKind["tickStyle"]): string {
  if (style === "symbols") return on ? "✓" : "✗";
  return on ? "[x]" : "[ ]";
}

/**
 * + New row on the table starting at `from`: the row of fields opened under it. Without its box
 * (the table being drawn afresh, as after its menu closed a cell), the row opens when it is drawn.
 */
export function openNewRow(view: EditorView, box: HTMLElement | null, from: number) {
  const state = view.state;
  const table = readTable(state.doc, state.doc.lineAt(Math.min(from, state.doc.length)).number);
  if (!table || table.depth !== 0) return;
  if (state.readOnly && !isResting(state)) {
    if (box) sayUnder(box, HELD);
    else announce(HELD);
    return;
  }
  const was = opened.get(view);
  if (was?.panel && was.from === from) {
    was.panel.focusField(0);
    return;
  }
  was?.panel?.close(false);
  const open: Open = {
    from,
    words: Array(table.columns).fill(""),
    ticks: Array(table.columns).fill(false),
    focus: 0,
    panel: null,
  };
  opened.set(view, open);
  if (!box?.isConnected) return;
  open.panel = new NewRow(noteHost(view, box, open), table.columns, open);
  open.panel.focusField(0);
}

/** The note's editor's part: the open row follows its table through changes, and is drawn again. */
export function newRowParts() {
  return EditorView.updateListener.of((u: ViewUpdate) => {
    const pending = toSay.get(u.view);
    if (pending) {
      if (u.docChanged) pending.from = u.changes.mapPos(pending.from, -1);
      const at = pending.from;
      requestAnimationFrame(() => {
        const box = u.view.contentDOM.querySelector<HTMLElement>(
          `.cm-lp-drawn-table[data-from="${at}"]`,
        );
        if (box) sayAddedIn(u.view, box);
      });
    }
    const open = opened.get(u.view);
    if (!open) return;
    if (u.docChanged) open.from = u.changes.mapPos(open.from, 1);
    const box = u.view.contentDOM.querySelector<HTMLElement>(
      `.cm-lp-drawn-table[data-from="${open.from}"]`,
    );
    // Its table went (deleted, or no longer a table): the row of fields goes with it, nothing
    // having been written.
    const table = readTable(
      u.state.doc,
      u.state.doc.lineAt(Math.min(open.from, u.state.doc.length)).number,
    );
    if (!table || table.from !== open.from) {
      open.panel?.close(false);
      opened.delete(u.view);
      return;
    }
    if (box) newRowDrawn(u.view, box);
    else open.panel?.place();
  });
}

/**
 * A table's box drawn (the handles' attach, and after each change): when it is the open row's
 * table drawn afresh, the same row of fields goes under it, its words and focus kept.
 */
export function newRowDrawn(view: EditorView, box: HTMLElement) {
  sayAddedIn(view, box);
  const open = opened.get(view);
  if (!open || Number(box.dataset.from) !== open.from) return;
  if (!open.panel) {
    // Opened while its table was being drawn: here now.
    const state = view.state;
    const table = readTable(
      state.doc,
      state.doc.lineAt(Math.min(open.from, state.doc.length)).number,
    );
    if (!table || table.from !== open.from) return;
    open.panel = new NewRow(noteHost(view, box, open), table.columns, open);
    open.panel.focusField(open.focus);
    return;
  }
  if (open.panel.el.parentElement === box) {
    open.panel.place();
    return;
  }
  const state = view.state;
  const table = readTable(
    state.doc,
    state.doc.lineAt(Math.min(open.from, state.doc.length)).number,
  );
  if (!table || table.from !== open.from) return;
  const focused = open.panel.focusedField();
  open.panel.close(false, true);
  open.panel = new NewRow(noteHost(view, box, open), table.columns, open);
  if (focused >= 0) open.panel.focusField(focused);
}

/** A row of fields, one per column, with Add and Cancel: the same under a table and under the bar. */
export class NewRow {
  readonly el: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly fields: Field[] = [];
  private readonly add: HTMLButtonElement;
  private picker: DatePicker | null = null;
  private composing = false;
  private busy = false;
  private readonly onScroll = () => this.place();
  private readonly resize: ResizeObserver;

  constructor(
    readonly host: RowHost,
    columns: number,
    readonly open: RowState,
  ) {
    const kinds = host.kinds();
    const el = document.createElement("div");
    el.className = "cm-table-newrow";
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", "New row");
    // Its keys are its own: the note's keys at rest (restKeys.ts) leave them alone.
    el.dataset.ownKeys = "";
    // Presses here belong to the row of fields, never to the note's editor beneath.
    el.addEventListener("mousedown", (e) => e.stopPropagation());
    const strip = document.createElement("div");
    strip.className = "cm-table-newrow-fields";
    el.append(strip);
    this.strip = strip;
    const headers = Array.from(
      { length: columns },
      (_, i) => kinds[i]?.header || `Column ${i + 1}`,
    );
    for (let col = 0; col < columns; col++)
      this.fields.push(this.field(col, kinds[col], headers[col] as string));
    const actions = document.createElement("div");
    actions.className = "cm-table-newrow-actions";
    const add = document.createElement("button");
    add.type = "button";
    add.className = "cm-table-newrow-add";
    add.textContent = "Add";
    add.addEventListener("click", () => void this.submit());
    add.addEventListener("keydown", (e) => this.buttonKey(e));
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "cm-table-newrow-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => this.close(true));
    cancel.addEventListener("keydown", (e) => this.buttonKey(e));
    const hint = document.createElement("span");
    hint.className = "cm-table-newrow-hint";
    hint.textContent = "Enter adds · Esc cancels";
    actions.append(add, cancel, hint);
    el.append(actions);
    this.add = add;
    this.el = el;
    host.mount(el);
    this.table()?.addEventListener("scroll", this.onScroll, { passive: true });
    this.resize = new ResizeObserver(() => this.place());
    const t = this.table();
    if (t) this.resize.observe(t);
    this.place();
  }

  table(): HTMLTableElement | null {
    return this.host.table();
  }

  private field(col: number, column: ColumnKind | undefined, header: string): Field {
    const kind = column?.kind ?? "text";
    const wrap = document.createElement("div");
    wrap.className = `cm-table-newrow-field is-${kind}`;
    wrap.dataset.col = String(col);
    // Its column's name, shown where no table header stands above it (Add to … in the bar).
    const label = document.createElement("span");
    label.className = "cm-table-newrow-label";
    label.setAttribute("aria-hidden", "true");
    label.textContent = header;
    wrap.append(label);
    this.strip.append(wrap);
    const f: Field = { col, kind, wrap, editor: null, tick: null, values: null };
    if (kind === "tick") {
      const tick = document.createElement("button");
      tick.type = "button";
      tick.className = "cm-table-newrow-tick";
      tick.setAttribute("role", "checkbox");
      tick.setAttribute("aria-label", header);
      const set = (on: boolean) => {
        this.open.ticks[col] = on;
        tick.setAttribute("aria-checked", String(on));
      };
      set(this.open.ticks[col] ?? false);
      tick.addEventListener("click", () => set(!this.open.ticks[col]));
      tick.addEventListener("keydown", (e) => this.fieldKey(e, f));
      tick.addEventListener("focus", () => {
        this.open.focus = col;
      });
      wrap.append(tick);
      f.tick = tick;
      return f;
    }
    const words = this.open.words[col] ?? "";
    const editor = new EditorView({
      parent: wrap,
      state: EditorState.create({
        doc: words,
        selection: EditorSelection.cursor(words.length),
        extensions: [
          placeholder(header),
          history(),
          // One line: a line break typed or pasted becomes a space, as core writes it.
          EditorState.transactionFilter.of((tr) =>
            tr.docChanged && tr.newDoc.lines > 1
              ? [
                  tr,
                  {
                    changes: {
                      from: 0,
                      to: tr.newDoc.length,
                      insert: tr.newDoc.toString().replace(/\s*\n\s*/g, " "),
                    },
                    sequential: true,
                  },
                ]
              : tr,
          ),
          EditorView.contentAttributes.of({
            "aria-label": header,
            spellcheck: kind === "text" ? "true" : "false",
            autocorrect: "off",
          }),
          keymap.of(this.keys(f)),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) this.open.words[col] = u.state.doc.toString();
            if (u.docChanged || u.selectionSet) f.values?.refresh(u.docChanged);
          }),
          EditorView.domEventHandlers({
            // At once, on the focus event: CodeMirror tells its own focus a moment later, after a
            // key typed straight away, and the list would miss that key.
            focus: () => {
              this.open.focus = col;
              if (!f.values) f.values = this.offer(f, column);
              return false;
            },
            compositionstart: () => {
              this.composing = true;
              return false;
            },
            compositionend: () => {
              this.composing = false;
              setTimeout(() => f.values?.refresh(false), 0);
              return false;
            },
            blur: () => {
              setTimeout(() => {
                if (!this.el.contains(document.activeElement)) {
                  f.values?.destroy();
                  f.values = null;
                }
              }, 0);
              return false;
            },
          }),
          EditorView.theme({
            "&": { background: "transparent", font: "inherit", color: "inherit" },
            "&.cm-focused": { outline: "none" },
            ".cm-content": { padding: "0", fontFamily: "inherit", caretColor: "var(--ink)" },
            ".cm-line": { padding: "0" },
            ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "hidden" },
            ".cm-placeholder": { color: "var(--muted-2)" },
          }),
        ],
      }),
    });
    f.editor = editor;
    if (kind === "date") {
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "cm-table-newrow-pick";
      pick.tabIndex = -1;
      pick.setAttribute("aria-label", `Pick a day for ${header}`);
      pick.dataset.tooltip = "Pick a day";
      pick.addEventListener("mousedown", (e) => e.preventDefault());
      pick.addEventListener("click", () => this.togglePicker(f, column));
      wrap.append(pick);
    }
    return f;
  }

  /** The column's values under a choice column's field, as in its cells. */
  private offer(f: Field, column: ColumnKind | undefined): ValuesList | null {
    if (!column || column.kind !== "choice" || !f.editor) return null;
    const tones = new Map(choiceTones(column).map((t) => [t.key, t.tone]));
    const values = columnValues(column).map((v) => ({
      value: v.value,
      count: v.count,
      tone: tones.get(v.key) ?? 0,
    }));
    if (!values.length) return null;
    const ask = this.host.ask(f.col);
    return new ValuesList({ values, multi: column.multiSelect }, f.wrap, f.editor, ask);
  }

  private keys(f: Field) {
    const guard = (run: () => boolean) => (v: EditorView) =>
      v.composing || this.composing ? false : run();
    return [
      {
        key: "Enter",
        run: guard(
          () =>
            this.pickerKey("Enter") ||
            (f.values?.takeChosen() ?? false) ||
            (void this.submit(), true),
        ),
      },
      {
        key: "Escape",
        run: guard(
          () =>
            this.pickerKey("Escape") || (f.values?.escape() ?? false) || (this.close(true), true),
        ),
      },
      { key: "Tab", run: guard(() => (f.values?.takeChosen(), this.step(f.col, 1))) },
      { key: "Shift-Tab", run: guard(() => this.step(f.col, -1)) },
      {
        key: "ArrowDown",
        run: guard(
          () =>
            this.pickerKey("ArrowDown") || (f.values?.move(1) ?? false) || this.openPickerFrom(f),
        ),
      },
      {
        key: "ArrowUp",
        run: guard(() => this.pickerKey("ArrowUp") || (f.values?.move(-1) ?? false)),
      },
      { key: "ArrowLeft", run: guard(() => this.pickerKey("ArrowLeft")) },
      { key: "ArrowRight", run: guard(() => this.pickerKey("ArrowRight")) },
    ];
  }

  /** A tick's box, or a button: the row's own keys. */
  private fieldKey(e: KeyboardEvent, f: Field) {
    if (e.key === "Enter") {
      e.preventDefault();
      void this.submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.close(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
      this.step(f.col, e.shiftKey ? -1 : 1);
    }
  }

  private buttonKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      this.close(true);
    } else if (e.key === "Tab" && !e.shiftKey && e.target !== this.add) {
      // Past Cancel, round to the first field: never out into the note while the row is open.
      e.preventDefault();
      this.focusField(0);
    } else if (e.key === "Tab" && e.shiftKey && e.target === this.add) {
      e.preventDefault();
      this.focusField(this.fields.length - 1);
    }
  }

  /** Tab and Shift-Tab: the next field, then Add; never out into the note. */
  private step(col: number, dir: 1 | -1): boolean {
    this.picker?.close();
    const next = col + dir;
    if (next >= this.fields.length) this.add.focus();
    else if (next >= 0) this.focusField(next);
    return true;
  }

  focusField(col: number) {
    const f = this.fields[Math.max(0, Math.min(col, this.fields.length - 1))];
    if (!f) return;
    if (f.editor) f.editor.focus();
    else f.tick?.focus();
    f.wrap.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  focusedField(): number {
    const i = this.fields.findIndex(
      (f) => f.editor?.hasFocus || (f.tick !== null && document.activeElement === f.tick),
    );
    return i;
  }

  // -- The calendar of a date field -------------------------------------------------------------

  private togglePicker(f: Field, column: ColumnKind | undefined) {
    if (this.picker?.field === f) {
      this.picker.close();
      return;
    }
    this.picker?.close();
    f.values?.destroy();
    f.values = null;
    const typed = cellDate(f.editor?.state.doc.toString() ?? "");
    this.picker = new DatePicker(f, typed, (day) => {
      const words = dateLike(day, dateSample(column));
      f.editor?.dispatch({
        changes: { from: 0, to: f.editor.state.doc.length, insert: words },
        selection: { anchor: words.length },
      });
      this.picker?.close();
      f.editor?.focus();
    });
    this.picker.onClose = () => {
      this.picker = null;
    };
    f.editor?.focus();
  }

  /** Down in a date field opens its calendar. */
  private openPickerFrom(f: Field): boolean {
    if (f.kind !== "date" || this.picker) return false;
    const column = this.host.kinds()[f.col];
    this.togglePicker(f, column);
    return true;
  }

  private pickerKey(key: string): boolean {
    return this.picker?.key(key) ?? false;
  }

  // -- Writing ------------------------------------------------------------------------------------

  /** Each field's words as core takes them, `column=value` by the column's place. */
  private cells(): string[] {
    const kinds = this.host.kinds();
    const out: string[] = [];
    // An unticked box is written as its column writes one ("[ ]", "✗") when the column has any,
    // so the new row looks like its neighbours; never on its own, which would be an empty row.
    const unticked: string[] = [];
    for (const f of this.fields) {
      let words: string;
      if (f.tick) {
        const style = kinds[f.col]?.tickStyle;
        if (!this.open.ticks[f.col]) {
          const off = tickWords(false, style);
          if (kinds[f.col]?.cells.some((c) => c.value.trim() === off))
            unticked.push(`${f.col + 1}=${off}`);
          continue;
        }
        words = tickWords(true, style);
      } else {
        words = (f.editor?.state.doc.toString() ?? "").trim();
        // A date typed in any form read is written in the column's own.
        const day = f.kind === "date" ? cellDate(words) : null;
        if (day) words = dateLike(day, dateSample(kinds[f.col]));
      }
      if (words) out.push(`${f.col + 1}=${words}`);
    }
    return out.length ? [...out, ...unticked] : out;
  }

  async submit() {
    if (this.busy) return;
    const cells = this.cells();
    if (!cells.length) {
      this.sayHere(EMPTY);
      return;
    }
    this.busy = true;
    this.add.disabled = true;
    try {
      const problem = await this.host.submit(cells);
      if (problem) this.sayHere(problem);
    } catch (error) {
      this.sayHere((error as Error).message || "Could not add the row");
    } finally {
      this.busy = false;
      this.add.disabled = false;
    }
  }

  sayHere(text: string) {
    announce(text);
    let line = this.el.querySelector<HTMLElement>(".cm-table-newrow-said");
    if (!line) {
      line = document.createElement("span");
      line.className = "cm-table-newrow-said";
      line.setAttribute("aria-hidden", "true");
      this.el.querySelector(".cm-table-newrow-actions")?.append(line);
    }
    line.textContent = text;
  }

  // -- Placing ------------------------------------------------------------------------------------

  /** Each field as wide as its column, and moved with the table when it scrolls sideways. */
  place() {
    const t = this.table();
    if (!t || !this.el.isConnected) return;
    const head = t.rows[0];
    if (!head) return;
    const left = t.getBoundingClientRect().left;
    const cells = Array.from(head.cells);
    const firstLeft = cells[0]?.getBoundingClientRect().left ?? left;
    this.strip.style.transform = `translateX(${firstLeft - left}px)`;
    // The fields set as the table's cells are: their size and their words' inset (rule 13).
    const cell = t.tBodies[0]?.rows[0]?.cells[0] ?? cells[0];
    if (cell) {
      const cs = getComputedStyle(cell);
      this.el.style.setProperty("--newrow-size", cs.fontSize);
      this.el.style.setProperty(
        "--newrow-pad",
        `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
      );
    }
    for (const f of this.fields) {
      const c = cells[f.col];
      if (c) f.wrap.style.width = `${c.getBoundingClientRect().width}px`;
    }
    for (const f of this.fields) f.values?.refresh(false);
    this.picker?.place();
  }

  /** Taken away; `cancelled` says so, and the host gives the focus back. */
  close(cancelled: boolean, redraw = false) {
    this.picker?.close();
    for (const f of this.fields) {
      f.values?.destroy();
      f.editor?.destroy();
    }
    this.resize.disconnect();
    this.table()?.removeEventListener("scroll", this.onScroll);
    this.el.parentElement?.classList.remove("has-newrow");
    this.el.remove();
    if (redraw) return;
    if (cancelled) {
      announce("New row cancelled");
      this.host.cancelled();
    }
  }
}

/** The note's host: the fields under the table at `open.from`, written into the note's own text. */
function noteHost(view: EditorView, box: HTMLElement, open: Open): RowHost {
  const tableNow = () => {
    const doc = view.state.doc;
    return readTable(doc, doc.lineAt(Math.min(open.from, doc.length)).number);
  };
  return {
    kinds: () => kindsSource.get?.(view.state, open.from) ?? [],
    ask: (col) => {
      const state = view.state;
      const note = state.facet(spellNote)();
      return note
        ? {
            note,
            text: state.doc.toString(),
            line: state.doc.lineAt(Math.min(open.from, state.doc.length)).number,
            column: col + 1,
          }
        : null;
    },
    mount: (el) => {
      // After the table and its view's line, before the quiet line under it.
      box.insertBefore(el, box.querySelector(":scope > .cm-table-say"));
      box.classList.add("has-newrow");
    },
    table: () => box.querySelector("table"),
    cancelled: () => {
      if (opened.get(view) === open) opened.delete(view);
      giveBack(view);
    },
    submit: async (cells) => {
      const state = view.state;
      if (state.readOnly && !isResting(state)) return HELD;
      const doc = state.doc;
      const table = tableNow();
      if (!table || table.depth !== 0) return undefined;
      const r = await call<{
        changes: { from: number; to: number; insert: string }[];
        row?: number;
        placed?: "in order" | "at the foot";
        by?: string;
      }>("table row add", {
        note: state.facet(spellNote)(),
        line: doc.lineAt(table.from).number,
        text: doc.toString(),
        cells,
      });
      const now = view.state;
      // The note changed while core worked: nothing written, the words kept to Add again.
      if (now.doc !== doc) return "The table changed; press Add again";
      if (now.readOnly && !isResting(now)) return HELD;
      if (!r.changes.length) return undefined;
      // Core's changes on the note's text with "\n" breaks, as tableCell.ts's coreChanges.
      const changes = ChangeSet.of(
        r.changes.map((c) => ({ from: c.from, to: c.to, insert: Text.of(c.insert.split("\n")) })),
        doc.length,
      );
      // Let go first, so the table drawn again for the row does not make these fields again.
      if (opened.get(view) === open) opened.delete(view);
      // The table's drawing held until the fresh one comes, as a cell editor's action holds it,
      // rather than its source shown meanwhile (rules 13 and 15).
      const html = (box as HTMLElement & { drawnHtml?: string }).drawnHtml;
      const hold =
        now.field(heldTable, false) || html === undefined || !box.isConnected
          ? []
          : [
              holdTable.of({
                from: changes.mapPos(table.from, -1),
                to: changes.mapPos(table.to, 1),
                html,
                shift: Number(box.dataset.shift),
                composing: false,
                editing: false,
              }),
            ];
      view.dispatch({
        changes,
        effects: hold,
        annotations: [fromCell.of(true), control.of(true), isolateHistory.of("full")],
        userEvent: "input",
        scrollIntoView: false,
      });
      if (view.state.doc === now.doc) {
        opened.set(view, open);
        return HELD;
      }
      drawingInStep(
        view,
        box,
        [table.header, ...table.body].map((r) => state.sliceDoc(r.from, r.to)),
      );
      const from = changes.mapPos(table.from, -1);
      open.panel?.close(false);
      giveBack(view);
      sayAdded(view, from, addedWords(r), r.row ?? 0);
      return undefined;
    },
  };
}

/** Where core put the row, in the words said after it. */
export function addedWords(r: { placed?: "in order" | "at the foot"; by?: string }): string {
  return r.placed === "in order" && r.by
    ? `Added in ${r.by} order`
    : "Added at the foot of the table";
}

/**
 * The focus back to the note: to its column at rest, so the table stays drawn and the note stays at
 * rest (focusing the editor would start writing, with the caret in the table's source); into the
 * words while writing.
 */
function giveBack(view: EditorView) {
  if (isResting(view.state)) focusOwner(view);
  else view.focus();
}

/** What is to be said under a table once it is drawn again after its row was added. */
const toSay = new WeakMap<EditorView, { from: number; said: string; row: number }>();

/**
 * "Added in Renewal date order · Show" under the table; Show brings the row into view. The table is
 * drawn afresh for its new row a moment later, so the line waits for that drawing (newRowDrawn).
 */
function sayAdded(view: EditorView, from: number, said: string, row: number) {
  announce(said);
  toSay.set(view, { from, said, row });
  requestAnimationFrame(() => {
    const box = view.contentDOM.querySelector<HTMLElement>(
      `.cm-lp-drawn-table[data-from="${from}"]`,
    );
    if (box) sayAddedIn(view, box);
  });
}

function sayAddedIn(view: EditorView, box: HTMLElement) {
  const pending = toSay.get(view);
  if (!pending || Number(box.dataset.from) !== pending.from) return;
  // The drawing from before the row is held until the fresh one comes: the line waits for that.
  const held = view.state.field(heldTable, false);
  if (held && held.from <= pending.from && held.to >= pending.from) return;
  toSay.delete(view);
  const { from, said, row } = pending;
  let line = box.querySelector<HTMLElement>(":scope > .cm-table-say");
  if (!line) {
    line = document.createElement("p");
    line.className = "cm-table-say";
    box.appendChild(line);
  }
  line.textContent = `${said} · `;
  const show = document.createElement("button");
  show.type = "button";
  show.className = "cm-table-say-show";
  show.textContent = "Show";
  show.addEventListener("mousedown", (e) => e.preventDefault());
  show.addEventListener("click", () => showRow(view, from, row));
  line.append(show);
  const timer = Number(line.dataset.timer);
  if (timer) clearTimeout(timer);
  const shown = line;
  shown.dataset.timer = String(
    setTimeout(() => {
      if (shown.contains(document.activeElement)) return;
      shown.remove();
    }, 8000),
  );
}

/** The added row brought into view and marked a moment; shown first if a view hides it. */
function showRow(view: EditorView, from: number, row: number) {
  const v = viewAt(view.state, from);
  if (v && (v.only || v.hidden.length))
    view.dispatch({ effects: setTableView.of({ from, view: { ...v, only: null, hidden: [] } }) });
  requestAnimationFrame(() => {
    const t = view.contentDOM.querySelector<HTMLTableElement>(
      `.cm-lp-drawn-table[data-from="${from}"] table`,
    );
    const tr = t ? trOf(t, row) : undefined;
    if (!tr) return;
    tr.scrollIntoView({ block: "nearest" });
    for (const c of Array.from(tr.cells)) {
      c.classList.add("cm-table-landed");
      c.addEventListener("animationend", () => c.classList.remove("cm-table-landed"), {
        once: true,
      });
    }
  });
}

function sayUnder(box: HTMLElement, text: string) {
  announce(text);
  let line = box.querySelector<HTMLElement>(":scope > .cm-table-say");
  if (!line) {
    line = document.createElement("p");
    line.className = "cm-table-say";
    box.appendChild(line);
  }
  line.textContent = text;
}

// ---------------------------------------------------------------------------------------------
// A small month to pick a day from, under a date field: arrows move a day or a week, Page keys a
// month, Enter takes the day, Escape closes it. Today is marked; the day already typed is chosen.

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

class DatePicker {
  readonly el: HTMLElement;
  private day: Date;
  onClose: () => void = () => {};
  private readonly onScroll = () => this.place();

  constructor(
    readonly field: Field,
    typed: string | null,
    readonly pick: (day: string) => void,
  ) {
    this.day = typed ? new Date(`${typed}T12:00:00`) : new Date();
    const el = document.createElement("div");
    el.className = "tk-datepick";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Pick a day");
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-day], [data-step]");
      if (!b) return;
      if (b.dataset.day) this.pick(b.dataset.day);
      else this.moveMonths(Number(b.dataset.step));
    });
    document.body.append(el);
    this.el = el;
    window.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("resize", this.onScroll);
    this.draw();
    this.place();
  }

  private moveMonths(n: number) {
    const d = new Date(this.day);
    const want = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(want, last));
    this.day = d;
    this.draw();
  }

  key(key: string): boolean {
    const step: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (key in step) {
      const d = new Date(this.day);
      d.setDate(d.getDate() + (step[key] as number));
      this.day = d;
      this.draw();
      return true;
    }
    if (key === "PageUp" || key === "PageDown") {
      this.moveMonths(key === "PageUp" ? -1 : 1);
      return true;
    }
    if (key === "Enter") {
      this.pick(isoOf(this.day));
      return true;
    }
    if (key === "Escape") {
      this.close();
      return true;
    }
    return false;
  }

  private draw() {
    const y = this.day.getFullYear();
    const m = this.day.getMonth();
    const chosen = isoOf(this.day);
    const today = isoOf(new Date());
    const first = new Date(y, m, 1);
    const lead = (first.getDay() + 6) % 7;
    const days = new Date(y, m + 1, 0).getDate();
    const head = `<div class="tk-datepick-head"><button type="button" tabindex="-1" data-step="-1" aria-label="Previous month">‹</button><span>${MONTH_NAMES[m]} ${y}</span><button type="button" tabindex="-1" data-step="1" aria-label="Next month">›</button></div>`;
    const names = WEEKDAYS.map((w) => `<span class="tk-datepick-wd">${w}</span>`).join("");
    let cells = "";
    for (let i = 0; i < lead; i++) cells += "<span></span>";
    for (let d = 1; d <= days; d++) {
      const iso = `${y}-${pad(m + 1)}-${pad(d)}`;
      const cls = [
        "tk-datepick-day",
        iso === chosen ? "is-chosen" : "",
        iso === today ? "is-today" : "",
      ]
        .filter(Boolean)
        .join(" ");
      cells += `<button type="button" tabindex="-1" class="${cls}" data-day="${iso}"${iso === chosen ? ' aria-selected="true"' : ""}>${d}</button>`;
    }
    this.el.innerHTML = `${head}<div class="tk-datepick-grid">${names}${cells}</div>`;
    announce(`${d2words(this.day)}`);
  }

  place() {
    const r = this.field.wrap.getBoundingClientRect();
    const h = this.el.offsetHeight;
    const below = r.bottom + 4 + h <= window.innerHeight;
    this.el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - this.el.offsetWidth - 8))}px`;
    this.el.style.top = `${below ? r.bottom + 4 : Math.max(8, r.top - 4 - h)}px`;
  }

  close() {
    window.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("resize", this.onScroll);
    this.el.remove();
    this.onClose();
  }
}

const d2words = (d: Date) => `${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
