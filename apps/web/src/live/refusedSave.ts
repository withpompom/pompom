// The editor's answers that are decisions, not drawing (a-request-loop, 4 December 2026): how a save
// Pompom refused as sent is tried again, and whether an editor holds an update reload for a moment
// or until something changes. LiveEditor calls these; kept apart, with nothing of the browser in
// them, so each rule is tested on its own.

import { failedSaves, refusedRetryMs } from "../versionCheck.ts";

/**
 * Saves Pompom refused as sent while an update reload waits (docs/version-check-plan.md, draft 4).
 * Each refusal says what comes next: keep the words for the reload (refused three times and read
 * back the same from this browser's storage), or try again after `refusedRetryMs` (5 seconds,
 * doubling up to 5 minutes). While a try waits, the reload's line said again does not send the
 * note again; focus or the reload asked again may, once for each wait.
 */
export function refusedSaves() {
  const counts = failedSaves();
  /** A try is waiting for its time, and whether it was already woken early. */
  let waiting = false;
  let woken = false;
  return {
    /** A save of `text` refused as sent; `kept` reads the words back from this browser. */
    refused(text: string, kept: (text: string) => boolean): "keep" | number {
      const n = counts.failed(text);
      if (counts.stuck(text) && kept(text)) {
        waiting = false;
        return "keep";
      }
      waiting = true;
      woken = false;
      return refusedRetryMs(n);
    },
    /** A save is being sent now: no try waits. */
    trying(): void {
      waiting = false;
    },
    /** A save went through. */
    saved(): void {
      counts.saved();
      waiting = false;
    },
    /** The reload's line said (again): a refused save may go now only if no try waits. */
    mayRetryOnReload(): boolean {
      return !waiting;
    },
    /** Focus, or the reload asked again: a waiting try goes now, once in each wait. */
    wake(): boolean {
      if (!waiting || woken) return false;
      woken = true;
      return true;
    },
  };
}

/** What an editor knows when an update reload asks whether it may go. */
export interface ReloadFacts {
  /** The update reload is a move-load (docs/stale-page-plan.md, 5). */
  move: boolean;
  /** An opened file outside the vault. */
  opened: boolean;
  /** This editor's view is still the one asked about. */
  current: boolean;
  /** A clash with another app's version, not yet settled. */
  conflict: boolean;
  /** The note held back, for a move or a hand-over. */
  heldBack: boolean;
  readOnly: boolean;
  /** The note's privacy changed since it opened. */
  privacyChanged: boolean;
  /** Something on its way that passes by itself: a save, a put-back, an upload, words not kept. */
  busy: boolean;
}

/**
 * "held" for a reason that does not pass by itself (the reload stops looking until the page or this
 * editor changes), "wait" for one that does, undefined when the editor is ready.
 */
export function reloadHold(f: ReloadFacts): "held" | "wait" | undefined {
  if (f.opened && !f.move) return "held";
  if (!f.current) return "wait";
  if (f.conflict || f.heldBack || f.readOnly || f.privacyChanged) return "held";
  return f.busy ? "wait" : undefined;
}
