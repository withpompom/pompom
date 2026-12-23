import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { type ReaderEvent, RelatedReader, readable } from "./reader.ts";
import { VectorStore } from "./store.ts";
import { fakeModel } from "./testing.ts";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-reader-${name}-`));
  temps.push(d);
  return d;
};

function setUp() {
  const root = tmp("vault");
  const put = (p: string, text: string) => {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  for (let i = 0; i < 34; i++)
    put(`Topics/Note ${i}.md`, `# Note ${i}\n\nWords about subject ${i % 5} and more ${i}.\n`);
  put("Daily/2026-10-26.md", "A day's words.\n");
  put(".pompom-trash/Old.md", "Gone words.\n");
  put("Pictures/cat.png", "not text");
  const cache = tmp("cache");
  return { root, put, cache, vault: new Vault(root) };
}

describe("the reader (docs/related-notes-plan.md, section 5)", () => {
  it("reads Markdown notes only: not daily notes, not hidden folders", () => {
    expect(readable("Topics/A.md")).toBe(true);
    expect(readable("Daily/2026-10-26.md")).toBe(false);
    expect(readable(".trash/A.md")).toBe(false);
    expect(readable("Pictures/cat.png")).toBe(false);
  });

  it("reads the vault, works out its stats from 30 notes, and completes its generation", async () => {
    const { vault, cache } = setUp();
    const store = new VectorStore(cache);
    const events: ReaderEvent[] = [];
    const r = new RelatedReader({
      vault,
      store,
      embedder: fakeModel(),
      post: (e) => events.push(e),
    });
    await r.queueAll();
    expect(events.filter((e) => e.type === "vector")).toHaveLength(34);
    expect(events.some((e) => e.type === "stats")).toBe(true);
    expect(events.at(-1)).toEqual({ type: "complete", gen: r.gen });
    expect(store.activeGen()?.gen).toBe(r.gen);
    expect(store.count(r.gen)).toBe(34);
  });

  it("after a change, reads only that note; a note removed goes", async () => {
    const { vault, cache, put, root } = setUp();
    const store = new VectorStore(cache);
    const model = fakeModel();
    const events: ReaderEvent[] = [];
    const r = new RelatedReader({ vault, store, embedder: model, post: (e) => events.push(e) });
    await r.queueAll();
    events.length = 0;
    const before = model.texts;
    put("Topics/Note 3.md", "# Note 3\n\nWords about subject 3 and more 3.\n\nA new paragraph.\n");
    unlinkSync(join(root, "Topics/Note 4.md"));
    await r.queue(["Topics/Note 3.md", "Topics/Note 4.md", "Topics/Note 5.md"]);
    expect(events.map((e) => [e.type, "path" in e ? e.path : ""])).toEqual([
      ["vector", "Topics/Note 3.md"],
      ["gone", "Topics/Note 4.md"],
    ]);
    expect(model.texts - before).toBe(1);
  });

  it("at a new start, reads again only what changed while it was stopped", async () => {
    const { vault, cache, put } = setUp();
    const store = new VectorStore(cache);
    await new RelatedReader({ vault, store, embedder: fakeModel() }).queueAll();
    put("Topics/Note 7.md", "# Note 7\n\nChanged while Pompom was not running.\n");
    const model = fakeModel();
    const events: ReaderEvent[] = [];
    const again = new RelatedReader({ vault, store, embedder: model, post: (e) => events.push(e) });
    await again.queueAll();
    expect(
      events.filter((e) => e.type === "vector").map((e) => (e as { path: string }).path),
    ).toEqual(["Topics/Note 7.md"]);
    expect(model.texts).toBe(1);
  });

  it("waits between batches while the user is writing", async () => {
    const { vault, cache } = setUp();
    const store = new VectorStore(cache);
    let writing = true;
    setTimeout(() => {
      writing = false;
    }, 300);
    const t = Date.now();
    await new RelatedReader({ vault, store, embedder: fakeModel(), writing: () => writing }).queue([
      "Topics/Note 1.md",
    ]);
    expect(Date.now() - t).toBeGreaterThanOrEqual(1900);
  });

  it("a new reader's version reads into a new generation while the old one keeps answering", async () => {
    const { vault, cache } = setUp();
    const store = new VectorStore(cache);
    const first = new RelatedReader({ vault, store, embedder: fakeModel() });
    await first.queueAll();
    const newer = new RelatedReader({
      vault,
      store,
      embedder: { ...fakeModel(), reader: "fake-2" },
    });
    expect(newer.gen).not.toBe(first.gen);
    expect(store.activeGen()?.gen).toBe(first.gen);
    await newer.queueAll();
    expect(store.activeGen()?.gen).toBe(newer.gen);
  });
});
