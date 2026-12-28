// Every worker Pompom starts from a file of its own is in the portable bundle and the friends' check
// (scripts/bundle/build.ts, scripts/friends/check.ts). In the bundle a worker sits beside main.js
// under its own name; one left out of the build fails only in an installed copy, where nothing
// says so: search by meaning's two workers were left out from 10 November 2026 until this test,
// and the link titles' reader nearly was (Claude review, 16 November 2026). The PDF reader's
// processes (pdf-text, pdf-picture, guard) are started as child processes by a name in a variable,
// so this does not see them; they are listed in both files by hand. The clipper's page reader
// (extract-worker), a process of its own too, is started by its name and is seen.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/** The source files under a folder, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
    .map((e) => join(e.parentPath, e.name));
}

/** The workers started from a file beside their starter: `./name.${ext}`, or "./name.js" for the bundle. */
function startedWorkers(): Set<string> {
  const names = new Set<string>();
  for (const top of ["packages", "apps"])
    for (const pkg of readdirSync(join(ROOT, top))) {
      let files: string[];
      try {
        files = sources(join(ROOT, top, pkg, "src"));
      } catch {
        continue;
      }
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        if (!/new Worker\(|\blaunchWalled\(/.test(text)) continue;
        for (const m of text.matchAll(/["`]\.\/([\w-]+)\.(?:\$\{ext\}|js)["`]/g)) names.add(m[1]);
      }
    }
  return names;
}

it("bundles and allows every worker Pompom starts from a file of its own", () => {
  const build = readFileSync(join(ROOT, "scripts/bundle/build.ts"), "utf8");
  const check = readFileSync(join(ROOT, "scripts/friends/check.ts"), "utf8");
  const workers = startedWorkers();
  // The finder found them: the known ones are among them.
  for (const known of ["index-worker", "extract-worker", "search-worker", "print-worker"])
    expect(workers).toContain(known);
  for (const name of workers) {
    expect(build, `${name} in the bundle's entry points`).toMatch(
      new RegExp(`"${name}": join\\(ROOT, "[^"]+/${name}\\.ts"\\)`),
    );
    // The file itself, and the licence notes esbuild writes beside it.
    const listed = `\\^lib\\\\/\\((?:[\\w-]+\\|)*${name}(?:\\|[\\w-]+)*\\)`;
    expect(check, `${name} among the friends' check's allowed files`).toMatch(
      new RegExp(`${listed}\\\\\\.js\\$`),
    );
    expect(check, `${name}'s licence notes among the allowed files`).toMatch(
      new RegExp(`${listed}\\(\\\\\\.js\\)\\?\\\\\\.LEGAL`),
    );
  }
});
