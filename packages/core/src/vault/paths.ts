import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { platform } from "../platform/platform.ts";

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

/**
 * The widest key: what any disk on a Mac, Windows or Linux might open `name` as. Characters that do
 * not show are left out (Mac OS Extended), and `ſ` or `ﬁ` count as the letters they stand for
 * (APFS). Used only to refuse a name kept for something else, never to find a file.
 */
export function openedAsKey(name: string): string {
  return clashKey(name.replace(/\p{Default_Ignorable_Code_Point}/gu, "").normalize("NFKC"));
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
  // Some disks on a Mac also open a file by a name that is not its own, passing over characters in
  // it or taking one letter for another: every check on the name would then be checking another one.
  if (sep !== "\\" && !nameAsOnDisk(realRoot, real, toVaultPath(realRoot, full)))
    throw new PathError("The disk has this under another name", path);
  return real;
}

/** A name as `pathKey` has it, a final sigma as any other: a disk that ignores case takes both. */
const sameName = (name: string) => pathKey(name).replaceAll("ς", "σ");

/** Each vault's folder as the disk spells it: asked once, and again before anything is refused. */
const nativeRoots = new Map<string, string>();

/**
 * Whether the disk has `path` under that name, but for case and Unicode form, as the index's own
 * lookups compare names: `real` is what it leads to, in Node's spelling. A link, or one of several
 * names of one file, lands under another name; then each name on the way there, and each where it
 * lands, must be listed in its folder. Only a Mac answers with the disk's own spelling: elsewhere,
 * and on a drive that cannot say even for the vault's folder, the names are looked up in their
 * folders where one of them takes a character that does not show (`takesOtherNames`).
 */
export function nameAsOnDisk(
  realRoot: string,
  real: string,
  path: string,
  disk: SpellingDisk = realDisk,
): boolean {
  const landing = toVaultPath(realRoot, real);
  const listed = (d: NameDisk) =>
    spelledOnDisk(realRoot, path, d, sameName) &&
    (landing === path || spelledOnDisk(realRoot, landing, d, sameName));
  const lookedUp = () =>
    (!takesOtherNames(realRoot, path, disk) &&
      (landing === path || !takesOtherNames(realRoot, landing, disk))) ||
    listed({ ...disk, real: disk.followed });
  if (!disk.spells) return lookedUp();
  const same = (root: string) =>
    sameName(toVaultPath(root, realOrParent(real, disk.real))) === sameName(path);
  try {
    const known = disk === realDisk ? nativeRoots.get(realRoot) : undefined;
    if (known !== undefined && same(known)) return true;
  } catch {
    // Asked again below.
  }
  let root: string;
  try {
    root = disk.real(realRoot);
  } catch {
    return lookedUp();
  }
  if (disk === realDisk) nativeRoots.set(realRoot, root);
  try {
    if (same(root)) return true;
  } catch {
    return false;
  }
  return listed(disk);
}

/** The vault's folder as the disk spells it, as last asked; undefined before a path was. */
export const nativeRootOf = (realRoot: string) => nativeRoots.get(realRoot);

/** A name in the other case, each letter alone. */
const otherCase = (name: string) =>
  [...name].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join("");

/**
 * Whether a folder on the way to `path` opens the next name in other ways too: with a zero-width
 * joiner put to it, as a Mac OS Extended disk does, and a Linux folder that ignores case; in the
 * other case; or with a dot at its end, which a FAT drive passes over, short names (`PRIVAT~1`) and
 * all. Such a disk may have the file under another name. A question that cannot be answered counts
 * as yes.
 */
function takesOtherNames(realRoot: string, path: string, disk: SpellingDisk): boolean {
  let at = realRoot;
  try {
    for (const part of path.split("/")) {
      at = join(at, part);
      if (part === "") continue;
      const other = otherCase(part);
      if (disk.isAlso(at, `${at}\u200d`) || disk.isAlso(at, `${at}.`)) return true;
      if (other !== part && disk.isAlso(at, join(dirname(at), other))) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** What `spelledOnDisk` asks of the disk. */
export interface NameDisk {
  /** The names listed in a folder: always the long ones. */
  names(dir: string): string[];
  there(path: string): boolean;
  real(path: string): string;
}

/** What `nameAsOnDisk` asks of it too. */
export interface SpellingDisk extends NameDisk {
  /** Whether `real` gives the disk's own spelling: Linux gives back the one asked for. */
  spells: boolean;
  /** Links followed by Pompom's own steps, each name kept as asked for. */
  followed(path: string): string;
  /** Whether `other` opens the very file `path` does. */
  isAlso(path: string, other: string): boolean;
}

/**
 * The folders listed last, for a vault read note by note: each is used again only while its folder
 * has not changed, and only if it had been still for two seconds when it was listed, so a change
 * the clock could not tell from the one before is never missed.
 */
const lastListed = new Map<string, { stamp: string; names: string[] }>();

function listedNames(dir: string): string[] {
  const stampOf = () => {
    const st = statSync(dir, { bigint: true });
    return { st, stamp: `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}` };
  };
  const { st, stamp } = stampOf();
  const kept = lastListed.get(dir);
  if (kept?.stamp === stamp) return kept.names;
  lastListed.delete(dir);
  const names = readdirSync(dir);
  // Linux gives the top folder of a FAT drive no time at all: one with none is never kept.
  const timed = st.mtimeMs > 0n;
  const still = Date.now() - Number(st.mtimeMs) > 2000 && Date.now() - Number(st.ctimeMs) > 2000;
  if (timed && still && stampOf().stamp === stamp) {
    if (lastListed.size >= 16) lastListed.delete(lastListed.keys().next().value as string);
    lastListed.set(dir, { stamp, names });
  }
  return names;
}

/** Each listing's names as compared, worked out once: a big folder is asked about note by note. */
const listedKeys = new WeakMap<string[], Map<(name: string) => string, Set<string>>>();

function keysOf(names: string[], keyOf: (name: string) => string): Set<string> {
  let by = listedKeys.get(names);
  if (!by) {
    by = new Map();
    listedKeys.set(names, by);
  }
  let keys = by.get(keyOf);
  if (!keys) {
    keys = new Set(names.map(keyOf));
    by.set(keyOf, keys);
  }
  return keys;
}

const realDisk: SpellingDisk = {
  get spells() {
    return platform().system === "darwin";
  },
  followed: (path) => realpathSync(path),
  isAlso: (path, other) => {
    const there = lstatSync(other, { bigint: true, throwIfNoEntry: false });
    if (!there) return false;
    const own = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return own !== undefined && own.dev === there.dev && own.ino === there.ino;
  },
  names: (dir) => listedNames(dir),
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

const inCapitals = (name: string) => name.toUpperCase();

/**
 * Whether every name in `path` is listed as itself in its folder, links followed between one part
 * and the next: a link inside the vault leads to another name (`sameLongName` fails), though each
 * name asked for is its own. A short form is not listed, so it is still refused. A part not there
 * yet is a new name, and has no short form.
 */
export function spelledOnDisk(
  realRoot: string,
  path: string,
  disk: NameDisk = realDisk,
  // Compared as NTFS does, by capitals alone: pathKey's NFC would make a look-alike the same.
  keyOf: (name: string) => string = inCapitals,
): boolean {
  try {
    let at = disk.real(realRoot);
    for (const part of path.split("/")) {
      const next = join(at, part);
      if (!disk.there(next)) return true;
      const key = keyOf(part);
      if (!keysOf(disk.names(at), keyOf).has(key)) return false;
      at = disk.real(next);
    }
    return true;
  } catch {
    return false;
  }
}

/** A path inside a folder (or a file) that a folder's change of case is passing through. */
export const isStagingPath = (path: string) => /(^|\/)[^/]*\.pompom-case-\d+(\/|$)/.test(path);
