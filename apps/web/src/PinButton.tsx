// The pin in a note's header, between the note's menu and the bin, on every note, daily notes too
// (13 November 2026, through Desk): outlined in the menu's grey while the note is not on Desk,
// filled while it is, so the pin's state is seen without opening the menu. One click pins or
// unpins, with the same line as the menu's Pin to Desk ("Pinned to Desk · Show", or "Unpinned …"
// with Undo). Shown only where the Desk piece is on, as the menu's item is; the menu keeps its item
// as a second way (rule 12).
import { useEffect, useSyncExternalStore } from "react";
import { onTab, startTab, tabNow } from "./atHandTab.ts";
import { Pin } from "./icons.tsx";
import { pinNoteFromPage } from "./pinNotice.ts";
import { usePiece } from "./usePiece.ts";

export function PinButton({ path, title }: { path: string; title?: string }) {
  const on = usePiece("at-hand");
  const kept = useSyncExternalStore(onTab, tabNow);
  // Desk's answer holds the pins; asked here too, so the pin is right with the column closed.
  useEffect(() => {
    if (on) startTab();
  }, [on]);
  if (!on) return null;
  const pinned = kept?.answer.pinned.some((p) => p.path === path) ?? false;
  const label = pinned ? "Unpin" : "Pin to Desk";
  return (
    <button
      type="button"
      className="icon-button note-pin-button"
      // The label says what a click does; no aria-pressed beside it, which would say it twice.
      aria-label={label}
      title={label}
      // Until Desk's first answer the state is not known: a click then could pin a pinned note.
      disabled={!kept}
      // The editor keeps the caret.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => pinNoteFromPage(path, title, pinned)}
    >
      <Pin pinned={pinned} />
    </button>
  );
}
