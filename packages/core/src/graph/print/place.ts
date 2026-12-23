// Placing every name on the printed Graph (graph print plan, sections 2 and 3). Dots stay where the
// map has them; only the scale is chosen. Each name tries eight places round its dot, then moves
// out along a short leader line, and a name that still has no room prints as its number. Nothing
// written ever covers a dot or another piece of writing. Everything here is in millimetres on the
// paper, and the same items in the same order always give the same placing.

/** The printing area A4 and US Letter share in landscape, inside 10 mm margins. */
export const SHEET_W = 259;
export const SHEET_H = 186;
/** The band at the top of each sheet for its heading or reference. */
export const HEAD_H = 11;
/** Overlap between neighbouring numbered sheets. */
export const OVERLAP = 8;
/** The most numbered sheets a view may take. */
export const MAX_SHEETS = 24;
/** How far a name may move away from its dot along a leader line. */
export const LEADER_MAX = 25;
/** A number, the last resort, may go further along its leader line. */
const NUMBER_LEADER_MAX = 40;
/** Room kept between a dot and its name, and round every piece of writing. */
const GAP = 0.7;
const PAD = 0.35;
/** The share of names that may print as numbers before the scale grows. */
const NUMBER_SHARE = 1 / 20;
const CELL = 4;

export interface Item {
  /** Place in the fixed order: most linked first, then by path. */
  key: number;
  /** On the map, in the map's own units. */
  x: number;
  y: number;
  /** The dot's radius in mm; 0 for writing with no dot (a topic's name). */
  dot: number;
  /** The label's size, in mm. */
  w: number;
  h: number;
  /** The number printed when the name has no room, measured. */
  numW: number;
  numH: number;
  /**
   * "only": a topic's name over its notes, tried at its centre and near it, never as a number or
   * with a leader. "first": a topic drawn as a circle, its name tried at the centre first, then as
   * any name is.
   */
  centre?: "only" | "first";
  /** A circle's radius in the map's units, drawn at the scale chosen (topics drawn as circles). */
  rUnits?: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Placed {
  key: number;
  /** The dot on the paper. */
  px: number;
  py: number;
  /** The numbered sheet it belongs to (index into the grid, row by row). */
  sheet: number;
  /** Where its name, or its number, sits; undefined only for writing with no room at all. */
  box?: Box;
  asNumber: boolean;
  /** The leader line from the dot's edge to the name, when it moved away. */
  leader?: [number, number, number, number];
}

export type Side = "left" | "right" | "top" | "bottom";

/** A neighbouring sheet named at a numbered sheet's edge ("continues on B2 →"). */
export interface Mark {
  sheet: number;
  side: Side;
  /** The neighbour it names. */
  to: number;
  box: Box;
}

/** How big the writing naming a neighbour is, in mm, given the neighbour and the grid's columns. */
export type MarkSize = (to: number, side: Side, cols: number) => { w: number; h: number };

/** What the numbered sheets' edges carry: their neighbours named, and where lines leave them. */
export interface Edges {
  markSize: MarkSize;
  /** The lines drawn, as pairs of items by their place in the list given. */
  lines: [number, number][];
  /** How big the reference to a line's far end is: that item, on that sheet. */
  refSize: (to: number, toSheet: number, cols: number) => { w: number; h: number };
}

/** A line leaving a numbered sheet, with the reference to where it goes ("→ 212, C3"). */
export interface EdgeRef {
  sheet: number;
  side: Side;
  /** The item the line reaches, by its place in the list given, and that item's sheet. */
  to: number;
  toSheet: number;
  /** Where the line meets the edge, on the whole drawing. */
  x: number;
  y: number;
  box: Box;
  /** From where the line meets the edge to its reference, when it sits further off. */
  leader?: [number, number, number, number];
}

export interface Layout {
  /** Millimetres on paper for one unit of the map. */
  scale: number;
  cols: number;
  rows: number;
  /** The whole drawing's size, in mm, and the map point at its top left. */
  width: number;
  height: number;
  placed: Placed[];
  numbers: number;
  /** Writing that found no room even as a number (should not happen; counted to be sure). */
  homeless: number;
  /** Topic names over their notes left off for want of room (their notes keep their names). */
  topicsLeftOff: number;
  /** Neighbours named at the numbered sheets' edges (none on one sheet). */
  marks: Mark[];
  /** Neighbours not named for want of room along a whole edge (dots all along it). */
  marksLeftOff: number;
  /** References where lines leave the numbered sheets, and how many found no room. */
  refs: EdgeRef[];
  refsLeftOff: number;
}

/** The top left of a numbered sheet's drawing area on the whole drawing. */
export function sheetOrigin(sheet: number, cols: number): { x: number; y: number } {
  const col = sheet % cols;
  const row = Math.floor(sheet / cols);
  return { x: col * (SHEET_W - OVERLAP), y: row * (SHEET_H - HEAD_H - OVERLAP) };
}

const AREA_H = SHEET_H - HEAD_H;
/** A small view is spread over its sheet, but never further than this many mm a map unit. */
const MAX_SCALE = 30;
/** Room left at the sides of a filled sheet for the names of its outermost dots. */
const FILL_ROOM = 50;
/** Room round the dots on every side of the drawing, for names at its edges. */
const MARGIN = 6;

/** How many sheets a drawing of this size needs, across and down. */
export function gridFor(width: number, height: number): { cols: number; rows: number } {
  const across = (w: number, sheet: number) =>
    w <= sheet ? 1 : Math.ceil((w - OVERLAP) / (sheet - OVERLAP));
  return { cols: across(width, SHEET_W), rows: across(height, AREA_H) };
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function bounds(items: Item[]): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  // A circle's whole width is on the drawing, not only its centre.
  for (const it of items) {
    const r = it.rUnits ?? 0;
    b.minX = Math.min(b.minX, it.x - r);
    b.minY = Math.min(b.minY, it.y - r);
    b.maxX = Math.max(b.maxX, it.x + r);
    b.maxY = Math.max(b.maxY, it.y + r);
  }
  if (items.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return b;
}

function drawingSize(b: Bounds, scale: number) {
  return {
    width: (b.maxX - b.minX) * scale + 2 * MARGIN,
    height: (b.maxY - b.minY) * scale + 2 * MARGIN,
  };
}

/** A grid of occupied cells, so each piece of writing checks only its neighbourhood. */
class Grid {
  readonly #cells = new Map<number, Box[]>();
  readonly #dots = new Map<number, { x: number; y: number; r: number }[]>();

  #key(cx: number, cy: number) {
    return cx * 100003 + cy;
  }

  addBox(b: Box) {
    for (let cx = Math.floor(b.x / CELL); cx <= Math.floor((b.x + b.w) / CELL); cx++)
      for (let cy = Math.floor(b.y / CELL); cy <= Math.floor((b.y + b.h) / CELL); cy++) {
        const k = this.#key(cx, cy);
        const list = this.#cells.get(k);
        if (list) list.push(b);
        else this.#cells.set(k, [b]);
      }
  }

  addDot(x: number, y: number, r: number) {
    const k = this.#key(Math.floor(x / CELL), Math.floor(y / CELL));
    const d = { x, y, r };
    const list = this.#dots.get(k);
    if (list) list.push(d);
    else this.#dots.set(k, [d]);
  }

  /** Whether a box is clear of every piece of writing and every dot (bar the one it belongs to). */
  free(b: Box, own?: { x: number; y: number }): boolean {
    const x0 = b.x - PAD;
    const y0 = b.y - PAD;
    const x1 = b.x + b.w + PAD;
    const y1 = b.y + b.h + PAD;
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
        const k = this.#key(cx, cy);
        for (const o of this.#cells.get(k) ?? [])
          if (o.x < x1 && o.x + o.w > x0 && o.y < y1 && o.y + o.h > y0) return false;
      }
    // Dots can be as large as 2.5 mm: look one cell further for them.
    for (let cx = Math.floor(x0 / CELL) - 1; cx <= Math.floor(x1 / CELL) + 1; cx++)
      for (let cy = Math.floor(y0 / CELL) - 1; cy <= Math.floor(y1 / CELL) + 1; cy++)
        for (const d of this.#dots.get(this.#key(cx, cy)) ?? []) {
          if (own && d.x === own.x && d.y === own.y) continue;
          const nx = Math.max(x0, Math.min(d.x, x1));
          const ny = Math.max(y0, Math.min(d.y, y1));
          if ((nx - d.x) ** 2 + (ny - d.y) ** 2 < d.r * d.r) return false;
        }
    return true;
  }

  /** Whether a line crosses any piece of writing (a leader line must not cut a name). */
  crosses(x1: number, y1: number, x2: number, y2: number): boolean {
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (CELL / 2)));
    const seen = new Set<Box>();
    for (let i = 0; i <= steps; i++) {
      const x = x1 + ((x2 - x1) * i) / steps;
      const y = y1 + ((y2 - y1) * i) / steps;
      for (const o of this.#cells.get(this.#key(Math.floor(x / CELL), Math.floor(y / CELL))) ??
        []) {
        if (seen.has(o)) continue;
        seen.add(o);
        if (segmentHitsBox(x1, y1, x2, y2, o)) return true;
      }
    }
    return false;
  }
}

function segmentHitsBox(x1: number, y1: number, x2: number, y2: number, b: Box): boolean {
  // Liang-Barsky clipping against the box.
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const edges: [number, number][] = [
    [-dx, x1 - b.x],
    [dx, b.x + b.w - x1],
    [-dy, y1 - b.y],
    [dy, b.y + b.h - y1],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return t0 <= t1;
}

/** The eight places round a dot, nearest first: right, left, above, below, then the corners. */
function around(px: number, py: number, r: number, w: number, h: number): Box[] {
  const g = r + GAP;
  const d = g * Math.SQRT1_2;
  return [
    { x: px + g, y: py - h / 2, w, h },
    { x: px - g - w, y: py - h / 2, w, h },
    { x: px - w / 2, y: py - g - h, w, h },
    { x: px - w / 2, y: py + g, w, h },
    { x: px + d, y: py - d - h, w, h },
    { x: px - d - w, y: py - d - h, w, h },
    { x: px + d, y: py + d, w, h },
    { x: px - d - w, y: py + d, w, h },
  ];
}

const inside = (b: Box, area: Box) =>
  b.x >= area.x && b.y >= area.y && b.x + b.w <= area.x + area.w && b.y + b.h <= area.y + area.h;

/** The nearest point of a box to a point, where a leader line ends. */
function nearestOn(b: Box, x: number, y: number): [number, number] {
  return [Math.max(b.x, Math.min(x, b.x + b.w)), Math.max(b.y, Math.min(y, b.y + b.h))];
}

const LEADER_ANGLES = 16;

/** Writing moved out along a leader line, nearest free spot first, up to 25 mm away. */
function byLeader(
  grid: Grid,
  px: number,
  py: number,
  r: number,
  w: number,
  h: number,
  area: Box,
  most = LEADER_MAX,
): { box: Box; leader: [number, number, number, number] } | undefined {
  for (let dist = r + 3; dist <= most; dist += 1.5) {
    for (let a = 0; a < LEADER_ANGLES; a++) {
      const ang = (a / LEADER_ANGLES) * 2 * Math.PI;
      const ex = px + Math.cos(ang) * dist;
      const ey = py + Math.sin(ang) * dist;
      // The name sits beyond the line's end, on the side the line points to.
      const box: Box = {
        x: Math.cos(ang) >= 0 ? ex : ex - w,
        y: ey - h / 2,
        w,
        h,
      };
      if (!inside(box, area) || !grid.free(box, { x: px, y: py })) continue;
      const [tx, ty] = nearestOn(box, px, py);
      const len = Math.hypot(tx - px, ty - py) || 1;
      const sx = px + ((tx - px) / len) * (r + 0.3);
      const sy = py + ((ty - py) / len) * (r + 0.3);
      if (grid.crosses(sx, sy, tx, ty)) continue;
      return { box, leader: [sx, sy, tx, ty] };
    }
  }
  return undefined;
}

const radiusOf = (it: Item, scale: number) => it.dot + (it.rUnits ?? 0) * scale;

/** Spots tried for a topic's name, spiralling out from its centre. */
function centreSpots(px: number, py: number, w: number, h: number): Box[] {
  const out: Box[] = [{ x: px - w / 2, y: py - h / 2, w, h }];
  for (let ring = 1; ring <= 10; ring++)
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * 2 * Math.PI - Math.PI / 2;
      const d = ring * 2.5;
      out.push({ x: px + Math.cos(ang) * d - w / 2, y: py + Math.sin(ang) * d - h / 2, w, h });
    }
  return out;
}

/** The neighbours of a numbered sheet, each with the side it lies on. */
export function neighbours(sheet: number, cols: number, rows: number): [Side, number][] {
  const col = sheet % cols;
  const row = Math.floor(sheet / cols);
  const out: [Side, number][] = [];
  if (row > 0) out.push(["top", sheet - cols]);
  if (col < cols - 1) out.push(["right", sheet + 1]);
  if (row < rows - 1) out.push(["bottom", sheet + cols]);
  if (col > 0) out.push(["left", sheet - 1]);
  return out;
}

/** Inset of writing from the edge it sits against. */
const EDGE_INSET = 0.6;

/**
 * Spots along one edge of an area for writing w by h, nearest the point `at` along that edge first,
 * then further either way, then a little further in.
 */
function edgeSpots(
  area: Box,
  side: Side,
  at: number,
  w: number,
  h: number,
  most: number,
  depths = 3,
): Box[] {
  const out: Box[] = [];
  const vertical = side === "left" || side === "right";
  const len = vertical ? area.h : area.w;
  const size = vertical ? h : w;
  const start = vertical ? area.y : area.x;
  for (let inward = 0; inward < depths; inward++)
    for (let k = 0; k * 1.5 <= most; k++)
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const along = Math.min(Math.max(at - size / 2 + sign * k * 1.5, start), start + len - size);
        const depth = EDGE_INSET + inward * 2.5;
        const box: Box =
          side === "left"
            ? { x: area.x + depth, y: along, w, h }
            : side === "right"
              ? { x: area.x + area.w - depth - w, y: along, w, h }
              : side === "top"
                ? { x: along, y: area.y + depth, w, h }
                : { x: along, y: area.y + area.h - depth - h, w, h };
        out.push(box);
      }
  return out;
}

/** The middle of an edge, along it. */
const middleOf = (area: Box, side: Side) =>
  side === "left" || side === "right" ? area.y + area.h / 2 : area.x + area.w / 2;

const pointIn = (x: number, y: number, a: Box) =>
  x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h;

/** Where a line from a point inside an area leaves it, and by which edge. */
function exitOf(
  area: Box,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number; side: Side } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const tx = dx > 0 ? (area.x + area.w - x1) / dx : dx < 0 ? (area.x - x1) / dx : Infinity;
  const ty = dy > 0 ? (area.y + area.h - y1) / dy : dy < 0 ? (area.y - y1) / dy : Infinity;
  const t = Math.min(tx, ty);
  const side: Side = tx <= ty ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
  return { x: x1 + dx * t, y: y1 + dy * t, side };
}

/** How far along its edge, and how many rows in, a line's reference may move. */
const REF_ALONG = 30;
const REF_DEPTHS = 4;
const SIDES: Side[] = ["top", "right", "bottom", "left"];

function placeAt(items: Item[], b: Bounds, scale: number, edges?: Edges): Layout {
  let { width, height } = drawingSize(b, scale);
  const { cols, rows } = gridFor(width, height);
  // On one sheet the drawing sits in the middle of it.
  let ox = MARGIN;
  let oy = MARGIN;
  if (cols * rows === 1) {
    ox += (SHEET_W - width) / 2;
    oy += (AREA_H - height) / 2;
    width = SHEET_W;
    height = AREA_H;
  }
  const grid = new Grid();
  const toPaper = (it: Item) => ({
    px: (it.x - b.minX) * scale + ox,
    py: (it.y - b.minY) * scale + oy,
  });
  const at = items.map(toPaper);
  items.forEach((it, i) => {
    const r = radiusOf(it, scale);
    if (r > 0) grid.addDot((at[i] as { px: number }).px, (at[i] as { py: number }).py, r);
  });
  // A dot in the overlap of two sheets belongs to the one where it sits furthest from the edge,
  // so its name has room on every side.
  const along = (v: number, step: number, size: number, count: number) => {
    const at = Math.min(count - 1, Math.max(0, Math.floor(v / step)));
    const room = (k: number) => Math.min(v - k * step, k * step + size - v);
    return at > 0 && room(at - 1) > room(at) ? at - 1 : at;
  };
  // Each numbered sheet names its neighbours at its edges, before any name is placed, nearest the
  // middle of the edge where no dot is; the names then keep clear of them.
  const marks: Mark[] = [];
  let marksLeftOff = 0;
  const markSize = edges?.markSize;
  if (markSize && cols * rows > 1)
    for (let s = 0; s < cols * rows; s++) {
      const o = sheetOrigin(s, cols);
      const area: Box = { x: o.x, y: o.y, w: SHEET_W, h: AREA_H };
      for (const [side, to] of neighbours(s, cols, rows)) {
        const { w, h } = markSize(to, side, cols);
        const half = (side === "left" || side === "right" ? AREA_H : SHEET_W) / 2;
        const box = edgeSpots(area, side, middleOf(area, side), w, h, half).find((x) =>
          grid.free(x),
        );
        if (!box) {
          marksLeftOff++;
          continue;
        }
        grid.addBox(box);
        marks.push({ sheet: s, side, to, box });
      }
    }
  const sheetOf = (px: number, py: number) =>
    along(py, AREA_H - OVERLAP, AREA_H, rows) * cols + along(px, SHEET_W - OVERLAP, SHEET_W, cols);
  const order = items
    .map((_, i) => i)
    .sort((p, q) => {
      const a = items[p] as Item;
      const c = items[q] as Item;
      // Topic names first, as they are few and anchor the picture; then notes in their fixed order.
      return (c.centre === "only" ? 1 : 0) - (a.centre === "only" ? 1 : 0) || a.key - c.key;
    });
  const placed: Placed[] = new Array(items.length);
  let numbers = 0;
  let homeless = 0;
  let topicsLeftOff = 0;
  for (const i of order) {
    const it = items[i] as Item;
    const { px, py } = at[i] as { px: number; py: number };
    const sheet = sheetOf(px, py);
    const o = sheetOrigin(sheet, cols);
    const area: Box = { x: o.x, y: o.y, w: SHEET_W, h: AREA_H };
    const own = { x: px, y: py };
    const done = (box: Box | undefined, asNumber: boolean, leader?: Placed["leader"]) => {
      if (box) grid.addBox(box);
      placed[i] = {
        key: it.key,
        px,
        py,
        sheet,
        asNumber,
        ...(box ? { box } : {}),
        ...(leader ? { leader } : {}),
      };
    };
    const dot = radiusOf(it, scale);
    if (it.centre === "first") {
      const mid = { x: px - it.w / 2, y: py - it.h / 2, w: it.w, h: it.h };
      if (inside(mid, area) && grid.free(mid, own)) {
        done(mid, false);
        continue;
      }
    }
    if (it.centre === "only") {
      const box = centreSpots(px, py, it.w, it.h).find((s) => inside(s, area) && grid.free(s, own));
      // A topic's name with no room is left off: its notes keep their names, and the list has it.
      if (!box) topicsLeftOff++;
      done(box, false);
      continue;
    }
    const near = around(px, py, dot, it.w, it.h).find((s) => inside(s, area) && grid.free(s, own));
    if (near) {
      done(near, false);
      continue;
    }
    const far = byLeader(grid, px, py, dot, it.w, it.h, area);
    if (far) {
      done(far.box, false, far.leader);
      continue;
    }
    numbers++;
    const beside = around(px, py, dot, it.numW, it.numH).find(
      (s) => inside(s, area) && grid.free(s, own),
    );
    if (beside) {
      done(beside, true);
      continue;
    }
    const led = byLeader(grid, px, py, dot, it.numW, it.numH, area, NUMBER_LEADER_MAX);
    if (!led) homeless++;
    done(led?.box, true, led?.leader);
  }
  // Where a line leaves a sheet, from a dot on it to one that is not, a reference to the far end,
  // placed after the names by the same check, so no name loses its room to one. A reference with
  // no room is left off and counted (the list still gives the link). A line only passing across a
  // sheet, both its dots elsewhere, has its references on their own sheets.
  const refs: EdgeRef[] = [];
  let refsLeftOff = 0;
  if (edges && cols * rows > 1) {
    const found: Omit<EdgeRef, "box">[] = [];
    const areas = Array.from({ length: cols * rows }, (_, s) => {
      const o = sheetOrigin(s, cols);
      return { x: o.x, y: o.y, w: SHEET_W, h: AREA_H };
    });
    for (const [ia, ib] of edges.lines) {
      const a = at[ia];
      const c = at[ib];
      if (!a || !c) continue;
      areas.forEach((area, s) => {
        const inA = pointIn(a.px, a.py, area);
        if (inA === pointIn(c.px, c.py, area)) return;
        const [from, to, toIndex] = inA ? [a, c, ib] : [c, a, ia];
        const e = exitOf(area, from.px, from.py, to.px, to.py);
        found.push({
          sheet: s,
          side: e.side,
          to: toIndex,
          toSheet: sheetOf(to.px, to.py),
          x: e.x,
          y: e.y,
        });
      });
    }
    // A fixed order, so the same view always prints the same: by sheet, edge, then along it.
    found.sort(
      (p, q) =>
        p.sheet - q.sheet ||
        SIDES.indexOf(p.side) - SIDES.indexOf(q.side) ||
        p.x - q.x ||
        p.y - q.y ||
        p.to - q.to,
    );
    // Lines from several dots here to the same far note, leaving by the same edge within 15 mm of
    // a reference already placed for it, share that reference.
    const given = new Map<string, number[]>();
    const SHARE_WITHIN = 15;
    // An edge that has turned several references away in a row is full: the rest on it are left
    // off at once, so a crowded edge costs no more than an open one.
    const FULL_AFTER = 8;
    const turnedAway = new Map<string, number>();
    for (const f of found) {
      const key = `${f.sheet}:${f.side}:${f.to}`;
      const edgeKey = `${f.sheet}:${f.side}`;
      const vertical = f.side === "left" || f.side === "right";
      const along = vertical ? f.y : f.x;
      const near = given.get(key);
      if (near?.some((v) => Math.abs(v - along) < SHARE_WITHIN)) continue;
      if ((turnedAway.get(edgeKey) ?? 0) >= FULL_AFTER) {
        refsLeftOff++;
        continue;
      }
      const area = areas[f.sheet] as Box;
      const { w, h } = edges.refSize(f.to, f.toSheet, cols);
      // Along the edge first, then a row or two further in, then out along a leader line.
      let box = edgeSpots(area, f.side, along, w, h, REF_ALONG, REF_DEPTHS).find(
        (x) => inside(x, area) && grid.free(x),
      );
      if (!box) box = byLeader(grid, f.x, f.y, 0, w, h, area)?.box;
      if (!box) {
        refsLeftOff++;
        turnedAway.set(edgeKey, (turnedAway.get(edgeKey) ?? 0) + 1);
        continue;
      }
      turnedAway.set(edgeKey, 0);
      grid.addBox(box);
      // Shared by where the reference sits, so a line sharing it is never far from it.
      const mid = vertical ? box.y + box.h / 2 : box.x + box.w / 2;
      if (near) near.push(mid);
      else given.set(key, [mid]);
      const [tx, ty] = nearestOn(box, f.x, f.y);
      const leader: EdgeRef["leader"] =
        Math.hypot(tx - f.x, ty - f.y) > 2.5 ? [f.x, f.y, tx, ty] : undefined;
      refs.push({ ...f, box, ...(leader ? { leader } : {}) });
    }
  }
  return {
    scale,
    cols,
    rows,
    width,
    height,
    placed,
    numbers,
    homeless,
    topicsLeftOff,
    marks,
    marksLeftOff,
    refs,
    refsLeftOff,
  };
}

/**
 * The scale where nine names in ten find room beside their own dots: for each dot, how much
 * writing would want the patch round it, counted on a grid of name-sized patches.
 */
function roomyScale(items: Item[]): number {
  const notes = items.filter((it) => it.centre !== "only");
  if (notes.length < 2) return Infinity;
  const avgW = notes.reduce((s, it) => s + it.w + it.dot + GAP, 0) / notes.length;
  const avgH = notes.reduce((s, it) => s + it.h, 0) / notes.length;
  // A dot has room when the 3 by 3 patches round it hold no more than this many dots: its own name
  // takes one patch, and the dots and names next to it share the rest.
  const ROOM = 4;
  const crowdAt = (scale: number) => {
    const cells = new Map<number, number>();
    const key = (it: Item) =>
      Math.floor((it.x * scale) / avgW) * 100003 + Math.floor((it.y * scale) / avgH);
    for (const it of notes) cells.set(key(it), (cells.get(key(it)) ?? 0) + 1);
    let roomy = 0;
    for (const it of notes) {
      const cx = Math.floor((it.x * scale) / avgW);
      const cy = Math.floor((it.y * scale) / avgH);
      let n = 0;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) n += cells.get((cx + dx) * 100003 + cy + dy) ?? 0;
      if (n <= ROOM) roomy++;
    }
    return roomy / notes.length;
  };
  let lo = 1e-3;
  let hi = 1e3;
  if (crowdAt(hi) < 0.9) return hi;
  for (let k = 0; k < 40; k++) {
    const mid = Math.sqrt(lo * hi);
    if (crowdAt(mid) >= 0.9) hi = mid;
    else lo = mid;
  }
  return hi;
}

export type Placing = { ok: true; layout: Layout } | { ok: false; sheets: number };

/**
 * Place every item on the fewest sheets where no more than one name in twenty prints as a number,
 * each count of sheets drawn at the largest scale its grid allows, up to 24 sheets (then on 24,
 * with what numbers it needs). Refused at once when the scale where nine names in ten find room
 * already needs more than 24 sheets, with how many it would need.
 */
export function place(items: Item[], edges?: Edges): Placing {
  const b = bounds(items);
  const spanX = Math.max(b.maxX - b.minX, 1e-6);
  const spanY = Math.max(b.maxY - b.minY, 1e-6);
  const sheets = (s: number) => {
    const { width, height } = drawingSize(b, s);
    const g = gridFor(width, height);
    return g.cols * g.rows;
  };
  // With fewer than two dots there is no crowding to estimate: one sheet is tried like any other.
  const roomy = roomyScale(items);
  const first = Number.isFinite(roomy) ? sheets(roomy) : 1;
  if (first > MAX_SHEETS) return { ok: false, sheets: first };
  /** The largest scale a drawing on at most this many sheets can have, filling its grid. */
  const scaleFor = (k: number) => {
    let best = 0;
    for (let cols = 1; cols <= k; cols++) {
      const rows = Math.floor(k / cols);
      const w = cols * (SHEET_W - OVERLAP) + OVERLAP - 2 * MARGIN - FILL_ROOM;
      const h = rows * (AREA_H - OVERLAP) + OVERLAP - 2 * MARGIN;
      best = Math.max(best, Math.min(w / spanX, h / spanY));
    }
    // A hair under, so rounding never tips the drawing onto one more sheet than its grid.
    return Math.min(MAX_SCALE, best * 0.999);
  };
  const notes = items.filter((it) => it.centre !== "only").length;
  const fits = (l: Layout) => l.homeless === 0 && l.numbers <= notes * NUMBER_SHARE;
  // Lines' references at the sheets' edges count as a preference only: more sheets mean more
  // edges and more lines crossing them, so their share is not sure to fall as sheets are added,
  // and they never decide the search or the limit.
  const refsFit = (l: Layout) => l.refsLeftOff <= (l.refs.length + l.refsLeftOff) * NUMBER_SHARE;
  const REF_EXTRA = 2;
  const at = new Map<number, Layout>();
  const layoutFor = (k: number) => {
    let l = at.get(k);
    if (!l) {
      l = placeAt(items, b, scaleFor(k), edges);
      at.set(k, l);
    }
    return l;
  };
  // More sheets give more room, so the fewest that fit are found by halving.
  let lo = 1;
  let hi = MAX_SHEETS;
  const most = layoutFor(hi);
  if (!fits(most)) {
    // On 24 sheets, more numbers than one in twenty print, but every dot must still have its
    // name or its number: if one has neither, the view does not print.
    return most.homeless === 0 ? { ok: true, layout: most } : { ok: false, sheets: MAX_SHEETS + 1 };
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fits(layoutFor(mid))) hi = mid;
    else lo = mid + 1;
  }
  // A crowded edge may take up to two sheets more, where that leaves no more than one reference in
  // twenty off; otherwise the fewest sheets stand.
  const fewest = layoutFor(lo);
  if (!refsFit(fewest))
    for (let k = lo + 1; k <= Math.min(MAX_SHEETS, lo + REF_EXTRA); k++) {
      const l = layoutFor(k);
      if (fits(l) && refsFit(l)) return { ok: true, layout: l };
    }
  return { ok: true, layout: fewest };
}

/** For the prototype bench: placing at a scale given. */
export function placeAtScale(items: Item[], scale: number, edges?: Edges): Layout {
  return placeAt(items, bounds(items), scale, edges);
}

/**
 * Topic names on the overview sheet, each near its topic's middle, none on another or on the
 * writing given (the sheets' references); a name with no room is left off.
 */
export function placeOverviewNames(
  names: { x: number; y: number; w: number; h: number }[],
  taken: Box[],
  area: Box,
): (Box | undefined)[] {
  const grid = new Grid();
  for (const t of taken) grid.addBox(t);
  return names.map((n) => {
    const box = centreSpots(n.x, n.y, n.w, n.h).find((s) => inside(s, area) && grid.free(s));
    if (box) grid.addBox(box);
    return box;
  });
}
