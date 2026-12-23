// Remind me before (docs/smart-table-plan.md, section 6, "Reminders for every date"; the table
// editor's D2): from a date column's menu, "Remind me before each date…" adds a task for every
// coming date without one, in a short list under the table (S2); from a date cell's menu, "Remind me
// before…" adds one for its row, or, when the row already has one, "Show its reminder". How long
// before is chosen each time: one month (the default, first), two weeks or two months. Core's
// `table remind` writes the tasks; this module only offers it and says what was done.

import { isolateHistory } from "@codemirror/commands";
import { ChangeSet, type EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { readTable, remindPlan, type Table } from "../../../../packages/core/src/tables/index.ts";
import { call } from "../api.ts";
import { announce } from "./assist.ts";
import { noteDay, todayIs } from "./noteDay.ts";
import { control, isResting } from "./resting.ts";
import { spellNote } from "./spelling.ts";
import { fromCell } from "./stay.ts";
import { kindsSource } from "./tableKindsSource.ts";
import type { MenuRow } from "./tableTools.ts";

/** The lead times offered, the default first (D2). */
export const LEADS = [
  { before: "1m", label: "One month before" },
  { before: "2w", label: "Two weeks before" },
  { before: "2m", label: "Two months before" },
] as const;

const CHANGED = "The table changed, so nothing was done";
const HELD = "Held while the note changes";

/** The date column a row's menu speaks of: the cell's own, else the table's only date column. */
function dateColumn(state: EditorState, tableFrom: number, col: number): number | null {
  const kinds = kindsSource.get?.(state, tableFrom);
  if (!kinds) return null;
  if (kinds[col]?.kind === "date") return col;
  const dates = kinds.filter((k) => k.kind === "date");
  return dates.length === 1 ? (dates[0]?.column ?? null) : null;
}

function tableAt(state: EditorState, tableFrom: number): Table | null {
  return readTable(state.doc, state.doc.lineAt(Math.min(tableFrom, state.doc.length)).number);
}

/**
 * The menu rows for reminders: for a column's menu, each date; for a row's (or a cell's, `both`),
 * that row's date. None when the column is not a date column, or for the header row.
 */
export function remindRows(
  view: EditorView,
  tableFrom: number,
  place: { row: number; col: number },
  of: "row" | "column" | "both",
  bound: (run: () => void) => () => void,
  settle: () => void,
): MenuRow[] {
  const state = view.state;
  const table = tableAt(state, tableFrom);
  if (!table || table.depth !== 0) return [];
  const rows: MenuRow[] = [];
  const kinds = kindsSource.get?.(state, tableFrom);
  if (of !== "row" && kinds?.[place.col]?.kind === "date")
    rows.push({
      label: "Remind me before each date…",
      run: () => {},
      more: {
        title: "Remind me before each date",
        rows: LEADS.map((l) => ({
          label: l.label,
          run: bound(() => {
            settle();
            void remind(view, tableFrom, { column: place.col, before: l.before });
          }),
        })),
      },
    });
  if (of !== "column" && place.row > 0) {
    const col = dateColumn(state, tableFrom, place.col);
    if (col !== null) {
      const ownDay = state.facet(noteDay);
      const plan = remindPlan(state.doc.toString(), table, {
        column: col + 1,
        row: place.row,
        today: todayIs(),
        ...(ownDay ? { ownDay } : {}),
      });
      const existing = "refused" in plan ? undefined : plan.existing;
      if (existing !== undefined)
        rows.push({
          label: "Show its reminder",
          run: bound(() => {
            settle();
            showLine(view, existing);
          }),
        });
      else if (!("refused" in plan))
        rows.push({
          label: "Remind me before…",
          run: () => {},
          more: {
            title: "Remind me before",
            rows: LEADS.map((l) => ({
              label: l.label,
              run: bound(() => {
                settle();
                void remind(view, tableFrom, { column: col, row: place.row, before: l.before });
              }),
            })),
          },
        });
    }
  }
  return rows;
}

interface Reminded {
  changes: { from: number; to: number; insert: string }[];
  added: { row: number; line: number; day: string }[];
  skipped: { row: number; line: number }[];
  existing?: number;
  message: string;
}

/** Core's `table remind` on the note's words as they are now, written as one undo. */
export async function remind(
  view: EditorView,
  tableFrom: number,
  o: { column: number; row?: number; before: string },
): Promise<void> {
  const state = view.state;
  const doc = state.doc;
  const table = tableAt(state, tableFrom);
  if (!table) return;
  const box = boxOf(view, tableFrom);
  let r: Reminded;
  try {
    r = await call<Reminded>("table remind", {
      note: state.facet(spellNote)(),
      line: doc.lineAt(table.from).number,
      text: doc.toString(),
      column: o.column + 1,
      ...(o.row === undefined ? {} : { row: o.row }),
      before: o.before,
    });
  } catch (e) {
    sayUnder(box, (e as Error).message || CHANGED);
    return;
  }
  const now = view.state;
  if (now.doc !== doc) {
    sayUnder(box, CHANGED);
    return;
  }
  if (now.readOnly && !isResting(now)) {
    sayUnder(box, HELD);
    return;
  }
  const first = r.added[0]?.line ?? r.existing ?? r.skipped[0]?.line;
  if (r.changes.length) {
    // Core's changes on the note's text with "\n" breaks, as tableCell.ts's coreChanges.
    const changes = ChangeSet.of(
      r.changes.map((c) => ({ from: c.from, to: c.to, insert: Text.of(c.insert.split("\n")) })),
      doc.length,
    );
    view.dispatch({
      changes,
      annotations: [fromCell.of(true), control.of(true), isolateHistory.of("full")],
      userEvent: "input",
      scrollIntoView: false,
    });
    if (view.state.doc === now.doc) {
      sayUnder(box, HELD);
      return;
    }
  }
  // The tasks go under the table, so the table's own place is unchanged.
  sayUnder(
    boxOf(view, tableFrom) ?? box,
    r.message,
    first === undefined ? undefined : () => showLine(view, first),
  );
}

/** The task at one-based `line` brought into view and marked a moment; the note stays at rest. */
export function showLine(view: EditorView, line: number) {
  const doc = view.state.doc;
  if (line < 1 || line > doc.lines) return;
  const pos = doc.line(line).from;
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  requestAnimationFrame(() => {
    let el: Node | null = null;
    try {
      el = view.domAtPos(pos).node;
    } catch {
      return;
    }
    const lineEl = (el instanceof HTMLElement ? el : el?.parentElement)?.closest(".cm-line");
    if (!lineEl) return;
    lineEl.classList.add("cm-remind-landed");
    lineEl.addEventListener("animationend", () => lineEl.classList.remove("cm-remind-landed"), {
      once: true,
    });
  });
}

function boxOf(view: EditorView, from: number): HTMLElement | null {
  return view.contentDOM.querySelector<HTMLElement>(`.cm-lp-drawn-table[data-from="${from}"]`);
}

/** Said under the table, with Show when there is something to show; heard either way. */
function sayUnder(box: HTMLElement | null, said: string, show?: () => void) {
  announce(said);
  if (!box) return;
  let line = box.querySelector<HTMLElement>(":scope > .cm-table-say");
  if (!line) {
    line = document.createElement("p");
    line.className = "cm-table-say";
    box.appendChild(line);
  }
  line.textContent = show ? `${said} · ` : said;
  if (show) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-table-say-show";
    button.textContent = "Show";
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", show);
    line.append(button);
  }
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
