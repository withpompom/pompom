// The Graph's print worker in a bundle (graph/print/thread.ts): a worker starts afresh for every
// printout, so all it loads is paid on each one. Reaching Pompom's own folders through files/tree.ts
// once pulled the whole search index, the Markdown parser, KaTeX and the spell checker into it
// (3.7 MB, 11 November 2026); it holds only the layout and the page's writing.
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

// Built here with the bundle's own settings for a worker (scripts/bundle/build.ts): keep them alike.
it("keeps the print worker to the layout and the page: no index, parser or spell checker", async () => {
  const r = await build({
    entryPoints: [join(ROOT, "packages/core/src/graph/print/print-worker.ts")],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    target: "node24",
    format: "esm",
    conditions: ["source"],
    external: ["better-sqlite3", "onnxruntime-node"],
    logLevel: "silent",
  });
  const inputs = Object.keys(r.metafile.inputs);
  for (const heavy of ["search/store.ts", "markdown/parse.ts", "spell/check.ts", "katex"])
    expect(inputs.filter((f) => f.includes(heavy))).toEqual([]);
  // About 1.1 MB now (most of it the pinyin dictionary and the fonts); 3.7 MB before.
  const bytes = r.outputFiles.reduce((n, f) => n + f.contents.byteLength, 0);
  expect(bytes).toBeLessThan(1.6e6);
}, 60_000);
