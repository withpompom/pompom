// A drag changes only the drawing until release; its one edit goes through the editor's history.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, Prec } from "@codemirror/state";
import { type EditorView, keymap, ViewPlugin } from "@codemirror/view";
import {
  pictureSize,
  pictureWidth,
  snappedWidth,
} from "../../../../packages/core/src/markdown/pictures.ts";
import { isResting } from "./resting.ts";
import { chosen, pick, picked, type Span } from "./stay.ts";

const drags = new WeakMap<EditorView, () => void>();
const editable = (view: EditorView) => !view.state.readOnly && !isResting(view.state);

/** A picture ending here, found anew in the current line before any width is written. */
export function pictureSourceAt(state: EditorState, end: number): Span | null {
  const line = state.doc.lineAt(end);
  let image: Span | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (
        node.name === "Image" &&
        node.to === end &&
        state.sliceDoc(node.from, node.from + 3) !== "![["
      )
        image = { from: node.from, to: node.to };
    },
  });
  if (image) return image;
  for (const m of line.text.matchAll(/!\[\[[^\]\n]*\]\]/g)) {
    const from = line.from + (m.index ?? 0);
    if (from + m[0].length === end) return { from, to: end };
  }
  return null;
}

function source(view: EditorView, box: HTMLElement, length: number) {
  const end = Math.min(view.posAtDOM(box) + length, view.state.doc.length);
  return pictureSourceAt(view.state, end);
}

function writeWidth(view: EditorView, range: Span, width: number | null) {
  const before = view.state.sliceDoc(range.from, range.to);
  const insert = pictureWidth(before, width);
  if (!editable(view) || insert === null || insert === before) return;
  const next = { from: range.from, to: range.from + view.state.toText(insert).length };
  view.dispatch({
    changes: { ...range, insert },
    selection: { anchor: next.to },
    effects: pick.of(next),
    annotations: isolateHistory.of("full"),
    userEvent: "resize.picture",
  });
  view.focus();
}

function columnWidth(box: HTMLElement) {
  const line = box.closest<HTMLElement>(".cm-line");
  if (!line) return 0;
  const style = getComputedStyle(line);
  return (
    line.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
  );
}

/** The pointer's handle; hidden at rest and on devices without hover. */
export function resizeHandle(
  view: EditorView,
  box: HTMLElement,
  img: HTMLImageElement,
  length: number,
) {
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "cm-lp-resize";
  handle.dataset.tooltip = "Resize the picture (double-click to remove the width)";
  handle.setAttribute("aria-label", "Resize the picture");
  handle.tabIndex = -1;
  const tag = document.createElement("span");
  tag.className = "cm-lp-width";
  box.append(tag);
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  handle.addEventListener("dblclick", (e) => {
    e.preventDefault();
    e.stopPropagation();
    drags.get(view)?.();
    if (!editable(view)) return;
    const range = source(view, box, length);
    if (range) writeWidth(view, range, null);
  });
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0 || e.pointerType === "touch" || !editable(view) || !ownWidth(img)) return;
    drags.get(view)?.();
    const range = source(view, box, length);
    if (!range) return;
    const doc = view.state.doc;
    const text = view.state.sliceDoc(range.from, range.to);
    const start = img.getBoundingClientRect().width;
    const column = columnWidth(box);
    const natural = ownWidth(img);
    const oldWidth = img.style.width;
    const oldHeight = img.style.height;
    const oldBoxWidth = box.style.width;
    let width = start;
    let moved = false;
    const valid = () =>
      view.dom.isConnected && box.isConnected && editable(view) && view.state.doc === doc;
    const cancel = () => {
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", cancel, true);
      document.removeEventListener("keydown", cancelKey, true);
      window.removeEventListener("blur", cancel);
      handle.removeEventListener("lostpointercapture", cancel);
      drags.delete(view);
      box.classList.remove("is-resizing");
      img.style.width = oldWidth;
      img.style.height = oldHeight;
      box.style.width = oldBoxWidth;
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId) return;
      if (!valid()) return cancel();
      if (Math.abs(event.clientX - e.clientX) < 2 && !moved) return;
      moved = true;
      width = snappedWidth(start + event.clientX - e.clientX, column, natural);
      img.style.width = `${width}px`;
      img.style.height = "auto";
      box.style.width = `${width}px`;
      tag.textContent = `${width} px`;
      box.classList.add("is-resizing");
      view.requestMeasure();
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId) return;
      const okay = valid();
      const current = okay ? source(view, box, length) : null;
      cancel();
      if (moved && current && view.state.sliceDoc(current.from, current.to) === text)
        writeWidth(view, current, width);
    };
    const cancelKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    drags.set(view, cancel);
    handle.setPointerCapture(e.pointerId);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", cancel, true);
    document.addEventListener("keydown", cancelKey, true);
    window.addEventListener("blur", cancel);
    handle.addEventListener("lostpointercapture", cancel);
  });
  return handle;
}

function stepWidth(view: EditorView, direction: -1 | 1) {
  if (!editable(view)) return false;
  const selected = view.state.field(picked, false) ?? view.state.field(chosen, false);
  if (!selected) return false;
  const box = [...view.dom.querySelectorAll<HTMLElement>(".cm-lp-picture")].find((el) => {
    const at = view.posAtDOM(el);
    return at === selected.from || at === selected.to;
  });
  const img = box?.querySelector("img");
  if (!box || !img || !ownWidth(img)) return false;
  const range = pictureSourceAt(view.state, selected.to);
  if (!range || range.from !== selected.from) return false;
  const column = columnWidth(box);
  const written = view.state.sliceDoc(range.from, range.to);
  const description = written.startsWith("![[")
    ? written.slice(3, -2).split("|").slice(1).join("|")
    : written.slice(2, written.indexOf("]("));
  const width = pictureSize(description).width ?? img.getBoundingClientRect().width;
  writeWidth(view, range, snappedWidth(width + (direction * column) / 10, column, ownWidth(img)));
  return true;
}

export const pictureResizing = [
  ViewPlugin.fromClass(
    class {
      constructor(readonly view: EditorView) {}
      update(u: { docChanged: boolean }) {
        // Any edit, even an undo or an external reload, changes the document object.
        // A drag's own check compares it too, before writing.
        if (u.docChanged || !editable(this.view)) drags.get(this.view)?.();
      }
      destroy() {
        drags.get(this.view)?.();
      }
    },
  ),
  Prec.highest(
    keymap.of([
      { key: "Alt-ArrowLeft", run: (v) => stepWidth(v, -1) },
      { key: "Alt-ArrowRight", run: (v) => stepWidth(v, 1) },
    ]),
  ),
];

/** The picture's own width: the file's, as the server read it, though what is drawn is a preview. */
function ownWidth(img: HTMLImageElement): number {
  return Number(img.dataset.own) || img.naturalWidth;
}
