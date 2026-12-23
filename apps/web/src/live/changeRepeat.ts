// Change repeat (docs/reminders-review-plan.md, Part C): the block menu's field under a repeating
// task's line, starting with the rule's own words ("every year on 13 Dec, 20 days before"). Enter
// reads the words as core's `task change-repeat` does (the `task read-repeat` command, since the
// reader is core's), then rewrites the line here with the same pure rule (`changedLine`), as one
// change that one Cmd-Z undoes. A reason shows in the field when the words cannot be set.
import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import {
  changedLine,
  type RepeatChange,
  repeatOfLine,
  repeatWordsOf,
} from "../../../../packages/core/src/tasks/repeat-line.ts";
import { call } from "../api.ts";
import { control } from "./focus.ts";
import { noteDay, todayIs } from "./noteDay.ts";
import { taskWhen } from "./remindEarlier.ts";
import { lineChange } from "./repeatTick.ts";
import { focusOwner, isResting } from "./resting.ts";

/**
 * Write the line at `from` with its repeat changed, if it is still `text`: true when written or when
 * there was nothing to change, else the reason it cannot be.
 */
export function writeChangedRepeat(
  view: EditorView,
  from: number,
  text: string,
  to: RepeatChange,
  today: string = todayIs(),
): true | string {
  const line = view.state.doc.lineAt(from);
  if (line.from !== from || line.text !== text)
    return "The line changed: open Change repeat again.";
  // The task's time as Remind earlier reads it, at the start or in its words.
  const r = changedLine(
    text,
    to,
    today,
    view.state.facet(noteDay),
    undefined,
    taskWhen(view.state, line.from)?.time,
  );
  if (r.kind === "refused") return r.reason;
  if (r.kind === "same") return true;
  view.dispatch({
    changes: lineChange(line, r.line),
    annotations: [control.of(true), isolateHistory.of("full")],
    userEvent: "input.repeat",
  });
  return true;
}

/** The field under the line: Enter sets the words, Escape closes it, leaving it closes it. */
export function askChangeRepeat(view: EditorView, at: number) {
  const line = view.state.doc.lineAt(at);
  const text = line.text;
  const words = repeatWordsOf(text);
  const { repeat } = repeatOfLine(text);
  if (words === null || !repeat) return;
  const coords = view.coordsAtPos(line.from);
  const box = document.createElement("div");
  box.className = "remind-earlier change-repeat";
  const input = document.createElement("input");
  input.type = "text";
  input.value = words;
  input.placeholder = "every Monday";
  input.setAttribute("aria-label", "Repeat, in words");
  const said = document.createElement("span");
  said.className = "remind-earlier-said";
  said.setAttribute("aria-live", "polite");
  said.textContent = "Enter to set";
  box.append(input, said);
  document.body.append(box);
  if (coords) {
    box.style.left = `${coords.left + window.scrollX}px`;
    box.style.top = `${coords.bottom + window.scrollY + 4}px`;
  }
  // The focus goes back where the menu was opened from: the note's column at rest, the text while
  // writing, so a change made at rest leaves the note at rest (its keys, Space for the menu).
  const close = () => {
    box.remove();
    if (isResting(view.state)) focusOwner(view);
    else view.focus();
  };
  input.addEventListener("keydown", async (e) => {
    // An input method's own keys stay its own (rule 15): Escape while composing cancels the
    // composition, not the field.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter") {
      e.preventDefault();
      try {
        const r = await call<Partial<RepeatChange> & { refused?: string }>("task read-repeat", {
          words: input.value,
          anchor: repeat.scheduled,
        });
        if (r.refused || !r.rule) {
          said.textContent = r.refused ?? "Pompom cannot read this repeat.";
          return;
        }
        const done = writeChangedRepeat(view, line.from, text, r as RepeatChange);
        if (done === true) close();
        else said.textContent = done;
      } catch {
        said.textContent = "Pompom cannot read this repeat.";
      }
    }
  });
  input.addEventListener("blur", () => setTimeout(() => box.isConnected && box.remove(), 150));
  input.focus();
  input.select();
}
