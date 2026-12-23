import { ChangeSet, MapMode, Text } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { changeIndex } from "./changeIndex.ts";

/** A seeded random number, so a failure can be run again. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Changes over a document of `length`: insertions, deletions and replacements, some touching. */
function randomChanges(length: number, count: number, r: () => number): ChangeSet {
  const spec: { from: number; to: number; insert: string }[] = [];
  let at = 0;
  for (let i = 0; i < count && at <= length; i++) {
    const from = Math.min(length, at + Math.floor(r() * 4));
    const kind = r();
    const to = kind < 0.33 ? from : Math.min(length, from + 1 + Math.floor(r() * 3));
    const insert = kind > 0.66 ? "" : "xyz".slice(0, 1 + Math.floor(r() * 3));
    spec.push({ from, to, insert });
    at = to;
  }
  return ChangeSet.of(spec, length);
}

describe("changeIndex", () => {
  test("gives what CodeMirror gives, for every place, side and mode, over many changes", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      const length = 400;
      const changes = randomChanges(length, 60 + Math.floor(r() * 80), r);
      const idx = changeIndex(changes);
      for (let pos = 0; pos <= length; pos++) {
        for (const assoc of [-1, 1])
          for (const mode of [
            MapMode.Simple,
            MapMode.TrackDel,
            MapMode.TrackBefore,
            MapMode.TrackAfter,
          ])
            expect([seed, pos, assoc, mode, idx.mapPos(pos, assoc, mode)]).toEqual([
              seed,
              pos,
              assoc,
              mode,
              changes.mapPos(pos, assoc, mode),
            ]);
        for (const span of [0, 1, 3, 7]) {
          const to = Math.min(length, pos + span);
          expect([seed, pos, to, idx.touchesRange(pos, to)]).toEqual([
            seed,
            pos,
            to,
            changes.touchesRange(pos, to),
          ]);
          const mine: number[][] = [];
          idx.near(pos, to, (a, b, c, d, t) => mine.push([a, b, c, d, t.length]));
          const theirs: number[][] = [];
          changes.iterChanges((a, b, c, d, t) => {
            if (a > to || b < pos) return;
            theirs.push([a, b, c, d, t.length]);
          });
          expect(mine).toEqual(theirs);
        }
      }
      expect(() => idx.mapPos(length + 1)).toThrow(RangeError);
    }
  });

  test("a step of few changes is CodeMirror's own", () => {
    const changes = ChangeSet.of([{ from: 2, to: 4, insert: "ab" }], 10);
    const idx = changeIndex(changes);
    expect(idx.mapPos(5, 1)).toBe(changes.mapPos(5, 1));
    expect(idx.touchesRange(1, 2)).toBe(true);
    expect(changeIndex(changes)).toBe(idx);
  });

  test("a thousand changes against two thousand places is quick", () => {
    const doc = Text.of(Array.from({ length: 2000 }, (_, i) => `Line ${i} has a cat in it`));
    const spec: { from: number; to: number; insert: string }[] = [];
    for (let i = 0; i < 1000; i++) {
      const line = doc.line(i * 2 + 1);
      const at = line.from + line.text.indexOf("cat");
      spec.push({ from: at, to: at + 3, insert: "dog" });
    }
    const changes = ChangeSet.of(spec, doc.length);
    const start = performance.now();
    const idx = changeIndex(changes);
    for (let i = 1; i <= 2000; i++) {
      const line = doc.line(i);
      idx.mapPos(line.from, 1);
      idx.mapPos(line.to, -1);
      idx.touchesRange(line.from, line.to);
    }
    // CodeMirror's own walk takes tens of milliseconds here; the index a few.
    expect(performance.now() - start).toBeLessThan(25);
  });
});
