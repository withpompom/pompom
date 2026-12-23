// The detector's map turned into line boxes (docs/picture-reader-plan.md, section 2, item 1):
// threshold, connected regions, the smallest rotated rectangle around each, its score, and the
// rectangle grown by the "unclip" ratio, as PaddleOCR's DB post-processing does. Pure functions,
// no native code, so they are tested on any machine.

export type Point = { x: number; y: number };
/** A rotated rectangle as its four corners, clockwise from the top left. */
export type Quad = [Point, Point, Point, Point];

export type DetectOptions = {
  /** A pixel belongs to text when the map's value is above this. */
  threshold: number;
  /** A region is kept when the map's mean inside its rectangle is at least this. */
  boxThreshold: number;
  /** How much a rectangle grows: area times ratio over perimeter, on every side. */
  unclipRatio: number;
  /** Shorter sides below this (map pixels) are dropped, before and after growing. */
  minSide: number;
  /** At most this many regions, largest first. */
  maxBoxes: number;
};

export const DETECT_DEFAULTS: DetectOptions = {
  threshold: 0.3,
  boxThreshold: 0.6,
  unclipRatio: 1.5,
  minSide: 3,
  maxBoxes: 1000,
};

/** The detector's input size: the longest side at most `maxSide`, each side a multiple of 32. */
export function detectSize(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const round = (v: number) => Math.max(32, Math.round((v * scale) / 32) * 32);
  return { width: round(width), height: round(height) };
}

/** Connected regions of `mask` (8 neighbours), each as the flat indices of its pixels. */
export function regions(mask: Uint8Array, width: number, height: number): number[][] {
  const seen = new Uint8Array(mask.length);
  const out: number[][] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const pixels: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop() as number;
      pixels.push(i);
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (mask[j] && !seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
    }
    out.push(pixels);
  }
  return out;
}

const cross = (o: Point, a: Point, b: Point) =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** The convex hull (Andrew's monotone chain), counter-clockwise in y-down screen terms reversed. */
export function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length <= 2) return p;
  const lower: Point[] = [];
  for (const q of p) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as Point, lower[lower.length - 1] as Point, q) <= 0
    )
      lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i] as Point;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as Point, upper[upper.length - 1] as Point, q) <= 0
    )
      upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export type Rect = {
  center: Point;
  width: number;
  height: number /** radians, of the width side */;
  angle: number;
};

/** The smallest-area rectangle around a convex hull, by trying each hull edge's direction. */
export function minAreaRect(hull: Point[]): Rect {
  if (hull.length === 0) return { center: { x: 0, y: 0 }, width: 0, height: 0, angle: 0 };
  if (hull.length === 1)
    return { center: { ...(hull[0] as Point) }, width: 0, height: 0, angle: 0 };
  let best: Rect | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i] as Point;
    const b = hull[(i + 1) % hull.length] as Point;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const q of hull) {
      const u = q.x * ux + q.y * uy;
      const v = -q.x * uy + q.y * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = {
        center: { x: cu * ux - cv * uy, y: cu * uy + cv * ux },
        width: maxU - minU,
        height: maxV - minV,
        angle: Math.atan2(uy, ux),
      };
    }
  }
  return best ?? { center: { ...(hull[0] as Point) }, width: 0, height: 0, angle: 0 };
}

/** A rectangle's corners, clockwise from the top left on screen (y down). */
export function corners(r: Rect): Quad {
  const ux = Math.cos(r.angle);
  const uy = Math.sin(r.angle);
  const hw = r.width / 2;
  const hh = r.height / 2;
  const pts = [
    { x: r.center.x - ux * hw + uy * hh, y: r.center.y - uy * hw - ux * hh },
    { x: r.center.x + ux * hw + uy * hh, y: r.center.y + uy * hw - ux * hh },
    { x: r.center.x + ux * hw - uy * hh, y: r.center.y + uy * hw + ux * hh },
    { x: r.center.x - ux * hw - uy * hh, y: r.center.y - uy * hw + ux * hh },
  ];
  return orderQuad(pts);
}

/** Four points ordered top left, top right, bottom right, bottom left (as PaddleOCR orders them). */
export function orderQuad(pts: Point[]): Quad {
  const byX = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const [l1, l2, r1, r2] = byX as [Point, Point, Point, Point];
  const [tl, bl] = l1.y <= l2.y ? [l1, l2] : [l2, l1];
  const [tr, br] = r1.y <= r2.y ? [r1, r2] : [r2, r1];
  return [tl, tr, br, bl];
}

function inConvex(quad: Quad, x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i] as Point;
    const b = quad[(i + 1) % 4] as Point;
    const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (c !== 0) {
      const s = c > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

/** The map's mean over the pixels whose centres fall inside the quad (DB's "box score"). */
export function boxScore(map: Float32Array, width: number, height: number, quad: Quad): number {
  const xs = quad.map((p) => p.x);
  const ys = quad.map((p) => p.y);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)));
  const x1 = Math.min(width - 1, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(height - 1, Math.ceil(Math.max(...ys)));
  let sum = 0;
  let n = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (inConvex(quad, x + 0.5, y + 0.5)) {
        sum += map[y * width + x] as number;
        n++;
      }
  return n ? sum / n : 0;
}

/** Grows a rectangle by DB's unclip distance on every side (the offset polygon's own bounding rectangle). */
export function unclip(r: Rect, ratio: number): Rect {
  const area = r.width * r.height;
  const perimeter = 2 * (r.width + r.height);
  const d = perimeter > 0 ? (area * ratio) / perimeter : 0;
  return { ...r, width: r.width + 2 * d, height: r.height + 2 * d };
}

export type Box = { quad: Quad; score: number };

/**
 * Line boxes from the detector's probability map (`width` by `height`), in the coordinates of a
 * picture `outWidth` by `outHeight`. Each region's pixels are taken as unit squares (their corners),
 * so a one-pixel-high stroke still has a height.
 */
export function boxesFromMap(
  map: Float32Array,
  width: number,
  height: number,
  outWidth: number,
  outHeight: number,
  options: DetectOptions = DETECT_DEFAULTS,
  /** Told how many regions past `maxBoxes` were left out, so the reading says it is partial. */
  report?: { dropped: number },
): Box[] {
  const mask = new Uint8Array(map.length);
  for (let i = 0; i < map.length; i++) mask[i] = (map[i] as number) > options.threshold ? 1 : 0;
  const all = regions(mask, width, height);
  if (report) report.dropped = Math.max(0, all.length - options.maxBoxes);
  const found = all.sort((a, b) => b.length - a.length).slice(0, options.maxBoxes);
  const sx = outWidth / width;
  const sy = outHeight / height;
  const boxes: Box[] = [];
  for (const pixels of found) {
    // Only each row's two ends can be on the hull: four corners for each row, not for each pixel.
    const rows = new Map<number, [number, number]>();
    for (const i of pixels) {
      const x = i % width;
      const y = (i - x) / width;
      const r = rows.get(y);
      if (!r) rows.set(y, [x, x]);
      else {
        if (x < r[0]) r[0] = x;
        if (x > r[1]) r[1] = x;
      }
    }
    const pts: Point[] = [];
    for (const [y, [a, b]] of rows)
      pts.push({ x: a, y }, { x: a, y: y + 1 }, { x: b + 1, y }, { x: b + 1, y: y + 1 });
    const rect = minAreaRect(convexHull(pts));
    if (Math.min(rect.width, rect.height) < options.minSide) continue;
    const score = boxScore(map, width, height, corners(rect));
    if (score < options.boxThreshold) continue;
    const grown = unclip(rect, options.unclipRatio);
    if (Math.min(grown.width, grown.height) < options.minSide + 2) continue;
    // Not clamped to the picture: a clamped corner is no longer a parallelogram's, and the cut-out,
    // which reads three corners, would lose ink inside the box (Codex review). Past the edge the
    // cut-out is white; extents are clamped where they are reported.
    const quad = corners(grown).map((p) => ({ x: p.x * sx, y: p.y * sy }));
    boxes.push({ quad: orderQuad(quad), score });
  }
  return boxes;
}
