// The printout of a view of the Graph as one HTML page: inline SVG sheets, then the list of names
// and links, with its print stylesheet and its typeface inside it (graph print plan, sections 2 to
// 5). The page is data, never instructions (rule 9): every word on it comes from notes, so it is
// written as escaped text, never as markup; it holds no script, loads nothing from outside, and
// carries a content security policy that forbids both.

import { readingsOf } from "../../spell/pinyin.ts";
import type { ListRow, PModel, PNote, PTopic } from "./collect.ts";
import {
  EDGE,
  hashIndex,
  INK,
  LOOSE,
  MUTED,
  mix,
  PRIVATE_RING,
  readable,
  slotColour,
} from "./colours.ts";
import { FACES, FONT_LICENSE } from "./fonts-data.ts";
import {
  advance,
  isWide,
  LINE_EM,
  lineMm,
  MM_PER_PT,
  NAME_PT,
  TOPIC_PT,
  type Weight,
  widthMm,
  wrapName,
} from "./measure.ts";
import {
  type Box,
  type Edges,
  HEAD_H,
  type Item,
  type Layout,
  MAX_SHEETS,
  OVERLAP,
  type Placed,
  place,
  placeOverviewNames,
  SHEET_H,
  SHEET_W,
  type Side,
  sheetOrigin,
} from "./place.ts";

/** The most notes a view may hold to be placed at all (the most the screen shows at once). */
export const COUNT_LIMIT = 3000;
/** The most sheets the list alone may take. */
export const LIST_LIMIT = 100;
const NUMBER_PT = 6;
/** The list's type, its line height and the room under each row, as its stylesheet sets them. */
const LIST_PT = 7.5;
const LIST_LEADING = 1.3;
const LIST_ROW_GAP = 1.2;
const LIST_GAP = 8;
const LIST_INDENT = 4;
/** One of the list's two columns, a little narrower than drawn, so a row measured fits. */
const LIST_COL = ((SHEET_W - LIST_GAP) / 2) * 0.98;

export interface PrintOptions {
  list: boolean;
  /** The date the heading says, in words. */
  date: string;
}

export interface Printed {
  html: string;
  /** Numbered sheets of the map (0 when the map was refused and only the list prints). */
  sheets: number;
  /** Whether an overview sheet prints first (when the map takes more than one numbered sheet). */
  overview: boolean;
  /** Lines leaving a numbered sheet with their reference at its edge, and those with no room. */
  edgeRefs: number;
  edgeRefsLeftOff: number;
  listSheets: number;
  /**
   * Sheets of the short key to names printed as numbers that prints after a one-sheet map when the
   * list is left off (with an overview, the key is at the overview's foot and takes no sheet).
   */
  keySheets: number;
  notes: number;
  /** Names printed as numbers beside their dots, and names shortened. */
  numbers: number;
  shortened: number;
  /** Each note's number in the list and the sheet its dot is on. */
  rows: { path: string; number: number; sheet: string }[];
  /** Set when the map could not print readably: why, in words. */
  refused?: string;
}

const ESC: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
/** Text as text, in HTML and in SVG alike. Characters that are not text at all are dropped. */
export const esc = (s: string) =>
  s
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is dropped
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f￾￿]/g, "")
    .replace(/[&<>"']/g, (c) => ESC[c] as string);

const n2 = (v: number) => (Math.round(v * 100) / 100).toString();
const fmt = (n: number) => n.toLocaleString("en-GB");

/** The list's order: alphabetical, Chinese by pinyin, ties by path. */
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const sortKeys = new Map<string, string>();
/** A name as it sorts: Chinese read as its pinyin, so 茶 sorts among the C's. */
function sortKey(name: string): string {
  let k = sortKeys.get(name);
  if (k === undefined) {
    k = name
      .replace(/\p{Script=Han}+/gu, (run) => ` ${(readingsOf(run)[0] ?? [run]).join(" ")} `)
      .trim();
    sortKeys.set(name, k);
  }
  return k;
}
export const compareNames = (a: string, b: string) =>
  collator.compare(sortKey(a), sortKey(b)) || (a < b ? -1 : a > b ? 1 : 0);
export const byName = (a: { title: string; path: string }, b: { title: string; path: string }) =>
  compareNames(a.title, b.title) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** A sheet's reference: rows by letter, columns by number (A1, A2, B1...). */
export function sheetRef(sheet: number, cols: number): string {
  const row = Math.floor(sheet / cols);
  const col = sheet % cols;
  let letters = "";
  for (let r = row; r >= 0; r = Math.floor(r / 26) - 1)
    letters = String.fromCharCode(65 + (r % 26)) + letters;
  return `${letters}${col + 1}`;
}

const dotRadius = (backlinks: number) => Math.min(2.5, 0.8 + 0.2 * Math.sqrt(backlinks));

/** The colours as the screen's Colour by gives them. */
function colourer(model: PModel): { note: (n: PNote) => string; topic: (t: PTopic) => string } {
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (const n of model.notes)
    if (n.made) {
      min = Math.min(min, n.made);
      max = Math.max(max, n.made);
    }
  if (!Number.isFinite(min)) min = 0;
  const note = (n: PNote): string => {
    if (model.colourBy === "folder") return n.folder ? slotColour(hashIndex(n.folder)) : MUTED;
    if (model.colourBy === "tag") return n.tags[0] ? slotColour(hashIndex(n.tags[0])) : MUTED;
    if (model.colourBy === "age")
      return mix(readable(EDGE), INK, ((n.made || min) - min) / Math.max(1, max - min));
    // Loose notes, the least connected, drawn faint so the topics lead.
    return n.slot < 0 ? LOOSE : slotColour(n.slot);
  };
  return { note, topic: (t) => slotColour(t.slot) };
}

interface Label {
  lines: string[];
  pt: number;
  weight: "regular" | "semibold";
  shortened: boolean;
}

function noteLabel(title: string): Label {
  const lines = wrapName(title);
  const whole = title.replace(/\s+/g, " ").trim() || "Untitled";
  // Shortened only when words were left off: a name wrapped where it has no space (Chinese) is whole.
  const bare = (s: string) => s.replace(/\s+/g, "");
  return { lines, pt: NAME_PT, weight: "regular", shortened: bare(lines.join("")) !== bare(whole) };
}

const topicLabel = (name: string): Label => ({
  lines: wrapName(name.toLocaleUpperCase("en-GB"), 32),
  pt: TOPIC_PT,
  weight: "semibold",
  shortened: false,
});

const labelBox = (l: Label) => ({
  w: Math.max(...l.lines.map((x) => widthMm(x, l.pt, l.weight))),
  h: l.lines.length * lineMm(l.pt),
});

function textSvg(box: Box, l: Label, fill: string, cls: string): string {
  const size = l.pt * MM_PER_PT;
  const line = lineMm(l.pt);
  const tspans = l.lines
    .map(
      (t, i) =>
        `<tspan x="${n2(box.x)}" y="${n2(box.y + i * line + line * 0.78)}">${esc(t)}</tspan>`,
    )
    .join("");
  return `<text class="${cls}" font-size="${n2(size)}" fill="${fill}">${tspans}</text>`;
}

const overlaps = (b: Box, area: Box) =>
  b.x < area.x + area.w && b.x + b.w > area.x && b.y < area.y + area.h && b.y + b.h > area.y;

const within = (b: Box, area: Box) =>
  b.x >= area.x && b.y >= area.y && b.x + b.w <= area.x + area.w && b.y + b.h <= area.y + area.h;

function segBox(x1: number, y1: number, x2: number, y2: number): Box {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

interface Drawn {
  layout: Layout;
  items: Item[];
  /** What each item is. */
  of: (
    | { kind: "note"; note: PNote; label: Label; number: number }
    | { kind: "topic"; topic: PTopic; label: Label }
  )[];
}

function heading(model: PModel, o: PrintOptions, where?: string): string {
  const parts = [model.what];
  if (model.lit) parts.push(`lit by: ${model.lit}`);
  if (model.pageOf)
    parts.push(
      `notes ${fmt(model.pageOf.from)} to ${fmt(model.pageOf.to)} of ${fmt(model.pageOf.of)}`,
    );
  return `<div class="head"><span class="what">${esc(parts.join(" · "))}</span><span class="when">${esc(
    where ? `${where} · ${o.date}` : o.date,
  )}</span></div>`;
}

/** Links you made, one line for each pair of notes, marked when they link both ways. */
function pairsOf(model: PModel): { a: string; b: string; both: boolean }[] {
  const pairs = new Map<string, { a: string; b: string; both: boolean }>();
  for (const [a, b] of model.links) {
    const key = a < b ? `${a}\0${b}` : `${b}\0${a}`;
    const have = pairs.get(key);
    if (have) have.both = true;
    else pairs.set(key, { a, b, both: false });
  }
  return [...pairs.values()];
}

const MARK_PT = 6;
const MARK_TEXT: Record<Side, (ref: string) => string> = {
  right: (r) => `continues on ${r} →`,
  left: (r) => `← continues on ${r}`,
  top: (r) => `↑ continues on ${r}`,
  bottom: (r) => `continues on ${r} ↓`,
};
const markText = (to: number, side: Side, cols: number) => MARK_TEXT[side](sheetRef(to, cols));
const markSize = (to: number, side: Side, cols: number) => ({
  w: widthMm(markText(to, side, cols), MARK_PT),
  h: lineMm(MARK_PT),
});

const smallText = (box: Box, text: string, cls: string, pt = MARK_PT, fill = MUTED) =>
  textSvg(box, { lines: [text], pt, weight: "regular", shortened: false }, fill, cls);

/** A topic's name, short enough for a reference at a sheet's edge. */
const shortName = (name: string) =>
  [...name].length > 20 ? `${[...name].slice(0, 19).join("")}…` : name;

type RefText = (to: number, toSheet: number, cols: number) => string;

/** Lines between topics as drawn: none with Lines off; the list still names them. */
const drawnTopicLinks = (model: PModel) => (model.lines ? model.topicLinks : []);

/**
 * The lines that can leave a numbered sheet, as pairs of items, and the reference each gives to its
 * far end: the reached note's number and sheet ("→ 212, C3"), or a topic's name and sheet.
 */
function edgesOf(model: PModel, of: Drawn["of"]): { edges: Edges; refText: RefText } {
  const lines: [number, number][] = [];
  const index = new Map<string, number>();
  const topicIndex = new Map<number, number>();
  of.forEach((w, i) => {
    if (w.kind === "note") index.set(w.note.path, i);
    else topicIndex.set(w.topic.id, i);
  });
  if (model.mode === "topics")
    for (const l of drawnTopicLinks(model)) {
      const a = topicIndex.get(l.a);
      const b = topicIndex.get(l.b);
      if (a !== undefined && b !== undefined) lines.push([a, b]);
    }
  else if (model.lines)
    for (const { a, b } of pairsOf(model)) {
      const ia = index.get(a);
      const ib = index.get(b);
      if (ia !== undefined && ib !== undefined) lines.push([ia, ib]);
    }
  const refText: RefText = (to, toSheet, cols) => {
    const w = of[to];
    const what = w?.kind === "note" ? String(w.number) : w ? shortName(w.topic.name) : "?";
    return `→ ${what}, ${sheetRef(toSheet, cols)}`;
  };
  return {
    edges: {
      markSize,
      lines,
      refSize: (to, toSheet, cols) => ({
        w: widthMm(refText(to, toSheet, cols), MARK_PT),
        h: lineMm(MARK_PT),
      }),
    },
    refText,
  };
}

/** The writing at a numbered sheet's edges: its neighbours named, and where its lines go. */
function edgeSvg(d: Drawn, sheet: number, refText: RefText): string {
  const parts: string[] = [];
  for (const m of d.layout.marks)
    if (m.sheet === sheet)
      parts.push(smallText(m.box, markText(m.to, m.side, d.layout.cols), "mark"));
  for (const r of d.layout.refs) {
    if (r.sheet !== sheet) continue;
    if (r.leader) {
      const [x1, y1, x2, y2] = r.leader;
      parts.push(
        `<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}" stroke="${MUTED}" stroke-width="0.15" stroke-dasharray="0.6 0.4"/>`,
      );
    }
    parts.push(smallText(r.box, refText(r.to, r.toSheet, d.layout.cols), "ref"));
  }
  return parts.join("");
}

/**
 * The overview sheet: the whole view small, dots and lines without names, the grid of numbered
 * sheets over it with their references, and each topic's name, so you can find which sheet holds
 * what.
 */
function overviewSvg(
  model: PModel,
  d: Drawn,
  colours: ReturnType<typeof colourer>,
  keyH = 0,
): string {
  const { layout } = d;
  // The drawing gives way to the key at the sheet's foot.
  const areaH = SHEET_H - HEAD_H - keyH;
  // Each numbered sheet's drawing area, as drawn on its own sheet.
  const sheetH = SHEET_H - HEAD_H;
  const gw = layout.cols * (SHEET_W - OVERLAP) + OVERLAP;
  const gh = layout.rows * (sheetH - OVERLAP) + OVERLAP;
  const k = Math.min((SHEET_W - 2) / gw, (areaH - 2) / gh);
  const ox = (SHEET_W - gw * k) / 2;
  const oy = (areaH - gh * k) / 2;
  const X = (v: number) => ox + v * k;
  const Y = (v: number) => oy + v * k;
  const parts: string[] = [];
  const at = new Map<string, Placed>();
  d.of.forEach((w, i) => {
    if (w.kind === "note") at.set(w.note.path, layout.placed[i] as Placed);
  });
  if (model.mode === "topics") {
    const byId = new Map<number, Placed>();
    d.of.forEach((w, i) => {
      if (w.kind === "topic") byId.set(w.topic.id, layout.placed[i] as Placed);
    });
    for (const l of drawnTopicLinks(model)) {
      const a = byId.get(l.a);
      const b = byId.get(l.b);
      if (!a || !b) continue;
      parts.push(
        `<line x1="${n2(X(a.px))}" y1="${n2(Y(a.py))}" x2="${n2(X(b.px))}" y2="${n2(Y(b.py))}" stroke="${INK}" stroke-opacity="0.3" stroke-width="0.15"/>`,
      );
    }
    d.of.forEach((w, i) => {
      if (w.kind !== "topic") return;
      const p = layout.placed[i] as Placed;
      const c = colours.topic(w.topic);
      parts.push(
        `<circle cx="${n2(X(p.px))}" cy="${n2(Y(p.py))}" r="${n2(Math.max(0.4, w.topic.r * layout.scale * k))}" fill="${c}" fill-opacity="0.15" stroke="${c}" stroke-width="0.2"/>`,
      );
    });
  } else {
    if (model.lines) {
      for (const [a, b] of model.filing) {
        const pa = at.get(a);
        const pb = at.get(b);
        if (!pa || !pb) continue;
        parts.push(
          `<line x1="${n2(X(pa.px))}" y1="${n2(Y(pa.py))}" x2="${n2(X(pb.px))}" y2="${n2(Y(pb.py))}" stroke="${EDGE}" stroke-width="0.08"/>`,
        );
      }
    }
    if (model.lines)
      for (const { a, b } of pairsOf(model)) {
        const pa = at.get(a);
        const pb = at.get(b);
        if (!pa || !pb) continue;
        parts.push(
          `<line x1="${n2(X(pa.px))}" y1="${n2(Y(pa.py))}" x2="${n2(X(pb.px))}" y2="${n2(Y(pb.py))}" stroke="${INK}" stroke-opacity="0.25" stroke-width="0.1"/>`,
        );
      }
    d.of.forEach((w, i) => {
      if (w.kind !== "note") return;
      const p = layout.placed[i] as Placed;
      // Dots shrink with the drawing, but stay between 0.3 and 1 mm so every one still shows.
      const r = Math.min(1, Math.max(0.3, (d.items[i]?.dot ?? 1) * k * 1.5));
      parts.push(
        `<circle cx="${n2(X(p.px))}" cy="${n2(Y(p.py))}" r="${n2(r)}" fill="${colours.note(w.note)}"/>`,
      );
      if (w.note.private)
        parts.push(
          `<circle cx="${n2(X(p.px))}" cy="${n2(Y(p.py))}" r="${n2(r + 0.3)}" fill="none" stroke="${PRIVATE_RING}" stroke-width="0.15"/>`,
        );
    });
  }
  // The numbered sheets over it, each with its reference in its corner.
  const taken: Box[] = [];
  const refs: string[] = [];
  for (let s = 0; s < layout.cols * layout.rows; s++) {
    const o = sheetOrigin(s, layout.cols);
    parts.push(
      `<rect x="${n2(X(o.x))}" y="${n2(Y(o.y))}" width="${n2(SHEET_W * k)}" height="${n2(sheetH * k)}" fill="none" stroke="${MUTED}" stroke-opacity="0.7" stroke-width="0.25"/>`,
    );
    const ref = sheetRef(s, layout.cols);
    const box = { x: X(o.x) + 1.2, y: Y(o.y) + 0.8, w: widthMm(ref, 8, "semibold"), h: lineMm(8) };
    taken.push(box);
    refs.push(
      textSvg(
        box,
        { lines: [ref], pt: 8, weight: "semibold", shortened: false },
        MUTED,
        "sheetref",
      ),
    );
  }
  // Each topic's name near its middle, none on another or on a sheet's reference.
  const topics = d.of.flatMap((w, i) =>
    w.kind === "topic" ? [{ w, p: layout.placed[i] as Placed, b: labelBox(w.label) }] : [],
  );
  const boxes = placeOverviewNames(
    topics.map((t) => ({ x: X(t.p.px), y: Y(t.p.py), w: t.b.w, h: t.b.h })),
    taken,
    { x: 0, y: 0, w: SHEET_W, h: areaH },
  );
  topics.forEach((t, i) => {
    const box = boxes[i];
    if (box) refs.push(textSvg(box, t.w.label, colours.topic(t.w.topic), "topic"));
  });
  return `<svg class="map" xmlns="http://www.w3.org/2000/svg" width="${SHEET_W}mm" height="${n2(areaH)}mm" viewBox="0 0 ${SHEET_W} ${n2(areaH)}">${parts.join("")}${refs.join("")}</svg>`;
}

function drawSheet(
  model: PModel,
  d: Drawn,
  sheet: number,
  colours: ReturnType<typeof colourer>,
  edge = "",
): string {
  const { layout } = d;
  const o = sheetOrigin(sheet, layout.cols);
  const areaH = SHEET_H - HEAD_H;
  const area: Box = { x: o.x, y: o.y, w: SHEET_W, h: areaH };
  const near = (x: number, y: number, r: number) =>
    overlaps({ x: x - r, y: y - r, w: 2 * r, h: 2 * r }, area);
  const parts: string[] = [];
  const at = new Map<string, Placed>();
  d.of.forEach((w, i) => {
    if (w.kind === "note") at.set(w.note.path, layout.placed[i] as Placed);
  });
  if (model.mode === "topics") {
    const byId = new Map<number, { p: Placed; t: PTopic }>();
    d.of.forEach((w, i) => {
      if (w.kind === "topic") byId.set(w.topic.id, { p: layout.placed[i] as Placed, t: w.topic });
    });
    const most = Math.max(1, ...drawnTopicLinks(model).map((l) => l.weight));
    for (const l of drawnTopicLinks(model)) {
      const a = byId.get(l.a);
      const b = byId.get(l.b);
      if (!a || !b || !overlaps(segBox(a.p.px, a.p.py, b.p.px, b.p.py), area)) continue;
      const w = 0.2 + 1.4 * Math.sqrt(l.weight / most);
      parts.push(
        `<line x1="${n2(a.p.px)}" y1="${n2(a.p.py)}" x2="${n2(b.p.px)}" y2="${n2(b.p.py)}" stroke="${INK}" stroke-opacity="0.35" stroke-width="${n2(w)}"/>`,
      );
    }
    for (const { p, t } of byId.values()) {
      const r = t.r * layout.scale;
      if (!near(p.px, p.py, r)) continue;
      const c = colours.topic(t);
      parts.push(
        `<circle cx="${n2(p.px)}" cy="${n2(p.py)}" r="${n2(r)}" fill="${c}" fill-opacity="0.12" stroke="${c}" stroke-width="0.35"/>`,
      );
    }
  } else {
    if (model.lines) {
      for (const [a, b] of model.filing) {
        const pa = at.get(a);
        const pb = at.get(b);
        if (!pa || !pb || !overlaps(segBox(pa.px, pa.py, pb.px, pb.py), area)) continue;
        parts.push(
          `<line x1="${n2(pa.px)}" y1="${n2(pa.py)}" x2="${n2(pb.px)}" y2="${n2(pb.py)}" stroke="${EDGE}" stroke-width="0.15"/>`,
        );
      }
      for (const { a, b, both } of pairsOf(model)) {
        const pa = at.get(a);
        const pb = at.get(b);
        if (!pa || !pb || !overlaps(segBox(pa.px, pa.py, pb.px, pb.py), area)) continue;
        parts.push(
          `<line x1="${n2(pa.px)}" y1="${n2(pa.py)}" x2="${n2(pb.px)}" y2="${n2(pb.py)}" stroke="${INK}" stroke-opacity="0.4" stroke-width="${both ? "0.45" : "0.2"}"/>`,
        );
      }
    }
    d.of.forEach((w, i) => {
      if (w.kind !== "note") return;
      const p = layout.placed[i] as Placed;
      const r = d.items[i]?.dot ?? 1;
      if (!near(p.px, p.py, r + 1)) return;
      parts.push(
        `<circle cx="${n2(p.px)}" cy="${n2(p.py)}" r="${n2(r)}" fill="${colours.note(w.note)}"/>`,
      );
      if (w.note.private)
        parts.push(
          `<circle cx="${n2(p.px)}" cy="${n2(p.py)}" r="${n2(r + 0.7)}" fill="none" stroke="${PRIVATE_RING}" stroke-width="0.3"/>`,
        );
    });
  }
  // Writing that belongs to this sheet: names, numbers, leader lines, topic names.
  d.of.forEach((w, i) => {
    const p = layout.placed[i] as Placed;
    // A name is placed for its own sheet; a neighbour whose overlap shows it whole draws it too.
    if (!p.box || (p.sheet !== sheet && !within(p.box, area))) return;
    if (p.leader) {
      const [x1, y1, x2, y2] = p.leader;
      parts.push(
        `<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}" stroke="${MUTED}" stroke-width="0.15"/>`,
      );
    }
    if (w.kind === "note" && p.asNumber)
      parts.push(
        textSvg(
          p.box,
          { lines: [String(w.number)], pt: NUMBER_PT, weight: "regular", shortened: false },
          MUTED,
          "num",
        ),
      );
    else if (w.kind === "note") parts.push(textSvg(p.box, w.label, INK, "name"));
    else if (p.asNumber)
      parts.push(
        textSvg(
          p.box,
          { lines: ["?"], pt: NUMBER_PT, weight: "regular", shortened: false },
          MUTED,
          "num",
        ),
      );
    else parts.push(textSvg(p.box, w.label, colours.topic(w.topic), "topic"));
  });
  parts.push(edge);
  return `<svg class="map" xmlns="http://www.w3.org/2000/svg" width="${SHEET_W}mm" height="${n2(areaH)}mm" viewBox="${n2(o.x)} ${n2(o.y)} ${SHEET_W} ${n2(areaH)}">${parts.join("")}</svg>`;
}

/** A run of a row's words, in its weight. */
type Run = [string, Weight];

/**
 * The lines these words take in a column this wide, wrapped as the browser wraps them: at spaces
 * and between wide (Chinese) characters, and inside a word too long for a line (the list's
 * `overflow-wrap: anywhere`). Measured from the typeface's own widths, a little wide.
 */
export function wrappedLines(runs: Run[], width: number, pt = LIST_PT): number {
  const mm = (pt * MM_PER_PT * 1.02) / 1000;
  let lines = 1;
  let lineW = 0;
  /** The width since the last place the line could break. */
  let tail = 0;
  for (const [text, weight] of runs)
    for (const ch of text) {
      const cp = ch.codePointAt(0) as number;
      const w = advance(cp, weight) * mm;
      if (ch === " ") {
        lineW += w;
        tail = 0;
        continue;
      }
      const wide = isWide(cp);
      if (wide) tail = 0;
      if (lineW > 0 && lineW + w > width) {
        lines++;
        // The word so far moves down with this character, unless it alone fills a line.
        lineW = tail < lineW && tail + w <= width ? tail : 0;
        if (lineW === 0) tail = 0;
      }
      lineW += w;
      tail = wide ? 0 : tail + w;
    }
  return lines;
}

/** A row's height: its first line's words, then each indented line of relations under it. */
function rowHeight(first: Run[], under: string[]): number {
  const line = LIST_PT * MM_PER_PT * LIST_LEADING;
  let lines = wrappedLines(first, LIST_COL);
  for (const u of under) lines += wrappedLines([[u, "regular"]], LIST_COL - LIST_INDENT);
  return lines * line + LIST_ROW_GAP;
}

/**
 * The sheets rows of these heights take in two columns, the first sheet's under its heading: a row
 * is kept whole in its column (break-inside: avoid) unless it is taller than a column.
 */
export function listSheetsFor(heights: number[]): number {
  const room = (col: number) => (col < 2 ? SHEET_H - HEAD_H : SHEET_H);
  let col = 0;
  let used = 0;
  for (let h of heights) {
    if (used > 0 && used + h > room(col)) {
      col++;
      used = 0;
    }
    while (used + h > room(col)) {
      h -= room(col) - used;
      col++;
      used = 0;
    }
    used += h;
  }
  return Math.floor(col / 2) + 1;
}

function listHtml(
  model: PModel,
  numbered: Map<string, { number: number; sheet: string }>,
  o: PrintOptions,
): { html: string; sheets: number } {
  const title = (p: string) => {
    const n = numbered.get(p);
    const row = model.list.find((r) => r.path === p);
    if (n && row) return `${row.title} (${n.number})`;
    return `${model.outside.get(p) ?? p} (not in this view)`;
  };
  const heights: number[] = [];
  const items: string[] = [];
  if (model.mode === "topics") {
    const names = new Map(model.topics.map((t) => [t.id, t.name]));
    for (const t of [...model.topics].sort((a, b) => compareNames(a.name, b.name) || a.id - b.id)) {
      const linked = model.topicLinks
        .filter((l) => l.a === t.id || l.b === t.id)
        .map((l) => names.get(l.a === t.id ? l.b : l.a) ?? "")
        .filter(Boolean);
      heights.push(
        rowHeight(
          [
            [t.name, "semibold"],
            [`, ${fmt(t.notes)} notes`, "regular"],
          ],
          linked.length ? [`links to ${linked.join(", ")}`] : [],
        ),
      );
      items.push(
        `<li><b>${esc(t.name)}</b>, ${fmt(t.notes)} ${t.notes === 1 ? "note" : "notes"}${
          linked.length ? `<span class="rel">links to ${esc(linked.join(", "))}</span>` : ""
        }</li>`,
      );
    }
  } else {
    const rows = [...model.list].sort(byName);
    for (const r of rows) {
      const n = numbered.get(r.path) as { number: number; sheet: string };
      const rel = (label: string, ps: string[]) =>
        ps.length ? `<span class="rel">${label} ${esc(ps.map(title).join("; "))}</span>` : "";
      const under = [
        ["links to", r.out],
        ["linked from", r.in],
        ["filed from", r.filedFrom],
      ] as const;
      heights.push(
        rowHeight(
          [
            [`${n.number}  `, "regular"],
            [r.title, "semibold"],
            [n.sheet ? `  ${n.sheet}` : "", "regular"],
          ],
          under
            .filter(([, ps]) => ps.length > 0)
            .map(([l, ps]) => `${l} ${ps.map(title).join("; ")}`),
        ),
      );
      items.push(
        `<li${r.private ? ' class="private"' : ""}><span class="no">${n.number}</span> <b>${esc(r.title)}</b> ${n.sheet ? ` <span class="sh">${esc(n.sheet)}</span>` : ""}${rel("links to", r.out)}${rel("linked from", r.in)}${rel("filed from", r.filedFrom)}</li>`,
      );
    }
  }
  const sheets = listSheetsFor(heights);
  return {
    html: `<section class="list">${heading({ ...model, what: `Names and links · ${model.what}` }, o)}<ol>${items.join("")}</ol></section>`,
    sheets,
  };
}

/** The key's type: the names' own size, so it is as legible as the map. */
const KEY_PT = NAME_PT;
const KEY_GAP = 3;
/** A name in the key, at most this many characters: each entry then fits on one line. */
const KEY_NAME = 48;
/** The most of the overview the key may take: a few lines, never the sheet. */
const KEY_MAX = (SHEET_H - HEAD_H) / 3;

/**
 * The short key to names printed as numbers ("1 Andrej Karpathy  2 …"): sorted by number, each
 * entry kept whole on its line (a long name shortened), and its height in mm as it wraps across
 * the sheet, entry by entry, as the page lays it out.
 */
function keyLines(
  model: PModel,
  numbered: Map<string, { number: number; sheet: string }>,
  keyed: Set<string>,
): { html: string; height: number } {
  const rows = model.list
    .filter((r) => keyed.has(r.path))
    .map((r) => {
      const whole = r.title.replace(/\s+/g, " ").trim() || "Untitled";
      const chars = [...whole];
      const name =
        chars.length > KEY_NAME
          ? `${chars
              .slice(0, KEY_NAME - 1)
              .join("")
              .trimEnd()}…`
          : whole;
      return { n: (numbered.get(r.path) as { number: number }).number, name };
    })
    .sort((a, b) => a.n - b.n);
  if (rows.length === 0) return { html: "", height: 0 };
  const width = SHEET_W - 4;
  let lines = 1;
  let used = 0;
  for (const r of rows) {
    const w = widthMm(`${r.n} `, KEY_PT, "semibold") + widthMm(r.name, KEY_PT, "regular") + KEY_GAP;
    if (used > 0 && used + w > width) {
      lines++;
      used = 0;
    }
    used += w;
  }
  // One line spare for the browser's own measures, and the room above.
  const height = (lines + 1) * lineMm(KEY_PT) + 2;
  const items = rows.map((r) => `<span><b>${r.n}</b> ${esc(r.name)}</span>`);
  return { html: `<p class="key">${items.join(" ")}</p>`, height };
}

/**
 * The Dock app's window prints through WebKit's printOperation, which prints everything about 6.6%
 * larger than its size in mm (measured 18 November 2026: a 100 mm box printed 106.6 mm), so a
 * sheet 186 mm tall no longer fits the 190 mm a landscape page holds and its map moves onto a page
 * of its own. The window marks the page it prints with this class, and the sheets are then drawn
 * at 0.9375: they print at about their own size (the box 99.9 mm) and each stays whole
 * (docs/dock-step3-plan.md, 3.6). Browsers never set it: Safari's own Print has a scale of its
 * own, not yet measured, and WebKitGTK prints through GTK.
 */
export const WEBKIT_PRINT_CLASS = "pompom-webkit-print";
export const WEBKIT_PRINT = `@media print{html.${WEBKIT_PRINT_CLASS} .sheet,html.${WEBKIT_PRINT_CLASS} .list{zoom:0.9375}}`;

function page(body: string): string {
  const faces = FACES.map(
    (f) =>
      `@font-face{font-family:"Pompom Plex";font-style:normal;font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${f.data}) format("woff2");unicode-range:${f.range};}`,
  ).join("");
  const font = `"Pompom Plex","PingFang SC","Noto Sans SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src 'none'; script-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Graph, printed</title>
<style>${faces}
@page{size:landscape;margin:10mm}
html{background:#fff;color:${INK}}
body{margin:0;font-family:${font};-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sheet,.list{width:${SHEET_W}mm;min-height:${SHEET_H}mm;break-after:page;page-break-after:always;overflow:hidden}
${WEBKIT_PRINT}
.head{display:flex;justify-content:space-between;align-items:baseline;gap:6mm;height:${HEAD_H}mm;box-sizing:border-box;padding-top:2mm;font-size:9pt}
.head .what{font-weight:600}.head .when{color:${MUTED};white-space:nowrap}
svg.map{display:block;overflow:hidden}
svg text{font-family:${font};paint-order:stroke;stroke:#fff;stroke-width:0.6;stroke-linejoin:round}
svg text.topic,svg text.sheetref{font-weight:600}
.list ol{list-style:none;margin:0;padding:0;columns:2;column-gap:${LIST_GAP}mm;font-size:${LIST_PT}pt;line-height:${LIST_LEADING}}
.list li{break-inside:avoid;margin:0 0 ${LIST_ROW_GAP}mm;overflow-wrap:anywhere}
.list .no{color:${MUTED};font-variant-numeric:tabular-nums}
.list .sh{color:${MUTED}}
.list .rel{display:block;padding-left:${LIST_INDENT}mm;color:${MUTED}}
.list li.private b{outline:0.3mm solid ${PRIVATE_RING};outline-offset:0.4mm;border-radius:1mm}
.key{margin:2mm 0 0;font-size:${KEY_PT}pt;line-height:${LINE_EM}}
.key span{margin-right:${KEY_GAP}mm;white-space:nowrap}.key b{font-weight:600;color:${MUTED};font-variant-numeric:tabular-nums}
.licence{font-size:6pt;color:${MUTED};white-space:pre-wrap;break-before:page}
@media print{.licence{display:none}}
@media screen{body{padding:10mm;background:#f4f4f2}.sheet,.list{background:#fff;margin:0 auto 10mm;padding:0 2mm;box-shadow:0 0 2mm rgba(0,0,0,.15)}}
</style></head><body>
${body}
<details class="licence"><summary>Typeface</summary>IBM Plex Sans, carried inside this page under the SIL Open Font License.
${esc(FONT_LICENSE)}</details>
</body></html>
`;
}

/** Notes the printout holds: its dots, or in topics mode the notes its topics count. */
const printedNotes = (m: PModel) =>
  m.mode === "topics" ? m.topics.reduce((s, t) => s + t.notes, 0) : m.notes.length;

/**
 * The printout: places every name, refusing a view too big to print readably (then the list alone
 * may print), and writes the page.
 */
export function printPage(model: PModel, o: PrintOptions): Printed {
  const isTopics = model.mode === "topics";
  const count = isTopics ? model.topics.length : model.notes.length;
  // Numbers: each note's place in the list, alphabetical.
  const ordered = [...model.list].sort(byName);
  const numberOf = new Map(ordered.map((r, i) => [r.path, i + 1]));
  const of: Drawn["of"] = [];
  const items: Item[] = [];
  let shortened = 0;
  const notesInOrder = [...model.notes].sort(
    (a, b) => b.backlinks - a.backlinks || (a.path < b.path ? -1 : 1),
  );
  if (!isTopics) {
    notesInOrder.forEach((n, k) => {
      const label = noteLabel(n.title);
      if (label.shortened) shortened++;
      const number = numberOf.get(n.path) as number;
      const b = labelBox(label);
      items.push({
        key: k,
        x: n.x,
        y: n.y,
        dot: dotRadius(n.backlinks),
        w: b.w,
        h: b.h,
        numW: widthMm(String(number), NUMBER_PT),
        numH: lineMm(NUMBER_PT),
      });
      of.push({ kind: "note", note: n, label, number });
    });
  }
  const topicsInOrder = [...model.topics].sort((a, b) => b.notes - a.notes || a.id - b.id);
  topicsInOrder.forEach((t, k) => {
    const label = topicLabel(t.name);
    const b = labelBox(label);
    items.push({
      key: k,
      x: t.x,
      y: t.y,
      dot: 0,
      w: b.w,
      h: b.h,
      numW: widthMm("?", NUMBER_PT),
      numH: lineMm(NUMBER_PT),
      centre: isTopics ? "first" : "only",
      ...(isTopics ? { rUnits: t.r } : {}),
    });
    of.push({ kind: "topic", topic: t, label });
  });

  const { edges, refText } = edgesOf(model, of);
  let refused: string | undefined;
  let layout: Layout | undefined;
  if (count === 0 && items.length === 0) refused = "Nothing to print in this view.";
  else if (count > COUNT_LIMIT)
    refused = `This view holds ${fmt(count)} notes, more than can print readably. Open a topic or filter it to print it.`;
  else if (count > 0 || items.length > 0) {
    const placing = place(items, edges);
    if (placing.ok) layout = placing.layout;
    else
      refused = `This view would need ${placing.sheets > MAX_SHEETS ? (placing.sheets === MAX_SHEETS + 1 ? `more than ${MAX_SHEETS}` : fmt(placing.sheets)) : fmt(placing.sheets)} sheets. Open a topic or filter it to print it readably.`;
  }

  const numbered = new Map<string, { number: number; sheet: string }>();
  for (const r of ordered) {
    const i = of.findIndex((w) => w.kind === "note" && w.note.path === r.path);
    const p = layout && i >= 0 ? layout.placed[i] : undefined;
    numbered.set(r.path, {
      number: numberOf.get(r.path) as number,
      sheet: p && layout && layout.cols * layout.rows > 1 ? sheetRef(p.sheet, layout.cols) : "",
    });
  }

  // The names printed as numbers, for the short key that always prints with the map.
  const keyed = new Set<string>();
  of.forEach((w, i) => {
    if (w.kind === "note" && layout?.placed[i]?.asNumber) keyed.add(w.note.path);
  });
  const key = keyLines(model, numbered, keyed);
  // At the overview's foot when it fits there; otherwise (more numbers than a few lines hold, which
  // the placing rules make rare) it follows the map, as for a one-sheet map.
  const keyOnOverview = key.height > 0 && key.height <= KEY_MAX;
  const sections: string[] = [];
  let sheets = 0;
  let edgeRefs = 0;
  let edgeRefsLeftOff = 0;
  if (layout) {
    const colours = colourer(model);
    const d: Drawn = { layout, items, of };
    sheets = layout.cols * layout.rows;
    edgeRefs = layout.refs.length;
    edgeRefsLeftOff = layout.refsLeftOff;
    if (sheets > 1)
      sections.push(
        `<section class="sheet overview">${heading(model, o, `Overview of ${fmt(sheets)} sheets`)}${keyOnOverview ? `${overviewSvg(model, d, colours, key.height)}${key.html}` : overviewSvg(model, d, colours)}</section>`,
      );
    for (let s = 0; s < sheets; s++)
      sections.push(
        `<section class="sheet">${heading(model, o, sheets > 1 ? `Sheet ${sheetRef(s, layout.cols)}` : undefined)}${drawSheet(model, d, s, colours, edgeSvg(d, s, refText))}</section>`,
      );
  }
  let listSheets = 0;
  let keySheets = 0;
  let after: string;
  if (o.list || !layout) {
    const l = listHtml(model, numbered, o);
    listSheets = l.sheets;
    after = l.html;
  } else if (key.html && (sheets === 1 || !keyOnOverview)) {
    // One sheet and no overview (or a key too long for the overview's foot): with the list left
    // off, the key follows the map on a sheet of its own (with the list, the list gives them).
    keySheets = Math.max(1, Math.ceil(key.height / (SHEET_H - HEAD_H)));
    after = `<section class="list">${heading({ ...model, what: `Key to names printed as numbers · ${model.what}` }, o)}${key.html}</section>`;
  } else after = "";
  if (listSheets + keySheets > LIST_LIMIT)
    return {
      html: "",
      sheets: 0,
      overview: false,
      edgeRefs: 0,
      edgeRefsLeftOff: 0,
      listSheets,
      keySheets,
      notes: printedNotes(model),
      numbers: 0,
      shortened,
      rows: [],
      refused: `${refused ?? "This view is too big to print."} Its ${listSheets ? "list" : "key"} would need ${fmt(listSheets + keySheets)} sheets.`,
    };
  sections.push(after);
  return {
    html: page(sections.join("\n")),
    sheets,
    overview: sheets > 1,
    edgeRefs,
    edgeRefsLeftOff,
    listSheets,
    keySheets,
    notes: printedNotes(model),
    numbers: layout?.numbers ?? 0,
    shortened,
    rows: ordered.map((r) => ({
      path: r.path,
      ...(numbered.get(r.path) as { number: number; sheet: string }),
    })),
    ...(refused ? { refused } : {}),
  };
}

export type { ListRow };
export { MAX_SHEETS };
