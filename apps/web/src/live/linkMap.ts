// Links as the server says they are (docs/one-page-plan.md, section 2.5). The render that brings the
// render map also lists every link, address and picture written in the note, with what core made
// of each: a note it resolved, an address it passed, a note not made yet, or nothing to follow. The
// editor draws a link and opens it only as that says, so a link Reading makes harmless (a
// `javascript:` address, a path out of the vault) is harmless here too. The list moves with what
// you type; a link the typing touched is asked about again before it is followed.
import { type EditorState, StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { RenderLink } from "../api.ts";
import { renderGen, renderText, setMap } from "./drawn.ts";

/** A link of the list, and whether what core made of it still holds for the text as it is. */
export interface MapLink extends RenderLink {
  fresh: boolean;
}

export const renderLinks = StateField.define<MapLink[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(setMap) && e.value.doc === tr.state.doc)
        return (e.value.links ?? []).map((l) => ({ ...l, fresh: true }));
    if (!tr.docChanged || !value.length) return value;
    const changed: [number, number][] = [];
    tr.changes.iterChangedRanges((fromA, toA) => {
      changed.push([fromA, toA]);
    });
    // The links that end before the first change stay as they are: only those from there on move.
    const first = (changed[0] as [number, number])[0];
    let k = 0;
    let hi = value.length;
    while (k < hi) {
      const mid = (k + hi) >> 1;
      if ((value[mid] as MapLink).from < first) k = mid + 1;
      else hi = mid;
    }
    // A link around the change starts before it; links nest only a step or two.
    for (let j = k - 1; j >= 0 && j >= k - 8; j--) if ((value[j] as MapLink).to >= first) k = j;
    // A reference link's address is in a definition elsewhere, which any edit may change: it is
    // asked about again whatever the edit (it is fresh once the text is rendered again).
    const out: MapLink[] = value
      .slice(0, k)
      .map((l) => (l.reference && l.fresh ? { ...l, fresh: false } : l));
    for (let i = k; i < value.length; i++) {
      const l = value[i] as MapLink;
      const touched = l.reference || changed.some(([a, b]) => a <= l.to && b >= l.from);
      const from = tr.changes.mapPos(l.from, 1);
      const to = tr.changes.mapPos(l.to, -1);
      if (to <= from) continue;
      out.push(
        touched || from !== l.from || to !== l.to
          ? { ...l, from, to, fresh: l.fresh && !touched }
          : l,
      );
    }
    return out;
  },
});

/**
 * What core made of the link written from `from` to `to`, while it still holds: the link with
 * exactly that source, or else the smallest one around it (a bare address the editor reads a
 * character shorter, a picture inside a link). Undefined when the list has none that holds.
 * For drawing, `lastKnown` takes what core made of it last even if an edit may have changed it
 * since, so a link keeps its look while you type until the text is rendered again; it is never
 * what a link is followed by.
 */
export function linkAt(
  state: EditorState,
  from: number,
  to: number,
  lastKnown = false,
): MapLink | undefined {
  const list = state.field(renderLinks, false);
  if (!list?.length) return undefined;
  // The last link starting at or before `from`.
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((list[mid] as MapLink).from <= from) lo = mid;
    else hi = mid - 1;
  }
  let best: MapLink | undefined;
  // Links nest at most a step or two, so only a few before it can hold it.
  for (let i = lo; i >= 0 && i > lo - 8; i--) {
    const l = list[i] as MapLink;
    if (l.from > from || l.to < to) continue;
    if (l.from === from && l.to === to) return l.fresh || lastKnown ? l : undefined;
    if (!best || l.to - l.from < best.to - best.from) best = l;
  }
  return best?.fresh || lastKnown ? best : undefined;
}

/**
 * What core makes of a link now: from the list if it still holds, or else from a render of the
 * text as it is, asked for at once. Null when core read the text as it still is and found no link
 * there; undefined when it could not be asked, or the text changed again meanwhile. Either way
 * nothing core made is followed.
 */
export async function linkFor(
  view: EditorView,
  from: number,
  to: number,
): Promise<MapLink | null | undefined> {
  const now = linkAt(view.state, from, to);
  if (now) return now;
  const render = view.state.facet(renderText);
  if (!render) return undefined;
  const doc = view.state.doc;
  // Read before the render, so an opening render that lands after this one never lays the older
  // map over it (mapGen; a-late-picture review, 6 December 2026).
  const gen = view.state.field(renderGen);
  const r = await render(doc.toString()).catch(() => undefined);
  if (!r?.blocks || !r.links || view.state.doc !== doc) return undefined;
  view.dispatch({
    effects: setMap.of({ blocks: r.blocks, ...(r.links ? { links: r.links } : {}), doc, gen }),
  });
  return linkAt(view.state, from, to) ?? null;
}
