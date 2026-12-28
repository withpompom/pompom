// Every drawn block stays drawn as the cursor passes (docs/code-and-pictures-plan.md, section 1),
// behind the switch piece `code-and-pictures`: the state the drawing and the keys share. A block is
// either drawn (the cursor steps over it as one piece, and may select it), selected (drawn with its
// outline, the selection over its whole source), or opened to its source by Enter, Find or a click
// in a callout's words, until the cursor leaves it.
import { syntaxTree } from "@codemirror/language";
import { Annotation, type EditorState, Facet, StateEffect, StateField } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** On when the piece is: drawn blocks stay drawn. Off, the editor works as before. */
export const blocksStay = Facet.define<boolean, boolean>({
  combine: (v) => v.some(Boolean),
});

/**
 * A change or selection made in a table's cell editor (tableCell.ts, the table editor's spike): the
 * table stays drawn round it, so the guards for drawn blocks leave it alone.
 */
export const fromCell = Annotation.define<boolean>();

export interface Span {
  from: number;
  to: number;
}

/** One run of the Echoes' own lines, and where words of yours start again after it, if any do. */
export interface EchoRun extends Span {
  after: number | null;
}

/**
 * The note's Echoes section, read-only (daysSection.ts provides it): the runs of Pompom's own lines,
 * and where words written at one go, or null for just before it.
 */
export const echoes = Facet.define<{
  runs: (state: EditorState) => readonly EchoRun[];
  above: (state: EditorState, run: Span) => number | null;
}>();

export const echoRuns = (state: EditorState): readonly EchoRun[] =>
  state.facet(echoes)[0]?.runs(state) ?? [];

/** Whether a block is one of the Echoes section's own: it has no source to show. */
export function inEchoes(state: EditorState, from: number, to = from): boolean {
  // The runs stand in order: halved, since a key asks this of every drawn block in the note.
  const runs = echoRuns(state);
  let low = 0;
  let high = runs.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const h = runs[mid] as Span;
    if (from < h.from) high = mid - 1;
    else if (from > h.to) low = mid + 1;
    else return to <= h.to;
  }
  return false;
}

/** A drawn block selected as one piece: its source from `from` to `to`, the selection over it. */
export const choose = StateEffect.define<Span | null>();
export const chosen = StateField.define<Span | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(choose)) return e.value;
    if (!v) return v;
    const r = tr.state.selection.main;
    if (tr.state.selection.ranges.length > 1) return null;
    if (tr.docChanged) {
      const from = tr.changes.mapPos(v.from, 1);
      const to = tr.changes.mapPos(v.to, -1);
      // Taken away (from past to, or on it), nothing is selected, or the next Backspace took the
      // block the cursor came to.
      if (from < to && r.from === from && r.to === to) return { from, to };
      // Moved by Alt-Shift-Up or Down, or the block menu: it stays selected where it went.
      if (tr.isUserEvent("move") && r.to - r.from === v.to - v.from)
        return { from: r.from, to: r.to };
      return null;
    }
    return tr.selection && (r.from !== v.from || r.to !== v.to) ? null : v;
  },
});

/** A block opened to its source: shown as written until the selection leaves it. */
export const openBlock = StateEffect.define<Span | null>();
export const openedBlock = StateField.define<Span | null>({
  create: () => null,
  update(v, tr) {
    // An echo never opens to its source, whatever asks (29 November 2026).
    for (const e of tr.effects)
      if (e.is(openBlock))
        return e.value && inEchoes(tr.startState, e.value.from, e.value.to) ? null : e.value;
    if (!v) return v;
    const from = tr.changes.mapPos(v.from, -1);
    const to = tr.changes.mapPos(v.to, 1);
    if (to < from) return null;
    // Open while every range of the selection is within it, its edges included.
    const inside = tr.state.selection.ranges.every((r) => r.from >= from && r.to <= to);
    if (!inside) return null;
    return from === v.from && to === v.to ? v : { from, to };
  },
});

/** A picture selected by a click: where its source is. Delete takes it away; typing goes after it. */
export const pick = StateEffect.define<Span | null>();
export const picked = StateField.define<Span | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(pick)) return e.value;
    return tr.docChanged || tr.selection ? null : v;
  },
});

/**
 * The cursor above a drawn block or a picture on a line of its own (17 November 2026): the
 * editor's cursor at the start of its source, drawn as a thin line across its top. What is typed
 * there goes before it, on a line of its own. Set only by the keys and the click that put it there;
 * any other change of the selection, and any edit, ends it.
 */
export const setGap = StateEffect.define<number | null>();
export const gapAt = StateField.define<number | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setGap)) return e.value;
    // A source shown from its start stands where the cursor above stood: the editor's own caret shows
    // again, for the words there.
    if (tr.effects.some((e) => e.is(openBlock) && e.value)) return null;
    if (v === null || tr.docChanged) return null;
    if (!tr.selection) return v;
    const r = tr.state.selection;
    return r.ranges.length === 1 && r.main.empty && r.main.head === v ? v : null;
  },
});

const PICTURE_FILE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)$/i;
const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "Comment"]);

/**
 * The drawn pictures on the lines from `from` to `to`, as the parser reads them: Markdown's `![…](…)`
 * (over lines, with brackets in its address) and `![[file.png]]`, never inside code; in the order they
 * stand in the note, whichever way each is written, and never one inside another's title.
 */
export function picturesIn(state: EditorState, from: number, to: number): Span[] {
  const out: Span[] = [];
  const start = state.doc.lineAt(from).from;
  const end = state.doc.lineAt(to).to;
  const tree = syntaxTree(state);
  const inCode = (at: number) => {
    for (let n: SyntaxNode | null = tree.resolveInner(at, 1); n; n = n.parent)
      if (CODE.has(n.name)) return true;
    return false;
  };
  tree.iterate({
    from: start,
    to: end,
    enter(node) {
      if (node.name !== "Image") return;
      // Drawn only with an address, as livePreview.ts draws it: `![A][ref]` stays as written.
      const url = node.node.getChild("URL");
      if (
        state.sliceDoc(node.from, node.from + 3) !== "![[" &&
        url &&
        url.to > url.from &&
        !inCode(node.from)
      )
        out.push({ from: node.from, to: node.to });
      return false;
    },
  });
  const text = state.doc.sliceString(start, end);
  for (const m of text.matchAll(/!\[\[([^\]|\n]*)[^\]\n]*\]\]/g)) {
    if (!PICTURE_FILE.test((m[1] ?? "").trim())) continue;
    const at = start + (m.index ?? 0);
    const to = at + m[0].length;
    if (!inCode(at) && !out.some((p) => p.from < to && p.to > at)) out.push({ from: at, to });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** A picture file's own width and height, as the server read them from its first bytes. */
export interface Shape {
  width: number;
  height: number;
}

/** Shapes the server sent, by the picture's path in the vault; added to, never taken from. */
export const addShapes = StateEffect.define<Record<string, Shape>>();
export const pictureShapes = StateField.define<Record<string, Shape>>({
  create: () => ({}),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(addShapes)) v = { ...v, ...e.value };
    return v;
  },
});

/**
 * Where each picture the note shows leads, known from the shapes core sent with the note's text
 * (rule 17): its pictures are drawn, their space held, on the note's first frame, before the note's
 * links arrive. Keyed by what the note writes, as the link resolver is. A name two of the note's
 * pictures share is left to the links, which arrive a moment later and replace these.
 */
export function pictureTargets(text: string, shapes: Record<string, Shape>): Map<string, string> {
  const paths = Object.keys(shapes);
  const out = new Map<string, string>();
  if (!paths.length) return out;
  const embeds = [
    ...[...text.matchAll(/!\[\[([^[\]|#\n]+)[^\]\n]*\]\]/g)].map((m) => m[1] ?? ""),
    ...[...text.matchAll(/!\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s[^)]*)?\)/g)].map((m) => {
      try {
        return decodeURIComponent(m[1] ?? "");
      } catch {
        return "";
      }
    }),
  ];
  for (const raw of embeds) {
    const t = raw.trim().replace(/^\.?\//, "");
    if (!t || out.has(t)) continue;
    const exact = paths.find((p) => p === t);
    const ends = paths.filter((p) => p.endsWith(`/${t}`));
    const to = exact ?? (ends.length === 1 ? ends[0] : undefined);
    if (to) out.set(t, to);
  }
  return out;
}
