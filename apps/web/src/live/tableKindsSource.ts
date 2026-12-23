import type { EditorState } from "@codemirror/state";
import type { ColumnKind } from "../../../../packages/core/src/tables/index.ts";

/**
 * The smart tables' kinds of a table, for the cell editor (tableCell.ts): set by tableKinds.ts,
 * which imports the cell editor. Kept in a module of its own, which imports neither, so whichever
 * of the two loads first, setting it never reaches a module still loading.
 */
export const kindsSource: {
  get: ((state: EditorState, tableFrom: number) => ColumnKind[] | null) | null;
} = { get: null };
