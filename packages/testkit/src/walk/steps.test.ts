import fc from "fast-check";
import { expect, test } from "vitest";
import { arbNote } from "./note.ts";
import { arbSteps, arbStepsFree, KEYS, STEP_KINDS, snapPos } from "./steps.ts";

const config = { seed: 261126, numRuns: 70 };
test("snapPos is clamped, grapheme-safe and idempotent, including CRLF", () => {
  const doc = "中文👩🏽‍💻e\u0301\r\n👨‍👩‍👧\r\n";
  fc.assert(
    fc.property(fc.integer(), fc.integer(), (line, ch) => {
      const p = snapPos(doc, { line, ch });
      expect(snapPos(doc, p)).toEqual(p);
      const text = doc.split("\r\n")[p.line - 1] as string;
      const boundaries = [
        0,
        ...[...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(
          (s) => s.index + s.segment.length,
        ),
      ];
      expect(boundaries).toContain(p.ch);
    }),
    config,
  );
  expect(snapPos(doc, { line: 1, ch: 4 })).toEqual({ line: 1, ch: 2 });
  expect(snapPos(doc, { line: 1, ch: 10 })).toEqual({ line: 1, ch: 9 });
  expect(snapPos("", { line: -1, ch: 30 })).toEqual({ line: 1, ch: 0 });
  expect(snapPos(doc, { line: Number.NaN, ch: Number.POSITIVE_INFINITY })).toEqual({
    line: 1,
    ch: 11,
  });
});

test("both step generators keep the seam and requested kinds, including IME", () => {
  fc.assert(
    fc.property(arbNote({ maxBytes: 1024 }), (note) => {
      for (const arbitrary of [arbSteps(note, { max: 12 }), arbStepsFree({ max: 12 })]) {
        for (const steps of fc.sample(arbitrary, { seed: 17, numRuns: 5 })) {
          expect(steps.length).toBeLessThanOrEqual(12);
          for (const s of steps) {
            expect(Number.isInteger(s.line) && s.line >= 1).toBe(true);
            if (s.kind === "ime") {
              expect(s.composing.length).toBeGreaterThan(0);
              expect(s.commit.length).toBeGreaterThan(0);
            }
            if (s.kind === "key") expect(KEYS).toContain(s.key);
            if (s.kind === "lineStart") expect(s).not.toHaveProperty("at");
          }
        }
      }
      for (const steps of fc.sample(arbSteps(note), { seed: 18, numRuns: 2 })) {
        for (const s of steps) {
          if ("at" in s && s.at) expect(snapPos(note.text, s.at)).toEqual(s.at);
          if (s.kind === "select") {
            expect(snapPos(note.text, s.anchor)).toEqual(s.anchor);
            expect(snapPos(note.text, s.head)).toEqual(s.head);
          }
        }
      }
    }),
    { ...config, numRuns: 20 },
  );
  for (const kind of STEP_KINDS) {
    const steps = fc.sample(arbStepsFree({ kinds: [kind] }), { seed: 71, numRuns: 15 }).flat();
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((s) => s.kind === kind)).toBe(true);
  }
  expect(fc.sample(arbStepsFree({ max: 0 }), 1)).toEqual([[]]);
  expect(() => arbStepsFree({ max: -1 })).toThrow();
});

test("arbStepsFree lands a good share of snapped positions mid-note, not at the last line's end (Claude review)", () => {
  const doc = Array.from({ length: 20 }, (_, i) => `line ${i + 1} with some words in it here`).join(
    "\n",
  );
  const last = 20;
  let all = 0;
  let inside = 0;
  for (const steps of fc.sample(arbStepsFree({ max: 10 }), {
    seed: 261129,
    numRuns: 80,
  }))
    for (const s of steps)
      if ("at" in s && s.at) {
        const p = snapPos(doc, s.at);
        all++;
        const len = (doc.split("\n")[p.line - 1] as string).length;
        if (p.line !== last && p.ch !== len) inside++;
      }
  expect(all).toBeGreaterThan(50);
  // Uniform numbers up to 4096 lines and 100 KB columns gave 0.2% here.
  expect(inside / all).toBeGreaterThan(0.2);
});
