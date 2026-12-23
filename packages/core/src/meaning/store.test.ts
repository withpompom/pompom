// The pieces' store (docs/search-by-meaning-plan.md, sections 6 and 8): a vector once per model by
// its text's hash, places by note within a generation bound to the model, the old generation
// answering until the new one is complete.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MeaningStore, quantise } from "./store.ts";

const temps: string[] = [];
const store = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-meaning-"));
  temps.push(d);
  return new MeaningStore(d);
};
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const vec = (x: number) => Float32Array.from({ length: 8 }, (_, i) => (i === 0 ? x : 0.1));
const piece = (hash: string, line = 1) => ({ hash, line, words: `words of ${hash}` });

describe("the pieces' store", () => {
  it("8 bits a number, within one step of the vector", () => {
    const v = Float32Array.from([0.5, -0.25, 0.01, -0.5]);
    const { q, scale } = quantise(v);
    for (const [i, x] of v.entries())
      expect(Math.abs((q[i] as number) * scale - x)).toBeLessThanOrEqual(scale);
  });

  it("reads a piece once per model, wherever it is; only pieces with vectors are found", () => {
    const s = store();
    const gen = s.readingGen("m/1");
    s.putNote(gen, "A.md", "ta", [piece("h1"), piece("h2", 5)]);
    s.putNote(gen, "B.md", "tb", [piece("h1")]);
    expect(s.unread("m/1", ["h1", "h2", "h1"])).toEqual(["h1", "h2"]);
    s.putVec("m/1", "h1", vec(1));
    expect(s.unread("m/1", ["h1", "h2"])).toEqual(["h2"]);
    expect(s.unread("m/2", ["h1"])).toEqual(["h1"]);
    expect([...s.readPieces(gen)].map((p) => `${p.path}#${p.idx}`)).toEqual(["A.md#0", "B.md#0"]);
    // The note's text hash comes with the place, in one read (Codex recheck).
    expect(s.place(gen, "A.md", 1)).toEqual({
      hash: "h2",
      line: 5,
      words: "words of h2",
      noteHash: "ta",
    });
    expect(s.noteHash(gen, "A.md")).toBe("ta");
  });

  it("a rename reads nothing; an edit replaces the note's places; tidy lets unused vectors go", () => {
    const s = store();
    const gen = s.readingGen("m/1");
    s.putNote(gen, "A.md", "ta", [piece("h1")]);
    s.putVec("m/1", "h1", vec(1));
    s.renameNote(gen, "A.md", "Z.md");
    expect(s.paths(gen)).toEqual(["Z.md"]);
    expect(s.unread("m/1", ["h1"])).toEqual([]);
    s.putNote(gen, "Z.md", "tz", [piece("h3")]);
    s.tidy("m/1");
    expect(s.unread("m/1", ["h1"])).toEqual(["h1"]);
    s.removeNote(gen, "Z.md");
    expect(s.paths(gen)).toEqual([]);
  });

  it("a new model reads beside the old, which answers until the new one is complete", () => {
    const s = store();
    expect(s.answeringGen()).toBeUndefined();
    const old = s.readingGen("m/1");
    expect(s.answeringGen()).toEqual({ gen: old, model: "m/1", complete: false });
    s.complete(old);
    const next = s.readingGen("m/2");
    expect(next).not.toBe(old);
    expect(s.readingGen("m/2")).toBe(next);
    s.putNote(next, "A.md", "ta", [piece("h1")]);
    expect(s.answeringGen()).toEqual({ gen: old, model: "m/1", complete: true });
    s.putNote(old, "A.md", "ta", [piece("h1")]);
    s.putVec("m/1", "h1", vec(1));
    s.complete(next);
    expect(s.answeringGen()).toEqual({ gen: next, model: "m/2", complete: true });
    expect(s.paths(old)).toEqual([]);
    expect(s.unread("m/1", ["h1"])).toEqual(["h1"]);
  });
});

describe("filing by meaning's passages (docs/filing-meaning-plan.md, section 2.2)", () => {
  it("keeps a passage's pieces in order by its words' hash, apart from the notes' vectors", () => {
    const s = store();
    const gen = s.readingGen("m/1");
    s.putNote(gen, "A.md", "ta", [piece("h1")]);
    s.putVec("m/1", "h1", vec(1));
    expect(s.unreadPassages("m/1", ["p1", "p2", "p1"])).toEqual(["p1", "p2"]);
    s.putPassage("m/1", "p1", [vec(0.5), vec(-0.5)]);
    const got = s.passageVecs("m/1", "p1");
    expect(got?.length).toBe(2);
    expect((got?.[0]?.q[0] ?? 0) > 0 && (got?.[1]?.q[0] ?? 0) < 0).toBe(true);
    expect(s.passageVecs("m/2", "p1")).toBeUndefined();
    expect(s.unreadPassages("m/1", ["p1", "p2"])).toEqual(["p2"]);
    // Tidying the notes' vectors leaves the passages' alone, and the reverse.
    s.tidy("m/1");
    expect(s.passageVecs("m/1", "p1")?.length).toBe(2);
    s.putPassage("m/1", "p2", [vec(1)]);
    s.keepPassages("m/1", ["p2"]);
    expect(s.passageVecs("m/1", "p1")).toBeUndefined();
    expect(s.passageVecs("m/1", "p2")?.length).toBe(1);
    expect(s.vecByHash("m/1", "h1")).toBeDefined();
    // Written again with fewer pieces: no piece of the old one is left.
    s.putPassage("m/1", "p2", [vec(1), vec(1), vec(1)]);
    s.putPassage("m/1", "p2", [vec(1)]);
    expect(s.passageVecs("m/1", "p2")?.length).toBe(1);
  });

  it("a new model's complete reading lets the old model's passages go", () => {
    const s = store();
    s.readingGen("m/1");
    s.putPassage("m/1", "p1", [vec(1)]);
    const g2 = s.readingGen("m/2");
    s.putPassage("m/2", "p1", [vec(1)]);
    s.complete(g2);
    expect(s.passageVecs("m/1", "p1")).toBeUndefined();
    expect(s.passageVecs("m/2", "p1")?.length).toBe(1);
  });
});

describe("the store's revision, for filing by meaning's kept verdicts", () => {
  it("moves when a note is put, renamed or removed, a piece read, or a generation completed", () => {
    const s = store();
    const gen = s.readingGen("m/1");
    const seen = [s.revision()];
    s.putNote(gen, "A.md", "ta", [piece("h1")]);
    seen.push(s.revision());
    s.putVec("m/1", "h1", vec(1));
    seen.push(s.revision());
    s.renameNote(gen, "A.md", "B.md");
    seen.push(s.revision());
    s.removeNote(gen, "B.md");
    seen.push(s.revision());
    s.complete(gen);
    seen.push(s.revision());
    for (let i = 1; i < seen.length; i++)
      expect(seen[i] as number).toBeGreaterThan(seen[i - 1] as number);
    // A passage's vectors are not what the finder answers from.
    const before = s.revision();
    s.putPassage("m/1", "p1", [vec(1)]);
    expect(s.revision()).toBe(before);
  });
});
