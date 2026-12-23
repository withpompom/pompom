import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { arbNote, KINDS, type Kind } from "./note.ts";
import { snapPos } from "./steps.ts";

const options = { seed: 261126, numRuns: 60 };
const offset = (text: string, p: { line: number; ch: number }) => {
  const lines = text.split(/\r?\n/);
  return (
    lines.slice(0, p.line - 1).reduce((n, s) => n + s.length + (text.includes("\r\n") ? 2 : 1), 0) +
    p.ch
  );
};

describe("arbNote", () => {
  test("keeps byte budgets, ordered real block ranges and consistent line endings", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4096 }), fc.boolean(), (maxBytes, crlf) => {
        for (const note of fc.sample(arbNote({ maxBytes, crlf }), { seed: maxBytes, numRuns: 3 })) {
          expect(Buffer.byteLength(note.text)).toBeLessThanOrEqual(maxBytes);
          expect(note.crlf).toBe(crlf);
          expect(
            crlf ? note.text.replaceAll("\r\n", "").includes("\n") : note.text.includes("\r"),
          ).toBe(false);
          let end = 0;
          for (const block of note.blocks) {
            expect(snapPos(note.text, block.from)).toEqual(block.from);
            expect(snapPos(note.text, block.to)).toEqual(block.to);
            const from = offset(note.text, block.from);
            const to = offset(note.text, block.to);
            expect(from).toBeGreaterThanOrEqual(end);
            expect(to).toBeGreaterThan(from);
            end = to;
          }
          expect(new Set(note.pictures.map((p) => p.name)).size).toBe(note.pictures.length);
          expect(note.pictures.every((p) => p.width > 0 && p.height > 0)).toBe(true);
        }
      }),
      options,
    );
  });

  test("every requested kind appears within a bounded seeded draw", () => {
    const seen = new Set<Kind>();
    for (const note of fc.sample(arbNote(), { seed: 261126, numRuns: 180 })) {
      for (const b of note.blocks) seen.add(b.kind);
    }
    expect([...seen].sort()).toEqual([...KINDS].sort());
    for (const kind of KINDS) {
      const notes = fc.sample(arbNote({ kinds: [kind], pictures: { min: 2, max: 2 } }), {
        seed: 7,
        numRuns: 5,
      });
      expect(notes.some((n) => n.blocks.some((b) => b.kind === kind))).toBe(true);
      expect(notes.every((n) => n.blocks.every((b) => b.kind === kind))).toBe(true);
    }
  });

  test("English, Chinese and mixed prose are reachable, with real picture bounds", () => {
    for (const lang of ["en", "zh", "mixed"] as const) {
      const notes = fc.sample(
        arbNote({ lang, kinds: ["paragraph"], pictures: { min: 4, max: 4 } }),
        { seed: 42, numRuns: 20 },
      );
      expect(notes.every((n) => n.pictures.length === 4)).toBe(true);
      expect(notes.some((n) => /[a-z]/.test(n.text))).toBe(lang !== "zh");
      expect(notes.some((n) => /\p{Script=Han}/u.test(n.text))).toBe(lang !== "en");
    }
  });

  test("properties stay at the start, albums have consecutive pictures and budgets never cut syntax", () => {
    for (const n of fc.sample(
      arbNote({ kinds: ["properties", "album"], pictures: { min: 2, max: 2 } }),
      { seed: 91, numRuns: 30 },
    )) {
      const props = n.blocks.filter((b) => b.kind === "properties");
      expect(props.length).toBeLessThanOrEqual(1);
      expect(props.every((b) => b.from.line === 1)).toBe(true);
      for (const b of n.blocks.filter((b) => b.kind === "album")) {
        const source = n.text.slice(offset(n.text, b.from), offset(n.text, b.to));
        expect(
          source.split(/\r?\n/).filter((l) => l.startsWith("![[")).length,
        ).toBeGreaterThanOrEqual(2);
      }
    }
    expect(fc.sample(arbNote({ maxBytes: 0 }), 1)[0]?.text).toBe("");
    expect(() => arbNote({ maxBytes: -1 })).toThrow();
    expect(() => arbNote({ pictures: { min: 3, max: 1 } })).toThrow();
  });
});

test("catalogue BOMs reach the file start and a leading rule cannot open YAML", () => {
  const notes = fc.sample(arbNote({ kinds: ["paragraph"], lang: "en" }), {
    seed: 813,
    numRuns: 80,
  });
  expect(notes.some((n) => n.text.startsWith("\uFEFF"))).toBe(true);
  for (const note of fc.sample(arbNote({ kinds: ["rule"] }), { seed: 14, numRuns: 30 })) {
    if (note.text) expect(/^\r?\n/.test(note.text.replace(/^\uFEFF/, ""))).toBe(true);
  }
});
