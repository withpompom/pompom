// How a real path is read, for the grant rules (docs/markdown-reader-step4-plan.md, part 1). One
// module the rules and the volumes share, so neither needs the other. A path's shape is told by the
// path itself, never by the system it runs on, so the tests can give a Windows path on a Mac: a
// POSIX path (a Mac's, Linux's) starts with `/`; a Windows path with a drive (`C:\`) or two
// backslashes (a share, `\\server\share`, or a device prefix, `\\?\`).
import { pathKey } from "../vault/paths.ts";

/** Whether `p` is shaped as a Windows path: a drive and a separator, or `\\` (a share or prefix). */
export const isWindowsPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");

/** The root a path starts at: `/`; on Windows its drive (`C:\`) or its share (`\\server\share\`). */
export function rootOf(p: string): string {
  if (!isWindowsPath(p)) return "/";
  if (/^[A-Za-z]:/.test(p)) return `${p.slice(0, 2)}\\`;
  const [server = "", share = ""] = p.slice(2).split(/[\\/]/);
  return `\\\\${server}\\${share}\\`;
}

/** The separator of a path's shape. */
export const sepOf = (p: string) => (isWindowsPath(p) ? "\\" : "/");

/**
 * A path's names below its root, with no empty ones: `/a//b/` is `a`, `b`; `C:\a\b\` is `a`, `b`.
 * On Windows `/` separates too, as Windows reads it.
 */
export function parts(p: string): string[] {
  if (!isWindowsPath(p)) return p.split("/").filter(Boolean);
  return p
    .slice(rootOf(p).length - 1)
    .split(/[\\/]/)
    .filter(Boolean);
}

/** The folder at the first `n` names below the root of `p`'s shape (`n` = 0: the root itself). */
export function prefix(p: string, n: number): string {
  return rootOf(p) + parts(p).slice(0, n).join(sepOf(p));
}

/** A key that compares places: one Unicode form and case if `fold`, no trailing separator. */
function placeKey(p: string, fold: boolean): string {
  const key = fold ? pathKey(p) : p;
  if (!isWindowsPath(p)) return key.replace(/\/+$/, "");
  return key.replace(/\//g, "\\").replace(/\\+$/, "");
}

/**
 * Whether `inner` is `outer` or below it. Folded (one Unicode form, one case) for refusals, where
 * folding refuses more, on every system (a USB drive in `vfat` ignores case on Linux too); exact
 * for containment of real paths, where folding would let a link reach a different folder on a
 * case-sensitive disk (Claude review). A POSIX path is never within a Windows one, nor the reverse.
 */
export function within(inner: string, outer: string, fold = true): boolean {
  const win = isWindowsPath(outer);
  if (win !== isWindowsPath(inner)) return false;
  const a = placeKey(inner, fold);
  const b = placeKey(outer, fold);
  if (win) return a === b || a.startsWith(`${b}\\`);
  return a === b || (b === "" ? a.startsWith("/") : a.startsWith(`${b}/`));
}

/** Whether `a` and `b` are the same place, folded as for a refusal. */
export const samePlace = (a: string, b: string) => within(a, b) && within(b, a);

/** The folder holding `real` (its root for a top folder). */
export const parentOf = (real: string) => prefix(real, Math.max(parts(real).length - 1, 0));

/** `real`'s name inside `root` (a folder at or above it), with `/` between the names, as grants give them. */
export const relInside = (real: string, root: string) =>
  parts(real).slice(parts(root).length).join("/");

/** `node_modules` in any case: refused alike where the disk ignores case (Codex). */
export const isNodeModules = (name: string) => name.toLowerCase() === "node_modules";
