// The files Pompom ships under the package's `share/`, copied as build.ts lays them out, and the
// check that nothing in a package looks like a note of the person's.
import { cpSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { shippedName } from "../../packages/core/src/examples/shipped-name.ts";

const EXAMPLES = "packages/core/examples";
/** Kept in the repository beside what they make, never shipped: the example pictures' drawings. */
const LEFT_OUT = [`${EXAMPLES}/pictures-source`];

/** Every file and folder under `dir`, relative to it, in forward slashes; a folder before its files. */
const under = (dir: string, rel = ""): { path: string; folder: boolean }[] =>
  readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const path = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory()
      ? [{ path, folder: true }, ...under(dir, path)]
      : [{ path, folder: false }];
  });

/**
 * Copy `paths`, named by their places in the repository, to the same places under the package's
 * `share/`. The example notes get their shipped names (`shippedName`), their bytes unchanged.
 */
export function copyShared(root: string, out: string, paths: string[]): void {
  const leftOut = LEFT_OUT.map((p) => join(root, p));
  for (const p of paths) {
    const to = join(out, "share", p);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(root, p), to, {
      recursive: true,
      filter: (src) => !leftOut.some((l) => src === l || src.startsWith(`${l}${sep}`)),
    });
    if (p !== EXAMPLES) continue;
    for (const f of under(to))
      if (!f.folder && shippedName(f.path) !== f.path)
        renameSync(join(to, f.path), join(to, shippedName(f.path)));
  }
}

/**
 * What in a package the install scripts and the updater would take for the person's notes
 * (`holds_notes`, `Test-HoldsNotes`, `marksNotes`): a name ending in `.md`, in any case, outside
 * `lib/node_modules/`, and a notebook's own marks anywhere. A package must hold none.
 */
export const looksLikeNotes = (out: string): string[] =>
  under(out)
    .map((f) => f.path)
    .filter((path) => {
      const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
      if (name === "pompom.yaml" || name === ".git") return true;
      return name.endsWith(".md") && !path.startsWith("lib/node_modules/");
    });
