// Packages that read data files of their own from beside their code (`new URL("index.aff",
// import.meta.url)`): bundled into main.js they would look for those files beside main.js, where
// there are none, and spell check failed with ENOENT on every bundled install (a friend's Windows 11,
// 30 October 2026: "Error in spell check: Error ENOENT"). So they stay packages of their own in
// lib/node_modules, copied with their data and licence, as the native packages are.
import { copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** The English dictionaries for spell check (packages/core/src/spell/check.ts). */
export const DATA_PACKAGES = ["dictionary-en", "dictionary-en-gb"];

/** The files of each: its code, its two word lists, and its licence. */
const FILES = ["package.json", "license", "index.js", "index.aff", "index.dic"];

/** Copy the data packages, as packages/core has them installed, into a bundle's lib/node_modules. */
export function copyDataPackages(root: string, lib: string): void {
  const need = createRequire(join(root, "packages/core/package.json"));
  for (const name of DATA_PACKAGES) {
    const from = dirname(realpathSync(need.resolve(name)));
    const to = join(lib, "node_modules", name);
    mkdirSync(to, { recursive: true });
    for (const f of FILES) copyFileSync(join(from, f), join(to, f));
  }
}
