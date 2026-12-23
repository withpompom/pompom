// The line said after pinning or unpinning from outside the At hand tab (docs/at-hand-tab-plan.md,
// section 2): "Pinned to At hand" with Show, which switches the column to the tab with the new pin
// marked for a moment, so a pin made from the bar or the note's menu is never invisible (rule 12);
// not said when the tab is already in view, where the pin is seen arriving. "Unpinned Grippers"
// with Undo, which pins it again where it was. Drawn by ShowLine.
import { addPin, mark, pinAbove, removePin, type TabPin, tabNow } from "./atHandTab.ts";
import { showTab, tabInView } from "./leftColumn.ts";

export const PIN_LINE_EVENT = "pompom-pin-line";

export interface PinLine {
  words: string;
  /** Show: the At hand tab, the pin marked. */
  show?: string;
  undo?: () => void;
  problem?: boolean;
}

export function sayPinLine(line: PinLine | undefined) {
  window.dispatchEvent(new CustomEvent<PinLine | undefined>(PIN_LINE_EVENT, { detail: line }));
}

/** Show the At hand tab with a pin marked: the notice's Show. */
export function showPin(path: string) {
  showTab("at-hand");
  mark(path);
}

/** Said after a pin or unpin from the bar or the note's menu. */
export function pinShownNotice(
  path: string,
  pinned: boolean,
  problem?: string,
  undo?: () => void,
  /** The row's own title, when the caller has it, so the line names it as the row did. */
  shownAs?: string,
) {
  if (problem) return sayPinLine({ words: problem, problem: true });
  if (pinned) {
    if (tabInView("at-hand")) return;
    return sayPinLine({ words: "Pinned to Desk", show: path });
  }
  const title = shownAs ?? path.replace(/^.*\//, "").replace(/\.md$/i, "");
  sayPinLine({ words: `Unpinned ${title}`, ...(undo ? { undo } : {}) });
}

/**
 * Unpin, with an Undo that pins it again below the pin it sat under in its run, or at the top of its
 * run when it was first, so Undo puts it back where it was.
 */
export async function unpinWithUndo(
  path: string,
  pins: readonly TabPin[] = tabNow()?.answer.pinned ?? [],
): Promise<{ problem?: string; undo: () => void }> {
  const me = pins.find((p) => p.path === path);
  const below = pinAbove(pins, path);
  const problem = await removePin(path);
  const undo = () => {
    void addPin(
      {
        path,
        kind: me?.kind ?? "note",
        title: me?.title ?? path,
        ...(me?.private ? { private: true } : {}),
      },
      below,
    ).then((p) => {
      if (p) sayPinLine({ words: p, problem: true });
    });
  };
  return { ...(problem ? { problem } : {}), undo };
}

/**
 * Pin or unpin a note from its own page (the note's menu, and the pin in the note's header, 13 November 2026), with the line said after it: "Pinned to Desk" with Show, or "Unpinned …" with
 * Undo.
 */
export function pinNoteFromPage(path: string, title: string | undefined, pinned: boolean) {
  if (pinned) void unpinWithUndo(path).then((r) => pinShownNotice(path, false, r.problem, r.undo));
  else
    void addPin({
      path,
      kind: "note",
      title: title ?? path.replace(/^.*\//, "").replace(/\.md$/i, ""),
    }).then((problem) => pinShownNotice(path, true, problem));
}
