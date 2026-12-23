// Dim the rest (docs/keyboard-plan.md, section 5): while writing, every block but the one holding
// the caret fades to a light grey, so the eye stays on the words being written. At rest the page is
// shown undimmed, since at rest you are reading, and the setting is unchanged.
//
// Cost on the typing path. The note's text is never touched. The editor carries one class
// (`cm-dim`) while the setting is on and the note is being written in, and the lines of the caret's
// block carry another (`cm-dim-here`); CSS does the fading. A key that stays in its block changes
// neither: the block's range is mapped through the edit, and the decorations only move with it. The
// block is read again (the same reading the handle uses, blocks.ts) when the caret leaves its range,
// and a moment after a line break was typed or removed, since that may have split or joined blocks.
// The decorations are built for the viewport only, so a very long block costs no more than a screen.
import { type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { unitAt } from "../blocks.ts";
import { readNote } from "./blocks.ts";
import { isFresh } from "./focus.ts";
import { isResting } from "./resting.ts";

/** Turn the dimming on or off (the setting, as the page has it). */
export const setDimmed = StateEffect.define<boolean>();
/** Read the caret's block again (a line break may have split or joined blocks). */
const reread = StateEffect.define<null>();

/** Let the room under the last line go (the page has been scrolled away from the end). */
const clearRoom = StateEffect.define<null>();

interface DimState {
  on: boolean;
  active: boolean;
  /**
   * Room under the last line, so the steady line can stay at its height at the end of a note
   * (live/steady.ts). Kept while writing, and after coming to rest until the page is first scrolled
   * away from the end, so nothing jumps; a note opened at rest has none.
   */
  room: boolean;
}

const dimField = StateField.define<DimState>({
  create: () => ({ on: false, active: false, room: false }),
  update(v, tr) {
    let on = v.on;
    let cleared = false;
    for (const e of tr.effects) {
      if (e.is(setDimmed)) on = e.value;
      if (e.is(clearRoom)) cleared = true;
    }
    // Not on a note just opened, drawn whole until the first key (focus.ts).
    const active = on && !isResting(tr.state) && !isFresh(tr.state);
    // Room already there stays whatever the setting does, until it is safe to let it go (the scroll
    // watcher below): removing it at once would clamp the page near the end of the note.
    const room = active || (v.room && !cleared);
    return on === v.on && active === v.active && room === v.room ? v : { on, active, room };
  },
  provide: (f) =>
    EditorView.editorAttributes.from(
      f,
      (v): Record<string, string> =>
        v.active ? { class: "cm-dim cm-dim-room" } : v.room ? { class: "cm-dim-room" } : {},
    ),
});

/** Whether the note is dimmed now: the setting is on and the note is being written in. */
export const dimActive = (state: EditorState): boolean =>
  state.field(dimField, false)?.active ?? false;

/** The caret's block as the handle knows it: a heading is only its own line, not its section. */
export function dimBlock(state: EditorState): { from: number; to: number } {
  const head = state.selection.main.head;
  const r = readNote(state);
  const u = r ? unitAt(r.text, r.blocks, head) : undefined;
  if (r && u) {
    if (u.kind === "section") {
      const b = r.blocks[u.index];
      if (b) return { from: b.from, to: b.to };
    }
    return { from: u.from, to: u.to };
  }
  // Between blocks, in the properties, or a note not yet read: the caret's own line.
  const line = state.doc.lineAt(head);
  return { from: line.from, to: line.to };
}

const REREAD_MS = 150;

function touchesBreak(u: ViewUpdate): boolean {
  let hit = false;
  u.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (hit) return;
    if (inserted.lines > 1) hit = true;
    else if (
      toA > fromA &&
      u.startState.doc.lineAt(fromA).number !== u.startState.doc.lineAt(toA).number
    )
      hit = true;
  });
  return hit;
}

const here = Decoration.line({ class: "cm-dim-here" });

class DimPlugin {
  deco: DecorationSet = Decoration.none;
  block: { from: number; to: number } | null = null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Watching the page's scroll, to let the room under the last line go after rest. */
  watching = false;
  readonly onScroll = () => {
    // Only when letting the room go cannot move the page: the end of the page is still below.
    const el = document.scrollingElement;
    if (!el) return;
    const room = 0.45 * window.innerHeight;
    if (window.scrollY + window.innerHeight <= el.scrollHeight - room - 1)
      this.view.dispatch({ effects: clearRoom.of(null) });
  };
  watch(yes: boolean) {
    if (yes === this.watching) return;
    this.watching = yes;
    if (yes) window.addEventListener("scroll", this.onScroll, { passive: true });
    else window.removeEventListener("scroll", this.onScroll);
  }
  constructor(readonly view: EditorView) {
    this.watch(!dimActive(view.state) && (view.state.field(dimField, false)?.room ?? false));
    if (dimActive(view.state)) this.set(view.state);
  }
  set(state: EditorState) {
    this.block = dimBlock(state);
    this.build(state);
  }
  build(state: EditorState) {
    const b = this.block;
    if (!b) {
      this.deco = Decoration.none;
      return;
    }
    const doc = state.doc;
    const { from: vf, to: vt } = this.view.viewport;
    const first = doc.lineAt(Math.max(b.from, vf));
    const last = doc.lineAt(Math.min(b.to, vt, doc.length));
    const marks = [];
    for (let n = first.number; n <= last.number; n++) marks.push(here.range(doc.line(n).from));
    this.deco = Decoration.set(marks);
  }
  update(u: ViewUpdate) {
    const st = u.state.field(dimField, false);
    this.watch(!!st && st.room && !st.active);
    const active = dimActive(u.state);
    if (!active) {
      if (this.block) {
        this.block = null;
        this.deco = Decoration.none;
        clearTimeout(this.timer);
      }
      return;
    }
    const b = this.block;
    if (
      !b ||
      !dimActive(u.startState) ||
      u.transactions.some((t) => t.effects.some((e) => e.is(reread)))
    ) {
      this.set(u.state);
      return;
    }
    const lineBreak = u.docChanged && touchesBreak(u);
    const next = u.docChanged
      ? { from: u.changes.mapPos(b.from, -1), to: u.changes.mapPos(b.to, 1) }
      : b;
    const head = u.state.selection.main.head;
    if (head < next.from || head > next.to) {
      // The caret left its block: the one place a block is read, when the caret itself moved.
      this.set(u.state);
      return;
    }
    this.block = next;
    if (lineBreak) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.again(), REREAD_MS);
      this.build(u.state);
    } else if (u.viewportChanged) this.build(u.state);
    else if (u.docChanged) this.deco = this.deco.map(u.changes);
  }
  again() {
    // An input method is composing: after it, not in the middle of it.
    if (this.view.composing) {
      this.timer = setTimeout(() => this.again(), REREAD_MS);
      return;
    }
    this.view.dispatch({ effects: reread.of(null) });
  }
  destroy() {
    this.watch(false);
    clearTimeout(this.timer);
  }
}

/** The dimming, with the setting's value now. Turn it with `setDimmed`. */
export function dimming(initial: boolean): Extension {
  return [
    dimField.init((state) => {
      const active = initial && !isResting(state);
      return { on: initial, active, room: active };
    }),
    ViewPlugin.fromClass(DimPlugin, { decorations: (p) => p.deco }),
  ];
}
