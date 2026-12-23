// Search by meaning's two workers (docs/search-by-meaning-plan.md, section 8), with the small fake
// model: the model's worker reads the vault into `meaning.db` and turns a search into numbers; the
// finder's answers with each note's best piece, its words and line, and follows the reader.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { endWorker, watchLoaded } from "@pompom/core";
import { afterAll, describe, expect, it } from "vitest";
import type { MeaningFinderMessage } from "./meaning-finder.ts";
import type { MeaningMessage } from "./meaning-worker.ts";

const temps: string[] = [];
const workers: Worker[] = [];
afterAll(async () => {
  for (const w of workers) await endWorker(w);
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (n: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-meaning-${n}-`));
  temps.push(d);
  return d;
};
// Generous: on the Windows runner a worker's first start (its TypeScript read through the loader)
// takes most of 15 seconds, and once took longer (a-graph-webgl, 12 November 2026).
const next = <M extends { type: string }>(w: Worker, ok: (m: M) => boolean, ms = 60_000) =>
  new Promise<M>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timed out")), ms);
    const on = (m: M) => {
      if (m.type === "error") {
        clearTimeout(t);
        w.off("message", on);
        reject(new Error((m as unknown as { message: string }).message));
      } else if (ok(m)) {
        clearTimeout(t);
        w.off("message", on);
        resolve(m);
      }
    };
    w.on("message", on);
  });

describe("search by meaning's workers", () => {
  it("read the vault, turn a search into numbers, and find the note by its best piece", async () => {
    const vault = tmp("vault");
    const cacheDir = tmp("cache");
    mkdirSync(join(vault, "Notes"), { recursive: true });
    writeFileSync(
      join(vault, "Notes/Gripper.md"),
      "# Gripper\n\nThe fingers slip on glass.\n\n## Bread\n\nSourdough starter needs flour.\n",
    );
    writeFileSync(join(vault, "Notes/Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    // Watched from creation, as the server's hosts do: endWorker then stops a worker that has
    // spoken at once, instead of waiting for a message that never comes (Windows run 1 Dec).
    const model = watchLoaded(
      new Worker(new URL("./meaning-worker.ts", import.meta.url), {
        workerData: { vaultRoot: vault, cacheDir, modelDir: tmp("model"), testModel: true },
      }),
    );
    workers.push(model);
    const up = await next<MeaningMessage>(model, (m) => m.type === "ready");
    const reader = (up as { model: string }).model;
    model.postMessage({ type: "changed", paths: "all" });
    await next<MeaningMessage>(model, (m) => m.type === "idle");

    const finder = watchLoaded(
      new Worker(new URL("./meaning-finder.ts", import.meta.url), {
        workerData: { cacheDir },
      }),
    );
    workers.push(finder);
    const ready = await next<MeaningFinderMessage>(finder, (m) => m.type === "ready");
    expect(ready).toMatchObject({ pieces: 3, complete: true });

    model.postMessage({ type: "ask", id: 1, tab: "t", text: "sourdough flour" });
    const asked = await next<MeaningMessage>(model, (m) => m.type === "asked" && m.id === 1);
    const vector = (asked as { vector: Float32Array }).vector;
    finder.postMessage({ type: "find", id: 2, vector, limit: 5, model: reader });
    const found = await next<MeaningFinderMessage>(finder, (m) => m.type === "found" && m.id === 2);
    expect((found as { found: { path: string; words: string; line: number }[] }).found[0]).toEqual(
      expect.objectContaining({
        path: "Notes/Gripper.md",
        words: "Sourdough starter needs flour.",
        line: 7,
      }),
    );
    // A search made by another reader is not compared with these vectors (section 6).
    finder.postMessage({ type: "find", id: 3, vector, limit: 5, model: "another/1" });
    const other = await next<MeaningFinderMessage>(finder, (m) => m.type === "found" && m.id === 3);
    expect(other).toMatchObject({ found: [], other: true });
  }, 180_000);
});
