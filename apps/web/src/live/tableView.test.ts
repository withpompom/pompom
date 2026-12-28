import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import {
  carryEnds,
  carryRows,
  carryView,
  lineWords,
  rowsWent,
  setTableView,
  type TableView,
  tableViews,
  viewAt,
} from "./tableView.ts";

const view = (o: Partial<TableView> = {}): TableView => ({
  from: 0,
  to: 0,
  order: null,
  sort: null,
  only: null,
  hidden: [],
  find: "",
  ...o,
});

describe("a cell selection's ends once rows went (Cmd-Z), 21 December 2026", () => {
  const h = "| T |";
  /** The rows marked after `old` became `next`, a selection from `anchor` to `head` before it. */
  const marked = (old: string[], next: string[], anchor: number, head: number, was?: number[]) => {
    const drawn = next.map((_, i) => i);
    const rows = was ?? old.map((_, i) => i);
    const ends = carryEnds(anchor, head, rows, carryRows(old, next), drawn);
    return ends && ends.map((r) => next[r]);
  };

  test("both ends on rows that went: one row, never the two around them", () => {
    expect(marked([h, "A", "B", "C", "D"], [h, "A", "D"], 2, 3)).toEqual(["D", "D"]);
    expect(marked([h, "A", "B", "C", "D"], [h, "A", "D"], 3, 2)).toEqual(["D", "D"]);
    expect(marked([h, "A", "B", "C"], [h, "A"], 2, 3)).toEqual(["A", "A"]);
    expect(marked([h, "A", "B", "D"], [h, "A", "D"], 2, 2)).toEqual(["D", "D"]);
  });

  test("a row that was selected and is still there keeps the selection, whichever end went", () => {
    expect(marked([h, "A", "B", "C", "D"], [h, "A", "B", "D"], 2, 3)).toEqual(["B", "B"]);
    expect(marked([h, "A", "B", "C", "D"], [h, "A", "B", "D"], 3, 1)).toEqual(["B", "A"]);
    expect(marked([h, "A", "B", "C", "D"], [h, "A", "D"], 1, 4)).toEqual(["A", "D"]);
  });

  test("only the header left: nothing is selected, unless the header was", () => {
    expect(marked([h, "A"], [h], 1, 1)).toBeNull();
    expect(marked([h, "A"], [h], 0, 1)).toEqual([h, h]);
  });

  test("in a sorted view, the nearest row is the nearest as drawn; a row Show only hides is never it", () => {
    // Drawn C, B, A; B goes.
    const went = carryRows([h, "A", "B", "C"], [h, "A", "C"]);
    expect(carryEnds(2, 2, [0, 3, 2, 1], went, [0, 2, 1])).toEqual([1, 1]);
    // A hidden: C is left.
    expect(carryEnds(2, 2, [0, 3, 2], went, [0, 2])).toEqual([2, 2]);
  });

  test("rows that only changed places are followed; cells changed where they stand are not moved", () => {
    expect(rowsWent([h, "B", "A", "C"], [h, "A", "B", "C"])).toEqual([0, 2, 1, 3]);
    expect(rowsWent([h, "A", "", "C"], [h, "", "", "C"])).toEqual([0, 1, 2, 3]);
  });
});

describe("a view held as drawn while the table changes (smart tables, step 5)", () => {
  test("rows kept, edited in place, taken out and added are told apart as the cell editor patches them", () => {
    const h = "| A |";
    expect(carryRows([h, "1", "2", "3"], [h, "1", "2", "3"])).toEqual([0, 1, 2, 3]);
    // Row 2 edited in place: the same row.
    expect(carryRows([h, "1", "2", "3"], [h, "1", "two", "3"])).toEqual([0, 1, 2, 3]);
    // Row 2 taken out.
    expect(carryRows([h, "1", "2", "3"], [h, "1", "3"])).toEqual([0, 1, -1, 2]);
    // A row added at the end.
    expect(carryRows([h, "1", "2"], [h, "1", "2", ""])).toEqual([0, 1, 2]);
    // Rows reordered (Keep this order undone): each row follows its words.
    expect(carryRows([h, "a", "b", "c"], [h, "c", "a", "b"])).toEqual([0, 2, 3, 1]);
    // Reordered and one edited: the moved rows by their words, the edited one by what is left.
    expect(carryRows([h, "a", "b", "c"], [h, "c", "a", "B"])).toEqual([0, 2, 3, 1]);
  });

  test("undoing Keep this order under Show only keeps the same rows hidden", () => {
    const h = "| A |";
    // Kept order c, a, b with "a" hidden (index 1 in the kept file); undone to a, b, c.
    const v = view({ order: [0, 1, 2], hidden: [1] });
    const undone = carryView(v, carryRows([h, "c", "a", "b"], [h, "a", "b", "c"]), 3);
    expect(undone.hidden).toEqual([0]);
    expect(undone.order).toEqual([2, 0, 1]);
  });

  test("a sorted view keeps its order; a row added shows at its foot; hidden rows stay hidden", () => {
    const h = "| A |";
    // Drawn 3, 1, 2 (rows from 0: 2, 0, 1); a row added at the end of the file.
    const v = view({ order: [2, 0, 1], hidden: [0] });
    const carried = carryView(v, carryRows([h, "a", "b", "c"], [h, "a", "b", "c", "d"]), 4);
    expect(carried.order).toEqual([2, 0, 1, 3]);
    expect(carried.hidden).toEqual([0]);
    // Row b taken out: the rows after it move up one in the file, not in the drawing.
    const gone = carryView(v, carryRows([h, "a", "b", "c"], [h, "a", "c"]), 2);
    expect(gone.order).toEqual([1, 0]);
    expect(gone.hidden).toEqual([0]);
  });

  test("the editor's state carries a view through typing elsewhere, drops it when its table goes, and keeps it for Back", () => {
    const text = "Intro\n\n| A |\n| - |\n| 2 |\n| 1 |\n";
    let state = EditorState.create({ doc: text, extensions: [tableViews] });
    const from = text.indexOf("| A |");
    state = state.update({
      effects: setTableView.of({ from, view: view({ from, to: text.length - 1, order: [1, 0] }) }),
    }).state;
    expect(viewAt(state, from)?.order).toEqual([1, 0]);
    // Words typed above: the view moves with its table.
    state = state.update({ changes: { from: 0, insert: "New " } }).state;
    expect(viewAt(state, from + 4)?.order).toEqual([1, 0]);
    // Back: the editor's state as JSON, and back again.
    const json = state.toJSON({ tableViews });
    const again = EditorState.fromJSON(json, { extensions: [tableViews] }, { tableViews });
    expect(viewAt(again, from + 4)?.order).toEqual([1, 0]);
    // The table taken out: its view goes.
    state = state.update({ changes: { from: from + 4, to: state.doc.length } }).state;
    expect(state.field(tableViews)).toEqual([]);
  });

  test("a view with nothing left in it is not kept", () => {
    let state = EditorState.create({ doc: "| A |\n| - |\n| 1 |", extensions: [tableViews] });
    state = state.update({
      effects: setTableView.of({ from: 0, view: view({ find: "x" }) }),
    }).state;
    expect(state.field(tableViews)).toHaveLength(1);
    state = state.update({ effects: setTableView.of({ from: 0, view: view() }) }).state;
    expect(state.field(tableViews)).toEqual([]);
  });

  test("the table's line says what the view does", () => {
    const n = { total: 5, shown: 5, matching: 5, inOrder: true };
    const sorted = view({ sort: { column: 1, direction: "asc" }, order: [0, 1, 2, 3, 4] });
    expect(lineWords(sorted, "Expires", n)).toEqual([
      { said: "Sorted by Expires for now", actions: ["Keep this order", "Unsort"] },
    ]);
    expect(lineWords(sorted, "Expires", { ...n, inOrder: false })).toEqual([
      { said: "Out of order", actions: ["Sort again", "Unsort"] },
    ]);
    const only = view({
      ...sorted,
      only: { column: 2, key: "tax", value: "Tax" },
      hidden: [0, 1, 2],
      find: "car",
    });
    expect(lineWords(only, "Expires", { ...n, shown: 2, matching: 1 })).toEqual([
      { said: "Sorted by Expires for now", actions: ["Keep this order, all 5 rows", "Unsort"] },
      { said: "Showing 2 of 5", actions: ["Show all"] },
      { said: "1 of 2 match", actions: [] },
    ]);
  });
});
