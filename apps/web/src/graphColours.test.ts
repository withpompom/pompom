import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { alike, CLOSE, clashes, type Placed, SLOTS, slotsFor } from "./graphColours.ts";

const topic = (id: number, x: number, y: number, notes = 10, colour?: number): Placed => ({
  id,
  parent: null,
  kind: "topic",
  notes,
  x,
  y,
  r: 6,
  ...(colour === undefined ? {} : { colour }),
});
/** Every pair of near topics: never the same slot or a close pair. */
const apartWhereNear = (topics: Placed[], slots: Map<number, number>) => {
  for (const a of topics)
    for (const b of topics) {
      if (a.id >= b.id) continue;
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
      if (gap < 0.5)
        expect(alike(slots.get(a.id) as number, slots.get(b.id) as number), `${a.id}-${b.id}`).toBe(
          false,
        );
    }
};

describe("topic colours", () => {
  it("gives each topic its own slot while there are slots enough: ten topics, ten colours", () => {
    const topics = Array.from({ length: SLOTS }, (_, i) => topic(i + 1, i * 20, 0, 50 - i));
    expect(new Set(slotsFor(topics).values()).size).toBe(SLOTS);
    // Core keeps twelve colours: two topics whose kept colours meet in one slot still differ.
    const kept = Array.from({ length: SLOTS }, (_, i) => topic(i + 1, i * 40, 0, 50 - i, i + 2));
    expect(new Set(slotsFor(kept).values()).size).toBe(SLOTS);
  });

  it("keeps touching topics apart: a colour-blind eye can tell neighbours apart", () => {
    const row = Array.from({ length: 4 }, (_, i) => topic(i + 1, i * 12, 0, 40 - i));
    apartWhereNear(row, slotsFor(row));
  });

  it("with more topics than slots, never gives touching topics alike colours", () => {
    const topics = Array.from({ length: 16 }, (_, i) =>
      topic(i + 1, (i % 4) * 12, Math.floor(i / 4) * 12, 40 - i, i % 12),
    );
    apartWhereNear(topics, slotsFor(topics));
  });

  it("keeps each topic's own colour where it fits, so a new topic leaves the others alone", () => {
    const apart = [topic(1, 0, 0, 30, 5), topic(2, 100, 0, 20, 1), topic(3, 0, 100, 10, 7)];
    const before = slotsFor(apart);
    expect([...before.values()]).toEqual([5, 1, 7]);
    const after = slotsFor([...apart, topic(4, 100, 100, 25, 3)]);
    for (const t of apart) expect(after.get(t.id)).toBe(before.get(t.id));
  });

  it("near neighbours keep their colours when one grows by a note or the sizes change order", () => {
    // A tight ring of touching topics round one in the middle, with the colours core kept for them,
    // two of which meet in one slot (0 and 10) and two a close pair (1 and 4).
    const ring: Placed[] = [topic(1, 0, 0, 40, 0)];
    const kept = [10, 1, 4, 2, 6, 3, 8, 7];
    kept.forEach((c, i) => {
      const a = (i / kept.length) * Math.PI * 2;
      ring.push(topic(i + 2, Math.cos(a) * 12.5, Math.sin(a) * 12.5, 30 - i, c));
    });
    const before = slotsFor(ring);
    apartWhereNear(ring, before);
    for (let k = 0; k < ring.length; k++) {
      // One note more: a little larger, and now larger than the topic before it.
      const grown = ring.map((t, i) =>
        i === k ? { ...t, notes: t.notes + 11, r: t.r * 1.02 } : t,
      );
      expect(slotsFor(grown), `topic ${k + 1} grew`).toEqual(before);
    }
    // Every size reversed.
    expect(slotsFor(ring.map((t) => ({ ...t, notes: 100 - t.notes })))).toEqual(before);
  });

  it("a kept colour that clashes with a near neighbour gives way, and only that one", () => {
    const a = topic(1, 0, 0, 20, 3);
    const b = topic(2, 12, 0, 30, 3);
    const c = topic(3, 200, 0, 10, 6);
    const s = slotsFor([a, b, c]);
    expect(s.get(1)).toBe(3);
    expect(alike(s.get(2) as number, 3)).toBe(false);
    expect(s.get(3)).toBe(6);
    expect(clashes(a, 3, b, 3)).toBe(true);
    expect(clashes(a, 3, c, 3)).toBe(false);
  });

  it("sub-topics take their own slots, apart where they touch", () => {
    const parent = topic(1, 0, 0, 100, 4);
    const subs = Array.from({ length: 5 }, (_, i) => ({
      ...topic(10 + i, i * 12, 0, 20),
      parent: 1,
    }));
    const s = slotsFor([parent, ...subs], 1);
    expect([...s.keys()].sort()).toEqual([10, 11, 12, 13, 14]);
    expect(new Set(s.values()).size).toBe(5);
    apartWhereNear(subs, s);
  });

  it("leaves loose notes and sub-topics out at the top level, and is the same each time", () => {
    const topics: Placed[] = [
      topic(1, 0, 0),
      { ...topic(2, 30, 0), kind: "group" },
      { ...topic(3, 0, 0), parent: 1 },
    ];
    expect([...slotsFor(topics).keys()]).toEqual([1]);
    expect(slotsFor(topics)).toEqual(slotsFor([...topics].reverse()));
  });
});

// The colours themselves, as styles.css has them: clearly apart for normal sight in both themes,
// and every pair a red-green colour-blind eye mixes up is in CLOSE.
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};
const rgb = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255);
const oklab = (c: number[]) => {
  const [r, g, b] = c.map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const diff = (a: number[], b: number[]) => {
  const x = oklab(a);
  const y = oklab(b);
  return 100 * Math.hypot(...x.map((v, i) => v - (y[i] as number)));
};
// Machado, Oliveira and Fernandes (2009), severity 1.
const DEUTAN = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];
const PROTAN = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];
const seen = (c: number[], m: number[][]) => {
  const l = c.map(lin);
  return m.map((row) => gam(row.reduce((t, k, i) => t + k * (l[i] as number), 0)));
};

describe("the topic colours in styles.css", () => {
  const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");
  const block = (start: string) => {
    const at = css.indexOf(start);
    const body = css.slice(at, css.indexOf("}", at));
    const get = (name: string) =>
      body.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1] as string;
    return {
      topics: Array.from({ length: SLOTS }, (_, i) => get(`--topic-${i}`)),
      agent: get("--agent"),
      loose: get("--graph-loose"),
    };
  };
  const themes = { light: block(":root {"), dark: block(':root[data-theme="dark"]') };

  for (const [name, t] of Object.entries(themes))
    it(`${name}: ten colours, clearly apart, and every pair a colour-blind eye mixes up kept apart`, () => {
      expect(t.topics.every(Boolean)).toBe(true);
      const c = t.topics.map(rgb);
      for (let i = 0; i < SLOTS; i++) {
        expect(diff(c[i] as number[], rgb(t.agent)), `${i} and agent blue`).toBeGreaterThan(13);
        expect(diff(c[i] as number[], rgb(t.loose)), `${i} and loose grey`).toBeGreaterThan(13);
        for (let j = 0; j < i; j++) {
          expect(diff(c[i] as number[], c[j] as number[]), `${j} and ${i}`).toBeGreaterThan(15);
          const cvd = Math.min(
            diff(seen(c[i] as number[], DEUTAN), seen(c[j] as number[], DEUTAN)),
            diff(seen(c[i] as number[], PROTAN), seen(c[j] as number[], PROTAN)),
          );
          if (cvd < 8) expect(CLOSE.has(`${j},${i}`), `${j},${i} mixed up`).toBe(true);
        }
      }
    });
});

describe("a colour used twice", () => {
  it("goes to topics far apart", () => {
    // Ten topics in a row and an eleventh just before the first (near it, not touching): it shares
    // with the tenth, at the far end, not with the first.
    const row = Array.from({ length: SLOTS }, (_, i) => topic(i + 1, i * 30, 0, 20));
    const s = slotsFor([...row, topic(SLOTS + 1, -30, 0, 20)]);
    expect(s.get(SLOTS + 1)).toBe(s.get(SLOTS));
  });
});
