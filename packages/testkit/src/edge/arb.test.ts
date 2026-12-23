import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbOf, arbs, type Drawn } from "./arb.ts";
import {
  DIMENSIONS,
  type Dimension,
  edgeById,
  isScenario,
  type Limits,
  resolve,
} from "./catalogue.ts";

// Small limits keep the draws quick; catalogue.test.ts checks the real ones.
const at: Limits = {
  noteBytes: 4096,
  importDepth: 64,
  titleDepth: 500,
  titleChars: 200,
  attachmentBytes: 8192,
  textBodyBytes: 1024,
  folderNotes: 2000,
  treePage: 500,
  moveBatch: 50,
  outsideJob: 200,
};

const asText = (v: unknown) =>
  v instanceof Uint8Array ? Array.from(v).join(",") : typeof v === "string" ? v : JSON.stringify(v);

/** Whether a draw's value is a catalogue value as it is, placed inside text, or something else. */
function kind(dim: Dimension, d: Drawn<unknown>): "as-is" | "placed" | "random" {
  if (d.ids.length !== 1 || !d.ids[0]?.startsWith(dim === "markdown" ? "md." : `${dim}.`))
    return "random";
  const v = resolve(edgeById(d.ids[0]) as never, at);
  return asText(v) === asText(d.value) ? "as-is" : "placed";
}

describe("edge arbitraries", () => {
  it("are reproducible from a seed, in every dimension", () => {
    for (const d of DIMENSIONS) {
      const a = fc.sample(arbOf(d, { at }), { seed: 42, numRuns: 60 });
      const b = fc.sample(arbOf(d, { at }), { seed: 42, numRuns: 60 });
      expect(
        a.map((x) => asText(x.value)),
        d,
      ).toEqual(b.map((x) => asText(x.value)));
      expect(
        a.map((x) => x.ids),
        d,
      ).toEqual(b.map((x) => x.ids));
    }
    const all = arbs({ at });
    expect(Object.keys(all).sort()).toEqual([...DIMENSIONS].sort());
  });

  it("carry the catalogue ids they used, and only real ones", () => {
    for (const d of DIMENSIONS)
      for (const x of fc.sample(arbOf(d, { at }), { seed: 7, numRuns: 200 }))
        for (const id of x.ids) expect(edgeById(id), `${d}: ${id}`).toBeDefined();
  });

  it("draw about half as is, a quarter placed and a quarter random", () => {
    for (const d of ["text", "markdown", "yaml", "bytes", "name"] as const) {
      const xs = fc.sample(arbOf(d, { at }), { seed: 3, numRuns: 2000 });
      const n = { "as-is": 0, placed: 0, random: 0 };
      for (const x of xs) n[kind(d, x as Drawn<unknown>)]++;
      expect(n["as-is"] / xs.length, d).toBeGreaterThan(0.4);
      expect(n["as-is"] / xs.length, d).toBeLessThan(0.65);
      expect(n.placed / xs.length, d).toBeGreaterThan(0.15);
      expect(n.random / xs.length, d).toBeGreaterThan(0.15);
    }
    // A size is a number: placed (a limit moved by -2 to 2) and random (up to a limit) carry the
    // same size ids, so only the share drawn exactly as it is can be told apart.
    const sizes = fc.sample(arbOf("size", { at }), { seed: 3, numRuns: 2000 });
    const exact = sizes.filter((x) => kind("size", x as Drawn<unknown>) === "as-is").length;
    expect(exact / sizes.length).toBeGreaterThan(0.45);
    expect(exact / sizes.length).toBeLessThan(0.8);
    for (const d of ["tree", "vault", "outside"] as const)
      for (const x of fc.sample(arbOf(d, { at }), { seed: 3, numRuns: 50 }))
        expect(isScenario(x.value)).toBe(true);
  });

  it("place a value at the start or the end, or just inside and outside a range", () => {
    const placedAt = (range?: { from: number; to: number }) => {
      const where = new Set<number>();
      for (const x of fc.sample(arbOf("text", range ? { at, range } : { at }), {
        seed: 11,
        numRuns: 1500,
      })) {
        if (kind("text", x) !== "placed") continue;
        const v = resolve(edgeById(x.ids[0] as string) as never, at) as string;
        if (v === "") continue;
        // The positions it may have been put at, here the start (0) and the end (-1).
        const spots = [
          0,
          -1,
          ...(range ? [-1, 0, 1].flatMap((d) => [range.from + d, range.to + d]) : []),
        ];
        const hit = spots.filter((p) =>
          p === -1 ? x.value.endsWith(v) : x.value.slice(p, p + v.length) === v,
        );
        expect(hit.length, x.ids[0]).toBeGreaterThan(0);
        for (const p of hit) where.add(p);
      }
      return where;
    };
    expect([...placedAt()].sort()).toEqual([-1, 0]);
    const around = placedAt({ from: 40, to: 60 });
    for (const p of [39, 40, 41, 59, 60, 61]) expect(around, String(p)).toContain(p);
  });

  it("keep their ids with the value while shrinking", () => {
    const out = fc.check(
      fc.property(arbOf("text", { at }), (x) => !x.value.includes("\r")),
      { seed: 5, numRuns: 500 },
    );
    expect(out.failed).toBe(true);
    const [x] = out.counterexample as [Drawn<string>];
    expect(x.value).toContain("\r");
    expect(x.ids.length).toBeGreaterThan(0);
    const v = resolve(edgeById(x.ids[0] as string) as never, at) as string;
    expect(v).toContain("\r");
    expect(x.value).toContain(v);
  });
});
