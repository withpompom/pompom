// Cards on a narrow screen (docs/smart-table-plan.md, "Big tables stay readable", step 11).
//
// When the note's column is narrower than about 480 px (a phone, or a narrow window), whatever the
// table, each row is drawn as a card: the first column as its title, the rest as label and value,
// chips and countdowns as in the table. It is the same table drawn otherwise by CSS (`.is-cards`),
// so a tap on a value opens it for typing exactly as in a cell, and nothing about the note changes.
// This module only reads each column's header into its cells' `data-label` (shown before the value),
// gives the cards a list's roles, and puts a small bar above them: Sort, Show only and Find, as the
// header gives them in the table, and Show as table, which draws this table as a table for this
// visit (scrolling sideways), and + New row, the click path to a new row while the handles are
// hidden. A long press on a value offers Copy. A change of width while an input method is composing,
// or while a value is open for typing, waits for that to end before the layout changes. There is no
// switch and no view to choose: the width decides.

import type { ChangeDesc } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { type MenuRow, openTableMenu } from "./tableTools.ts";

/** Below this width of the table's box, rows are cards. */
export const CARDS_BELOW = 480;

/** What the cards' bar asks of the table's own tools. */
export interface CardActions {
  /** The column and direction the table is sorted by while you look, if it is. */
  sorted(): { column: number; direction: "asc" | "desc" } | null;
  /** Sort by a column while you look (null: the file's order). */
  sortTo(column: number, direction: "asc" | "desc" | null): void;
  /** A column's Show only rows (Show all first while some are shown only), as its menu gives them. */
  onlyRows(column: number): MenuRow[];
  /** The find field, focused. */
  openFind(): void;
  /** + New row's fields, as the table's own button opens them. */
  newRow(): void;
  /** Where the table starts in the note now, if it is still there. */
  from(): number | null;
}

interface Cards {
  view: EditorView;
  box: HTMLElement;
  table: HTMLTableElement;
  actions: CardActions;
  bar: HTMLElement | null;
  /** Waiting for a composition to end before the layout changes. */
  waiting: boolean;
  /** Seen in the page: a box made but not yet put in the page is not taken for one taken away. */
  placed: boolean;
  /** What the labels were last given for (header words and cells), so a resize alone labels nothing. */
  labelled: string;
  /** A layout asked for in the next frame. */
  frame: number;
}

const boxes = new Map<HTMLElement, Cards>();
/**
 * Tables shown as tables for this visit, by where each starts in the note, mapped through every change
 * (so renaming a header or adding a column keeps it a table), for each note's editor.
 */
const asTable = new WeakMap<EditorView, Set<number>>();
let sizes: ResizeObserver | null = null;
let composing = 0;

const header = (table: HTMLTableElement, column: number) =>
  (table.rows[0]?.cells[column]?.textContent ?? "").replace(/\s+/g, " ").trim() ||
  `Column ${column + 1}`;

/** What the labels depend on: the header's words and how many cells each row has. */
const labelKey = (table: HTMLTableElement) =>
  Array.from(table.rows)
    .map((r, i) =>
      i === 0 ? Array.from(r.cells, (c) => c.textContent ?? "").join("\u0000") : r.cells.length,
    )
    .join("\u0001");

/** The note changed: tables shown as tables keep their place (called by the cells' plugin). */
export function mapCardTables(view: EditorView, changes: ChangeDesc) {
  const set = asTable.get(view);
  if (!set?.size) return;
  const moved = new Set<number>();
  for (const at of set) {
    const to = changes.mapPos(at, -1, 1);
    if (to !== null) moved.add(to);
  }
  asTable.set(view, moved);
}

/** Whether a value is open for typing in this table (its cell editor mounted). */
const typing = (c: Cards) => !!c.table.querySelector(".cm-table-cell");

function composingNow(): boolean {
  return composing > 0;
}

/** Whether a table's box is drawn as cards now. */
export const cardsShown = (box: HTMLElement) => box.classList.contains("is-cards");

/** Each body cell labelled with its column's header; the cards' roles given or taken away. */
function label(c: Cards, on: boolean) {
  const { table } = c;
  c.labelled = on ? labelKey(table) : "";
  const names = Array.from(table.rows[0]?.cells ?? []).map((_, i) => header(table, i));
  const body = table.tBodies[0];
  // While cells are selected the table is a grid (tableCell.ts): its rows keep the grid's roles.
  const roles = on && table.getAttribute("role") !== "grid";
  if (body) {
    if (roles) body.setAttribute("role", "list");
    else body.removeAttribute("role");
  }
  for (const tr of Array.from(body?.rows ?? [])) {
    if (roles) tr.setAttribute("role", "listitem");
    else tr.removeAttribute("role");
    Array.from(tr.cells).forEach((td, i) => {
      if (!on) {
        delete td.dataset.label;
        if (i === 0) {
          td.removeAttribute("role");
          td.removeAttribute("aria-level");
        }
        return;
      }
      const name = names[i] ?? `Column ${i + 1}`;
      if (td.dataset.label !== name) td.dataset.label = name;
      if (i === 0 && roles) {
        td.setAttribute("role", "heading");
        td.setAttribute("aria-level", "4");
      } else if (i === 0) {
        td.removeAttribute("role");
        td.removeAttribute("aria-level");
      }
    });
  }
}

/** The bar above the cards: Sort, Show only, Find, Show as table. */
function makeBar(c: Cards): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "cm-table-cards-bar";
  // A group of buttons, each its own Tab stop (a toolbar would promise arrow keys).
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "This table's cards");
  // A press here is the bar's, never the note's: no cursor put in the table's source.
  bar.addEventListener("mousedown", (e) => {
    e.stopPropagation();
    e.preventDefault();
  });
  const button = (words: string, run: (b: HTMLButtonElement) => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cm-table-cards-action";
    b.textContent = words;
    // A stop the note's Tab at rest finds among the drawn ones (resting.ts).
    b.tabIndex = 0;
    b.addEventListener("click", () => run(b));
    bar.append(b);
    return b;
  };
  const back = (b: HTMLButtonElement) => (giveBack: boolean) => {
    if (giveBack && b.isConnected) b.focus({ preventScroll: true });
  };
  button("Sort", (b) => {
    const names = Array.from(c.table.rows[0]?.cells ?? []).map((_, i) => header(c.table, i));
    const now = c.actions.sorted();
    const rows: MenuRow[] = [];
    if (now)
      rows.push({ label: "The file's order", run: () => c.actions.sortTo(now.column, null) });
    names.forEach((name, i) => {
      const up = now?.column === i && now.direction === "asc";
      rows.push({
        label: up ? `Sort by ${name}, falling` : `Sort by ${name}`,
        run: () => c.actions.sortTo(i, up ? "desc" : "asc"),
      });
    });
    openTableMenu(b, "Sort for now", rows, back(b));
  });
  const only = button("Show only", (b) => {
    const rows = onlyRows(c);
    if (rows.length) openTableMenu(b, "Show only", rows, back(b));
  });
  only.hidden = onlyRows(c).length === 0;
  only.classList.add("is-only");
  button("Find", () => c.actions.openFind());
  // The "+" is drawn (styles.css), so the words read as "New row", never as a list mark; the name
  // leaves out the drawn "+" too.
  const add = button("New row", () => c.actions.newRow());
  add.classList.add("is-new-row");
  add.setAttribute("aria-label", "New row");
  button("Show as table", () => {
    const at = c.actions.from();
    if (at === null) return;
    let set = asTable.get(c.view);
    if (!set) {
      set = new Set();
      asTable.set(c.view, set);
    }
    set.add(at);
    layout(c);
  });
  return bar;
}

/** Every column's Show only rows, each labelled with its column when there are several. */
function onlyRows(c: Cards): MenuRow[] {
  const cols = c.table.rows[0]?.cells.length ?? 0;
  const per: { name: string; rows: MenuRow[] }[] = [];
  for (let i = 0; i < cols; i++) {
    const rows = c.actions.onlyRows(i).filter((r) => r.label !== "Show all");
    if (rows.length) per.push({ name: header(c.table, i), rows });
  }
  const out: MenuRow[] = [];
  // Show all is offered by every column's rows while some rows are shown only.
  const showAll = cols ? c.actions.onlyRows(0).find((r) => r.label === "Show all") : undefined;
  if (showAll) out.push(showAll);
  for (const p of per)
    for (const r of p.rows)
      out.push(per.length > 1 ? { ...r, label: `${r.label} (${p.name})` } : r);
  return out;
}

/** Cards or the table, by the box's width; held while an input method composes. */
function layout(c: Cards) {
  if (!c.box.isConnected) {
    if (c.placed) forget(c);
    return;
  }
  c.placed = true;
  const narrow = c.box.clientWidth > 0 && c.box.clientWidth < CARDS_BELOW;
  const at = c.actions.from();
  const want = narrow && !(at !== null && asTable.get(c.view)?.has(at));
  // Held while an input method composes or a value is open for typing: the width changing under
  // the words would move them.
  if (want !== cardsShown(c.box) && (composingNow() || typing(c))) {
    c.waiting = true;
    return;
  }
  c.waiting = false;
  // The table's line (what the view does, the find field), under the bar in cards, so Find's field
  // is where it was asked for, not after every card; after the table otherwise (tableView.ts).
  const line = c.box.querySelector<HTMLElement>(":scope > .cm-table-view-line");
  if (want) {
    if (c.labelled !== labelKey(c.table) || !cardsShown(c.box)) label(c, true);
    if (!c.bar) {
      c.bar = makeBar(c);
      c.box.insertBefore(c.bar, c.table);
    } else {
      const only = c.bar.querySelector<HTMLButtonElement>(".is-only");
      if (only) only.hidden = onlyRows(c).length === 0;
    }
    if (line && line.previousElementSibling !== c.bar) c.bar.after(line);
    c.box.classList.add("is-cards");
  } else if (cardsShown(c.box) || c.bar) {
    c.box.classList.remove("is-cards");
    label(c, false);
    c.bar?.remove();
    c.bar = null;
    if (line && line.previousElementSibling !== c.table) c.table.after(line);
  }
}

/** A layout in the next frame (a resize observed: never a layout inside the observer's own loop). */
function soon(c: Cards) {
  if (c.frame) return;
  c.frame = requestAnimationFrame(() => {
    c.frame = 0;
    layout(c);
  });
}

function forget(c: Cards) {
  sizes?.unobserve(c.box);
  sizes?.unobserve(c.table);
  boxes.delete(c.box);
  if (!boxes.size) {
    sizes?.disconnect();
    sizes = null;
    document.removeEventListener("compositionstart", started, true);
    document.removeEventListener("compositionend", ended, true);
    document.removeEventListener("keydown", plainKey, true);
    document.removeEventListener("focusout", left, true);
  }
}

function started() {
  composing++;
}

/** A key pressed with no composition going on: any composition whose end was never heard is over. */
function plainKey(e: KeyboardEvent) {
  if (composing && !e.isComposing && e.key !== "Process") {
    composing = 0;
    for (const c of boxes.values()) if (c.waiting) layout(c);
  }
}

/**
 * The focus left something: a composition whose end was never heard is over, and a value closed for
 * typing lets a held layout come (both seen once the focus has settled).
 */
function left() {
  composing = 0;
  requestAnimationFrame(() => {
    for (const c of boxes.values()) if (c.waiting) layout(c);
  });
}

function ended() {
  composing = Math.max(0, composing - 1);
  // Let the composition's text land first, then the layouts held for it.
  requestAnimationFrame(() => {
    if (composing) return;
    for (const c of boxes.values()) if (c.waiting) layout(c);
  });
}

/** Watched: a long press on a value offers Copy (touch only; a mouse selects as anywhere). */
function longPress(c: Cards) {
  let timer = 0;
  let at: { x: number; y: number } | null = null;
  const cancel = () => {
    clearTimeout(timer);
    timer = 0;
    at = null;
  };
  c.table.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || !cardsShown(c.box)) return;
    const td = (e.target as Element | null)?.closest?.("tbody td") as HTMLElement | null;
    if (!td || td.querySelector(".cm-table-cell")) return;
    at = { x: e.clientX, y: e.clientY };
    timer = window.setTimeout(() => {
      timer = 0;
      const words = (td.innerText || td.textContent || "").trim();
      openTableMenu(
        td,
        td.dataset.label ?? "This value",
        [
          {
            label: "Copy",
            run: () => {
              void navigator.clipboard?.writeText(words).catch(() => {});
            },
          },
        ],
        () => {},
      );
    }, 500);
  });
  c.table.addEventListener("pointermove", (e) => {
    if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > 10) cancel();
  });
  c.table.addEventListener("pointerup", cancel);
  c.table.addEventListener("pointercancel", cancel);
  // The press's own menu, not the system's, while cards are shown.
  c.table.addEventListener("contextmenu", (e) => {
    if (cardsShown(c.box) && (e as PointerEvent).pointerType === "touch") e.preventDefault();
  });
}

/** A drawn table's box: its rows drawn as cards while its box is narrow. */
export function attachCards(view: EditorView, box: HTMLElement, actions: CardActions) {
  const table = box.querySelector<HTMLTableElement>(":scope > table");
  if (!table || boxes.has(box)) return;
  const c: Cards = {
    view,
    box,
    table,
    actions,
    bar: null,
    waiting: false,
    placed: false,
    labelled: "",
    frame: 0,
  };
  boxes.set(box, c);
  if (!sizes) {
    sizes = new ResizeObserver((entries) => {
      const seen = new Set<Cards>();
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const of = boxes.get(el) ?? boxes.get(el.parentElement as HTMLElement);
        if (of) seen.add(of);
      }
      for (const s of seen) soon(s);
    });
    document.addEventListener("compositionstart", started, true);
    document.addEventListener("compositionend", ended, true);
    document.addEventListener("keydown", plainKey, true);
    document.addEventListener("focusout", left, true);
  }
  // Cells selected or let go (the table a grid, or not): the cards' roles follow.
  new MutationObserver(() => {
    if (cardsShown(box)) label(c, true);
  }).observe(table, { attributes: true, attributeFilter: ["role"] });
  // The box's width decides; the table's size changing (a row added, words typed) labels again.
  sizes.observe(box);
  sizes.observe(table);
  longPress(c);
  layout(c);
}
