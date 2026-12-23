// What a screen reader hears when the block cursor moves (docs/keyboard-plan.md, section 9, "Screen
// readers"): a polite live region that says the block the cursor stands on, in a few words ("Heading
// 2, Plans", "List item, 3 of 5, Buy tea", "Paragraph, the first eight words", "Table"). Not on every
// change: only when the cursor moves, and a short pause first, so holding Down says the block it
// stopped on and not a stream of them. Typing does nothing here: the cursor is hidden then, and the
// update returns at its first test.
import type { EditorState } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { cachedStops, cursorField, indexAt, type Stop, stopsOf } from "./cursor.ts";
import { listWriting } from "./listMarks.ts";
import { plainHeading } from "./plain.ts";

/** How long the cursor must stay put before it is said. */
const PAUSE_MS = 150;
/** How many words of a block are said: enough to know it, never the whole block. */
const WORDS = 8;
const MAX_CHARS = 80;
/** The longest unspaced run said whole (Chinese runs on without spaces). */
const RUN = 20;

const MARKS = /^[ \t>]*(?:#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/;

/** The first words of a line, as a reader sees them. */
export function firstWords(line: string): string {
  // A callout's [!note] mark is its kind, not its words.
  const plain = plainHeading(line.replace(MARKS, "").replace(/^\[![\w-]+\][+-]?\s*/, ""));
  const words = plain.split(/\s+/).filter(Boolean);
  // Chinese has no spaces: a run of it is one "word", so each is held to about 20 characters.
  let long = false;
  const said = words
    .slice(0, WORDS)
    .map((w) => {
      const chars = [...w];
      if (chars.length <= RUN) return w;
      long = true;
      return chars.slice(0, RUN).join("");
    })
    .join(" ");
  const cut = [...said].slice(0, MAX_CHARS).join("");
  return long || cut.length < plain.length ? `${cut}…` : cut;
}

/** Where an item stands among the items of its list at its level: "3 of 5". */
function place(stops: Stop[], i: number): { n: number; of: number } {
  const s = stops[i] as Stop;
  const run = (dir: -1 | 1) => {
    let count = 0;
    for (let j = i + dir; j >= 0 && j < stops.length; j += dir) {
      const t = stops[j] as Stop;
      if (t.kind !== "item") break;
      if (t.parent === s.parent) count++;
      // Deeper items belong to a sibling; anything shallower is another list.
      else if (t.parent < s.parent) break;
    }
    return count;
  };
  const before = run(-1);
  return { n: before + 1, of: before + 1 + run(1) };
}

/** What the cursor's block is, in words for a listener. */
export function describe(state: EditorState, stops: Stop[], i: number): string {
  const s = stops[i] as Stop;
  const first = state.doc.lineAt(s.from).text;
  const words = firstWords(first);
  const say = (kind: string) => (words ? `${kind}, ${words}` : kind);
  if (s.kind === "heading") return say(`Heading ${s.level}`);
  if (s.kind === "item") {
    const { n, of } = place(stops, i);
    const task = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/.test(first);
    // With the list-writing piece, an item deeper than the top says its level (list-writing plan,
    // section 9): "List item, 1 of 2, level 2".
    let depth = 1;
    if (state.facet(listWriting))
      for (let p = s.parent; p >= 0 && stops[p]?.kind === "item"; p = (stops[p] as Stop).parent)
        depth++;
    const level = depth > 1 ? `, level ${depth}` : "";
    return say(`${task ? "Task" : "List item"}, ${n} of ${of}${level}`);
  }
  const t = first.trim();
  if (/^(?:```|~~~)/.test(t) || /^( {4}|\t)\S/.test(first)) return "Code block";
  if (/^\|.*\|?\s*$/.test(t) && t.includes("|")) return "Table";
  if (/^>/.test(t)) return say(/^>\s*\[!/.test(t) ? "Callout" : "Quote");
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(t)) return "Divider";
  if (/^!\[\[[^\]]+\]\]$|^!\[[^\]]*\]\([^)]*\)$/.test(t)) return "Picture";
  return say("Paragraph");
}

export const announceCursor = ViewPlugin.fromClass(
  class {
    region: HTMLElement;
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {
      this.region = document.createElement("div");
      this.region.className = "kb-announce";
      this.region.setAttribute("aria-live", "polite");
      this.region.setAttribute("aria-atomic", "true");
      this.region.setAttribute("role", "status");
      view.dom.append(this.region);
    }
    update(u: ViewUpdate) {
      const was = u.startState.field(cursorField);
      const now = u.state.field(cursorField);
      if (was === now || !now.shown || now.at === null) return;
      // The cursor only followed an edit to the same block: nothing new to say (a block moved by
      // key does move it, and is said).
      if (u.docChanged && !u.transactions.some((t) => t.isUserEvent("move"))) return;
      if (was.shown && was.at === now.at && was.anchor === now.anchor) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.say(), PAUSE_MS);
    }
    say() {
      const v = this.view;
      if (!v.dom.isConnected) return;
      const c = v.state.field(cursorField);
      if (!c.shown || c.at === null) return;
      // The focus went to a link or box: the reader reads that itself.
      const on = document.activeElement as HTMLElement | null;
      if (on && on !== v.dom && v.contentDOM.contains(on) && on !== v.contentDOM) return;
      const stops = cachedStops(v.state) ?? stopsOf(v.state);
      if (!stops?.length) return;
      const i = indexAt(stops, c.at);
      let text: string;
      if (c.anchor !== null && indexAt(stops, c.anchor) !== i)
        text = `${Math.abs(i - indexAt(stops, c.anchor)) + 1} blocks selected`;
      else text = describe(v.state, stops, i);
      // The same words twice are heard once; a tick of difference makes the region speak again.
      if (this.region.textContent === text) text += "​";
      this.region.textContent = text;
    }
    destroy() {
      clearTimeout(this.timer);
      this.region.remove();
    }
  },
);
