// Add to … in the command bar (docs/smart-table-plan.md, "6. Add a row from anywhere"): "Add to
// Renewals" typed in the bar finds the vault's tables by their note's title and the heading above
// them (core's `tables list`); one chosen opens the same row of fields as + New row under a table
// (live/tableNewRow.ts), here under the bar. Add writes the row through core's `table row add`
// against the note as it was read (its hash), in its place if the table is in order; the bar then
// says "Added to Renewals" with Undo, which puts the note back as it was if nothing changed since,
// and Show, which opens the note.
import { Text } from "@codemirror/state";
import { useEffect, useRef, useState } from "react";
import { columnKinds, readTable, tableCells } from "../../../packages/core/src/tables/index.ts";
import { CommandFailed, call } from "./api.ts";
import { addedWords, NewRow, type RowState } from "./live/tableNewRow.ts";

/** A table as `tables list` gives it. */
export interface ListedTable {
  path: string;
  title: string;
  table: number;
  line: number;
  heading?: string;
  columns: string[];
  rows: number;
}

/** The table's name in the bar: the heading above it, or its note's title. */
export const tableName = (t: ListedTable) => t.heading || t.title;

/** What the bar says once the row is in, with Undo and Show. */
export interface RowAdded {
  said: string;
  path: string;
  undo: () => Promise<string | undefined>;
}

/** "add to" and the words after it, or nothing when the words do not start so. */
export function addToWords(q: string): string | undefined {
  const m = /^\s*add to(?:\s+(.*))?$/i.exec(q);
  return m ? (m[1] ?? "").trim() : undefined;
}

export function BarAddRow({
  table,
  onAdded,
  onCancel,
}: {
  table: ListedTable;
  onAdded: (added: RowAdded) => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | undefined>();
  // The latest callbacks, so the fields are made once per table however often the bar draws.
  const added = useRef(onAdded);
  added.current = onAdded;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    let live = true;
    let row: NewRow | null = null;
    void call<{ source?: { text: string; hash: string } }>("render", {
      note: table.path,
      target: "app",
      parts: "text",
    }).then(
      (r) => {
        const host = box.current;
        if (!live || !host) return;
        const source = r.source;
        const text = source?.text.replace(/\r\n?/g, "\n") ?? "";
        const doc = Text.of(text.split("\n"));
        const found = table.line <= doc.lines ? readTable(doc, table.line) : null;
        if (!source || !found || found.depth !== 0 || doc.line(table.line).from !== found.from) {
          setProblem("This table has moved since; type Add to again.");
          return;
        }
        const kinds = columnKinds(tableCells(text, found));
        const state: RowState = {
          words: Array(found.columns).fill(""),
          ticks: Array(found.columns).fill(false),
          focus: 0,
        };
        const name = tableName(table);
        row = new NewRow(
          {
            kinds: () => kinds,
            ask: (col) => ({ note: table.path, text, line: table.line, column: col + 1 }),
            mount: (el) => host.append(el),
            table: () => null,
            cancelled: () => cancel.current(),
            submit: async (cells) => {
              const w = await call<{
                hash?: string;
                placed?: "in order" | "at the foot";
                by?: string;
              }>("table row add", {
                note: table.path,
                line: table.line,
                expected: source.hash,
                cells,
              });
              const after = w.hash;
              const where = addedWords(w).replace(/^Added /, "");
              added.current({
                said: `Added to ${name} ${where}`,
                path: table.path,
                undo: async () => {
                  if (!after) return "Nothing to undo";
                  try {
                    await call("note write", {
                      note: table.path,
                      text: source.text,
                      expected: after,
                      reason: `Took out the row added to ${name}`,
                    });
                    return undefined;
                  } catch (e) {
                    return e instanceof CommandFailed && /changed/i.test(e.message)
                      ? `${table.title} has changed since; open it to take the row out`
                      : (e as Error).message;
                  }
                },
              });
              return undefined;
            },
          },
          found.columns,
          state,
        );
        row.focusField(0);
      },
      (e) => {
        if (live) setProblem((e as Error).message || "This table could not be read.");
      },
    );
    return () => {
      live = false;
      row?.close(false);
    };
  }, [table]);

  return (
    <div className="bar-addrow">
      <p className="bar-section">
        Add to {tableName(table)}
        {table.heading ? <span className="bar-hint">in {table.title}</span> : null}
      </p>
      <div ref={box} className="bar-addrow-fields" />
      {problem ? (
        <p className="bar-addrow-problem" role="status">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
