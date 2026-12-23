// A code block's language, quiet at its box's top left (docs/code-and-pictures-plan.md, section 3,
// item 1): its usual name, whatever alias was written (`py`, `sh`, `yml`, `c++`). A click lists the
// common languages and "Plain text"; choosing one writes its usual name after the opening fence,
// keeping whatever follows the language, in one change that one Cmd-Z undoes.
import { isolateHistory } from "@codemirror/commands";
import type { Transaction } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";
import type { CodeGuess } from "../../../../packages/core/src/markdown/code-guess.ts";
import { LANGUAGES, languageOf } from "../../../../packages/core/src/markdown/code-lines.ts";
import { control } from "./focus.ts";
import { focusOwner } from "./resting.ts";

export { languageOf };

/** An opening fence: what stands before it, the fence, the language word, and what follows. */
const FENCE =
  /^((?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?)(`{3,}|~{3,})([ \t]*)([^\s{`]*)(.*)$/;

/** The opening fence's line with the language changed to `word` ("" for plain text). */
export function withLanguage(line: string, word: string): string | null {
  const m = FENCE.exec(line);
  if (!m) return null;
  const [, before, fence, gap, , rest] = m as unknown as string[];
  // Plain text: the word goes, and what followed it stays, one space after the fence.
  if (!word) {
    const after = (rest as string).trimStart();
    return `${before}${fence}${after ? ` ${after}` : ""}`;
  }
  // Attributes written straight after the fence, `{python}`, keep a space from the new word.
  return `${before}${fence}${gap}${word}${rest?.startsWith("{") ? " " : ""}${rest}`;
}

/** The language written on an opening fence's line, as written. */
export function writtenLanguage(line: string): string {
  return FENCE.exec(line)?.[4] ?? "";
}

/** The label at a code block's top left, with the list of languages behind it. */
export class CodeLang extends WidgetType {
  /** `guess`: what an unmarked block holds, offered beside the label (codeGuess.ts). */
  constructor(
    readonly written: string,
    readonly guess: CodeGuess | null = null,
  ) {
    super();
  }
  eq(other: CodeLang) {
    return other.written === this.written && other.guess?.word === this.guess?.word;
  }
  toDOM(view: EditorView) {
    const { word, name } = languageOf(this.written);
    const box = document.createElement("span");
    box.className = "cm-lp-code-lang";
    // The label and its list, one control; a guess sits after it, a control of its own.
    const face = document.createElement("span");
    face.className = `cm-lp-code-pick${word ? "" : " is-plain"}`;
    const label = document.createElement("span");
    label.textContent = word ? name : "Plain text";
    label.setAttribute("aria-hidden", "true");
    // The list itself is the system's own, over the label: it reads and works as one everywhere.
    const pick = document.createElement("select");
    pick.title = "The code's language";
    pick.setAttribute("aria-label", `Language: ${word ? name : "Plain text"}`);
    // A stop for the keys at rest, as links and task boxes are (resting.ts).
    pick.tabIndex = 0;
    let here = false;
    for (const l of LANGUAGES) {
      const o = document.createElement("option");
      o.value = l.word;
      o.textContent = l.name;
      if (l.word === word) {
        o.selected = true;
        here = true;
      }
      pick.append(o);
    }
    // A language not in the list stays chosen, as written, at the top.
    if (!here) {
      const o = document.createElement("option");
      o.value = this.written;
      o.textContent = name;
      o.selected = true;
      pick.prepend(o);
    }
    // Writing goes on in the text after a choice: the list never keeps the keys (Claude review), and
    // the note keeps the place it had.
    let writing = false;
    let place = view.state.selection;
    pick.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      writing = view.hasFocus;
      place = view.state.selection;
    });
    const back = (at: number | null) => {
      pick.blur();
      if (writing && view.dom.isConnected) {
        view.focus();
        view.dispatch({ selection: place });
      } else if (at !== null)
        // Chosen by the keys at rest: the focus goes to the list drawn anew, where it was, unless it
        // went somewhere since (a click in the text before the frame): never taken back from there.
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (now && now !== document.body && now !== pick) return;
          for (const el of view.contentDOM.querySelectorAll<HTMLElement>(".cm-lp-code-lang select"))
            if (view.posAtDOM(el) === at) el.focus({ preventScroll: true });
        });
    };
    pick.addEventListener("keydown", (e) => {
      if (e.key === "Escape") back(null);
    });
    /** Write `choice` after the opening fence, in one change one Cmd-Z undoes. */
    const write = (choice: string) => {
      const at = view.posAtDOM(box);
      const doc = view.state.doc;
      const first = doc.lineAt(at);
      if (first.number < 2) return null;
      const fence = doc.line(first.number - 1);
      const text = withLanguage(fence.text, choice);
      if (text === null || text === fence.text || view.state.readOnly) return null;
      const tr = view.state.update({
        changes: { from: fence.from, to: fence.to, insert: text },
        annotations: [control.of(true), isolateHistory.of("full")],
        userEvent: "input",
      });
      view.dispatch(tr);
      return { tr, at };
    };
    pick.addEventListener("change", () => {
      const done = write(pick.value);
      if (!done) return;
      place = place.map(done.tr.changes);
      back(done.tr.changes.mapPos(done.at, 1));
    });
    face.append(label, pick);
    box.append(face);
    if (!word && this.guess) box.append(this.chip(view, this.guess, write));
    return box;
  }

  /**
   * The guess, as Pompom's suggestion (blue, dashed: the visual rule): its name writes its word,
   * its × writes `text` so it is not offered again, in this app or any other.
   */
  chip(
    view: EditorView,
    guess: CodeGuess,
    write: (choice: string) => { tr: Transaction; at: number } | null,
  ): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-lp-code-guess";
    const take = document.createElement("button");
    take.type = "button";
    // Stops for the keys at rest, after the list (resting.ts).
    take.tabIndex = 0;
    take.className = "cm-lp-code-guess-take";
    take.textContent = guess.name;
    take.setAttribute("aria-label", `Write ${guess.word} after the fence`);
    take.title = `Write ${guess.word} after the fence`;
    const away = document.createElement("button");
    away.type = "button";
    away.tabIndex = 0;
    away.className = "cm-lp-code-guess-away";
    away.textContent = "×";
    away.setAttribute("aria-label", `Not ${guess.name}: write text after the fence`);
    away.title = "Not this: write text after the fence";
    for (const [b, choice] of [
      [take, guess.word],
      [away, "text"],
    ] as const) {
      // A press never moves the cursor or takes the note's focus: only the click writes.
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Pressed by the keys (the button holds the focus), or clicked while writing in the note.
        const keys = document.activeElement === b;
        const focused = !keys && view.hasFocus;
        const done = write(choice);
        if (focused) view.focus();
        else if (keys && done) {
          // Chosen by the keys at rest: the focus goes to the label's list drawn anew, where it was.
          // A diagram is drawn in the block's place, with no list: the focus stays with the note,
          // the note's column at rest, never lost to the page.
          const at = done.tr.changes.mapPos(done.at, 1);
          const settle = (tries: number) =>
            requestAnimationFrame(() => {
              const now = document.activeElement;
              if (now && now !== document.body) return;
              if (diagram) return focusOwner(view);
              for (const el of view.contentDOM.querySelectorAll<HTMLElement>(
                ".cm-lp-code-lang select",
              ))
                if (view.posAtDOM(el) === at) return el.focus({ preventScroll: true });
              if (tries) return settle(tries - 1);
              focusOwner(view);
            });
          const diagram = choice === "mermaid";
          settle(2);
        }
      });
    }
    chip.append(take, away);
    return chip;
  }
  ignoreEvent() {
    return true;
  }
}
