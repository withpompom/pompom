// Print in the Dock app's window (docs/dock-step3-plan.md, 3.6). WebKit's window answers
// `window.print()` with nothing, so in the window the page tells the window it is ready (`print`)
// and the window prints the page with macOS's own Print panel; in a browser, `window.print()` as
// before. The Graph's printout is handed over once, on the user's Print, and the window prints
// it in a page of its own, with scripts off: never the app's page.
import { tellWindow } from "./windowLinks.ts";

/** Prints what the page shows, with its print rules: the window's Print in the window. */
export function printPage(w: Window = window, ua?: string): void {
  if (!tellWindow({ kind: "print" }, w, ua)) w.print();
}

let held: string | undefined;

/**
 * The Graph's printout, bound to its view and the vault's state by the card before it gets here:
 * in the window it is held for the window to take once, and the window is told; elsewhere it is
 * not held. Whether the window was told.
 */
export function printInWindow(html: string, w: Window = window, ua?: string): boolean {
  held = html;
  if (tellWindow({ kind: "print", what: "graph" }, w, ua)) return true;
  held = undefined;
  return false;
}

/** The printout the window takes, once: a second ask gets nothing. */
export function takePrintout(): string | null {
  const html = held ?? null;
  held = undefined;
  return html;
}

/**
 * The window's File, Print (3.6): the page's own Print for what is on screen, as Cmd-P typed
 * there runs it (a note's print copy; the Graph's line saying where to print from), never a raw
 * print the page did not ask for. Cmd-P is sent to what holds the focus; if nothing takes it, the
 * page prints as a browser's Print would. Whether the window was told.
 */
export function printCommand(doc: Document, mac = true, w: Window = window, ua?: string): boolean {
  const target = doc.activeElement ?? doc.body;
  const key = new KeyboardEvent("keydown", {
    key: "p",
    code: "KeyP",
    metaKey: mac,
    ctrlKey: !mac,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  Object.defineProperty(key, "keyCode", { get: () => 80 });
  if (target && !target.dispatchEvent(key)) return true;
  printPage(w, ua);
  return true;
}
