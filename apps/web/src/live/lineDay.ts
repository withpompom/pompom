// The day a line's link gives its task, for what the editor draws and offers: one reader for the late
// chip, the bell, Remind earlier and the offer. Core says what each link of a task names once the
// note is rendered; a link typed since is read as it is written.
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { type MapLink, renderLinks } from "./linkMap.ts";

/** A link that plainly gives a day: Pompom's own form, or a bare date. */
const DAY_LINK = /\[\[(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:[|#][^\]]*)?\]\]/g;
const DAILY_PATH = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/;

/** The links core listed that start in `from` to `to`; the list is in the order of the text. */
function listed(state: EditorState, from: number, to: number): MapLink[] {
  const list = state.field(renderLinks, false) ?? [];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((list[mid] as MapLink).from < from) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < list.length && (list[end] as MapLink).from <= to) end++;
  return list.slice(lo, end);
}

/** Whether a place is in inline code, where a link is only words. */
function inCode(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent as typeof n)
    if (n.name === "InlineCode") return true;
  return false;
}

/**
 * The day of the line's first such link, in the line's order, as the task reader takes it: a link
 * back to where the task came from, `([[Note]])`, is no day, and in a daily note only a later day
 * counts (part D). Where core has read a link, its word is taken whole: a date that is another note's
 * name is no day. A link typed since the last render is read as it is written until the next.
 */
export function linkedDay(
  state: EditorState,
  from: number,
  text: string,
  own: string | undefined,
): string | undefined {
  const later = (day: string) => !own || day > own;
  // As core reads a line with no render yet: an embed is skipped, and so is a wikilink the line
  // holds in brackets of its own anywhere.
  const backs = new Map<string, boolean>();
  const skipped = (at: number, end: number) => {
    if (text[at] === "!" || text[at - 1] === "!") return true;
    const link = text.slice(at, end);
    if (!link.startsWith("[[")) return false;
    let back = backs.get(link);
    if (back === undefined) {
      back = text.includes(`(${link})`);
      backs.set(link, back);
    }
    return back;
  };
  const found: { at: number; day: string; stale?: true }[] = [];
  const links = listed(state, from, from + text.length);
  const said: MapLink[] = [];
  for (const l of links) {
    if (l.fresh && l.day !== undefined) {
      said.push(l);
      if (l.day && later(l.day)) found.push({ at: l.from - from, day: l.day });
      continue;
    }
    // A reference link dates nothing, and any key elsewhere makes it stale: core's word stands.
    if (l.reference && l.day === null) continue;
    const day = l.kind === "note" && l.path ? DAILY_PATH.exec(l.path)?.[1] : undefined;
    if (day && later(day) && !skipped(l.from - from, l.to - from))
      found.push({ at: l.from - from, day, stale: true });
  }
  // Both lists are in the order of the text, so one pass tells which written links core has read.
  let k = 0;
  for (const m of text.matchAll(DAY_LINK)) {
    const at = from + m.index;
    while (k < said.length && (said[k] as MapLink).to <= at) k++;
    if (k < said.length && (said[k] as MapLink).from <= at) continue;
    if (!later(m[1] as string) || skipped(m.index, m.index + m[0].length) || inCode(state, at))
      continue;
    found.push({ at: m.index, day: m[1] as string });
  }
  // A link whose day was just typed over still has the note it reached before: its spelling wins.
  found.sort((x, y) => x.at - y.at || Number(!!x.stale) - Number(!!y.stale));
  return found[0]?.day;
}
