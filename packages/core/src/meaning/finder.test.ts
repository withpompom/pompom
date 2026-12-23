// The finder (docs/search-by-meaning-plan.md, section 8): one bit a number first, then exact scores
// from 8 bits for the best pieces; a note's score its best piece's; notes gone are not found.
import { describe, expect, it } from "vitest";
import { Finder, signBits } from "./finder.ts";
import { quantise } from "./store.ts";

/** A small seeded random source, so the test is the same every run. */
function rand(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648 - 0.5;
  };
}
const unit = (v: Float32Array) => {
  const k = 1 / Math.hypot(...v);
  return v.map((x) => x * k);
};
const DIM = 64;

describe("the finder", () => {
  it("one bit a number, eight to a byte", () => {
    expect([
      ...signBits(Float32Array.from([1, -1, 0, 2, -3, 4, 5, -6, 0.1, 0, 0, 0, 0, 0, 0, 0])),
    ]).toEqual([0b01101001, 0b00000001]);
  });

  it("finds what an exact search finds, by each note's best piece", () => {
    const r = rand(7);
    const f = new Finder(DIM);
    const pieces: { path: string; v: Float32Array }[] = [];
    for (let n = 0; n < 300; n++)
      for (let k = 0; k < 4; k++) {
        const v = unit(Float32Array.from({ length: DIM }, r));
        pieces.push({ path: `N${n}.md`, v });
        const { q, scale } = quantise(v);
        f.add(`N${n}.md`, k, q, scale);
      }
    let agree = 0;
    for (let t = 0; t < 20; t++) {
      // A search near one piece, as a real one is near its note.
      const near = pieces[Math.floor((r() + 0.5) * pieces.length)] as {
        path: string;
        v: Float32Array;
      };
      const v = unit(near.v.map((x) => x + r() * 0.05));
      const exact = new Map<string, number>();
      for (const p of pieces) {
        const s = p.v.reduce((a, x, i) => a + x * (v[i] as number), 0);
        exact.set(p.path, Math.max(exact.get(p.path) ?? -2, s));
      }
      const top = [...exact]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([p]) => p);
      const got = f.find(v, 5).map((x) => x.path);
      expect(got[0]).toBe(near.path);
      agree += got.filter((p) => top.includes(p)).length;
    }
    expect(agree).toBeGreaterThanOrEqual(95);
  });

  it("a note removed is not found; read again, it is found by its new pieces", () => {
    const f = new Finder(8);
    const one = (x: number) => quantise(Float32Array.from([x, 1, 1, 1, 1, 1, 1, 1]));
    const a = one(1);
    f.add("A.md", 0, a.q, a.scale);
    const b = one(-1);
    f.add("B.md", 0, b.q, b.scale);
    const v = unit(Float32Array.from([1, 1, 1, 1, 1, 1, 1, 1]));
    expect(f.find(v).map((x) => x.path)).toEqual(["A.md", "B.md"]);
    f.remove("A.md");
    expect(f.find(v).map((x) => x.path)).toEqual(["B.md"]);
    f.add("A.md", 3, a.q, a.scale);
    expect(f.find(v)[0]).toMatchObject({ path: "A.md", idx: 3 });
    expect(() => f.find(new Float32Array(16))).toThrow("another model");
  });
});

describe("the finder's table", () => {
  it("is built again without the pieces of notes gone, and still finds the rest", () => {
    const f = new Finder(8);
    const v = Float32Array.from([1, 1, 1, 1, 1, 1, 1, 1]).map((x) => x / Math.sqrt(8));
    for (let i = 0; i < 10; i++) {
      const { q, scale } = quantise(Float32Array.from([1, 1, 1, 1, 1, 1, 1, i / 10]));
      f.add(`N${i}.md`, 0, q, scale);
    }
    for (let i = 0; i < 5; i++) f.remove(`N${i}.md`);
    expect(f.size).toBe(5);
    expect(
      f
        .find(v, 10)
        .map((x) => x.path)
        .sort(),
    ).toEqual(["N5.md", "N6.md", "N7.md", "N8.md", "N9.md"]);
  });
});

describe("notes left out before the first pass (Codex review)", () => {
  it("text search's notes never fill the shortlist, so another note still reaches the exact pass", () => {
    const f = new Finder(8);
    const q = (xs: number[]) => Int8Array.from(xs);
    // 500 pieces of one note exactly like the search, and one of another, a little off.
    for (let i = 0; i < 500; i++) f.add("A.md", i, q([100, 100, 100, 100, 100, 100, 100, 100]), 1);
    f.add("B.md", 0, q([100, 100, 100, 100, 100, 100, 100, -100]), 1);
    const v = Float32Array.from({ length: 8 }, () => 1 / Math.sqrt(8));
    expect(f.find(v, 5).map((x) => x.path)).toEqual(["A.md"]);
    expect(f.find(v, 5, ["A.md"]).map((x) => x.path)).toEqual(["B.md"]);
  });

  it("with the vectors left in the file, scores the shortlist from what it fetches", () => {
    const vecs = new Map<string, Int8Array>();
    const f = new Finder(8, {
      exact: (p, i) => ({ q: vecs.get(`${p}#${i}`) as Int8Array, scale: 1 }),
    });
    const a = Int8Array.from([100, 0, 0, 0, 0, 0, 0, 0]);
    const b = Int8Array.from([0, 100, 0, 0, 0, 0, 0, 0]);
    vecs.set("A.md#0", a);
    vecs.set("B.md#0", b);
    f.add("A.md", 0, a, 1);
    f.add("B.md", 0, b, 1);
    const v = Float32Array.from([0, 1, 0, 0, 0, 0, 0, 0]);
    expect(f.find(v, 1)[0]).toMatchObject({ path: "B.md", score: 100 });
  });
});
