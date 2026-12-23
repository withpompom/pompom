// Spell check in a bundle (scripts/bundle/data-packages.ts): the English dictionaries read their word
// lists from beside their own code, so bundled into main.js they found none and every bundled
// install's spell check failed with ENOENT (a friend's Windows 11, 30 October 2026). Built here as
// the bundle builds it, the dictionaries load from the copied packages.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, it } from "vitest";
import { copyDataPackages, DATA_PACKAGES } from "../scripts/bundle/data-packages.ts";

const ROOT = join(import.meta.dirname, "..");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-bundle-spell-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("keeps the dictionaries as packages of their own, so a bundle's spell check finds its word lists", async () => {
  const buildScript = readFileSync(join(ROOT, "scripts/bundle/build.ts"), "utf8");
  expect(buildScript).toMatch(/\.\.\.DATA_PACKAGES/);
  expect(buildScript).toContain("copyDataPackages(ROOT,");

  const entry = join(dir, "entry.ts");
  writeFileSync(
    entry,
    `import { dictionaries } from ${JSON.stringify(join(ROOT, "packages/core/src/spell/check.ts"))};
const d = await dictionaries();
console.log(JSON.stringify([d.british.correct("colour"), d.american.correct("color"), d.british.correct("colr")]));
`,
  );
  const lib = join(dir, "lib");
  await build({
    entryPoints: { main: entry },
    outdir: lib,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    conditions: ["source"],
    external: DATA_PACKAGES,
    banner: {
      js: 'import { createRequire as __pompomRequire } from "node:module"; const require = __pompomRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
  copyDataPackages(ROOT, lib);
  const out = execFileSync(process.execPath, [join(lib, "main.js")], {
    cwd: dir,
    encoding: "utf8",
  });
  expect(JSON.parse(out)).toEqual([true, true, false]);
}, 60_000);
