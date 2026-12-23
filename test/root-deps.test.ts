// The root's own tests import workspace packages only through the root's dependencies: a value
// import that pnpm did not link at the root works on one machine through a stray path and fails on
// a clean install (Windows PC, 2 December 2026: 35 Whiskers files, "Cannot find package '@pompom/core'").
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (/\.(ts|tsx|mts|cts|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

/** Workspace packages a file imports for their values (not `import type`). */
function valueImports(source: string): string[] {
  const found = new Set<string>();
  // Statements end with a semicolon (Biome's format), so a clause never reaches into the next one.
  const re =
    /\bimport(?!\s*type\b)\s*([^;"'`]*?)\s*from\s*["'](@pompom\/[a-z0-9-]+)(?:\/[^"']*)?["']/g;
  for (const m of source.matchAll(re)) found.add(m[2]);
  const bare = /\bimport\s*["'](@pompom\/[a-z0-9-]+)(?:\/[^"']*)?["']/g;
  for (const m of source.matchAll(bare)) found.add(m[1]);
  const dyn = /\bimport\(\s*["'](@pompom\/[a-z0-9-]+)(?:\/[^"']*)?["']\s*\)/g;
  for (const m of source.matchAll(dyn)) found.add(m[1]);
  return [...found];
}

describe("the root's tests and their workspace imports", () => {
  it("reads value imports, not type-only ones", () => {
    expect(valueImports('import type { A } from "@pompom/core";')).toEqual([]);
    expect(valueImports('import { type A, b } from "@pompom/core";')).toEqual(["@pompom/core"]);
    expect(valueImports('const m = await import("@pompom/server");')).toEqual(["@pompom/server"]);
    expect(valueImports('import{ x } from "@pompom/ai";')).toEqual(["@pompom/ai"]);
    expect(valueImports('import "@pompom/web";')).toEqual(["@pompom/web"]);
    expect(valueImports('import { a } from "node:fs"; import { b } from "@pompom/ai";')).toEqual([
      "@pompom/ai",
    ]);
    expect(
      valueImports('import { a } from "node:fs";\nimport type { K } from "@pompom/core";'),
    ).toEqual([]);
  });

  it("every workspace package imported for its values is a root dependency", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const declared = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
    const missing: string[] = [];
    for (const file of tsFiles(join(root, "test"))) {
      if (file === import.meta.filename) continue; // its own examples above
      for (const name of valueImports(readFileSync(file, "utf8"))) {
        if (!declared.has(name)) missing.push(`${file.slice(root.length + 1)}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
