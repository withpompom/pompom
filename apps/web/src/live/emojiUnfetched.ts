// The emoji table could not be fetched (docs/emoji-plan.md; C1, WebKit 3 December 2026): one quiet
// line where the picker's card or the `:` menu would be, never a blank box or nothing at all (rule
// 12). A browser keeps a module it failed to fetch for the page's life (Chromium and WebKit; test
// 9d5), so asking again in place cannot work: the line says to reload, and its Reload saves the
// words first, as every Reload of Pompom's does (api.ts, reloadForUpdate). 3 December 2026, through Desk: option (a).

import type { EditorView } from "@codemirror/view";
import { reloadForUpdate } from "../api.ts";
import { focusOwner, isResting } from "./resting.ts";

export const UNFETCHED_WORDS = "Emoji could not be fetched. Reload Pompom to try again.";

/** How long the line stays with nothing done; a pointer on it holds it. */
const STAYS = 8_000;

let end: (() => void) | undefined;

/** The line open now, if any: closed, as a new one takes its place. */
export function closeEmojiUnfetched() {
  end?.();
}

/**
 * Shows the line under `anchor`, or under the note's position `at` (the caret when left out). It
 * goes on Escape (its own: the note behind does not take it too), a press elsewhere, or after a few
 * seconds with nothing done; `onClose` is called once when it goes.
 */
export function showEmojiUnfetched(o: {
  view?: EditorView;
  at?: number;
  anchor?: HTMLElement;
  /** Where the focus goes when the line closes, for a line shown outside a note. */
  back?: HTMLElement;
  onClose?: () => void;
}) {
  // One line at a time: a second puts its own in place of the first.
  end?.();
  const line = document.createElement("div");
  line.className = "pp-emoji-picker pp-ep-unfetched";
  // The words are what is announced; the button beside them is not part of the news.
  const words = document.createElement("span");
  words.setAttribute("aria-live", "polite");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "text-button";
  button.textContent = "Reload";
  button.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    button.disabled = true;
    button.textContent = "Reloading…";
    // Not reloaded after all (Pompom not answering, or writing went on): pressed again by hand.
    window.addEventListener("pompom-reload-ask-over", askOver, { once: true });
    reloadForUpdate(true);
  });
  const askOver = () => {
    button.disabled = false;
    button.textContent = "Reload";
  };
  // The dot ends the words' own item, so on a narrow window that wraps the line it closes the first
  // row instead of opening the second (Claude's review).
  const dot = document.createElement("span");
  dot.setAttribute("aria-hidden", "true");
  dot.textContent = " ·";
  const said = document.createElement("span");
  said.append(words, dot);
  line.append(said, button);
  // A press anywhere on the line (its words, the dot, its padding, the button) never takes the
  // focus: the note keeps it, so letters typed with the pointer on the line still go in (rule 15;
  // review I1). Nor does the note behind take the press as a click.
  line.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  document.body.append(line);
  const view = o.view;
  const where = () =>
    o.anchor?.getBoundingClientRect() ??
    view?.coordsAtPos(Math.min(o.at ?? view.state.selection.main.head, view.state.doc.length)) ?? {
      left: 40,
      bottom: 40,
    };
  let c = where();
  const place = () => {
    const top = "top" in c ? c.top : c.bottom - 20;
    const w = line.offsetWidth || 320;
    line.style.left = `${Math.max(8, Math.min(c.left - 8, window.innerWidth - w - 8))}px`;
    // Above the caret when it would not fit below, as the picker's card does (Claude's review).
    const h = line.offsetHeight || 40;
    const below = c.bottom + 6;
    line.style.top = `${Math.max(8, below + h > window.innerHeight - 8 ? top - h - 6 : below)}px`;
  };
  place();
  // Its words set once it is in the page, so a screen reader announces them; placed again with
  // them, so a line near the window's right edge stays inside it.
  requestAnimationFrame(() => {
    words.textContent = UNFETCHED_WORDS;
    place();
  });
  let gone = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("keydown", key, true);
    document.removeEventListener("scroll", follow, true);
    window.removeEventListener("hashchange", close);
    window.removeEventListener("pompom-reload-ask-over", askOver);
    if (end === close) end = undefined;
    const lost = !document.activeElement || document.activeElement === document.body;
    line.remove();
    // The focus back where it was, only if it was lost (a press elsewhere keeps its own).
    if (lost || line.contains(document.activeElement)) {
      // The note gone (left by Back or a link), the focus is the next screen's to place.
      if (view) {
        if (view.dom.isConnected) {
          if (isResting(view.state)) focusOwner(view);
          else view.focus();
        }
      } else o.back?.focus();
    }
    o.onClose?.();
  };
  end = close;
  const away = (e: PointerEvent) => {
    if (e.target instanceof Node && line.contains(e.target)) return;
    close();
  };
  const key = (e: KeyboardEvent) => {
    // An input method's own Escape (cancelling a word being composed) is never taken.
    if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
    // Only an Escape meant for where the line stands: one in the command bar or a dialog opened
    // meanwhile is theirs (review N2).
    const f = document.activeElement;
    const ours =
      !f ||
      f === document.body ||
      line.contains(f) ||
      (view ? view.dom.contains(f) : false) ||
      (o.back ? o.back.contains(f) : false) ||
      (o.anchor ? o.anchor.contains(f) : false);
    if (!ours) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(close, STAYS);
  };
  // It stays with what it stands under: placed again as the page scrolls, and gone with the note
  // (left by Back or a link, or the place it stood removed) (review N3).
  let frame = 0;
  const follow = () => {
    if ((view && !view.dom.isConnected) || (o.anchor && !o.anchor.isConnected)) {
      close();
      return;
    }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (gone) return;
      c = where();
      place();
    });
  };
  line.addEventListener("pointerenter", () => clearTimeout(timer));
  line.addEventListener("pointerleave", wait);
  wait();
  document.addEventListener("pointerdown", away, true);
  document.addEventListener("keydown", key, true);
  document.addEventListener("scroll", follow, { capture: true, passive: true });
  window.addEventListener("hashchange", close);
}
