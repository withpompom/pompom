// Where the Contents tab's list goes: the left column makes the element, and the note page puts
// its outline there (a portal), so the outline keeps the page's own editor and state while it lives
// in the column. The Graph's Map tab works the same way: the Graph page draws its controls into the
// column, so their state lives in the page and survives a change of tab.
import { useSyncExternalStore } from "react";

function makeSlot() {
  let slot: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const setSlot = (el: HTMLElement | null) => {
    if (slot === el) return;
    slot = el;
    for (const l of listeners) l();
  };
  const useSlot = (): HTMLElement | null =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      () => slot,
    );
  return [setSlot, useSlot] as const;
}

export const [setContentsSlot, useContentsSlot] = makeSlot();
export const [setMapSlot, useMapSlot] = makeSlot();
