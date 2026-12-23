// Giving the focus back to the editor, at the same place. The editor's own focus call writes its
// selection back to the page, so the cursor, the selection and the undo history are as they were.

type Host = HTMLElement & { liveView?: { focus(): void } };

/** Put the focus back in the editor on screen; false when there is none (Reading, or no note). */
export function focusEditor(): boolean {
  const host = document.querySelector<Host>(".live-editor");
  if (!host?.liveView) return false;
  host.liveView.focus();
  return true;
}

/** Whether the focus is in the editor now. */
export const inEditor = () => document.activeElement?.closest(".live-editor") != null;

/** Put the focus on the Graph's map, when it is on screen; false when it is not. */
export function focusMap(): boolean {
  const map = document.querySelector<HTMLElement>(".graph-canvas");
  if (!map) return false;
  map.focus({ preventScroll: true });
  return true;
}

/** Give the focus back to the page: the editor, else the Graph's map. */
export const focusPage = () => focusEditor() || focusMap();
