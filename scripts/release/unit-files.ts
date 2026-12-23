// The export keeps the public CI's test globs. Only browser-dependent files are taken out.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

// About 95% of the 680 public Node files at the round 3 audit. A fixed floor catches a shrinking selection.
export const MINIMUM_UNIT_FILES = 650;

export const UNIT_INCLUDE = [
  "packages/*/src/**/*.test.ts",
  "apps/*/src/**/*.test.ts",
  "test/**/*.test.ts",
];

export function unitInventory(root: string): { files: string[]; browser: string[] } {
  const all = globSync(UNIT_INCLUDE, {
    cwd: root,
    exclude: ["**/node_modules/**", "**/dist/**"],
  })
    .map((p) => p.replaceAll("\\", "/"))
    .sort();
  const browser = all.filter(
    (p) =>
      // table-spike imports table-cells, which launches Playwright. The other browser suites
      // import Playwright, the engine launcher or Whiskers' browser harness themselves.
      // Type imports alone do not launch a browser.
      p === "test/table-spike.test.ts" ||
      (p.startsWith("test/") &&
        /from\s*["']\.\/(?:engine|webkit-here)\.ts["']/.test(
          readFileSync(join(root, p), "utf8"),
        )) ||
      /(?:from\s*|import\s*(?:\(\s*)?)(["'])(?:[^"']*playwright[^"']*|[^"']*shared\/harness\.ts)\1/.test(
        readFileSync(join(root, p), "utf8").replace(
          /\bimport\s+type\b[^;]*?\bfrom\s*["'][^"']+["'];?/g,
          "",
        ),
      ),
  );
  const excluded = new Set(browser);
  return { files: all.filter((p) => !excluded.has(p)), browser };
}
