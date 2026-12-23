// Copying (docs/one-page-plan.md, 2.5): a copy, at rest or while writing, puts the Markdown on the
// clipboard as plain text and nothing else, as a code editor does, so it pastes as written into a
// Markdown field (GitHub, a chat), which prefers HTML when there is any (19 November 2026: a
// copy pasted into a GitHub issue as converted HTML). Copy formatted, in Copy's small menu, adds the
// copied range's HTML, cut at once from the whole note's render the editor already holds, so pasting
// into Mail keeps bold, links, lists and tables. Only from a render of the text as it is now:
// otherwise the formatted copy is the Markdown alone, never stale HTML. A private note embedded in a
// public one is copied as its name, not its words, as core marked it (`data-private`). Where the cut
// cannot be made exactly (a selection inside a block whose words the map cannot place), the
// formatted copy is the Markdown alone.
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { renderHtml, renderMap } from "./drawn.ts";
import { copiedSlice, linksDrawn, titleSelected } from "./linkEdges.ts";
import { copyWithoutPrivate, privateName } from "./privateCopy.ts";
import { isResting } from "./resting.ts";

const rangeOf = (el: Element): [number, number] | null => {
  const m = /^(\d+)-(\d+)$/.exec(el.getAttribute("data-range") ?? "");
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/** A paragraph's or heading's words, from where the map says each run of its text is. */
function shownAt(runs: { at: number; text: string }[], pos: number): number {
  let n = 0;
  for (const r of runs) {
    if (pos <= r.at) break;
    n += Math.min(r.text.length, pos - r.at);
  }
  return n;
}

/** Keep only the text from `a` to `z` (offsets in the element's words) in a copy of it. */
function trimText(el: Element, a: number, z: number) {
  const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = 0;
  const texts: Text[] = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) texts.push(n as Text);
  for (const t of texts) {
    const len = t.data.length;
    const from = Math.max(0, a - seen);
    const to = Math.min(len, z - seen);
    t.data = from < to ? t.data.slice(from, to) : "";
    seen += len;
  }
  // What was cut away entirely leaves no empty element behind (a link's words not copied).
  for (const e of [...el.querySelectorAll("*")].reverse())
    if (!e.textContent && !/^(IMG|BR|HR)$/.test(e.tagName) && !e.querySelector("img")) e.remove();
}

/** The HTML of what is selected, or null where it cannot be cut exactly. */
export function copiedHtml(state: EditorState): string | null {
  const held = state.field(renderHtml, false);
  if (!held || held.doc !== state.doc) return null;
  const ranges = state.selection.ranges.filter((r) => !r.empty);
  if (!ranges.length) return null;
  const blocks = state.field(renderMap, false) ?? [];
  const t = document.createElement("template");
  // Core's sanitised HTML, parsed inert: nothing in a template loads or runs.
  t.innerHTML = held.html;
  const out = document.createElement("div");
  let exact = true;
  const cut = (el: Element, from: number, to: number): Element | null => {
    const r = rangeOf(el);
    if (!r) return null;
    if (r[1] <= from || r[0] >= to) return null;
    const copy = el.cloneNode(true) as Element;
    if (r[0] >= from && r[1] <= to) return copy;
    // Partly selected: its parts with places of their own, or its words.
    const parts = [...el.children].filter((c) => rangeOf(c));
    if (parts.length) {
      const shell = el.cloneNode(false) as Element;
      for (const c of parts) {
        const k = cut(c, from, to);
        if (k) shell.append(k);
      }
      return shell;
    }
    const b = blocks.find((x) => x.from === r[0] && x.to === r[1] && x.runs);
    const words = b?.runs?.map((x) => x.text).join("") ?? null;
    // Words not written one character for one (an entity, an escape) cannot be cut exactly by the
    // source's places: the plain text is copied instead (Codex recheck of find step 7).
    if (!b?.runs || words !== el.textContent || b.runs.some((x) => x.pieces)) {
      exact = false;
      return null;
    }
    trimText(copy, shownAt(b.runs, Math.max(from, r[0])), shownAt(b.runs, Math.min(to, r[1])));
    return copy;
  };
  for (const range of ranges)
    for (const el of t.content.children) {
      const k = cut(el, range.from, range.to);
      if (k) out.append(k);
    }
  if (!exact || !out.childNodes.length) return null;
  // A private note embedded in a public one: its name, as a link would read.
  for (const e of out.querySelectorAll("[data-private]")) {
    const p = document.createElement("p");
    p.textContent = privateName(e);
    e.replaceWith(p);
  }
  // Pompom's own marks are no one else's business.
  for (const e of out.querySelectorAll("*"))
    for (const a of [...e.attributes])
      if (/^data-/.test(a.name) || a.name === "id") e.removeAttribute(a.name);
  return out.innerHTML;
}

/** The markdown of what is selected, with the note's own line breaks. */
export function copiedText(state: EditorState): string {
  return state.selection.ranges
    .filter((r) => !r.empty)
    .map((r) => withoutBlockIds(state, r.from, r.to))
    .join(state.lineBreak);
}

/** A block id at a line's end (" ^f-sq2p"): what filing and links to a block anchor on. */
const BLOCK_ID_END = / \^[A-Za-z0-9-]+$/;

/**
 * The text from `from` to `to` without the block ids at its lines' ends: an id is the note's own
 * anchor, hidden on the page, and a copy carrying it would read as noise elsewhere and, pasted into
 * another note, give two blocks the same id. Lines inside code keep theirs.
 */
function withoutBlockIds(state: EditorState, from: number, to: number): string {
  const tree = syntaxTree(state);
  const parts: string[] = [];
  for (let pos = from; pos <= to; ) {
    const line = state.doc.lineAt(pos);
    const end = Math.min(line.to, to);
    let stop = end;
    const m = BLOCK_ID_END.exec(line.text);
    const at = m ? line.from + m.index : end;
    // The id, or any part of it the selection takes, is left out.
    if (m && end > at) {
      let code = false;
      for (let n: SyntaxNode | null = tree.resolveInner(at, 1); n; n = n.parent)
        if (CODE.has(n.name)) code = true;
      if (!code) stop = Math.max(pos, at);
    }
    // A link taken part way, while links are drawn, gives only its words.
    parts.push(copiedSlice(state, pos, stop));
    if (line.to >= to) break;
    pos = line.to + 1;
  }
  return parts.join(state.lineBreak);
}

const CODE = new Set(["FencedCode", "CodeBlock", "InlineCode", "CodeText", "HTMLBlock"]);

/** Put what is selected on a copy's clipboard: its Markdown, as plain text alone. */
function fill(e: ClipboardEvent, view: EditorView): boolean {
  if (!e.clipboardData || view.state.selection.ranges.every((r) => r.empty)) return false;
  e.clipboardData.setData("text/plain", copiedText(view.state));
  e.preventDefault();
  return true;
}

/**
 * Copy, at rest and while writing. At rest the editor holds no focus and the page's own selection
 * is not in it, so Cmd-C reaches the page: a selection made in the note at rest is what it copies,
 * unless the page has a selection of its own elsewhere (a field, the side rail).
 */
export const richCopy = [
  EditorView.domEventHandlers({
    copy: (e, view) => fill(e, view) || copyWithoutPrivate(e, view.contentDOM),
    // Cut puts the same on the clipboard, then deletes as a writer's deletion, so the link's
    // rewriter keeps what is hidden whole (docs/links-drawn-plan.md, 4.3).
    cut: (e, view) => {
      if (view.state.readOnly || !view.state.facet(linksDrawn) || !fill(e, view)) return false;
      // Exactly a link's words: Cut takes the whole link, so the clipboard holds all of it.
      const l = titleSelected(view.state);
      if (l) e.clipboardData?.setData("text/plain", view.state.sliceDoc(l.from, l.to));
      view.dispatch(view.state.replaceSelection(""), {
        userEvent: "delete.cut",
        scrollIntoView: true,
      });
      return true;
    },
  }),
  ViewPlugin.fromClass(
    class {
      constructor(readonly view: EditorView) {
        view.dom.ownerDocument.addEventListener("copy", this.copy);
      }
      copy = (e: ClipboardEvent) => {
        if (e.defaultPrevented || !isResting(this.view.state)) return;
        const doc = this.view.dom.ownerDocument;
        const own = doc.getSelection();
        if (own && !own.isCollapsed && !this.view.dom.contains(own.anchorNode)) return;
        const active = doc.activeElement;
        // The note's column holds the focus at rest (live/resting.ts): it is the note's own.
        const column = this.view.dom.closest(".note-card");
        if (active && active !== doc.body && active !== column && !this.view.dom.contains(active))
          return;
        fill(e, this.view);
      };
      destroy() {
        this.view.dom.ownerDocument.removeEventListener("copy", this.copy);
      }
    },
  ),
];
