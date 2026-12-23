// Related notes moving to search's pieces in the server (docs/search-by-meaning-plan.md, step 9c):
// the meaning worker writes Related's rows and tells Related's finder; once they cover the vault the
// lists come from them, Related's own reader is no longer started (part 8), its status needs no
// e5-small file (part 6); and when search's model is removed Related reads with e5-small again
// (part 7).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  BGE_M3,
  endWorker,
  isPiecesReader,
  piecesReader,
  quantiseRelated as quantise,
  relatedFakeModel,
  VectorStore,
  watchLoaded,
} from "@pompom/core";
import { afterAll, describe, expect, it } from "vitest";
import { MeaningHost } from "./meaning-host.ts";
import { ReadersTurns } from "./readers-turns.ts";
import { RelatedHost } from "./related-host.ts";

const temps: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const c of closers) await c();
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (n: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-related-move-${n}-`));
  temps.push(d);
  return d;
};
const TOPICS: Record<string, string[]> = {
  gripper: ["gripper", "fingers", "torque", "servo", "grip", "slip", "pads", "load"],
  bread: ["sourdough", "flour", "starter", "proof", "oven", "crust", "dough", "bake"],
  tea: ["tea", "oolong", "brew", "leaves", "teapot", "steep", "gongfu", "cup"],
  garden: ["garden", "tomatoes", "soil", "compost", "seedlings", "water", "beds", "weeds"],
};
const until = async (ok: () => boolean | Promise<boolean>, ms = 60_000) => {
  const t = Date.now();
  while (!(await ok())) {
    if (Date.now() - t > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};
const active = (cacheDir: string) => {
  try {
    const s = new VectorStore(cacheDir, { readonly: true });
    try {
      const a = s.activeGen();
      return a && { ...a, notes: s.count(a.gen) };
    } finally {
      s.close();
    }
  } catch {
    return undefined;
  }
};

describe("Related notes moving to search's pieces (step 9c)", () => {
  it("switches once covered, starts no reader of its own after, and goes back when the model is removed", async () => {
    const vault = tmp("vault");
    for (const [topic, w] of Object.entries(TOPICS))
      for (let i = 0; i < 9; i++) {
        mkdirSync(join(vault, topic), { recursive: true });
        const pick = (k: number) => w[(i * 3 + k) % w.length];
        writeFileSync(
          join(vault, topic, `${i}.md`),
          `# ${topic} ${i}\n\nThe ${pick(0)} and the ${pick(1)} with ${pick(2)}.\n\nThe ${pick(3)} ${pick(4)} after ${pick(5)}.\n`,
        );
      }
    const cacheDir = tmp("cache");
    const machineRoot = tmp("machine");
    const errors: string[] = [];
    const log = (line: string) => errors.push(line);
    const turns = new ReadersTurns();
    let meaning: MeaningHost | undefined;
    const related = new RelatedHost({
      vaultRoot: vault,
      cacheDir,
      modelDir: tmp("e5"),
      writing: () => false,
      testModel: true,
      turns,
      log,
      meaningOn: () => meaning?.here() ?? false,
    });
    meaning = new MeaningHost({
      vaultRoot: vault,
      cacheDir,
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
      idleMs: 300,
      turns,
      log,
      related: {
        event: (e) => related.fromMeaning(e),
        removed: () => related.meaningRemoved(),
        ready: () => related.meaningReady(),
      },
    });
    const m = meaning;
    closers.push(
      () => related.close(),
      () => m.close(),
    );
    related.changed("all");
    m.changed("all");
    await until(() => {
      if (errors.length) throw new Error(errors.join("\n"));
      return isPiecesReader(active(cacheDir)?.reader ?? "") && related.status().notes === 36;
    });
    expect(active(cacheDir)?.notes).toBe(36);
    // The lists come from the rows made from pieces. The finder takes up the new rows a moment
    // after they are on disk (its "complete" message); until then a note reads as "unread", which
    // a loaded Mac showed (Stream A's runs, 24 and 26 November 2026). Wait for it, then check.
    let found = await related.find("tea/0.md", []);
    await until(async () => {
      found = await related.find("tea/0.md", []);
      return found.state !== "unread";
    });
    expect(found.state).toBe("ready");
    expect(found.related.every((r) => r.path.startsWith("tea/"))).toBe(true);
    expect(related.status().model).toBe("here");
    // Neither status names a note (part 9).
    for (const s of [related.status(), m.status()])
      for (const t of Object.keys(TOPICS)) expect(JSON.stringify(s)).not.toContain(`${t}/`);

    // A change after the switch: read by search's worker, and Related starts no reader (part 8).
    await until(() => related.testLive === 0);
    writeFileSync(join(vault, "tea/0.md"), "# tea 0\n\nThe gongfu teapot and oolong leaves.\n");
    related.changed(["tea/0.md"]);
    m.changed(["tea/0.md"]);
    await new Promise((r) => setTimeout(r, 300));
    expect(related.testLive).toBe(0);
    await until(() => {
      const s = new VectorStore(cacheDir, { readonly: true });
      try {
        const a = s.activeGen();
        return !!a && s.note(a.gen, "tea/0.md")?.passages[0]?.preview.includes("gongfu") === true;
      } finally {
        s.close();
      }
    });

    // The model removed: the generation made from pieces goes, and e5-small reads again (part 7).
    await m.remove();
    await until(() => {
      const a = active(cacheDir);
      return !!a && !isPiecesReader(a.reader) && a.notes === 36;
    });
    expect(errors).toEqual([]);
  }, 120_000);

  it("goes back before the switch too: a partial generation made from pieces goes when search's model is not here", async () => {
    const vault = tmp("vault-b");
    mkdirSync(join(vault, "tea"), { recursive: true });
    for (let i = 0; i < 3; i++)
      writeFileSync(join(vault, "tea", `${i}.md`), `# tea ${i}\n\nOolong leaves in the teapot.\n`);
    const cacheDir = tmp("cache-b");
    const store = new VectorStore(cacheDir);
    store.readingGen(piecesReader("m"), BGE_M3.dim);
    store.close();
    const errors: string[] = [];
    const related = new RelatedHost({
      vaultRoot: vault,
      cacheDir,
      modelDir: tmp("e5-b"),
      writing: () => false,
      testModel: true,
      log: (l) => errors.push(l),
      meaningOn: () => false,
    });
    closers.push(() => related.close());
    related.changed("all");
    await until(() => {
      const s = new VectorStore(cacheDir, { readonly: true });
      try {
        return !s.readers().some(isPiecesReader) && s.activeGen() !== undefined;
      } finally {
        s.close();
      }
    });
    expect(errors).toEqual([]);
  }, 60_000);

  it("Related's own reader does not start on a vault that has moved", async () => {
    const cacheDir = tmp("cache-c");
    const store = new VectorStore(cacheDir);
    const reader = piecesReader("m");
    store.complete(store.readingGen(reader, BGE_M3.dim));
    store.close();
    const w = watchLoaded(
      new Worker(new URL("./related-worker.ts", import.meta.url), {
        workerData: { vaultRoot: tmp("vault-c"), cacheDir, modelDir: tmp("e5-c"), testModel: true },
      }),
    );
    try {
      const m = await new Promise<{ type: string; reader?: string }>((resolve) =>
        w.on("message", (x: { type: string }) => {
          if (x.type !== "ready") resolve(x);
        }),
      );
      expect(m).toEqual({ type: "moved", reader });
    } finally {
      await endWorker(w);
    }
  }, 60_000);
});

/** A complete generation made from pieces holding one row, e5-small's going as at the switch. */
function movedCache(cacheDir: string) {
  const store = new VectorStore(cacheDir);
  const gen = store.readingGen(piecesReader("m"), BGE_M3.dim);
  const { q, scale } = quantise(new Float32Array(BGE_M3.dim).map((_, d) => Math.sin(d)));
  store.putNote(gen, { path: "tea/0.md", textHash: "h", passages: [], q, scale });
  store.complete(gen, { otherReaders: true });
  store.close();
}

describe("Codex's review of 9c", () => {
  it("catches the finder up when search's worker starts, after one died before saying the switch", async () => {
    const cacheDir = tmp("cache-d");
    const e5 = new VectorStore(cacheDir);
    e5.complete(e5.readingGen(relatedFakeModel().reader));
    e5.close();
    const related = new RelatedHost({
      vaultRoot: tmp("vault-d"),
      cacheDir,
      modelDir: tmp("e5-d"),
      writing: () => false,
      meaningOn: () => true,
    });
    closers.push(() => related.close());
    expect((await related.find("tea/0.md", [])).state).toBe("unread");
    // Committed by a worker that died before posting "complete".
    movedCache(cacheDir);
    related.meaningReady();
    await until(async () => (await related.find("tea/0.md", [])).state !== "unread", 5000);
  }, 30_000);

  it("lets a going back go when bge-m3 is got again with no e5-small file to read with", async () => {
    const cacheDir = tmp("cache-e");
    movedCache(cacheDir);
    let on = true;
    const related = new RelatedHost({
      vaultRoot: tmp("vault-e"),
      cacheDir,
      modelDir: tmp("e5-e"),
      writing: () => false,
      meaningOn: () => on,
    });
    closers.push(() => related.close());
    await until(async () => (await related.find("tea/0.md", [])).state !== "unread", 5000);
    // Removed: the list is empty, and no reader can drop the generation (no e5-small file).
    on = false;
    related.meaningRemoved();
    expect((await related.find("tea/0.md", [])).state).toBe("unread");
    // Got again: search's worker starts and the generation made from pieces answers again.
    on = true;
    related.meaningReady();
    await until(async () => (await related.find("tea/0.md", [])).state !== "unread", 5000);
    related.changed(["tea/0.md"]);
    expect(related.testLive).toBe(0);
  }, 30_000);
});
