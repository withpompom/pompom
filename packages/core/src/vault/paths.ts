import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export class PathError extends Error {
  readonly path: string;

  constructor(message: string, path: string) {
    super(message);
    this.name = "PathError";
    this.path = path;
  }
}

/**
 * Decode a URL-style path from a markdown link or an HTTP request. File names from the disk and
 * wikilink targets are never decoded: `%41.md` is a file called `%41.md`.
 */
export function decodeUrlPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** A comparison key for a path: NFC and lower case. Never used to open a file. */
export function pathKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/**
 * A stricter key for telling whether a new name clashes with one already in its folder, as the
 * systems that ignore case see it: each character upper-cased alone, then lower-cased, so `ς`,
 * `σ` and `Σ` are one name, as on Windows. Used only to refuse a new name, never to find a file.
 */
export function clashKey(name: string): string {
  let out = "";
  for (const c of name.normalize("NFC")) {
    const up = c.toUpperCase();
    out += (up.length === c.length ? up : c).toLowerCase();
  }
  return out;
}

/** Folders and files whose names start with a dot are not part of the vault: `.git`, `.obsidian`, `.pompom`. */
export function hasHiddenPart(rel: string): boolean {
  return rel.split("/").some((part) => part.startsWith("."));
}

/** Names Windows keeps for its devices, with or without an extension: `NUL.md` is the null device. */
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\..*)?$/i;

/**
 * Why one name (no folder) could not be used on every system, or null if it can (release plan,
 * D7). Pompom gives no new file or folder such a name. Names that already exist are left alone where
 * the system allows them, except on Windows, where each of these names opens something else.
 * Names like `Draft~1` are fine: on Windows the path policy checks that one is not a short form.
 */
export function notPortable(name: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[:*?"<>|\u0000-\u001f]/.test(name)) return "has a character Windows cannot use";
  if (/[. ]$/.test(name)) return "ends with a dot or a space";
  if (DEVICE.test(name)) return "is a name Windows keeps for itself";
  return null;
}

export function inside(root: string, path: string): boolean {
  const r = relative(root, path);
  return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
}

export function toVaultPath(realRoot: string, full: string): string {
  return relative(realRoot, full).split(sep).join("/");
}

/** The real path of `path`, or of its nearest existing parent with the rest appended. */
export function realOrParent(path: string, real: (p: string) => string = realpathSync): string {
  try {
    return real(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    // A drive's own folder ends with its separator (`/`, `D:\`), any other does not: one
    // separator is taken off only then, and only one, since `\` is a name's own on a Mac or Linux.
    const seps = sep === "\\" ? "\\/" : "/";
    let rest = path.slice(parent.length);
    if (!seps.includes(parent.at(-1) as string) && seps.includes(rest[0] as string))
      rest = rest.slice(1);
    return resolve(realOrParent(parent, real), rest);
  }
}

/**
 * A path as the disk spells it, links followed, for comparing two paths: the case on disk, not as
 * typed (the Mac's disk ignores case), and for a path not there yet, its nearest existing parent's.
 */
export function realPathOf(path: string): string {
  try {
    return realOrParent(resolve(path), realpathSync.native);
  } catch {
    return resolve(path);
  }
}

/**
 * The one path policy for every file Pompom reads or serves. A vault path is `/`-separated and
 * relative; it must stay inside the vault, contain no hidden part, and its real location, after any
 * symlinks, must also be inside the vault and not hidden. Anything unclear is refused.
 */
export function resolveInVault(realRoot: string, path: string): string {
  if (path.includes("\0") || path.includes("\\") || isAbsolute(path) || /^[a-zA-Z]:/.test(path)) {
    throw new PathError("Path must be a relative vault path", path);
  }
  if (path.split("/").some((p) => p === "..")) throw new PathError("Path leaves the vault", path);
  if (hasHiddenPart(path)) throw new PathError("Hidden files are not part of the vault", path);
  // Windows opens `Private./a.md` and `a.md:x` as other names or not as files at all, so the checks
  // on the name would be checking a different file.
  if (sep === "\\" && path.split("/").some((part) => notPortable(part) !== null))
    throw new PathError("Windows cannot open this name as itself", path);
  const full = resolve(realRoot, path);
  if (!inside(realRoot, full)) throw new PathError("Path leaves the vault", path);
  let real: string;
  try {
    real = realOrParent(full);
  } catch {
    throw new PathError("Path cannot be checked", path);
  }
  if (!inside(realRoot, real) || hasHiddenPart(toVaultPath(realRoot, real))) {
    throw new PathError("Path leads outside the vault through a link", path);
  }
  // Windows also reaches a long name by a short form of it (`PRIVAT~1` for `Private`, or one given
  // by hand, without a `~`): the name on disk, spelt out in full, must be the one asked for.
  if (sep === "\\" && !nameIsItself(realRoot, real, path))
    throw new PathError("Windows cannot open this name as itself", path);
  return real;
}

/** What `spelledOnDisk` asks of the disk. */
export interface NameDisk {
  /** The names listed in a folder: always the long ones. */
  names(dir: string): string[];
  there(path: string): boolean;
  real(path: string): string;
}

const realDisk: NameDisk = {
  names: (dir) => readdirSync(dir),
  there: (path) => {
    try {
      lstatSync(path);
      return true;
    } catch (error) {
      // Only a name truly not there counts as new: anything unclear is refused by the caller.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  },
  real: (path) => realpathSync.native(path),
};

/**
 * Whether `real`, what `path` in the vault leads to, is reached only by names spelt in full. Either
 * the long name of where it lands is the path asked for, or (a link inside the vault) the landing
 * place is itself written in full, since Node's own real path keeps a link's target as written and
 * so would hide a short form there, and every name asked for is its own.
 */
export function nameIsItself(
  realRoot: string,
  real: string,
  path: string,
  disk: NameDisk = realDisk,
): boolean {
  try {
    const long = toVaultPath(disk.real(realRoot), realOrParent(real, disk.real));
    if (pathKey(long) === pathKey(path)) return true;
    return (
      pathKey(toVaultPath(realRoot, real)) === pathKey(long) && spelledOnDisk(realRoot, path, disk)
    );
  } catch {
    return false;
  }
}

/**
 * Whether every name in `path` is listed as itself in its folder, links followed between one part
 * and the next: a link inside the vault leads to another name (`sameLongName` fails), though each
 * name asked for is its own. A short form is not listed, so it is still refused. A part not there
 * yet is a new name, and has no short form.
 */
export function spelledOnDisk(realRoot: string, path: string, disk: NameDisk = realDisk): boolean {
  try {
    let at = disk.real(realRoot);
    for (const part of path.split("/")) {
      const next = join(at, part);
      if (!disk.there(next)) return true;
      // Compared as NTFS does, by capitals alone: pathKey's NFC would make a look-alike the same.
      const key = part.toUpperCase();
      if (!disk.names(at).some((n) => n.toUpperCase() === key)) return false;
      at = disk.real(next);
    }
    return true;
  } catch {
    return false;
  }
}

/** A path inside a folder (or a file) that a folder's change of case is passing through. */
export const isStagingPath = (path: string) => /(^|\/)[^/]*\.pompom-case-\d+(\/|$)/.test(path);
