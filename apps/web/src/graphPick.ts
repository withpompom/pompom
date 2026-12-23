// A note or folder picked in the left column while the Graph is on screen: the Graph hears it and
// selects the note on the map, or puts the folder in its filter (docs/graph-column-plan.md). The
// column never leaves the Graph for a single click; the address follows the Graph's selection.
import { closeOver } from "./leftColumn.ts";

export interface GraphPick {
  kind: "note" | "folder";
  path: string;
}

export const GRAPH_PICK = "pompom-graph-pick";

export function pickOnGraph(pick: GraphPick) {
  window.dispatchEvent(new CustomEvent<GraphPick>(GRAPH_PICK, { detail: pick }));
  // Below 1,280 px the column slid over the map closes, so the map and the panel are in view.
  closeOver();
}

/** The note the Graph's address was moved to by a rename or move of the selected note. */
let followed: string | undefined;
/** Say that the address now names the selected note at its new path, not a new pick. */
export function markFollowed(path: string) {
  followed = path;
}
/** Whether the address names the selected note followed through a rename; asked once. */
export function wasFollowed(path: string): boolean {
  const yes = followed === path;
  followed = undefined;
  return yes;
}
