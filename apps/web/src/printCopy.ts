// The printout (docs/one-page-plan.md, 2.5, "Printing"). The browser prints only what the editor has
// drawn, and `beforeprint` cannot wait for a request, so the page keeps a print copy ready: core's
// `target: print` render of the note's text as the editor holds it, set as the app sets a note
// (diagrams drawn), with a private note embedded in a public one as its name (decision 10). The
// print stylesheet hides the app and shows only this copy. A copy missing, or made from other text
// than the note's now, prints only a line asking to print again in a moment: it fails closed.
import { walkOnce } from "./aheadLoop.ts";
import { call, type Rendered } from "./api.ts";
import {
  COPY_AHEAD_MOST,
  drawAhead,
  drawDiagrams,
  drawnAlready,
  putInKept,
  quietWait,
  whenIdle,
} from "./mermaid.ts";

const WAITING =
  '<p class="print-waiting">This note is being prepared for printing. Print again in a moment.</p>';

/** Keep a print copy of a note ready; returns how to ask for a fresh one, and how to stop. */
export function keepPrintCopy(
  path: string,
  textNow: () => string | undefined,
  /** A rename or move of the note is under way: nothing is asked for at a path it is leaving. */
  moving: () => boolean = () => false,
) {
  const box = document.createElement("div");
  // Set as a note is set everywhere (styles.css), under its own class: `.note-body` is Reading's.
  box.className = "print-copy print-body";
  box.setAttribute("aria-hidden", "true");
  box.innerHTML = WAITING;
  document.body.append(box);
  let made: string | undefined;
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let drawing: (() => void) | undefined;
  /** The copy set aside while its diagrams are drawn for a printout asked for too soon. */
  let aside: HTMLElement | undefined;
  /**
   * The copy's diagrams, in the printout's light theme. Nobody waits for them, and each is one long
   * task, so each is drawn only once writing has been quiet (rule 15: a note of 30 diagrams drew
   * them all in a row as it opened, under the keys; C's review of a-diagram-room2, 5 December
   * 2026), then all are put in at once.
   */
  const drawCopy = () => {
    drawing?.();
    // Each walked once, by its place in the list (a note of more diagrams than the page keeps
    // would otherwise draw again what it had pushed out, without end: C's second review), and put
    // in as soon as it is drawn.
    putInKept(box);
    const sources = [...box.querySelectorAll("pre.mermaid:not([data-processed])")].map((n) =>
      (n.textContent ?? "").trim(),
    );
    drawing = drawAhead(
      walkOnce(sources, (s) => drawnAlready(s, "light"), COPY_AHEAD_MOST),
      quietWait,
      whenIdle,
      { shade: "light", drawn: () => putInKept(box), done: () => putInKept(box) },
    );
  };
  const make = () => {
    const text = textNow();
    if (text === undefined || moving()) return;
    const ask = ++asked;
    void call<Rendered>("render", { note: path, target: "print", text }).then(
      (r) => {
        // Only the newest request, and only while the text is still what it was made from.
        if (ask !== asked || textNow() !== text) return;
        box.innerHTML = r.html;
        made = text;
        drawCopy();
      },
      () => {
        // Not made: the waiting line stays, and the next save asks again.
      },
    );
  };
  const before = () => {
    if (made === undefined || textNow() !== made) {
      box.innerHTML = WAITING;
      made = undefined;
      make();
      return;
    }
    // Printed before its diagrams were drawn (within the quiet after a key, or past what is drawn
    // ahead): the printout is taken as this returns, so it prints the waiting line, never a
    // diagram's words, and they are drawn now, without waiting for the quiet; the copy comes back
    // once they are, if it is still the note's (C's third review).
    putInKept(box);
    if (!box.querySelector("pre.mermaid:not([data-processed])")) return;
    drawing?.();
    aside?.remove();
    const held = document.createElement("div");
    aside = held;
    // Its class, so its diagrams are drawn light, as the printout's are; in the page, as the drawer
    // draws only what is there, but never shown, on screen or on paper.
    held.className = "print-copy";
    held.style.display = "none";
    held.replaceChildren(...box.childNodes);
    document.body.append(held);
    box.innerHTML = WAITING;
    const was = { asked, made };
    void drawDiagrams(held).then(() => {
      if (aside === held && asked === was.asked && made === was.made && textNow() === made)
        box.replaceChildren(...held.childNodes);
      held.remove();
      if (aside === held) aside = undefined;
    });
  };
  window.addEventListener("beforeprint", before);
  return {
    /**
     * The note was read anew (opened, saved, or something it embeds changed): the copy no longer
     * counts until a fresh one is made, a moment later so a run of saves asks once.
     */
    refresh() {
      made = undefined;
      // A copy already asked for was asked before this: it must not come back as current.
      asked++;
      clearTimeout(timer);
      timer = setTimeout(make, 400);
    },
    stop() {
      clearTimeout(timer);
      drawing?.();
      aside?.remove();
      window.removeEventListener("beforeprint", before);
      box.remove();
    },
  };
}
