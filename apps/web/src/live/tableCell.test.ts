import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { readTable } from "../../../../packages/core/src/tables/index.ts";
import {
  ACTIONS,
  blankRow,
  consumedKeys,
  drawnToSource,
  inCodeSpan,
  leaveAfter,
} from "./tableCell.ts";

const tableOf = (text: string) => {
  const state = EditorState.create({ doc: text });
  const table = readTable(state.doc, 1);
  if (!table) throw new Error("no table");
  return { state, table };
};

describe("a row added by Tab or Enter", () => {
  it("lines up with a tidy table's pipes", () => {
    const { state, table } = tableOf("| Name | Pads |\n| :--- | ---: |\n| a    |    1 |");
    const d = state.sliceDoc(table.delimiter.from, table.delimiter.to);
    expect(blankRow(d, table)).toBe("|      |      |");
  });
  it("gets outer pipes where the table has none, so its empty edge cells stay", () => {
    const { state, table } = tableOf("a | b\n--- | ---\n1 | 2");
    const d = state.sliceDoc(table.delimiter.from, table.delimiter.to);
    const row = blankRow(d, table);
    expect(row).toBe("|  |  |");
    // Read in the table, it gives as many cells as the header.
    const again = tableOf(`a | b\n--- | ---\n1 | 2\n${row}`);
    expect(again.table.body.length).toBe(2);
    expect(again.table.body[1]?.cells.length).toBe(2);
  });
});

describe("a line break in a cell", () => {
  it("is refused inside a code span, allowed outside", () => {
    const text = "a `x|y` b";
    expect(inCodeSpan(text, 0)).toBe(false);
    expect(inCodeSpan(text, 3)).toBe(true);
    expect(inCodeSpan(text, 6)).toBe(true);
    expect(inCodeSpan(text, 8)).toBe(false);
  });
  it("knows a span's closing run must be as long as its opening one", () => {
    const text = "``a ` b`` c";
    expect(inCodeSpan(text, 5)).toBe(true);
    expect(inCodeSpan(text, 10)).toBe(false);
  });
  it("does not take an escaped or unclosed backtick for a span", () => {
    expect(inCodeSpan("a \\`b` c", 5)).toBe(false);
    expect(inCodeSpan("a `b c", 4)).toBe(false);
  });
});

describe("leaving a table into the text", () => {
  const leave = (text: string) => {
    const state = EditorState.create({ doc: text });
    const table = readTable(state.doc, 1);
    if (!table) throw new Error("no table");
    const l = leaveAfter(state, table.to);
    const after = state.update({ changes: { from: l.at, insert: l.insert } }).state;
    const doc = after.doc.toString();
    return `${doc.slice(0, l.cursor)}|${doc.slice(l.cursor)}`;
  };
  const t = "| a |\n| --- |\n| 1 |";
  it("at the note's end: a blank line, then the cursor's own line", () => {
    expect(leave(t)).toBe(`${t}\n\n|`);
    expect(leave(`${t}\n`)).toBe(`${t}\n\n|`);
  });
  it("before a paragraph: blank lines above and below, the ones there used", () => {
    expect(leave(`${t}\n\nNext`)).toBe(`${t}\n\n|\n\nNext`);
    expect(leave(`${t}\n\n\n\nNext`)).toBe(`${t}\n\n|\n\nNext`);
  });
  it("before a heading straight after the table", () => {
    expect(leave(`${t}\n# Head`)).toBe(`${t}\n\n|\n\n# Head`);
  });
  it("after the table's block id, which stays the table's", () => {
    expect(leave(`${t}\n^tbl\n\nNext`)).toBe(`${t}\n^tbl\n\n|\n\nNext`);
    expect(leave(`${t}\n^tbl`)).toBe(`${t}\n^tbl\n\n|`);
  });
});

describe("a click in a drawn cell", () => {
  it("lands at the same letter in the cell's source, marks and all", () => {
    // "bo|ld word" drawn from "**bold** word"
    expect(drawnToSource("bold word", 2, "**bold** word")).toBe(4);
    // after "shown" in a link with its target hidden
    expect(drawnToSource("see shown", 9, "see [[Note\\|shown]]")).toBe(19);
    expect(drawnToSource("see shown", 5, "see [[Note\\|shown]]")).toBe(13);
    // an entity drawn as one character
    // never inside it: after the "&" is after "&amp;"
    expect(drawnToSource("a & b", 3, "a &amp; b")).toBe(7);
    expect(drawnToSource("a & b", 2, "a &amp; b")).toBe(2);
    expect(drawnToSource("x © y", 3, "x &#169; y")).toBe(8);
  });
  it("at the start, and in the cell's empty space at its end", () => {
    expect(drawnToSource("bold", 0, "**bold**")).toBe(0);
    expect(drawnToSource("bold", 4, "**bold**")).toBe(8);
  });
});

describe("a row or column action that cannot apply", () => {
  const { table } = tableOf("| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
  const why = (id: string, row: number, col: number) =>
    ACTIONS.find((a) => a.id === id)?.cannot?.({ row, col }, table) ?? null;
  it("says so in core's words, without asking core", () => {
    expect(why("row-down", 0, 0)).toBe("The header row cannot move");
    expect(why("row-up", 1, 0)).toBe("Already the first row");
    expect(why("row-top", 1, 0)).toBe("Already the first row");
    expect(why("row-bottom", 2, 0)).toBe("Already the last row");
    expect(why("row-down", 1, 0)).toBeNull();
    expect(why("row-delete", 0, 0)).toBe("The header row cannot be deleted");
    expect(why("row-above", 0, 0)).toBe("Nothing can go above the header row");
    expect(why("row-below", 0, 0)).toBeNull();
    expect(why("col-move-left", 1, 0)).toBe("Already the first column");
    expect(why("col-move-right", 1, 1)).toBe("Already the last column");
    expect(why("col-delete", 1, 1)).toBeNull();
  });
  it("names every action once, its keys unique", () => {
    const ids = ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = ACTIONS.flatMap((a) => a.keys ?? []);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("keys a cell consumes", () => {
  it("never take a row or column action's key, on a Mac or on Linux and Windows", () => {
    for (const mac of [true, false]) {
      // As CodeMirror reads a key: Mod is Cmd on a Mac and Ctrl elsewhere.
      const read = (k: string) => k.replace(/^Mod-/, mac ? "Meta-" : "Ctrl-");
      const actions = new Set(ACTIONS.flatMap((a) => (a.keys ?? []).map(read)));
      for (const k of consumedKeys(mac))
        expect(actions.has(read(k)), `${k} on mac=${mac}`).toBe(false);
    }
  });
});
