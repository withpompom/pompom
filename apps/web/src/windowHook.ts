// The Dock app's window asks the page about unsaved words before it quits or retires
// (docs/dock-step2-plan.md, 2.6, point 8): the page answers yes or no, how many notes hold them, and
// whether they are all kept in this browser to be offered back (2.8), never their names or text. Only the page in the window's main frame answers: a frame inside it
// (a clipped page, a generated view) never has the hook.
import { printCommand, takePrintout } from "./windowPrint.ts";

/** What the page tells the window. */
export interface UnsavedAnswer {
  unsaved: boolean;
  count: number;
  /**
   * Whether every unsaved word is kept in this browser, so the next window offers it back: false
   * when a copy could not be written (storage full), and the window then never says they are kept
   * (Codex, Dock step 2.8).
   */
  kept: boolean;
}

/** The answer, from how many notes hold unsaved words now and whether they are all kept. */
export const unsavedAnswer = (count: number, kept: boolean): UnsavedAnswer => ({
  unsaved: count > 0,
  count: Math.max(0, Math.floor(count)),
  kept,
});

/** What the window's Edit menu asks the page to do: undo or redo a step. */
export type MenuEdit = "undo" | "redo";

/**
 * The window's Edit, Undo and Redo, chosen with the mouse, run the page's own undo, as Cmd-Z and
 * Cmd-Shift-Z typed do (docs/dock-step3-plan.md, 3.5, rule 15): WebKit's own `undo:` would change
 * the editor's text behind its back. The same chord is sent to what holds the focus (the editor,
 * the note at rest, a field), so each undoes as it would for the key. A plain field the page leaves
 * the key to undoes by its own stack, as the browser does for the key. Whether something took it.
 */
export function menuEdit(doc: Document, edit: MenuEdit, mac = true): boolean {
  const target = doc.activeElement ?? doc.body;
  if (!target) return false;
  const key = new KeyboardEvent("keydown", {
    key: edit === "redo" ? "Z" : "z",
    code: "KeyZ",
    metaKey: mac,
    ctrlKey: !mac,
    shiftKey: edit === "redo",
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  // The key's code as a real key-down has it: the editor's keymap reads a shifted letter by it
  // (Cmd-Shift-Z as redo), and KeyboardEventInit cannot set it.
  Object.defineProperty(key, "keyCode", { get: () => 90 });
  if (!target.dispatchEvent(key)) return true;
  const field = target as Partial<HTMLInputElement>;
  if (target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && field.type === "text"))
    return doc.execCommand(edit);
  return false;
}

/**
 * Puts `pompomUnsaved` on `win` when it is the main frame, fixed so nothing later replaces it, and
 * `pompomTab`, the page's own name for its feed: the window names it when it is shown, so the
 * server sends the place to this page and no other (docs/dock-step3-plan.md, 3.1), and
 * `pompomUndo` and `pompomRedo` for the window's Edit menu (3.5). Whether they were put there.
 */
export function installWindowHook(
  win: Window,
  count: () => number,
  kept: () => boolean,
  tab?: () => string,
): boolean {
  if (win.top !== win || "pompomUnsaved" in win) return false;
  const fixed = (name: string, value: () => unknown) =>
    Object.defineProperty(win, name, {
      value,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  fixed("pompomUnsaved", () => unsavedAnswer(count(), kept()));
  if (tab) fixed("pompomTab", tab);
  // The window's Edit menu (3.5): the page's own undo and redo, never WebKit's.
  // Cmd on a Mac, where the window is; Ctrl elsewhere, as the editor's Mod is.
  const mac = () => /Mac|iPhone|iPad/.test(win.navigator?.platform ?? "Mac");
  fixed("pompomUndo", () => menuEdit(win.document, "undo", mac()));
  fixed("pompomRedo", () => menuEdit(win.document, "redo", mac()));
  // The window's Print (3.6): File, Print runs the page's own; the Graph's printout taken once.
  fixed("pompomPrint", () => printCommand(win.document, mac(), win));
  fixed("pompomPrintout", () => takePrintout());
  return true;
}
