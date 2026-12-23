// Input methods are never read as keys (docs/keyboard-plan.md, section 9). Every handler outside
// CodeMirror, the page's key layer and the block menu's, asks first whether an event belongs to an
// input method: composing, keyCode 229, the key "Process", a composition under way, or one just
// confirmed (its Enter or Space is the input method's). One tracker for the page, so the layer and
// the menu agree.
import { type EditorView, ViewPlugin } from "@codemirror/view";

/** Set while the editor sends the end of a composition the browser never ended. */
let endingStale = false;
/** Whether the compositionend being handled is the editor's own end of a stale composition. */
export const staleEnd = () => endingStale;

/** Keys right after a composition is confirmed belong to the input method. */
const CONFIRM_MS = 100;

let composing = false;
let confirmedAt = -1e9;

if (typeof document !== "undefined") {
  document.addEventListener(
    "compositionstart",
    () => {
      composing = true;
    },
    true,
  );
  document.addEventListener(
    "compositionend",
    () => {
      composing = false;
      // The editor's own end of a composition the browser never ended (staleComposition, below)
      // confirms nothing: the key that found it is a key. Any other end confirms, a page's own
      // included (the editing tests send theirs).
      if (!endingStale) confirmedAt = performance.now();
    },
    true,
  );
  // The focus went elsewhere: a composition cannot be going on here any more.
  const lost = () => {
    composing = false;
  };
  window.addEventListener("blur", lost);
  document.addEventListener("focusout", lost, true);
}

/**
 * The same for a plain field, by what the event says and a composition just confirmed, never by the
 * page's count of one under way: only the editor mends a composition whose end never came
 * (staleComposition), and in a field its keys would stay dead until the focus left it.
 */
export const imeFieldEvent = (e: KeyboardEvent): boolean =>
  e.isComposing ||
  e.keyCode === 229 ||
  e.key === "Process" ||
  performance.now() - confirmedAt < CONFIRM_MS;

/** An event that belongs to an input method: nothing reads it as a key. */
export function imeEvent(e: KeyboardEvent, view?: EditorView): boolean {
  return imeFieldEvent(e) || composing || !!view?.composing || !!view?.compositionStarted;
}

/** How long a composition must have been silent before a plain key may end it. */
const STALE_MS = 1000;
/** Keys that never act by themselves, so never a sign. */
// AltGraph alone (Windows, Linux), the OS key and Symbol are modifiers too: none ends a composition
// (review of a-open-fixes, 27 November 2026).
const MODIFIERS = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "OS",
  "Symbol",
  "CapsLock",
  "Fn",
  "Hyper",
  "Super",
]);

/**
 * A composition the browser never ended is ended at the next key (27 November 2026, through
 * Desk: in a long-running window, after Enter started a nested item, Enter and Tab stopped working
 * and Tab took the focus to the page's buttons, until the window was restarted). CodeMirror counts
 * a composition from its compositionstart to its compositionend, and while one has changed the
 * text it ignores every key, so the browser's own Tab moves the focus away; it never ends one by
 * itself (a blur does not). When the end never arrives (the window losing the focus mid-way, the
 * Mac's inline predictions or its accent menu cut short), the editor is left deaf until reloaded.
 * The sign: a key the browser itself says is no input method's (not composing, not keyCode 229,
 * not "Process", not a modifier) while the editor still counts a composition that has been silent
 * (no compositionstart or compositionupdate) for STALE_MS. A real composition updates with each
 * key, so it is never ended. The editor is sent the missing end before it sees the key, which then
 * acts as usual. Not on Android, where CodeMirror reads compositions through EditContext and has
 * no such count.
 */
export const staleComposition = ViewPlugin.define((view) => {
  let heard = 0;
  const composing = () => {
    heard = performance.now();
  };
  const key = (e: KeyboardEvent) => {
    if (!e.isTrusted || !view.compositionStarted) return;
    if (e.isComposing || e.keyCode === 229 || e.key === "Process" || MODIFIERS.has(e.key)) return;
    if (performance.now() - heard < STALE_MS) return;
    endingStale = true;
    try {
      view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { data: "" }));
    } finally {
      endingStale = false;
    }
    // CodeMirror then takes the next key, this one, for the end's own confirming key on Safari and
    // drops it (InputState.ignoreDuringComposition): an end that never came has no such key.
    const input = (view as unknown as { inputState?: { compositionPendingKey: boolean } })
      .inputState;
    if (input) input.compositionPendingKey = false;
  };
  // On the editor's outer element, in the capture phase: before the editor's own handler, which
  // is on its content and would drop the key.
  view.dom.addEventListener("keydown", key, true);
  view.contentDOM.addEventListener("compositionstart", composing);
  view.contentDOM.addEventListener("compositionupdate", composing);
  return {
    destroy: () => {
      view.dom.removeEventListener("keydown", key, true);
      view.contentDOM.removeEventListener("compositionstart", composing);
      view.contentDOM.removeEventListener("compositionupdate", composing);
    },
  };
});
