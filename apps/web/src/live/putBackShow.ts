/**
 * A block's earlier words shown in its place at the click on Put it back, while the `margin
 * put-back` command writes them (14 November 2026: "it takes 2 - 3 secs for the Put it back to
 * take effect"). Only drawn: the text, its history and what is saved stay as they are until the
 * note holds the words, so one Cmd-Z still undoes the put-back alone, earlier steps are untouched,
 * and nothing that may yet be refused (the Private rule) can be saved by leaving.
 */
import { type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";

/** Lines from..to (from at a line's start, to at a line's end) drawn as `text`; null ends it. */
export const showEarlier = StateEffect.define<{ from: number; to: number; text: string } | null>();

class EarlierWords extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: EarlierWords) {
    return other.text === this.text;
  }
  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-putback-shown";
    if (this.text === "") return box;
    for (const line of this.text.split("\n")) {
      const l = document.createElement("div");
      l.className = "cm-line";
      if (line === "") l.append(document.createElement("br"));
      else l.textContent = line;
      box.append(l);
    }
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

export const earlierShown = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(showEarlier)) continue;
      if (!e.value) next = Decoration.none;
      else {
        const { from, to, text } = e.value;
        if (from < 0 || to > tr.state.doc.length || from > to) continue;
        const r: Range<Decoration> = Decoration.replace({
          widget: new EarlierWords(text),
          block: true,
        }).range(from, to);
        next = Decoration.set([r]);
      }
    }
    // The text under it changed (a page reload's answer, an outside change): drawn as it is.
    return tr.docChanged && !tr.effects.some((e) => e.is(showEarlier)) ? Decoration.none : next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * The lines a put-back replaces (`from` at a line's start, `to` the end of the block's line ending,
 * as the margin gives them), as a whole-line range, and the words to draw there: the earlier text
 * without its last line ending, since the range stops before it.
 */
export function earlierRange(
  doc: { length: number; lineAt(p: number): { from: number; to: number } },
  from: number,
  to: number,
  earlier: string,
): { from: number; to: number; text: string } | null {
  if (from < 0 || to > doc.length || from >= to) return null;
  const first = doc.lineAt(from);
  if (first.from !== from) return null;
  // `to` lies after the block's line ending, or at the note's end: the range ends on that line.
  const last = doc.lineAt(Math.max(from, to - 1));
  return { from, to: last.to, text: earlier.replace(/\r\n?/g, "\n").replace(/\n$/, "") };
}
