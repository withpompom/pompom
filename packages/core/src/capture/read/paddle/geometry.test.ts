// The detector's map to line boxes (docs/picture-reader-plan.md, section 3, step 1).
import { describe, expect, it } from "vitest";
import {
  boxesFromMap,
  boxScore,
  convexHull,
  corners,
  DETECT_DEFAULTS,
  detectSize,
  minAreaRect,
  orderQuad,
  regions,
  unclip,
} from "./geometry.ts";

/** A map with 1.0 inside each axis-aligned [x, y, w, h] and 0 elsewhere. */
function mapWith(
  width: number,
  height: number,
  rects: [number, number, number, number][],
  value = 1,
) {
  const m = new Float32Array(width * height);
  for (const [x0, y0, w, h] of rects)
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) m[y * width + x] = value;
  return m;
}

describe("detectSize", () => {
  it("keeps the longest side within the limit, each side a multiple of 32", () => {
    expect(detectSize(1280, 900, 960)).toEqual({ width: 960, height: 672 });
    expect(detectSize(3840, 2160, 1920)).toEqual({ width: 1920, height: 1088 });
  });
  it("never scales up and never goes below 32", () => {
    expect(detectSize(100, 10, 1920)).toEqual({ width: 96, height: 32 });
  });
});

describe("regions", () => {
  it("joins diagonal neighbours and keeps separate blobs apart", () => {
    const mask = Uint8Array.from([1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1]);
    const r = regions(mask, 4, 3).map((p) => p.sort((a, b) => a - b));
    expect(r).toEqual([
      [0, 5],
      [7, 11],
    ]);
  });
});

describe("minAreaRect", () => {
  it("finds an axis-aligned rectangle", () => {
    const r = minAreaRect(
      convexHull([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 4 },
        { x: 0, y: 4 },
        { x: 5, y: 2 },
      ]),
    );
    expect([Math.max(r.width, r.height), Math.min(r.width, r.height)]).toEqual([10, 4]);
    expect(r.center.x).toBeCloseTo(5);
    expect(r.center.y).toBeCloseTo(2);
  });
  it("finds a rotated rectangle's true size, not its bounding box", () => {
    const a = Math.PI / 6;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const pts = [
      [0, 0],
      [20, 0],
      [20, 5],
      [0, 5],
    ].map(([x, y]) => ({
      x: (x as number) * c - (y as number) * s + 50,
      y: (x as number) * s + (y as number) * c + 50,
    }));
    const r = minAreaRect(convexHull(pts));
    expect(r.width * r.height).toBeCloseTo(100, 5);
  });
});

describe("orderQuad and corners", () => {
  it("orders top left, top right, bottom right, bottom left", () => {
    const q = orderQuad([
      { x: 10, y: 5 },
      { x: 0, y: 0 },
      { x: 0, y: 5 },
      { x: 10, y: 0 },
    ]);
    expect(q).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
      { x: 0, y: 5 },
    ]);
  });
  it("gives a rectangle's corners back", () => {
    const q = corners({ center: { x: 5, y: 2 }, width: 10, height: 4, angle: 0 });
    expect(q.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([
      [0, 0],
      [10, 0],
      [10, 4],
      [0, 4],
    ]);
  });
});

describe("boxScore and unclip", () => {
  it("averages the map inside the box", () => {
    const m = mapWith(10, 10, [[0, 0, 5, 10]]);
    expect(
      boxScore(m, 10, 10, [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ]),
    ).toBeCloseTo(0.5);
  });
  it("grows every side by area times ratio over perimeter", () => {
    const g = unclip({ center: { x: 0, y: 0 }, width: 100, height: 10, angle: 0 }, 1.5);
    const d = (1000 * 1.5) / 220;
    expect(g.width).toBeCloseTo(100 + 2 * d);
    expect(g.height).toBeCloseTo(10 + 2 * d);
  });
});

describe("boxesFromMap", () => {
  it("finds two lines, grown, scaled to the picture", () => {
    const m = mapWith(100, 40, [
      [10, 5, 60, 6],
      [10, 25, 40, 6],
    ]);
    const boxes = boxesFromMap(m, 100, 40, 200, 80);
    expect(boxes).toHaveLength(2);
    const [a] = boxes;
    const xs = a?.quad.map((p) => p.x) ?? [];
    const ys = a?.quad.map((p) => p.y) ?? [];
    // 60 by 6 grows by 6*60*1.5/132 = 4.09 on each side, then doubles to the picture's size.
    expect(Math.min(...xs)).toBeCloseTo((10 - 4.0909) * 2, 1);
    expect(Math.max(...xs)).toBeCloseTo((70 + 4.0909) * 2, 1);
    expect(Math.min(...ys)).toBeCloseTo((5 - 4.0909) * 2, 1);
    expect(a?.score).toBeCloseTo(1);
  });
  it("drops specks and weak regions", () => {
    const m = mapWith(50, 50, [[1, 1, 2, 2]]);
    for (let y = 20; y < 30; y++) for (let x = 5; x < 45; x++) m[y * 50 + x] = 0.4;
    expect(boxesFromMap(m, 50, 50, 50, 50)).toEqual([]);
    expect(
      boxesFromMap(m, 50, 50, 50, 50, { ...DETECT_DEFAULTS, boxThreshold: 0.35 }),
    ).toHaveLength(1);
  });
  it("keeps a box at the edge whole, a rectangle past it, for the cut-out (Codex review)", () => {
    const m = mapWith(40, 20, [[0, 0, 40, 6]]);
    const q = boxesFromMap(m, 40, 20, 40, 20)[0]?.quad ?? [];
    expect(q).toHaveLength(4);
    expect(Math.min(...q.map((p) => p.y))).toBeLessThan(0); // grown past the top, not clamped
    // still a parallelogram: tl + br equals tr + bl
    const [tl, tr, br, bl] = q as [
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
    ];
    expect(tl.x + br.x).toBeCloseTo(tr.x + bl.x);
    expect(tl.y + br.y).toBeCloseTo(tr.y + bl.y);
  });
  it("says how many regions past the limit were left out", () => {
    const m = mapWith(60, 20, [
      [2, 5, 12, 6],
      [22, 5, 12, 6],
      [42, 5, 12, 6],
    ]);
    const report = { dropped: 0 };
    expect(
      boxesFromMap(m, 60, 20, 60, 20, { ...DETECT_DEFAULTS, maxBoxes: 2 }, report),
    ).toHaveLength(2);
    expect(report.dropped).toBe(1);
  });
});
