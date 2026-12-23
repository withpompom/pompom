// Ctrl-K and Ctrl-Y on a Mac (docs/keyboard-plan.md, section 5). Ctrl-K cuts to the end of the line,
// as in every Mac text box, and Ctrl-Y puts back what it cut. The words wait in the page only: one
// entry, never the clipboard, never saved, gone when the page is. Two cuts in a row make one entry,
// as the Mac's own do. Linux and Windows keep Ctrl-Y as redo; this extension does nothing there.
import { deleteToLineEnd, isolateHistory } from "@codemirror/commands";
import { type Extension, Prec, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { imeEvent } from "./ime.ts";

let kept = "";

/** The cut just made, to add the next one to: the text it left and where the caret stood. */
let last: { doc: Text; head: number } | null = null;

const isMac = () => typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/** The pieces the command in hand is taking out, while there is one. */
let cutting: string[] | null = null;

/** Ctrl-K cuts to the line's end into the entry; Ctrl-Y inserts it at the caret. Mac only. */
export function killRing(): Extension {
  if (typeof navigator !== "undefined" && !isMac()) return [];
  return [
    EditorView.updateListener.of((u) => {
      for (const tr of u.transactions) {
        // Anything but the cut itself, a move of the caret or a change, ends a run of cuts.
        if (!cutting && (tr.docChanged || tr.selection)) last = null;
        if (cutting)
          tr.changes.iterChanges((from, to) => {
            cutting?.push(tr.startState.sliceDoc(from, to));
          });
      }
    }),
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(e, view) {
          if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false;
          // Caps Lock gives the capital.
          const letter = e.key.toLowerCase();
          if (letter !== "k" && letter !== "y") return false;
          // An input method's own Ctrl-K and Ctrl-Y are left to it.
          if (imeEvent(e, view)) return false;
          if (view.state.readOnly) return false;
          e.preventDefault();
          if (letter === "k") {
            const before = view.state;
            cutting = [];
            try {
              deleteToLineEnd(view);
            } finally {
              const words = (cutting as string[]).join("");
              cutting = null;
              if (view.state.doc !== before.doc) {
                const again = last?.doc === before.doc && last.head === before.selection.main.head;
                kept = again ? kept + words : words;
                last = { doc: view.state.doc, head: view.state.selection.main.head };
              }
            }
            return true;
          }
          // Ctrl-Y: a quiet nothing when nothing was cut, as in the Mac's own boxes.
          last = null;
          if (!kept) return true;
          view.dispatch(
            view.state.update(view.state.replaceSelection(kept), {
              scrollIntoView: true,
              userEvent: "input.paste",
              // Typing right after is its own step in undo.
              annotations: isolateHistory.of("full"),
            }),
          );
          return true;
        },
      }),
    ),
  ];
}
