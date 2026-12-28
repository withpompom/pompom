// The clipper's page reader as an installed Pompom has it: extract.ts, the process it starts and the
// guard, bundled as scripts/bundle/build.ts bundles them, with no packages beside them. From source
// a missing file or a refused module can hide behind the folder of installed packages.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, test } from "vitest";

const CAPTURE = join(import.meta.dirname, "../packages/core/src/capture");
let lib = "";
let extract: typeof import("../packages/core/src/capture/extract.ts").extract;

beforeAll(async () => {
  lib = realpathSync(mkdtempSync(join(tmpdir(), "pompom-clip-bundled-")));
  await build({
    entryPoints: {
      extract: join(CAPTURE, "extract.ts"),
      "extract-worker": join(CAPTURE, "extract-worker.ts"),
      guard: join(CAPTURE, "pdf/guard.ts"),
    },
    outdir: lib,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    conditions: ["source"],
    external: ["pdfjs-dist", "@napi-rs/canvas"],
    minify: true,
    keepNames: true,
    define: { __POMPOM_BUNDLE__: JSON.stringify({ version: "0.0.0" }) },
    banner: {
      js: 'import { createRequire as __pompomRequire } from "node:module"; const require = __pompomRequire(import.meta.url);',
    },
    logLevel: "warning",
  });
  writeFileSync(join(lib, "package.json"), '{"private":true,"type":"module"}\n');
  ({ extract } = await import(/* @vite-ignore */ pathToFileURL(join(lib, "extract.js")).href));
});

afterAll(() => rmSync(lib, { recursive: true, force: true }));

test("the bundled page reader reads an article, English and Chinese", async () => {
  const got = await extract({
    url: "https://example.com/post",
    html: `<!doctype html><title>Hamsters</title><article><h1>Hamsters</h1><p>${"Plain words here. ".repeat(40)}</p><p>仓鼠喜欢在夜里跑轮子。</p></article>`,
  });
  expect(got).toMatchObject({ ok: true, title: "Hamsters", tried: [] });
  expect(got.ok && got.markdown).toContain("仓鼠喜欢在夜里跑轮子。");
}, 60_000);

test("the bundled page reader refuses a page that takes all its memory, and this process lives", async () => {
  const html = `<!doctype html><title>T</title><body>${"<p>a".repeat(600_000)}`;
  expect((await extract({ url: "https://example.com/", html })).ok).toBe(false);
}, 60_000);
