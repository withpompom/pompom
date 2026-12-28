// Links in a table cell, drawn while writing (docs/links-drawn-plan.md, 4.8, part 2): the cell's
// own small editor (tableCell.ts) reads its words as Markdown and draws each link as its title,
// as the note's lines do, so a long link no longer widens the cell and grows the row while it is
// edited. The cursor's rules are part 1's (linkEdges.ts), with the cell's one difference: a `|`
// in a link is written `\|` (escapedBars). The card, Cmd-click and the block menu's two rows come
// from the note's own clicks (clicks.ts), run in the cell, and where a link leads is read from
// the note's link map for the cell's words, mapped through each change.

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  tooltips,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { dayName } from "../route.ts";
import { siteIconStyle } from "../siteIcons.ts";
import { type ClickDeps, clicks } from "./clicks.ts";
import { type Render, renderGen, renderText } from "./drawn.ts";
import { openedLink } from "./focus.ts";
import { escapedBars, type LinkSpan, linksDrawnParts, linksIn } from "./linkEdges.ts";
import { linkAt, type MapLink, renderLinks } from "./linkMap.ts";
import { addressOf } from "./linkNode.ts";
import { headingStep, LinkFolder, LinkWords, Maths, SiteMark } from "./linkWidgets.ts";

const hide = Decoration.replace({});
const mark = (cls: string, attrs: Record<string, string>, asDay = false) =>
  Decoration.mark({
    class: cls,
    attributes: attrs,
    // A day's words, drawn in place of all the mark covers, are inside it only so.
    ...(asDay ? { inclusive: true } : {}),
  });

/** `[[target#heading|shown]]`, whole. */
const WIKI = /^(!?)\[\[([^[\]|\n]+?)(?:\|([^[\]\n]*?))?\]\]$/;

/** A daily note's path from a link's words, so a day not made yet still reads as its day. */
const dailyPathOf = (path: string) =>
  /^Daily\/\d{4}-\d{2}-\d{2}(?:\.md)?$/.test(path)
    ? path.endsWith(".md")
      ? path
      : `${path}.md`
    : undefined;

/** A cell's link target: its bar's backslash (`[[a\|b]]`) is not the target's. */
export const cellTarget = (written: string) => written.replace(/\\$/, "").trim();

/** The note's links drawn in a cell, the note's own way (livePreview.ts), from its words. */
export function draw(state: EditorState, deps: ClickDeps | undefined): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const l of linksIn(state, 0, state.doc.length)) {
    if (l.kind === "md") drawMd(state, l, deps, out);
    else if (l.kind === "wiki" || l.kind === "embed") drawWiki(state, l, deps, out);
    else if (l.kind === "maths")
      out.push(
        Decoration.replace({ widget: new Maths(state.sliceDoc(l.from + 1, l.to - 1)) }).range(
          l.from,
          l.to,
        ),
      );
  }
  return Decoration.set(out, true);
}

function drawMd(
  state: EditorState,
  l: LinkSpan,
  deps: ClickDeps | undefined,
  out: Range<Decoration>[],
) {
  let url = "";
  for (let n = syntaxTree(state).resolveInner(l.from, 1); n; n = n.parent as typeof n) {
    if (n.name === "Link") {
      const u = addressOf(n);
      if (u) url = state.sliceDoc(u.from, u.to);
      break;
    }
    if (!n.parent) break;
  }
  if (l.whole) {
    out.push(hide.range(l.from, l.to));
    return;
  }
  const core = linkAt(state, l.from, l.to, true);
  const look = !core
    ? /^(https?:|mailto:)/i.test(url)
      ? "cm-lp-link cm-lp-external"
      : "cm-lp-link"
    : core.kind === "web"
      ? "cm-lp-link cm-lp-external"
      : core.kind === "note" || core.kind === "file"
        ? "cm-lp-link"
        : core.kind === "inert"
          ? "cm-lp-inert"
          : core.kind === "outside" && deps?.links.outside
            ? "cm-lp-missing cm-lp-outside"
            : "cm-lp-missing";
  out.push(hide.range(l.from, l.titleFrom));
  out.push(mark(look, { "data-lp-url": url }).range(l.titleFrom, l.titleTo));
  if (look.includes("cm-lp-external"))
    out.push(
      Decoration.widget({ widget: new SiteMark(url, siteIconStyle(url)), side: 1 }).range(
        l.titleFrom,
      ),
    );
  for (const e of l.escapes) out.push(hide.range(e, e + 1));
  out.push(hide.range(l.titleTo, l.to));
}

function drawWiki(
  state: EditorState,
  l: LinkSpan,
  deps: ClickDeps | undefined,
  out: Range<Decoration>[],
) {
  const m = WIKI.exec(state.sliceDoc(l.from, l.to));
  if (!m) return;
  const start = l.from;
  const end = l.to;
  const embed = m[1] === "!";
  const target = cellTarget(m[2] ?? "");
  const shown = m[3] || undefined;
  const links = deps?.links;
  const core = linkAt(state, start, end, true);
  const to = core
    ? core.kind === "note" || core.kind === "file"
      ? (core.path ?? null)
      : null
    : links?.resolve(target);
  const missing = core ? to === null : to === null || links?.missing?.(target) === true;
  const look = missing
    ? core?.kind === "outside" && links?.outside
      ? "cm-lp-wikilink cm-lp-missing cm-lp-outside"
      : "cm-lp-wikilink cm-lp-missing"
    : "cm-lp-wikilink";
  // The drawn words, read from the written link as the note's drawing reads it (an embed with
  // words, drawn whole, too): its own words, or its note's name up to the bar or `]]`; an empty
  // bar written `\|` in a cell is two characters.
  const bar = m[3] === "" ? (/\\$/.test(m[2] ?? "") ? 2 : 1) : 0;
  const wordsTo = end - 2 - bar;
  const textFrom = start + (embed ? 3 : 2);
  const written = state.sliceDoc(textFrom, wordsTo);
  const hashAt = written.indexOf("#");
  const path = hashAt >= 0 ? written.slice(0, hashAt) : written;
  const slash =
    /(^|\/)\.\.(\/|$)/.test(path) || path.trimEnd().endsWith("/") ? -1 : path.lastIndexOf("/");
  const label = shown ? end - 2 - shown.length : textFrom + slash + 1;
  out.push(hide.range(start, label));
  const asDay = !shown && dayName(to ?? dailyPathOf(path) ?? "") !== undefined;
  if (label < wordsTo)
    out.push(mark(look, { "data-lp-target": target }, asDay).range(label, wordsTo));
  for (const e of l.escapes) out.push(hide.range(e, e + 1));
  const headed = hashAt >= 0 && written[hashAt + 1] !== "^";
  const day = !shown && !headed && !embed ? dayName(to ?? dailyPathOf(path) ?? "") : undefined;
  if (day && label < wordsTo)
    out.push(Decoration.replace({ widget: new LinkWords(day) }).range(label, wordsTo));
  if (!shown && !embed && core?.folder)
    // After a day's words, past their mark's end: the folder is beside the link, not in it.
    out.push(
      Decoration.widget({ widget: new LinkFolder(core.folder), side: asDay ? 2 : -1 }).range(
        wordsTo,
      ),
    );
  out.push(hide.range(wordsTo, end));
  if (!shown && !day) {
    const words = state.sliceDoc(label, wordsTo);
    const hash = words.indexOf("#");
    if (hash >= 0) {
      const at = label + hash;
      const inDay =
        hash > 0 && words[hash + 1] !== "^" ? dayName(to ?? dailyPathOf(path) ?? "") : undefined;
      if (inDay) out.push(Decoration.replace({ widget: new LinkWords(inDay) }).range(label, at));
      if (words[hash + 1] === "^") out.push(hide.range(at, hash === 0 ? at + 1 : wordsTo));
      else
        for (let i = hash; i >= 0 && i < words.length; i = words.indexOf("#", i + 1))
          out.push(
            (i === 0 ? hide : Decoration.replace({ widget: headingStep })).range(
              label + i,
              label + i + 1,
            ),
          );
    }
  }
}

/** The cell's drawing, made again when its words, its links' map or a shown source change. */
function drawing(deps: ClickDeps | undefined) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      atoms: DecorationSet;
      constructor(view: EditorView) {
        ensureSyntaxTree(view.state, view.state.doc.length, 50);
        this.decorations = draw(view.state, deps);
        this.atoms = atomsOf(view.state);
      }
      update(u: ViewUpdate) {
        if (
          u.docChanged ||
          syntaxTree(u.state) !== syntaxTree(u.startState) ||
          u.state.field(openedLink, false) !== u.startState.field(openedLink, false) ||
          u.state.field(renderLinks, false) !== u.startState.field(renderLinks, false)
        ) {
          this.decorations = draw(u.state, deps);
          this.atoms = atomsOf(u.state);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** The hidden pieces, which the cursor never stands in (as the note's own `atoms`). */
function atomsOf(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const l of linksIn(state, 0, state.doc.length))
    if (l.whole) out.push(hide.range(l.from, l.to));
    else {
      if (l.from < l.titleFrom) out.push(hide.range(l.from, l.titleFrom));
      if (l.titleTo < l.to) out.push(hide.range(l.titleTo, l.to));
    }
  return Decoration.set(out, true);
}

/**
 * A cell's words rendered by core where the note's link map has nothing fresh for them: in a
 * table of one cell, so a `\|` reads as the table's, and the links moved back to the cell's places.
 */
const PRE = "| |\n| - |\n| ";
export function cellRender(render: (text: string) => Promise<Render>) {
  return async (text: string): Promise<Render> => {
    const r = await render(`${PRE}${text} |`);
    const links = (r.links ?? [])
      .filter((x) => x.from >= PRE.length && x.to <= PRE.length + text.length)
      .map((x) => ({ ...x, from: x.from - PRE.length, to: x.to - PRE.length }));
    return { ...r, blocks: [], links };
  };
}

/** The note's links within the cell's words, at the cell's own places. */
export function linksOfCell(note: EditorState, from: number, to: number): MapLink[] {
  const list = note.field(renderLinks, false) ?? [];
  return list
    .filter((l) => l.from >= from && l.to <= to)
    .map((l) => ({ ...l, from: l.from - from, to: l.to - from }));
}

/**
 * The cell editor's parts for links: its words read as Markdown, links drawn and kept whole as in
 * the note, and the note's card and keys for them. Empty with the piece off: the cell shows its
 * source as written, as before.
 */
export function cellLinkParts(opts: {
  on: boolean;
  deps: ClickDeps | undefined;
  /** The note's link map for the cell's words, at the cell's places. */
  known: MapLink[];
  render: ((text: string) => Promise<Render>) | undefined;
  /** Where the card is put: the note's own editor, so a table that scrolls never cuts it off. */
  parent: HTMLElement;
}): Extension {
  if (!opts.on) return [];
  const plugin = drawing(opts.deps);
  return [
    markdown({ base: markdownLanguage }),
    escapedBars.of(true),
    openedLink,
    renderLinks.init(() => opts.known),
    // Read when a link typed a moment ago is asked about (linkFor).
    renderGen,
    opts.render ? renderText.of(cellRender(opts.render)) : [],
    plugin,
    EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atoms ?? Decoration.none),
    linksDrawnParts(true),
    opts.deps ? [clicks(opts.deps), tooltips({ parent: opts.parent })] : [],
  ];
}
