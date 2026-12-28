// A note at rest (docs/one-page-plan.md, section 1): drawn whole and not yet editable, so it can be
// read, selected and copied without any source showing, while its links, task boxes, fold arrows,
// handles and margin still work. A click in the words starts writing where you clicked, Enter
// starts writing at the end; Escape or a click outside the note's column puts it at rest again.
//
// Resting is not holding. The held state (`writable` in LiveEditor.tsx, CodeMirror's readOnly) is
// for while a put-back or a clash is settled, and many controls read readOnly as "held". Resting is
// its own compartment that turns off only `editable`, so readOnly keeps meaning held.
import { isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  Compartment,
  type EditorSelection,
  EditorState,
  type Extension,
  Facet,
  Prec,
  type StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin } from "@codemirror/view";
import { ADDRESS_ENDS } from "@pompom/core/address-end";
import { setCursor } from "./cursorState.ts";
import { control, endFresh, isFresh, renderNow } from "./focus.ts";
import { inEchoes } from "./stay.ts";

export const resting = new Compartment();
const atRestFacet = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

/** The note is at rest: drawn whole, not editable. */
export const isResting = (state: EditorState) => state.facet(atRestFacet);

export { control } from "./focus.ts";

export const restExt = (yes: boolean): Extension =>
  yes
    ? [
        atRestFacet.of(true),
        Prec.highest(EditorView.editable.of(false)),
        // Read as a page, not as a text box.
        EditorView.contentAttributes.of({ "aria-readonly": "true" }),
      ]
    : [];

/**
 * The note's column, which holds the focus at rest (docs/keyboard-plan.md, section 9): outside the
 * editor's content, not editable, so no input method wakes, and it names the note to a screen
 * reader and to the page's keys, where the page's body names nothing.
 */
export const ownerOf = (view: EditorView): HTMLElement | null =>
  view.dom.closest<HTMLElement>(".note-card");

/**
 * Give the focus to the note's column, unless something else holds it: the command bar, a menu, a
 * form, Files or Contents keep it. Only the page's ground, the editor's own text, a link or box in
 * it, and what is about to close (the note's menu or card) hand it over.
 */
export function focusOwner(view: EditorView) {
  const owner = ownerOf(view);
  if (!owner) return;
  const on = document.activeElement;
  const free =
    !on || on === document.body || on === owner || view.dom.contains(on) || on === view.contentDOM;
  if (!free) return;
  if (!owner.hasAttribute("tabindex")) owner.tabIndex = -1;
  owner.focus({ preventScroll: true });
}

/**
 * Where the block cursor lands on coming to rest after writing, set by the cursor's extension: the
 * selection and effects to go in the same transaction as coming to rest, so the note is drawn once.
 */
export interface Landing {
  /** Set in the same transaction: only where the note is not being drawn again for it (see land). */
  selection?: EditorSelection;
  effects: StateEffect<unknown>[];
  /** Run once the focus has left the editor and the note is drawn at rest. */
  after?: () => void;
}
export const landing = Facet.define<
  (view: EditorView) => Landing | null,
  ((view: EditorView) => Landing | null) | undefined
>({ combine: (v) => v[0] });

/**
 * Put the note at rest: the fresh drawing of an edited block is asked for at once, and the focus
 * goes to the note's column. `land` is Escape from writing: the block cursor stands on the block
 * just written in, so a writer can step out, move and step back in without the mouse.
 */
export function rest(view: EditorView, o: { land?: boolean } = {}) {
  const had = view.hasFocus;
  let land: Landing | null | undefined;
  if (!isResting(view.state)) {
    // Put at rest before anything was written: as the note was opened, with no block cursor.
    land = o.land && !isFresh(view.state) ? view.state.facet(landing)?.(view) : null;
    view.dispatch({
      effects: [
        resting.reconfigure(restExt(true)),
        renderNow.of(null),
        endFresh.of(null),
        ...(land?.effects ?? []),
      ],
      ...(land?.selection ? { selection: land.selection, userEvent: "select" } : {}),
      // Nothing made at rest can join a step of the writing before it.
      annotations: isolateHistory.of("full"),
    });
  }
  if (had) focusOwner(view);
  land?.after?.();
}

/**
 * Focusing the editor starts writing. Every control that puts the cursor in the text (a card's Edit
 * link, Go to footnote, the + beside a block, the properties) calls `focus`, so each starts writing
 * without knowing about rest; a control that only acts leaves the focus alone at rest.
 */
export function writeOnFocus(view: EditorView) {
  const focus = view.focus.bind(view);
  view.focus = () => {
    if (isResting(view.state)) {
      view.dispatch({
        effects: [
          resting.reconfigure(restExt(false)),
          setCursor.of({ shown: false, anchor: null }),
          endFresh.of(null),
        ],
      });
      // CodeMirror keeps its own copy of the page's selection, brought up to date by the
      // selectionchange event, which comes later. The page's selection was cleared at rest
      // (cursor.ts), so the copy can still say the cursor is where it was left: CodeMirror's focus
      // would then skip putting it back, the browser would put the caret at the note's start, and
      // that would be read back as the cursor. Seen on Linux (Enter back from rest, the selection
      // lost to [0, 0] in two runs of six); the event brings the copy up to date first. No public
      // call does this (CodeMirror 6.43): check it again when CodeMirror is updated.
      view.dom.ownerDocument.dispatchEvent(new Event("selectionchange"));
    }
    focus();
  };
}

/**
 * Nothing changes the text at rest but a control, Pompom itself or another app: CodeMirror's own
 * commands (the editing keys, cut, paste, drop) still reach a focused link at rest, and are refused.
 * `allowed` names Pompom's own changes and those from elsewhere.
 */
export function restGuard(allowed: (tr: Transaction) => boolean) {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !isResting(tr.startState)) return tr;
    return tr.annotation(control) || allowed(tr) ? tr : [];
  });
}

/**
 * Undo at rest (docs/keyboard-plan.md, section 9, decision 2). The steps added at rest are counted:
 * each change made at rest that enters the editor's history (every one is isolated, so each is one
 * step) adds one to `undo` and empties `redo`; an undo at rest moves one from `undo` to `redo`, a
 * redo the other way. Cmd-Z at rest calls the history's undo only while `undo` is above zero, so it
 * never reaches the words written before the note came to rest (those need Enter first). The counts
 * start again at zero whenever the note comes to rest or goes to be written in.
 *
 * The history drops its oldest steps past its limit, and the newest when a change from elsewhere
 * (kept out of the history) overwrites them, so the counts follow its depths: never above them, and
 * a depth that falls under a change from elsewhere takes the count down with it.
 */
export interface RestSteps {
  undo: number;
  redo: number;
}

export const restSteps = StateField.define<RestSteps>({
  create: () => ({ undo: 0, redo: 0 }),
  update(v, tr) {
    const now = isResting(tr.state);
    if (isResting(tr.startState) !== now) return v.undo || v.redo ? { undo: 0, redo: 0 } : v;
    if (!now) return v;
    let { undo, redo } = v;
    if (tr.isUserEvent("undo")) {
      if (undo > 0) {
        undo--;
        redo++;
      }
    } else if (tr.isUserEvent("redo")) {
      if (redo > 0) {
        redo--;
        undo++;
      }
    } else if (tr.docChanged) {
      if (tr.annotation(Transaction.addToHistory) === false) {
        // A change kept out of the history (another app's, an agent's, a copied link's id): the
        // steps it overwrote are gone from the history, newest first, and from the count.
        undo = Math.max(0, undo - Math.max(0, undoDepth(tr.startState) - undoDepth(tr.state)));
      } else {
        // One step more, unless the history joined it to the step before (a change that was not
        // isolated, within its grouping time): then it is no step of its own. Past 100 steps the
        // history drops its oldest, so the depth may not grow though a step was added.
        const grew = undoDepth(tr.state) > undoDepth(tr.startState);
        if (grew || undoDepth(tr.startState) > 100) undo++;
        redo = 0;
      }
    }
    undo = Math.min(undo, undoDepth(tr.state));
    redo = Math.min(redo, redoDepth(tr.state));
    return undo === v.undo && redo === v.redo ? v : { undo, redo };
  },
  toJSON: (v) => v,
  fromJSON: (j: Partial<RestSteps> | undefined) => ({
    undo: Math.max(0, Number(j?.undo) || 0),
    redo: Math.max(0, Number(j?.redo) || 0),
  }),
});

/** How the page's key layer undoes and redoes at rest (restKeys.ts): provided there. */
export const stepAtRest = Facet.define<
  (view: EditorView, redo: boolean) => void,
  ((view: EditorView, redo: boolean) => void) | undefined
>({ combine: (v) => v[0] });

/**
 * Undo and redo dispatch past every transaction filter, so the guard alone cannot stop them: at
 * rest their keys and the browser's own undo go to the steps made at rest instead (restKeys.ts).
 */
const atRest = (redo: boolean) => (view: EditorView) => {
  if (!isResting(view.state)) return false;
  view.state.facet(stepAtRest)?.(view, redo);
  return true;
};
const restUndo = [
  Prec.highest(
    keymap.of([
      { key: "Mod-z", run: atRest(false), preventDefault: true },
      { key: "Mod-y", run: atRest(true), preventDefault: true },
      { key: "Mod-Shift-z", run: atRest(true), preventDefault: true },
    ]),
  ),
  Prec.highest(
    EditorView.domEventHandlers({
      beforeinput(e, view) {
        if (e.inputType !== "historyUndo" && e.inputType !== "historyRedo") return false;
        if (!isResting(view.state)) return false;
        e.preventDefault();
        atRest(e.inputType === "historyRedo")(view);
        return true;
      },
    }),
  ),
];

/** How a link focused by Tab is opened by Enter: as a click on it (clicks.ts). */
export const openFocused = Facet.define<
  (view: EditorView, el: HTMLElement) => void,
  ((view: EditorView, el: HTMLElement) => void) | undefined
>({ combine: (v) => v[0] });

/**
 * What opens the link or embed at the caret, if the caret is on one (clicks.ts): the block menu's
 * first row, Open, which Option-Enter while writing brings up (docs/keyboard-plan.md, section 3).
 */
export const caretOpen = Facet.define<
  (view: EditorView) => (() => void) | null,
  ((view: EditorView) => (() => void) | null) | undefined
>({ combine: (v) => v[0] });

/** Show the card of the link written from `from` to `to`: one a click cannot open (clicks.ts). */
export const linkCard = Facet.define<
  (view: EditorView, from: number, to: number) => void,
  ((view: EditorView, from: number, to: number) => void) | undefined
>({ combine: (v) => v[0] });
export const showLinkCard = (view: EditorView, from: number, to: number) =>
  view.state.facet(linkCard)?.(view, from, to);

/** When a link was last opened by a click: presses just after it are not clicks on the next page. */
let openedAt = 0;
export const opened = () => {
  openedAt = Date.now();
};
/** The second press of a double click on a link that just opened: it does nothing. */
export const justOpened = (e: MouseEvent) => e.detail >= 2 && Date.now() - openedAt < 400;

/** What acts on its own at rest: a press there is not a click in the words. */
const ACTS =
  "input, button, a, summary, [data-lp-url], [data-lp-target], .cm-lp-tag, .cm-lp-picture, .cm-lp-footnote-ref";

/**
 * A press and release in the words that do not move start writing, the cursor where the press was,
 * taken from the drawn page at the press; below the last line, at the end. A drag selects, as on any
 * page, and the note stays at rest.
 */
const restClicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (justOpened(e)) {
      e.preventDefault();
      return true;
    }
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return false;
    if (!isResting(view.state)) {
      // Writing, a click on the empty end of a note after a block drawn whole: the line to write
      // on comes past a blank line, as below it.
      if (
        endBreaks(view.state) > 0 &&
        view.state.doc.line(view.state.doc.lines).text === "" &&
        view.posAtCoords({ x: e.clientX, y: e.clientY }, false) === view.state.doc.length &&
        !(e.target as HTMLElement).closest(ACTS)
      ) {
        e.preventDefault();
        writeAtEnd(view);
        return true;
      }
      return false;
    }
    if ((e.target as HTMLElement).closest(ACTS)) return false;
    const last = view.coordsAtPos(view.state.doc.length);
    writeOnRelease(
      view,
      e,
      last && e.clientY > last.bottom
        ? view.state.doc.length
        : view.posAtCoords({ x: e.clientX, y: e.clientY }, false),
    );
    return false;
  },
});

/**
 * Whether a note's last line is drawn whole, so the end of the text is inside a drawing: a picture
 * alone on its line, a code block's or maths block's closing fence, a table's row.
 */
export function endsDrawn(line: string): boolean {
  return (
    /^[ \t]*(?:!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\))(?:[ \t]+(?:!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\)))*[ \t]*$/.test(
      line,
    ) ||
    /^[ \t]*(?:`{3,}|~{3,}|\$\$)[ \t]*$/.test(line) ||
    /^[ \t]*\|.*\|[ \t]*$/.test(line)
  );
}

/** How far under the last line a press still counts as aimed at the end of the note, in px. */
const UNDER = 64;

/** While writing: the cursor to the end, on a line of its own after a picture there. */
function writeAtEnd(view: EditorView) {
  const need = endBreaks(view.state);
  const at = view.state.doc.length;
  view.dispatch({
    ...(need ? { changes: { from: at, insert: view.state.lineBreak.repeat(need) } } : {}),
    selection: { anchor: at + need },
    userEvent: need ? "add.line" : "select.pointer",
    scrollIntoView: true,
  });
  view.focus();
}

/**
 * How many line breaks to add at the end so words written there stand apart from a block drawn
 * whole before them (a picture, a table, a code or maths block): a blank line between, counting the
 * breaks already there. Words straight after a picture or a table's row would join it. Each break
 * is one position, whatever the note's line endings, and is written in them (Codex review, 1 November
 * 2026).
 */
export function endBreaks(state: EditorState): number {
  const { doc } = state;
  let n = doc.lines;
  while (n > 1 && doc.line(n).text.trim() === "") n--;
  if (!endsDrawn(doc.line(n).text)) return 0;
  // Nothing is written after the Echoes: the cursor goes to the end of your own words above them
  // (daysSection.ts), which a break put in here kept it from (Stream C's run, 14 December 2026).
  if (inEchoes(state, doc.line(n).from, doc.line(n).to)) return 0;
  return Math.max(0, 2 - (doc.lines - n));
}

/** Start writing at `pos` when the press is released without moving 4 px. */
function writeOnRelease(view: EditorView, e: MouseEvent, pos: number | null) {
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  const move = (m: MouseEvent) => {
    // Let go outside the window: no release came, so this press is over and does nothing.
    if (m.buttons === 0) {
      moved = true;
      return up();
    }
    if (Math.hypot(m.clientX - x0, m.clientY - y0) >= 4) moved = true;
  };
  const up = () => {
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("mouseup", up, true);
    if (moved || pos === null || !isResting(view.state)) return;
    // Where the editor's own handling of the press put the cursor, if it did, on that line: it
    // steps over what is drawn in place of marks (a task's box) as a click while writing does.
    const { doc } = view.state;
    const own = view.state.selection.main;
    const at = Math.min(pos, doc.length);
    const anchor =
      own.empty && pos !== doc.length && doc.lineAt(own.head).number === doc.lineAt(at).number
        ? own.head
        : at;
    // Below a note that ends in a picture (or another block drawn whole): a line to write on,
    // after it, rather than the cursor inside the picture's source (1 November 2026).
    const need = anchor === doc.length ? endBreaks(view.state) : 0;
    view.dispatch({
      effects: [resting.reconfigure(restExt(false)), setCursor.of({ shown: false, anchor: null })],
      ...(need ? { changes: { from: doc.length, insert: view.state.lineBreak.repeat(need) } } : {}),
      selection: { anchor: anchor + need },
      // Not typing: the guard of drawn blocks (stayKeys.ts) leaves a line made here as it is.
      userEvent: need ? "add.line" : "select.pointer",
      ...(need ? { annotations: control.of(true) } : {}),
    });
    view.focus();
  };
  document.addEventListener("mousemove", move, true);
  document.addEventListener("mouseup", up, true);
}

/**
 * What a press outside the note's column may land on without putting the note at rest: the note's
 * own cards and menus, and any control (the Files panel, Contents, a button, a field), which keeps
 * the focus where it was or takes it for its own. Only the page's ground rests the note. The emoji
 * picker's card and its reload line sit in the page's body, outside the column: a press on their
 * words or padding is theirs, so letters typed after it still go in (rule 15; review I1, test 9d4).
 */
const NOT_GROUND =
  ".note-card, .cm-tooltip, .margin-card, .contents-menu, .left-col, .pp-emoji-picker, a, button, input, textarea, select, label, summary, [role], [tabindex], [contenteditable]";

/** What sits beside the lines and acts on its own: a press there is not aimed at the words. */
const NOT_GROUND_BESIDE =
  ".cm-tooltip, .margin-card, .margin-mark, .block-handle, .block-plus, [role], [tabindex]:not(.note-card), [contenteditable]:not(.cm-content)";

/**
 * A press outside the note's column, on the page's ground, puts the note at rest; one in the column
 * below the last line, at rest, writes at the end.
 */
const restOutside = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      document.addEventListener("mousedown", this.down, true);
    }
    down = (e: MouseEvent) => {
      const v = this.view;
      const t = e.target as HTMLElement | null;
      // The editor's scroller reaches into the column's left margin (styles.css, a list's wide
      // numbers): a press on that strip is beside the words, as one on the column's own space is.
      const strip = t === v.scrollDOM && e.clientX < v.contentDOM.getBoundingClientRect().left;
      if (!t?.isConnected || (v.dom.contains(t) && !strip) || v.composing) return;
      // The window's own scroll bar: scrolling is not leaving the words.
      const root = document.documentElement;
      if (t === root && (e.clientX >= root.clientWidth || e.clientY >= root.clientHeight)) return;
      const column = v.dom.closest(".note-card");
      // Just under the last line, in line with the words, wherever the page puts that space (under a
      // note that ends in a picture it is the page's own ground): the end of the note, writing there
      // (1 November 2026: no way to click under a picture at the end).
      const words = v.contentDOM.getBoundingClientRect();
      if (
        e.button === 0 &&
        !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
        e.clientX >= words.left &&
        e.clientX <= words.right &&
        e.clientY > words.bottom &&
        e.clientY <= words.bottom + UNDER &&
        // Only the column's own ground under the words: anything drawn there keeps its press.
        t === column
      ) {
        if (isResting(v.state)) writeOnRelease(v, e, v.state.doc.length);
        else {
          e.preventDefault();
          writeAtEnd(v);
        }
        return;
      }
      // Beside a line, in the column's own space to its left or right (aiming at a line's first
      // letter and landing a pixel short): the caret goes to that place on the line, as a click in
      // the words would put it (19 October 2026: Enter at the start of the first line moved
      // nothing, the press having put the note at rest).
      if (
        column?.contains(t) &&
        e.button === 0 &&
        !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
        (strip || !t.closest(`${ACTS}, ${NOT_GROUND_BESIDE}`))
      ) {
        const text = v.contentDOM.getBoundingClientRect();
        if (
          e.clientY >= text.top &&
          e.clientY <= text.bottom &&
          (e.clientX < text.left || e.clientX > text.right)
        ) {
          const x = Math.min(Math.max(e.clientX, text.left + 1), text.right - 1);
          const pos = v.posAtCoords({ x, y: e.clientY }, false);
          if (isResting(v.state)) writeOnRelease(v, e, pos);
          else {
            // Writing: the caret moves there and the words keep the focus.
            e.preventDefault();
            v.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
            v.focus();
          }
          return;
        }
      }
      if (column?.contains(t)) {
        if (
          isResting(v.state) &&
          e.button === 0 &&
          !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
          e.clientY > v.dom.getBoundingClientRect().bottom &&
          !t.closest(`${ACTS}, .draft-notice, .edit-notice`)
        )
          writeOnRelease(v, e, v.state.doc.length);
        return;
      }
      if (isResting(v.state)) return;
      if (t.closest(NOT_GROUND)) return;
      rest(v);
      // The press on the ground moves the focus to the page's body after this; the column takes it
      // back, unless the press landed on something that holds it for itself.
      setTimeout(() => {
        if (v.dom.isConnected && isResting(v.state)) focusOwner(v);
      }, 0);
    };
    destroy() {
      document.removeEventListener("mousedown", this.down, true);
    }
  },
);

/**
 * At rest, Tab and Shift-Tab move between the drawn links and task boxes, as on any page, and Enter
 * opens a link that has the focus. CodeMirror draws only the lines near the window, so the browser's
 * own order ends at the last drawn link: past it, the next one in the text is brought into view and
 * focused. The key is taken in the capture phase, before the editor's own Tab.
 */
const restTab = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("keydown", this.key, true);
    }
    key = (e: KeyboardEvent) => {
      const v = this.view;
      if (!isResting(v.state)) return;
      // A strip with keys of its own (+ New row's fields: tableNewRow.ts) takes its own Tab.
      if ((e.target as HTMLElement | null)?.closest?.("[data-own-keys]")) return;
      const a = document.activeElement as HTMLElement | null;
      const on = a && v.contentDOM.contains(a) && a !== v.contentDOM ? a : null;
      if (e.key === "Enter" && on?.matches("[data-lp-url], [data-lp-target], .cm-lp-tag")) {
        e.preventDefault();
        e.stopPropagation();
        // The same as a click on it.
        v.state.facet(openFocused)?.(v, on);
        return;
      }
      if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
      e.stopPropagation();
      const back = e.shiftKey;
      // Within a code block's label (its list, then a suggestion and its ×: codeLang.ts), or a table's
      // cards bar (tableCards.ts), the stops share one place in the text: the browser's own order
      // goes from one to the next.
      const label = on?.closest(".cm-lp-code-lang, .cm-table-cards-bar");
      if (on && label) {
        const stops = [...label.querySelectorAll<HTMLElement>("select, button:not([hidden])")];
        const i = stops.indexOf(on);
        if (back ? i > 0 : i >= 0 && i < stops.length - 1) return;
      }
      const here = on ? v.posAtDOM(on) : back ? v.state.doc.length + 1 : -1;
      const drawn = () =>
        [...v.contentDOM.querySelectorAll<HTMLElement>("[tabindex='0'], input.cm-lp-task")]
          .map((el) => ({ el, pos: v.posAtDOM(el) }))
          .filter((s) => (back ? s.pos < here : s.pos > here))
          .sort((x, y) => (back ? y.pos - x.pos : x.pos - y.pos));
      // The next drawn stop: the browser's own order reaches it.
      if (drawn()[0]) return;
      const text = v.state.doc.toString();
      let next = back ? lastStopBefore(text, here) : firstStopAfter(text, here);
      // A code block's language list (codeLang.ts), drawn on its first line of code: only opening
      // fences, as the parser reads them, never a closing one, which has no stop (Codex review).
      const doc = v.state.doc;
      syntaxTree(v.state).iterate({
        enter: (n) => {
          if (n.name !== "FencedCode") return undefined;
          const open = doc.lineAt(n.from);
          const at = Math.min(open.to + 1, doc.length);
          if (
            back
              ? at < here && (next === null || n.from > next)
              : at > here && (next === null || n.from < next)
          )
            next = n.from;
          return false;
        },
      });
      // Past the last: the focus leaves the note.
      if (next === null) return;
      e.preventDefault();
      v.dispatch({ effects: EditorView.scrollIntoView(next, { y: "center" }) });
      const focus = (tries: number) =>
        requestAnimationFrame(() => {
          const s = drawn()[0];
          if (s) s.el.focus();
          else if (tries) focus(tries - 1);
        });
      focus(5);
    };
    destroy() {
      this.view.dom.removeEventListener("keydown", this.key, true);
    }
  },
);

/**
 * Links and task boxes in the text, as a rough guide to where the next stop is drawn.
 */
const STOP = new RegExp(
  String.raw`\[\[[^\]\n]+\]\]|\[[^\]\n]+\]\([^)\s]*\)|https?:\/\/[^\s<>)\]${ADDRESS_ENDS}]+|^\s*[-*+] \[[ xX]\]`,
  "gm",
);
function firstStopAfter(text: string, pos: number): number | null {
  STOP.lastIndex = Math.max(0, pos + 1);
  for (let m = STOP.exec(text); m; m = STOP.exec(text))
    if (m.index + m[0].length > pos + 1) return m.index;
  return null;
}
function lastStopBefore(text: string, pos: number): number | null {
  let last: number | null = null;
  STOP.lastIndex = 0;
  // Only a stop that ends before the focus: the link that holds it begins before the position
  // the DOM reports for it, and was taken for an earlier one (Shift-Tab then went nowhere).
  for (let m = STOP.exec(text); m && m.index < pos - 1; m = STOP.exec(text))
    if (m.index + m[0].length <= pos) last = m.index;
  return last;
}

/** At rest from the start, unless the note opens to be written in. */
export function restingState(atRest: boolean, allowed: (tr: Transaction) => boolean): Extension {
  return [
    resting.of(restExt(atRest)),
    restGuard(allowed),
    restSteps,
    restUndo,
    restClicks,
    restOutside,
    restTab,
  ];
}
