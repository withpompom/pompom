// The page's keys at rest (docs/keyboard-plan.md, sections 2 and 9): one layer, heard on the page
// and active only while the note is at rest, the focus is on the note (its column, a link or a box
// in it) or nowhere, and no modifier but Shift is held. It moves the block cursor, selects blocks,
// starts writing, shows jump labels on G and opens find on `/`.
//
// Space opens the block menu of the cursor's block, `.` repeats the last menu action, and the
// chords the editor keeps for itself while writing (Cmd-/, Alt-Shift-M, I and Delete, Cmd-Z and
// Cmd-Shift-Z) work here too, for the column that holds the focus at rest.
//
// Input methods are never read as keys: every event first goes through `imeEvent` (ime.ts), which
// ignores composing events, keyCode 229, the key "Process", and a composition under way or just
// confirmed. At rest the column is not editable, so an input method has nothing to compose into;
// this is for the events that arrive anyway.

import { isolateHistory } from "@codemirror/commands";
import { type EditorView, ViewPlugin } from "@codemirror/view";
import { announceCursor } from "./announce.ts";
import { blockChord, openBlockMenu, repeatLast } from "./blocks.ts";
import { redoPassesOver, redoStep, undoStep } from "./captureStep.ts";
import {
  cursorField,
  cursorTo,
  escapeStep,
  followFocus,
  hint,
  isTyping,
  landInView,
  menuPosition,
  moveCursor,
  pointerTakesOver,
  typingBegan,
  typingEnded,
  writeAt,
} from "./cursor.ts";
import { fadeDone } from "./doneFade.ts";
import { closeFind, openFind } from "./find.ts";
import { hasHits } from "./hits.ts";
import { imeEvent } from "./ime.ts";
import { clearLabels, labelKey, labelsOn, labelsPlugin, showLabels } from "./labels.ts";
import { typedLetter } from "./menuLetters.ts";
import { pointerMoved } from "./pointer.ts";
import { tickChanges } from "./repeatTick.ts";
import { control, focusOwner, isResting, ownerOf, restSteps, stepAtRest } from "./resting.ts";
import { restKey } from "./restKey.ts";
import { noteTitle } from "./rhythm.ts";

/** What a link, a task box or a button in the note takes for itself: Space and Enter. */
const OWN =
  "a, button, input, select, textarea, summary, [role=button], [role=link], [tabindex='0']";

/** What is open and closes on Escape by itself (the layer's Escape leaves it alone). */
const OVERLAYS =
  ".link-card, .margin-card, .block-menu, .viewer, .folder-confirm, .rename-confirm, .files-menu";

const HELD = "Held while the note changes";
const WRITE = "Press Enter to write here";

/**
 * Cmd-Z and Cmd-Shift-Z at rest (docs/keyboard-plan.md, section 9, decision 2): the history's undo,
 * but only for the steps made at rest (resting.ts counts them), never the words written before the
 * note came to rest. The cursor goes to the block put back (the first, where several come back).
 */
function restStep(v: EditorView, again: boolean) {
  if (v.state.readOnly) return hint(v, HELD);
  const n = v.state.field(restSteps);
  if (!(again ? n.redo : n.undo))
    return hint(v, again ? "Nothing to redo" : "Press Enter to undo your writing");
  if (again && redoPassesOver(v)) return hint(v, "Nothing to redo");
  (again ? redoStep : undoStep)(v);
  // The block put back; several at once (a selection turned or deleted), the first of them.
  cursorTo(v, v.state.selection.main.from);
}

const keyLayer = ViewPlugin.fromClass(
  class {
    paging: ((e?: Event) => void) | null = null;
    pagingTimer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {
      const owner = ownerOf(view);
      // Not in the Tab order, but able to hold the focus: the note's column.
      if (owner && !owner.hasAttribute("tabindex")) owner.tabIndex = -1;
      // It names the note to a screen reader.
      const title = view.state.facet(noteTitle);
      if (owner && title) {
        owner.setAttribute("role", "group");
        owner.setAttribute("aria-label", title);
      }
      document.addEventListener("keydown", this.key, true);
      document.addEventListener("keyup", this.up, true);
      document.addEventListener("mousemove", this.moved, { capture: true, passive: true });
      view.contentDOM.addEventListener("focusin", this.focused);
    }

    /** This layer's keys are for the focus on the note or nowhere, and for no one else's. */
    active(e: KeyboardEvent) {
      const v = this.view;
      if (!isResting(v.state) || !v.dom.isConnected || !v.dom.getClientRects().length) return false;
      const t = e.target as HTMLElement | null;
      // Under a dialog the page's keys are the dialog's, wherever the focus has been left.
      if (document.querySelector("[role=dialog]")) return false;
      if (!t || t === document.body || t === document.documentElement)
        // Nowhere in particular: the note on the page.
        return v.dom.parentElement === document.querySelector(".live-editor");
      if (t === ownerOf(v)) return true;
      // A list in the text (a code block's language, codeLang.ts) takes its own keys, as does a
      // field drawn there (a table's find, tableView.ts); a task's box is the note's.
      if (t.tagName === "SELECT") return false;
      if (t instanceof HTMLInputElement && t.type !== "checkbox") return false;
      // A row of fields drawn under a table (+ New row, tableNewRow.ts) takes every key of its own.
      if (t.closest("[data-own-keys]")) return false;
      return v.contentDOM.contains(t) && t !== v.contentDOM;
    }

    /** A link, box or button holds the focus: Space and Enter are its own. */
    yields(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      return !!t && t !== ownerOf(this.view) && this.view.contentDOM.contains(t) && t.matches(OWN);
    }

    /** Space on a focused task box: the same change a click on it makes, the note staying at rest. */
    tick(e: KeyboardEvent) {
      const v = this.view;
      const box = e.target as HTMLInputElement | null;
      if (!box?.classList.contains("cm-lp-task") || !v.contentDOM.contains(box)) return false;
      if (v.state.readOnly) {
        hint(v, HELD);
        return true;
      }
      const at = v.posAtDOM(box);
      const mark = v.state.sliceDoc(at + 1, at + 2);
      v.dispatch({
        changes: tickChanges(v.state, at, mark === " "),
        annotations: [control.of(true), isolateHistory.of("full")],
      });
      if (mark === " ") fadeDone(v, at);
      // The box is drawn again: the focus goes back to the new one, where it was. Only while the
      // note is still at rest and the focus has gone nowhere else: a frame can come late, after a
      // click has started writing, and the keys must not then go to the box (1 November 2026).
      requestAnimationFrame(() => {
        const on = document.activeElement;
        const lost = !on || on === document.body || on === box || !on.isConnected;
        if (!isResting(v.state) || !(lost || on === ownerOf(v))) return;
        for (const el of v.contentDOM.querySelectorAll<HTMLElement>("input.cm-lp-task")) {
          try {
            if (v.posAtDOM(el) === at) el.focus({ preventScroll: true });
          } catch {
            // Not in the text any more.
          }
        }
      });
      return true;
    }

    /** The key's release would click the box a second time. */
    up = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === " " && t?.classList.contains("cm-lp-task") && isResting(this.view.state))
        e.preventDefault();
    };

    key = (e: KeyboardEvent) => {
      const v = this.view;
      if (e.defaultPrevented || !this.active(e) || imeEvent(e, v)) return;
      // Jump labels showing (G): the next key is theirs, a letter or the end of them.
      if (labelsOn(v)) {
        if (labelKey(v, e)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // A chord: the labels are gone, and it goes on to be what it is (Cmd-Z, Cmd-/ ...).
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return this.chord(e);
      const k = restKey(e);
      if (!k) return;
      // Typed text holds Space, J, K, G and `.` still until a deliberate move (below).
      const paused = isTyping(v);
      // Taken: its default prevented. It goes no further only where something else would act on
      // it too: the editor's keymaps, when a link in the text holds the focus, and the page's N.
      const take = (stop = false, keepFocus = false) => {
        e.preventDefault();
        if (stop || v.contentDOM.contains(e.target as Node)) e.stopPropagation();
        // Keys that need the column to hold the focus (Cmd-C, Tab) find it there from now on.
        if (!keepFocus && document.activeElement !== ownerOf(v)) focusOwner(v);
      };
      switch (k) {
        case "down":
        case "up":
        case "left":
        case "right":
        case "home":
        case "end":
          typingEnded(v);
          // Shift selects blocks; sideways it has no meaning here, and is not left to the browser.
          if (e.shiftKey && (k === "left" || k === "right")) return take();
          if (moveCursor(v, k, e.shiftKey)) take();
          return;
        case "j":
        case "k":
          if (paused) {
            typingBegan(v);
            return take();
          }
          if (moveCursor(v, k === "j" ? "down" : "up", e.shiftKey)) take();
          return;
        case "pageup":
        case "pagedown":
          typingEnded(v);
          // The page pages as it always did; the cursor then lands on the first block of the view.
          if (e.shiftKey) return take();
          this.page();
          return;
        case "enter":
          typingEnded(v);
          if (this.yields(e)) return;
          take();
          if (v.state.readOnly) hint(v, HELD);
          else writeAt(v, e.shiftKey ? "start" : "end");
          return;
        case "escape":
          typingEnded(v);
          // What is open closes first (a menu, the card, search marks); then a block selection
          // goes, then the cursor.
          if (document.querySelector(OVERLAYS) || hasHits(v.state)) return;
          // The find bar closes first (docs/keyboard-plan.md, section 2).
          if (closeFind(v)) return take();
          if (escapeStep(v)) take();
          return;
        case "space":
          // A focused task box ticks (the box itself only draws the tick, from a click).
          if (this.tick(e)) return take(false, true);
          if (this.yields(e)) return;
          if (paused) {
            typingBegan(v);
            return take();
          }
          // The block menu of the cursor's block (the first in view with no cursor).
          take();
          this.menu();
          return;
        case "dot": {
          // The last menu action again (Turn into, Duplicate, Fold), on the cursor's block.
          if (paused) {
            typingBegan(v);
            return take();
          }
          take();
          // Nothing chosen yet: no block to repeat on.
          if (!v.state.field(cursorField).shown)
            return hint(v, "Choose a block first, with the arrows");
          const said = repeatLast(v);
          if (said !== "ok") hint(v, said);
          return;
        }
        case "g":
          // Jump labels on every block and link in view; typed text holds G still.
          if (paused) {
            typingBegan(v);
            return take();
          }
          take();
          if (!showLabels(v)) hint(v, "Nothing to jump to here");
          return;
        case "slash":
          // Find in this note, as Cmd-F does; typed text holds it still. While writing, `/` is
          // the slash menu, which is the editor's.
          if (paused) {
            typingBegan(v);
            return take();
          }
          take();
          openFind(v);
          return;
        case "page":
          // N opens the reminders and C the captures, unless someone is typing a word with one in it.
          if (paused) {
            typingBegan(v);
            take(true);
          }
          return;
        case "type":
          // Typing at rest changes nothing: it says what to do, and holds the other keys still.
          // Brackets stay Today's day keys.
          if (e.key === "[" || e.key === "]") return;
          typingBegan(v);
          take();
          hint(v, v.state.readOnly ? HELD : WRITE);
      }
    };

    /** The block menu opens on the cursor's block, or the first in view. */
    menu() {
      const v = this.view;
      openBlockMenu(v, menuPosition(v) ?? v.state.selection.main.head);
    }

    /**
     * The chords the editor keeps for itself while writing, here for the column that holds the focus
     * at rest: Cmd-/ the block menu, Alt-Shift-M, I and Delete on the cursor's block, Cmd-Z and
     * Cmd-Shift-Z for the steps made at rest. Every other chord is the page's own.
     */
    chord(e: KeyboardEvent) {
      const v = this.view;
      const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      const take = () => {
        e.preventDefault();
        if (v.contentDOM.contains(e.target as Node)) e.stopPropagation();
        if (document.activeElement !== ownerOf(v)) focusOwner(v);
      };
      if (mod && !e.altKey) {
        const letter = typedLetter(e);
        if (letter === "Z") {
          take();
          return restStep(v, e.shiftKey);
        }
        if (letter === "Y" && !e.shiftKey) {
          take();
          return restStep(v, true);
        }
        if (e.code === "Slash" && !e.shiftKey) {
          take();
          this.menu();
        }
        return;
      }
      if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey) {
        const which =
          e.code === "KeyM"
            ? "to-note"
            : e.code === "KeyI"
              ? "story"
              : e.code === "Delete" || e.code === "Backspace"
                ? "delete"
                : null;
        if (!which) return;
        take();
        // The cursor's block is the selection; with none showing, there is no block to act on.
        if (v.state.field(cursorField).shown) blockChord(v, which);
        else hint(v, "Choose a block first, with the arrows");
      }
    }

    /** Page Up and Down: once the page has stopped moving, the cursor is on the first block in view. */
    page() {
      const v = this.view;
      if (!v.state.field(cursorField).shown) return;
      const land = () => {
        window.removeEventListener("scroll", settle);
        clearTimeout(this.pagingTimer);
        this.paging = null;
        if (v.dom.isConnected && isResting(v.state)) landInView(v);
      };
      let wait: ReturnType<typeof setTimeout> | undefined;
      const settle = () => {
        clearTimeout(wait);
        wait = setTimeout(land, 120);
      };
      if (this.paging) window.removeEventListener("scroll", this.paging);
      clearTimeout(this.pagingTimer);
      this.paging = settle;
      window.addEventListener("scroll", settle, { passive: true });
      // A page that cannot move further sends no scroll event.
      this.pagingTimer = setTimeout(land, 500);
    }

    /** The pointer moved over the note (not just the page moving under it): hover is the pointer's. */
    moved = (e: MouseEvent) => {
      if (!pointerMoved(e)) return;
      const v = this.view;
      if (isResting(v.state) && v.dom.contains(e.target as Node)) {
        typingEnded(v);
        pointerTakesOver(v);
      }
    };

    /** Tab to a link or box: the cursor follows to its block. */
    focused = (e: FocusEvent) => {
      const v = this.view;
      const t = e.target as HTMLElement | null;
      if (t && t !== v.contentDOM && isResting(v.state) && !t.closest("[data-own-keys]"))
        followFocus(v, t);
    };

    destroy() {
      clearLabels(this.view);
      document.removeEventListener("keydown", this.key, true);
      document.removeEventListener("keyup", this.up, true);
      document.removeEventListener("mousemove", this.moved, true);
      this.view.contentDOM.removeEventListener("focusin", this.focused);
      if (this.paging) window.removeEventListener("scroll", this.paging);
      clearTimeout(this.pagingTimer);
    }
  },
);

/** The page's keys at rest, and how Cmd-Z at rest steps through what was done there. */
const restKeys = [keyLayer, labelsPlugin, announceCursor, stepAtRest.of(restStep)];

export { restKeys };
