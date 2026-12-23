// Search by meaning without a server (docs/search-by-meaning-plan.md, sections 6, 8 and 9): a row
// shows only the piece that matched, never another cut into its place since; a search made by
// another model than the one that read the notes is not compared; nothing read is said as such.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { finderFrom, meaningStatusHere, placed, searchHere } from "./here.ts";
import { MeaningStore } from "./store.ts";

const temps: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-meaning-here-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const unit = (i: number) => Float32Array.from({ length: 8 }, (_, d) => (d === i ? 1 : 0));
const piece = (hash: string, line: number) => ({ hash, line, words: `words of ${hash}` });

/** An embedder that maps each known word to one axis. */
const fake = (reader: string) => async () => ({
  reader,
  count: (t: string) => t.split(/\s+/).length,
  embed: async (texts: string[]) => texts.map((t) => unit(t.includes("tea") ? 0 : 1)),
  close: async () => {},
});

describe("a search with no server", () => {
  it("says nothing has been read, then finds by meaning with the model that read the notes", async () => {
    const dir = tmp();
    expect(await searchHere(dir, "tea", fake("m/1"), 5)).toEqual({ state: "unread" });
    const s = new MeaningStore(dir);
    const gen = s.readingGen("m/1");
    s.putNote(gen, "Tea.md", "t", [piece("h-tea", 3)]);
    s.putNote(gen, "Bread.md", "b", [piece("h-bread", 3)]);
    s.putVec("m/1", "h-tea", unit(0));
    s.putVec("m/1", "h-bread", unit(1));
    s.complete(gen);
    s.close();
    const r = await searchHere(dir, "green tea", fake("m/1"), 5);
    expect(r.state).toBe("ready");
    if (r.state === "ready") {
      expect(r.found[0]).toMatchObject({ path: "Tea.md", line: 3, words: "words of h-tea" });
      expect(r.complete).toBe(true);
    }
    // Another model's numbers are not compared with these.
    expect(await searchHere(dir, "tea", fake("m/2"), 5)).toEqual({ state: "other model" });
    expect(meaningStatusHere(dir, tmp(), join(tmp(), "none"))).toMatchObject({
      pieces: 2,
      complete: true,
      model: "missing",
    });
  });

  it("leaves out a row whose place now holds another piece, cut after an edit", () => {
    const dir = tmp();
    const s = new MeaningStore(dir);
    const gen = s.readingGen("m/1");
    s.putNote(gen, "Tea.md", "t1", [piece("h-a", 1), piece("h-b", 5)]);
    s.putVec("m/1", "h-a", unit(0));
    s.putVec("m/1", "h-b", unit(1));
    const a = finderFrom(s);
    const hits = a.finder?.find(unit(1), 5) ?? [];
    expect(placed(s, a.gen, hits, a.hashes)[0]).toMatchObject({ line: 5, words: "words of h-b" });
    // A paragraph inserted at the top: place 1 now holds h-a, whose vector the finder has at 0.
    s.putNote(gen, "Tea.md", "t2", [piece("h-new", 1), piece("h-a", 3), piece("h-b", 7)]);
    expect(placed(s, a.gen, hits, a.hashes)).toEqual([]);
    s.close();
  });
});
