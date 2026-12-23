// A table's handles, its "+" buttons and their menus (docs/table-editor-plan.md, "Rows and
// columns", order of work step 7). Drawn over a table edited cell by cell, beside its drawing (never
// inside a cell, whose words are its source's): a row's handle at its left edge, inside the table;
// a column's above its header; a "+" after the last row and after the last header cell. They show
// on hover, and on the row and column of the cell being edited, where they are buttons.
//
// What they do is the cell editor's (tableCell.ts): this module only draws them and the menus.

import { rowOfTr, trOf } from "./tableView.ts";

/** One row of a menu. */
export interface MenuRow {
  label: string;
  /** The key that does it in a cell, shown in lighter grey. */
  key?: string | undefined;
  /** Why it cannot apply here, shown in place of the key. */
  off?: string | null | undefined;
  run(): void;
  /** A choice to make first ("Remind me before each date…"): its own menu, in this one's place. */
  more?: { title: string; rows: MenuRow[] };
}

const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform);

/** A CodeMirror key name as the menus write it ("Alt-Shift-Up", "Cmd-Enter"). */
export function keyLabel(key: string): string {
  const parts = key.split("-");
  const name = (parts.pop() ?? "").replace(/^Arrow/, "").replace(/^Backspace$/, "Delete");
  const mods = ["Alt", "Shift", "Mod", "Ctrl"].filter((m) => parts.includes(m));
  return [...mods.map((m) => (m === "Mod" ? (isMac() ? "Cmd" : "Ctrl") : m)), name].join("-");
}

let open: { close: () => void } | null = null;

/** Whether a table's menu is open (the cell editor keeps its place while it is). */
export const tableMenuOpen = () => open !== null;

/** Close the open menu, if any. */
export function closeTableMenu() {
  open?.close();
}

/**
 * A menu under `anchor`: rows chosen by click, Enter or Space; Up and Down move; Escape closes it
 * and gives the focus back (`back(true)`); a click elsewhere closes it (`back(false)`). An off row says
 * why instead of acting.
 */
export function openTableMenu(
  anchor: HTMLElement,
  title: string,
  rows: MenuRow[],
  back: (giveBack: boolean) => void,
): HTMLElement {
  closeTableMenu();
  const menu = document.createElement("div");
  menu.className = "block-menu table-menu";
  menu.setAttribute("role", "menu");
  const head = document.createElement("p");
  head.className = "block-menu-title";
  head.id = `table-menu-${Math.random().toString(36).slice(2, 8)}`;
  head.textContent = title;
  menu.setAttribute("aria-labelledby", head.id);
  menu.append(head);
  const els: HTMLElement[] = [];
  const said = document.createElement("p");
  said.className = "block-menu-said";
  said.setAttribute("role", "status");
  let done = false;
  const close = (giveBack: boolean) => {
    if (done) return;
    done = true;
    menu.remove();
    document.removeEventListener("mousedown", outside, true);
    if (open?.close === closeNow) open = null;
    back(giveBack);
  };
  const closeNow = () => close(false);
  const outside = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) close(false);
  };
  const choose = (r: MenuRow) => {
    if (r.off) {
      said.textContent = r.off;
      return;
    }
    if (r.more) {
      // The choice's menu opens where this one was; closing it gives the focus back as this would.
      const { title: next, rows: more } = r.more;
      done = true;
      menu.remove();
      document.removeEventListener("mousedown", outside, true);
      if (open?.close === closeNow) open = null;
      openTableMenu(anchor, next, more, back);
      return;
    }
    close(true);
    r.run();
  };
  for (const r of rows) {
    const el = document.createElement("div");
    el.className = `block-menu-item${r.off ? " is-off" : ""}`;
    el.setAttribute("role", "menuitem");
    el.tabIndex = -1;
    if (r.off) el.setAttribute("aria-disabled", "true");
    el.setAttribute("aria-label", r.off ? `${r.label}, ${r.off}` : r.label);
    if (r.more) el.setAttribute("aria-haspopup", "menu");
    const label = document.createElement("span");
    label.className = "block-menu-label";
    label.textContent = r.label;
    el.append(label);
    if (r.off || r.key) {
      const k = document.createElement(r.off ? "span" : "kbd");
      k.className = r.off ? "block-menu-off" : "block-menu-key";
      k.textContent = r.off ?? keyLabel(r.key as string);
      el.append(k);
    }
    el.addEventListener("mousedown", (e) => e.preventDefault());
    if (!r.off)
      el.addEventListener("mousemove", () => {
        if (document.activeElement !== el) el.focus({ preventScroll: true });
      });
    el.addEventListener("click", () => choose(r));
    menu.append(el);
    els.push(el);
  }
  menu.append(said);
  menu.addEventListener("keydown", (e) => {
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      els[(i + step + els.length) % els.length]?.focus({ preventScroll: true });
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const r = rows[i];
      if (r) choose(r);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  });
  // Placed under its anchor, kept within the window.
  menu.style.position = "fixed";
  menu.style.left = "0";
  menu.style.top = "0";
  document.body.append(menu);
  const a = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(a.left, window.innerWidth - m.width - 8));
  const below = a.bottom + 4;
  const top = below + m.height > window.innerHeight - 8 ? Math.max(8, a.top - m.height - 4) : below;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  document.addEventListener("mousedown", outside, true);
  open = { close: closeNow };
  (els.find((_, k) => !rows[k]?.off) ?? els[0])?.focus({ preventScroll: true });
  return menu;
}

/** What the handles ask of the cell editor. */
export interface HandleActions {
  rowMenu(row: number, anchor: HTMLElement): void;
  columnMenu(col: number, anchor: HTMLElement): void;
  addRow(): void;
  /** + New row: a row of fields under the table, written once (smart tables, step 6). */
  newRow(): void;
  addColumn(): void;
  /** The note's text as it is now, to bind a drag to when it begins. */
  version(): unknown;
  /** Whether rows cannot be dragged now (a view sorts or hides them): said, and true. */
  locked(of: "row" | "column"): boolean;
  /** A drag dropped: the row or column `at` to the place `to` (in the table as it was), if the
   * note's text is still `since`. */
  drop(of: "row" | "column", at: number, to: number, since: unknown, words: string[]): void;
}

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Where a dragged row or column landed, tinted for a moment (none under reduced motion): once the
 * table is drawn again with `words` (the moved row's or column's cells, as they were drawn) there.
 */
export function markLanded(from: number, of: "row" | "column", at: number, words: string[]) {
  if (reducedMotion()) return;
  let frames = 0;
  const look = () => {
    const t = document.querySelector(`.cm-lp-drawn-table[data-from="${from}"] table`);
    const cells =
      t instanceof HTMLTableElement
        ? of === "row"
          ? Array.from(t.rows[at]?.cells ?? [])
          : Array.from(t.rows).flatMap((r) => (r.cells[at] ? [r.cells[at]] : []))
        : [];
    const drawn = cells.map((c) => c.textContent ?? "");
    if (!cells.length || drawn.join("\u0000") !== words.join("\u0000")) {
      // The fresh drawing comes after the change: looked for a second at most.
      if (++frames < 60) requestAnimationFrame(look);
      return;
    }
    for (const c of cells) {
      c.classList.add("cm-table-landed");
      c.addEventListener("animationend", () => c.classList.remove("cm-table-landed"), {
        once: true,
      });
    }
  };
  requestAnimationFrame(look);
}

/** How far the pointer goes before a press on a handle becomes a drag. */
const DRAG_START = 4;

/** A drag of a row or column by its handle: a faint copy under the pointer, a line where it
 * would land; Escape cancels. */
interface Drag {
  of: "row" | "column";
  at: number;
  since: unknown;
  pointer: number;
  /** The handle holding the pointer's capture. */
  by: HTMLButtonElement;
  startX: number;
  startY: number;
  started: boolean;
  ghost: HTMLElement | null;
  line: HTMLElement | null;
  /** The place it would take (in the table as it was), or null where it stays. */
  to: number | null;
  /** The dragged cells' words, as drawn. */
  words: string[];
  /** Where in the ghost the pointer holds it. */
  grabX: number;
  grabY: number;
}

/**
 * The handles of one drawn table: made once per box, placed over the row and column under the
 * pointer, or of the cell being edited (`focusOn`).
 */
export class Handles {
  readonly layer: HTMLDivElement;
  readonly row: HTMLButtonElement;
  readonly col: HTMLButtonElement;
  readonly plusRow: HTMLButtonElement;
  readonly plusCol: HTMLButtonElement;
  readonly newRow: HTMLButtonElement;
  private place = { row: -1, col: -1 };
  private focused: { row: number; col: number } | null = null;
  private drag: Drag | null = null;
  /** A click straight after a drag is the drag's end, not a press of the button. */
  private dragged = false;

  constructor(
    readonly box: HTMLElement,
    readonly actions: HandleActions,
  ) {
    this.layer = document.createElement("div");
    this.layer.className = "cm-table-handles";
    this.layer.setAttribute("aria-hidden", "false");
    const button = (cls: string, label: string, text: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `cm-table-handle ${cls}`;
      b.setAttribute("aria-label", label);
      b.dataset.tooltip = label;
      // Not a stop of its own on Tab, which moves between cells: Cmd-/ opens the same menus.
      b.tabIndex = -1;
      b.textContent = text;
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      this.layer.append(b);
      return b;
    };
    this.row = button("is-row", "Row menu", "⋮⋮");
    this.col = button("is-col", "Column menu", "⋯");
    this.plusRow = button("is-plus-row", "Add a row", "+");
    this.plusCol = button("is-plus-col", "Add a column", "+");
    // Words, not a sign: what it opens is not what the "+" beside it does.
    this.newRow = button("is-new-row", "New row: fields for each column", "+ New row");
    this.newRow.dataset.tooltip = "New row";
    this.row.addEventListener("click", () => {
      if (!this.consumeDragged()) this.actions.rowMenu(this.place.row, this.row);
    });
    this.col.addEventListener("click", () => {
      if (!this.consumeDragged()) this.actions.columnMenu(this.place.col, this.col);
    });
    for (const [b, of] of [
      [this.row, "row"],
      [this.col, "column"],
    ] as const) {
      b.addEventListener("pointerdown", (e) => this.press(e, of, b));
      b.addEventListener("pointermove", (e) => this.follow(e));
      b.addEventListener("pointerup", (e) => this.release(e));
      b.addEventListener("pointercancel", () => this.cancel());
      b.addEventListener("lostpointercapture", () => {
        if (this.drag) this.cancel();
      });
    }
    this.plusRow.addEventListener("click", () => this.actions.addRow());
    this.newRow.addEventListener("click", () => this.actions.newRow());
    this.plusCol.addEventListener("click", () => this.actions.addColumn());
    box.append(this.layer);
    box.addEventListener("mousemove", (e) => this.hover(e));
    box.addEventListener("mouseleave", () => this.hover(null));
    this.table()?.addEventListener("scroll", () => this.draw(), { passive: true });
  }

  table(): HTMLTableElement | null {
    return this.box.querySelector("table");
  }

  /** The row and column of the cell being edited: their handles shown, as buttons. */
  focusOn(place: { row: number; col: number } | null) {
    this.focused = place;
    this.box.classList.toggle("is-cell-focused", !!place);
    if (place) this.place = { ...place };
    this.draw();
  }

  private consumeDragged(): boolean {
    const was = this.dragged;
    this.dragged = false;
    return was;
  }

  private press(e: PointerEvent, of: "row" | "column", b: HTMLButtonElement) {
    if (e.button !== 0 || this.drag) return;
    const at = of === "row" ? this.place.row : this.place.col;
    if (at < 0) return;
    this.dragged = false;
    this.drag = {
      of,
      at,
      since: this.actions.version(),
      pointer: e.pointerId,
      by: b,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      ghost: null,
      line: null,
      to: null,
      words: [],
      grabX: 0,
      grabY: 0,
    };
    b.setPointerCapture?.(e.pointerId);
    requestAnimationFrame(this.watch);
  }

  /**
   * While a drag lasts: a table taken away under it (another note opened, the drawing redrawn)
   * ends it, so its copy and its Escape listener do not stay behind on the page.
   */
  private watch = () => {
    if (!this.drag) return;
    if (!this.box.isConnected) return this.end();
    requestAnimationFrame(this.watch);
  };

  private follow(e: PointerEvent) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.started) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_START) return;
      d.started = true;
      this.dragged = true;
      if (this.actions.locked(d.of)) {
        this.end();
        return;
      }
      // The header row stays where it is: said, as its menu says it, and nothing is dragged.
      if (d.of === "row" && d.at === 0) {
        this.end();
        this.actions.drop("row", 0, 1, d.since, []);
        return;
      }
      this.begin(d);
    }
    this.track(d, e.clientX, e.clientY);
  }

  private release(e: PointerEvent) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    const to = d.started ? d.to : null;
    const words = d.words;
    this.end();
    if (to !== null) this.actions.drop(d.of, d.at, to, d.since, words);
  }

  /** Escape, a lost pointer: the drag ends where it began, nothing moved. */
  private cancel() {
    if (!this.drag) return;
    this.end();
  }

  private escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.drag) return;
    e.preventDefault();
    e.stopPropagation();
    this.cancel();
  };

  /** The faint copy of the row or column, and its own shading where it was. */
  private begin(d: Drag) {
    const t = this.table();
    if (!t) return this.end();
    const cells =
      d.of === "row"
        ? Array.from(t.rows[d.at]?.cells ?? [])
        : Array.from(t.rows).flatMap((r) => (r.cells[d.at] ? [r.cells[d.at] as HTMLElement] : []));
    if (!cells.length) return this.end();
    for (const c of cells) c.classList.add("cm-table-dragged");
    d.words = cells.map((c) => c.textContent ?? "");
    const ghost = document.createElement("table");
    ghost.className = "cm-table-ghost";
    ghost.setAttribute("aria-hidden", "true");
    const body = document.createElement("tbody");
    ghost.append(body);
    const first = (cells[0] as HTMLElement).getBoundingClientRect();
    let line = document.createElement("tr");
    body.append(line);
    for (const c of cells) {
      const r = c.getBoundingClientRect();
      const copy = document.createElement("td");
      copy.textContent = c.textContent ?? "";
      copy.style.width = `${r.width}px`;
      copy.style.height = `${r.height}px`;
      if (d.of === "column" && line.cells.length) {
        line = document.createElement("tr");
        body.append(line);
      }
      line.append(copy);
    }
    ghost.style.left = `${first.left}px`;
    ghost.style.top = `${first.top}px`;
    document.body.append(ghost);
    d.ghost = ghost;
    d.grabX = d.startX - first.left;
    d.grabY = d.startY - first.top;
    const mark = document.createElement("div");
    mark.className = `cm-table-drop is-drop-${d.of}`;
    mark.hidden = true;
    this.layer.append(mark);
    d.line = mark;
    this.box.classList.add("is-dragging");
    document.addEventListener("keydown", this.escape, true);
  }

  /** The copy follows the pointer along the table; the line shows where it would land. */
  private track(d: Drag, x: number, y: number) {
    const t = this.table();
    if (!t || !d.ghost || !d.line) return;
    const tr = t.getBoundingClientRect();
    const b = this.box.getBoundingClientRect();
    if (d.of === "row") {
      d.ghost.style.top = `${y - d.grabY}px`;
      // Gaps between body rows: before row 1 up to after the last.
      const rows = Array.from(t.rows);
      let gap = rows.length;
      for (let i = 1; i < rows.length; i++) {
        const r = (rows[i] as HTMLElement).getBoundingClientRect();
        if (y < r.top + r.height / 2) {
          gap = i;
          break;
        }
      }
      const edge =
        gap < rows.length
          ? (rows[gap] as HTMLElement).getBoundingClientRect().top
          : (rows[rows.length - 1] as HTMLElement).getBoundingClientRect().bottom;
      const to = gap > d.at ? gap - 1 : gap;
      d.to = to === d.at ? null : to;
      d.line.style.left = `${tr.left - b.left}px`;
      d.line.style.width = `${tr.width}px`;
      d.line.style.top = `${edge - b.top - 1}px`;
    } else {
      d.ghost.style.left = `${x - d.grabX}px`;
      const head = Array.from(t.rows[0]?.cells ?? []);
      let gap = head.length;
      for (let i = 0; i < head.length; i++) {
        const c = (head[i] as HTMLElement).getBoundingClientRect();
        if (x < c.left + c.width / 2) {
          gap = i;
          break;
        }
      }
      const edge =
        gap < head.length
          ? (head[gap] as HTMLElement).getBoundingClientRect().left
          : (head[head.length - 1] as HTMLElement).getBoundingClientRect().right;
      const to = gap > d.at ? gap - 1 : gap;
      d.to = to === d.at ? null : to;
      const left = Math.max(tr.left, Math.min(edge, tr.right));
      d.line.style.left = `${left - b.left - 1}px`;
      d.line.style.top = `${tr.top - b.top}px`;
      d.line.style.height = `${tr.height}px`;
    }
    d.line.hidden = d.to === null;
  }

  /** The drag's copy, line and shading gone. */
  private end() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    d.ghost?.remove();
    d.line?.remove();
    for (const c of this.box.querySelectorAll(".cm-table-dragged"))
      c.classList.remove("cm-table-dragged");
    this.box.classList.remove("is-dragging");
    document.removeEventListener("keydown", this.escape, true);
    if (d.by.hasPointerCapture?.(d.pointer)) d.by.releasePointerCapture(d.pointer);
  }

  private hover(e: MouseEvent | null) {
    if (this.drag?.started) return;
    const target = e?.target as HTMLElement | null;
    if (target?.closest(".cm-table-handles")) return;
    const td = target?.closest<HTMLTableCellElement>("td, th");
    const t = this.table();
    if (td && t?.contains(td)) {
      const tr = td.parentElement as HTMLTableRowElement;
      this.place = { row: rowOfTr(tr), col: Array.from(tr.cells).indexOf(td) };
      this.box.classList.add("is-hovered");
    } else if (!e) {
      this.box.classList.remove("is-hovered");
      if (this.focused) this.place = { ...this.focused };
    }
    this.draw();
  }

  /** Each handle placed by its row's and column's drawn edges, relative to the box. */
  draw() {
    const t = this.table();
    if (!t || !this.box.isConnected) return;
    const b = this.box.getBoundingClientRect();
    const rowEl = this.place.row >= 0 ? trOf(t, this.place.row) : undefined;
    const cellEl = t.rows[0]?.cells[this.place.col];
    const tr = t.getBoundingClientRect();
    const place = (el: HTMLElement, left: number, top: number, show: boolean) => {
      el.style.left = `${left - b.left}px`;
      el.style.top = `${top - b.top}px`;
      el.hidden = !show;
    };
    if (rowEl) {
      const r = rowEl.getBoundingClientRect();
      // Over the table's left edge, centred on the row.
      place(this.row, tr.left - 7, r.top + r.height / 2 - 11, true);
    } else this.row.hidden = true;
    if (cellEl) {
      const c = cellEl.getBoundingClientRect();
      const visible = c.right > tr.left && c.left < tr.right;
      // Over the header's top edge, centred on the column.
      place(this.col, c.left + c.width / 2 - 11, c.top - 7, visible);
    } else this.col.hidden = true;
    // The last row drawn: a view's foot, rows Show only hides left out.
    const shown = Array.from(t.rows).filter((r) => !r.hidden);
    const last = shown[shown.length - 1];
    if (last) {
      // Under the view's line when a view has one, so the "+" never sits over its words.
      const line = this.box.querySelector(":scope > table + .cm-table-view-line");
      const bottom = (line ?? last).getBoundingClientRect().bottom;
      const left = Math.max(tr.left, b.left);
      place(this.plusRow, left, bottom + 2, true);
      // Beside the "+", hidden while its row of fields is open.
      place(this.newRow, left + 28, bottom + 2, !this.box.classList.contains("has-newrow"));
    }
    const head = t.rows[0];
    const lastHead = head?.cells[head.cells.length - 1];
    if (lastHead) {
      const c = lastHead.getBoundingClientRect();
      // Beside the header's end, but never past the note's own column: a table as wide as the
      // column keeps its "+" just inside it, where it would otherwise widen the note and give the
      // page a sideways scrollbar (28 November 2026).
      const scroller = this.box.closest(".cm-scroller");
      const edge = scroller
        ? scroller.getBoundingClientRect().left + scroller.clientWidth
        : Number.POSITIVE_INFINITY;
      const left = Math.min(Math.min(c.right, tr.right) + 2, edge - 23);
      place(this.plusCol, left, c.top + c.height / 2 - 11, true);
    }
  }

  destroy() {
    this.end();
    this.layer.remove();
  }
}
