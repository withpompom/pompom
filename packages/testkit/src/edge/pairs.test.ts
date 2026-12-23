import { describe, expect, it } from "vitest";
import { classesOf, DIMENSIONS, edgesOf } from "./catalogue.ts";
import { allPairs, type Case, caseKey, choose, edgeCases, type Param } from "./pairs.ts";

/** Every pair of values from two different parameters that no case holds. */
function missing(params: readonly Param[], cases: readonly Case[]): string[] {
  const held = new Set<string>();
  for (const c of cases)
    for (const a of params)
      for (const b of params)
        if (a.name < b.name) held.add(`${a.name}=${c[a.name]}&${b.name}=${c[b.name]}`);
  const out: string[] = [];
  for (const a of params)
    for (const b of params)
      if (a.name < b.name)
        for (const va of a.values)
          for (const vb of b.values)
            if (!held.has(`${a.name}=${va}&${b.name}=${vb}`))
              out.push(`${a.name}=${va}&${b.name}=${vb}`);
  return out;
}

const grid = (n: number, k: number): Param[] =>
  Array.from({ length: n }, (_, i) => ({
    name: `p${i}`,
    values: Array.from({ length: k }, (_, j) => `v${j}`),
  }));

describe("all pairs", () => {
  it("covers every pair for a small input", () => {
    const params = [
      { name: "op", values: ["change", "add", "remove"] },
      { name: "text", values: ["crlf", "nfd"] },
      { name: "yaml", values: ["flow", "anchors"] },
    ];
    const cases = allPairs(params);
    expect(missing(params, cases)).toEqual([]);
    expect(cases.length).toBe(6);
    for (const c of cases) expect(Object.keys(c).sort()).toEqual(["op", "text", "yaml"]);
  });

  it("covers every pair for a large input, in far fewer cases than every product", () => {
    const params = grid(12, 8);
    const cases = allPairs(params);
    expect(missing(params, cases)).toEqual([]);
    expect(cases.length).toBeLessThan(150);
    const uneven = [
      ...grid(3, 2),
      { name: "q", values: ["a", "b", "c", "d", "e", "f", "g"] },
      ...grid(2, 5).map((p) => ({ ...p, name: `r${p.name}` })),
    ];
    expect(missing(uneven, allPairs(uneven))).toEqual([]);
  });

  it("handles none, one and single-valued parameters, and refuses an empty one", () => {
    expect(allPairs([])).toEqual([{}]);
    expect(allPairs([{ name: "a", values: ["x", "y"] }])).toEqual([{ a: "x" }, { a: "y" }]);
    const one = [{ name: "a", values: ["x"] }, ...grid(3, 3)];
    expect(missing(one, allPairs(one))).toEqual([]);
    expect(() => allPairs([{ name: "a", values: [] }])).toThrow(/no values/);
  });

  it("is deterministic", () => {
    expect(allPairs(grid(7, 5))).toEqual(allPairs(grid(7, 5)));
  });

  it("covers every pair of the catalogue's classes, with an operation, choosing entries of the right class", () => {
    const ops = {
      name: "op",
      values: ["change", "add", "remove", "first-key", "last-key", "beside-comment"],
    };
    const cases = edgeCases(DIMENSIONS, [ops]);
    const params = [...DIMENSIONS.map((d) => ({ name: d, values: classesOf(d) })), ops];
    expect(
      missing(
        params,
        cases.map((c) => c.classes),
      ),
    ).toEqual([]);
    for (const c of cases)
      for (const d of DIMENSIONS) {
        expect(c.edges[d]?.class).toBe(c.classes[d]);
        expect(c.key).toBe(caseKey(c.classes));
      }
    expect(new Set(cases.map((c) => c.key)).size).toBe(cases.length);
  });
});

describe("choosing a class's entry", () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ id: `text.e${i}` }));
  const keys = Array.from({ length: 300 }, (_, i) => `text=line-endings;op=o${i}`);

  it("depends on the case and the ids, not on position", () => {
    for (const k of keys) expect(choose(k, entries)).toBe(choose(k, [...entries].reverse()));
    const picked = new Set(keys.map((k) => choose(k, entries).id));
    expect(picked.size).toBe(entries.length);
  });

  it("adding an entry changes no other case's choice: a case moves only to the new entry", () => {
    const more = [...entries.slice(0, 3), { id: "text.new" }, ...entries.slice(3)];
    let moved = 0;
    for (const k of keys) {
      const after = choose(k, more).id;
      if (after !== choose(k, entries).id) {
        expect(after).toBe("text.new");
        moved++;
      }
    }
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(keys.length / 3);
  });

  it("adding a catalogue entry to a class leaves the cases and other classes' choices as they were", () => {
    const before = edgeCases(["text", "yaml", "size"]);
    const after = edgeCases(["text", "yaml", "size"]);
    expect(after.map((c) => c.key)).toEqual(before.map((c) => c.key));
    // A new entry in one text class: only cases of that class may change, and only to it.
    const cls = classesOf("text")[0] as string;
    const extra = { ...(edgesOf("text")[0] as object), id: "text.zz-new", class: cls };
    for (const c of before) {
      const inClass = edgesOf("text").filter((e) => e.class === c.classes.text);
      const was = choose(c.key, inClass).id;
      const now = choose(
        c.key,
        c.classes.text === cls ? [...inClass, extra as (typeof inClass)[number]] : inClass,
      ).id;
      if (now !== was) expect(now).toBe("text.zz-new");
      expect(
        choose(
          c.key,
          edgesOf("yaml").filter((e) => e.class === c.classes.yaml),
        ).id,
      ).toBe(c.edges.yaml?.id);
    }
  });
});
