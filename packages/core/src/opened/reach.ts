// Any Markdown file (docs/markdown-reader-plan.md, Grants, "What each grant reaches"): the one
// table the code and the tests share. Checked again at every read and write, not only at opening:
// the real place is resolved each time, and nothing may lead outside the grant, through a symbolic
// link, an alias, `..`, letter case or another Unicode form.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { platform } from "../platform/platform.ts";
import type { SystemName } from "../platform/types.ts";
import type { OpenedGrant } from "./grants.ts";
import { isNodeModules, relInside } from "./path-shape.ts";
import { badWindowsName, isGuarded, isMarkdownName, type OwnPlaces, within } from "./places.ts";
import { mountTable } from "./volumes.ts";
import { attrsHidden, windowsFacts } from "./windows-facts.ts";

/** What a grant serves besides Markdown: pictures and PDFs the Markdown shows, read only. */
const PICTURES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".heic"]);

export type ReachKind = "markdown" | "picture" | "pdf" | "folder";

export type Reach =
  | { ok: true; real: string; rel: string; kind: ReachKind }
  /**
   * The name leads outside the grant (a link or alias whose target is elsewhere): not read at all.
   * The server may offer the open panel at `target`, so a new grant is the user's own act; the browser
   * never sees it.
   */
  | { ok: false; code: "outside"; target?: string }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "refused"; message: string };

/** The table: what each kind of file is to a grant, and whether it may be written. */
export function kindOf(name: string): ReachKind | undefined {
  if (isMarkdownName(name)) return "markdown";
  const ext = extname(name).toLowerCase();
  if (PICTURES.has(ext)) return "picture";
  if (ext === ".pdf") return "pdf";
  return undefined;
}

const refused = (message: string): Reach => ({ ok: false, code: "refused", message });

/**
 * A relative name inside a folder grant, checked as written, before the disk is asked anything. On
 * Windows each name is checked as Windows would read it too (part 1, "The same name rules inside a
 * folder grant"): `a.md.` would land on `a.md`, `a.md:x` in a stream of it, `CON.md` on a device.
 */
export function checkRel(rel: string, system: SystemName = platform().system): string | undefined {
  if (rel === "") return undefined;
  if (rel.startsWith("/") || rel.includes("\\") || rel.includes("\0"))
    return "Not a name in the folder.";
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return "Not a name in the folder.";
  if (parts.some((p) => p.startsWith("."))) return "Pompom does not open hidden files.";
  if (parts.some(isNodeModules)) return "Pompom does not open node_modules.";
  if (system === "win32")
    for (const p of parts) {
      const bad = badWindowsName(p);
      if (bad) return bad;
    }
  return undefined;
}

function realOrMissing(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** What every use of a grant is checked against again, beside the grant itself. */
export interface ReachGuard {
  /** Pompom's own places: never reached through a grant, even one that came to hold them. */
  own: OwnPlaces;
  /** The terminal: never reaches a guarded place through a grant (places.ts, isGuarded). */
  terminal: boolean;
  /**
   * The mount points, on Linux, where a bind mount can bring a folder from elsewhere inside a grant
   * on the same device (Codex, on the step 4 plan); by default the kernel's own list.
   */
  mounts?: () => readonly string[];
  /** The system whose name rules apply; this one's by default. */
  system?: SystemName;
  /**
   * Windows' hidden and system attributes of each path (undefined: not told, refused), the leaf's
   * writer facts read in the same call; by default PowerShell's on Windows, none elsewhere.
   */
  hidden?: (paths: readonly string[], leaf?: string) => (boolean | undefined)[];
}

/**
 * Windows' attributes of each path; for a write, the leaf's access list in the same call, which
 * cannotWrite then finds known. A read asks attributes alone, which a listing has mostly kept.
 */
const windowsHidden = (paths: readonly string[], leaf?: string) => {
  const got = windowsFacts(paths, leaf ? [leaf] : []);
  return paths.map((p) => {
    const f = got.get(p);
    return f ? attrsHidden(f.attrs) : undefined;
  });
};

const linuxMounts = () => mountTable().map((m) => m.point);

/**
 * Whether `real` is at or below a mount point inside the grant's `root` (not the root itself):
 * another disk, or on Linux a bind mount, is not part of the grant, whatever its device.
 */
export function behindMount(real: string, root: string, mounts: readonly string[]): boolean {
  return mounts.some((m) => m !== root && within(m, root, false) && within(real, m, false));
}

const inOwnPlace = (real: string, own: OwnPlaces) =>
  [own.vault, own.cache, own.machine, own.backups, own.drop].some((p) => within(real, p));

/**
 * Where `rel` (a name inside a folder grant, "" for the grant's own file) really is, if the grant
 * reaches it for `want`: "read" a file there, "write" one there, "create" a new Markdown file, or
 * "list" the folder. Real paths are compared exactly: the Mac's realpath gives the case on disk.
 */
export function reach(
  grant: OpenedGrant,
  rel: string,
  want: "read" | "write" | "create" | "list",
  guard: ReachGuard,
): Reach {
  const root = realOrMissing(grant.path);
  if (!root) return { ok: false, code: "not_found" };
  // The granted place itself must still be what was granted: a folder swapped for a link elsewhere
  // reaches nothing.
  if (root !== grant.path) return { ok: false, code: "outside", target: root };
  const checked = (real: string, out: Reach): Reach => {
    if (inOwnPlace(real, guard.own)) return refused("That is one of Pompom's own places.");
    if (guard.terminal && isGuarded(real, guard.own.home, guard.system))
      return refused("macOS guards that place: read it in Pompom's window.");
    return out;
  };

  if (want === "list") {
    if (grant.kind !== "folder") return refused("Only an opened folder is listed.");
    if (rel === "") return checked(root, { ok: true, real: root, rel: "", kind: "folder" });
    // A folder below the grant's own (outside files plan, Navigating): checked as a file is below.
  }
  if (grant.kind === "file") {
    if (rel !== "") return refused("This grant is for one file.");
    if (want === "create") return refused("A new file needs a folder.");
    if (!statSync(root).isFile()) return { ok: false, code: "not_found" };
    return checked(root, { ok: true, real: root, rel: basename(root), kind: "markdown" });
  }

  const system = guard.system ?? platform().system;
  const bad = checkRel(rel, system);
  if (bad) return refused(bad);
  if (rel === "") return refused("Name a file in the folder.");
  const kind = want === "list" ? "folder" : kindOf(rel);
  if (!kind) return refused("Pompom opens Markdown, and the pictures and PDFs it shows.");
  if ((want === "write" || want === "create") && kind !== "markdown")
    return refused("Pompom writes only Markdown.");
  const asked = join(root, rel);

  let real: string | undefined;
  if (want === "create") {
    // The file must not exist yet; its folder must be inside the grant.
    if (realOrMissing(asked)) return refused("A file of that name is already there.");
    const folder = realOrMissing(dirname(asked));
    if (!folder) return { ok: false, code: "not_found" };
    real = join(folder, basename(asked));
  } else {
    real = realOrMissing(asked);
    if (!real) return { ok: false, code: "not_found" };
  }
  if (!within(real, root, false)) return { ok: false, code: "outside", target: real };
  // Another disk mounted inside the grant is not part of it, nor on Linux a bind mount of a folder
  // or file from elsewhere on the same disk (part 1, "No way out through a mount").
  const at = want === "create" ? dirname(real) : real;
  if (statSync(at).dev !== statSync(root).dev) return { ok: false, code: "outside", target: real };
  const points = guard.mounts ?? (platform().system === "linux" ? linuxMounts : undefined);
  if (points) {
    const list = points();
    // No mount known at all (the kernel's list unreadable): nothing below the root is reached.
    if (list.length === 0) return refused("Pompom cannot tell where the disks are mounted here.");
    if (behindMount(at, root, list)) return { ok: false, code: "outside", target: real };
  }
  // Inside, at its real place: the real name is checked by the same rules (a link inside the grant
  // may not lead into its hidden folders), and keeps the kind it was asked for.
  const realRel = relInside(real, root);
  const again = checkRel(realRel, system);
  if (again) return refused(again);
  if (want === "list") {
    if (!statSync(real).isDirectory()) return refused("That is a file, not a folder.");
  } else {
    if (kindOf(realRel) !== kind) return refused("That name leads to another kind of file.");
    if (want !== "create" && !statSync(real).isFile()) return { ok: false, code: "not_found" };
  }
  // Windows' hidden and system attributes, on each folder below the grant's root and on the file,
  // asked at every read and write, as a name starting with "." is.
  const attrs = guard.hidden ?? (system === "win32" ? windowsHidden : undefined);
  if (attrs) {
    const names = realRel.split("/");
    const paths = names
      .slice(0, want === "create" ? -1 : undefined)
      .map((_, i) => join(root, ...names.slice(0, i + 1)));
    if (paths.length > 0) {
      const hidden = attrs(paths, want === "write" ? real : undefined);
      if (hidden.some((h) => h === undefined))
        return refused("Pompom could not tell whether that file is hidden. Try again.");
      if (hidden.some((h) => h)) return refused("Pompom does not open hidden files.");
    }
  }
  return checked(real, { ok: true, real, rel: realRel, kind });
}

/**
 * Read a reached file's bytes without being led elsewhere between the check and the read: the
 * file is opened without following a link, and must be the very file the name resolves to now
 * (same device and inode, same real path). Throws "outside" as a ReachMoved when it is not.
 */
export class ReachMoved extends Error {
  constructor() {
    super("That file moved while Pompom was reading it: try again.");
    this.name = "ReachMoved";
  }
}

/**
 * Run `fn` with the process inside `folder`, the very folder `id` names (its real path, device and
 * inode), so every name `fn` uses is one name in that folder and nothing on the way to it can be
 * swapped for a link meanwhile (Codex). Node has no openat: the working folder stands in for a
 * folder handle. `fn` is synchronous, so no other script of this process runs while it is changed;
 * Pompom's worker threads use full paths only. Throws ReachMoved if the folder is not `id`.
 */
export function inFolder<T>(folder: string, id: string, fn: () => T): T {
  const back = process.cwd();
  try {
    process.chdir(folder);
  } catch {
    throw new ReachMoved();
  }
  try {
    hereIs(id);
    return fn();
  } finally {
    try {
      process.chdir(back);
    } catch {
      process.chdir("/");
    }
  }
}

/** The working folder is still the folder `id` names, at the same real path. */
export function hereIs(id: string): void {
  let now: string;
  try {
    const st = statSync(".");
    now = `${realpathSync.native(".")}\0${st.dev}\0${st.ino}`;
  } catch {
    throw new ReachMoved();
  }
  if (now !== id) throw new ReachMoved();
}

/**
 * Open the plain file `name` (one name, no slash) of `folder` for reading, bound to that folder: the
 * process goes inside it and checks it is the folder whose real path is `real`, then opens the one
 * name there without following a link, and checks the name still holds the file opened. Nothing on
 * the way can be swapped and swapped back between the check and the open (Codex). The caller
 * closes the descriptor. Throws ReachMoved when anything is not as checked.
 */
export function openIn(folder: string, name: string, real = folder): number {
  const winSep = platform().system === "win32" && name.includes("\\");
  if (name === "" || name === "." || name === ".." || name.includes("/") || winSep)
    throw new ReachMoved();
  let id: string;
  try {
    id = folderId(folder);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw e;
    throw new ReachMoved();
  }
  if (id.split("\0")[0] !== real) throw new ReachMoved();
  return inFolder(folder, id, () => {
    // Not blocking: a name swapped for a FIFO after the look would otherwise hold the open until
    // something writes to it (Codex). A plain file reads the same either way.
    const fd = openSync(
      name,
      constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const st = fstatSync(fd);
      const at = lstatSync(name);
      if (!st.isFile() || at.dev !== st.dev || at.ino !== st.ino) throw new ReachMoved();
      return fd;
    } catch (e) {
      closeSync(fd);
      throw e;
    }
  });
}

/** Open a reached file (its real path) for reading, bound to its folder: see openIn. */
export const openReached = (real: string): number => openIn(dirname(real), basename(real));

/**
 * Read a reached file. With a limit, at most limit + 1 bytes are read, so a caller that refuses a
 * file over its limit learns so without the whole of a huge file (or one grown since its size was
 * looked at) being read into memory first.
 */
export function readReached(real: string, limit?: number): Buffer {
  const fd = openReached(real);
  try {
    return limit === undefined ? readFileSync(fd) : readCapped(fd, limit);
  } finally {
    closeSync(fd);
  }
}

/**
 * Read an open file from where it stands, at most limit + 1 bytes: sized by the file as it is
 * now, never by the limit, and grown if the file grows while it is read.
 */
export function readCapped(fd: number, limit: number): Buffer {
  const parts: Buffer[] = [];
  let got = 0;
  let size = Math.min(fstatSync(fd).size + 1, limit + 1);
  while (got <= limit) {
    const buf = Buffer.allocUnsafe(Math.max(1, Math.min(size, limit + 1 - got)));
    const n = readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    parts.push(n === buf.length ? buf : buf.subarray(0, n));
    got += n;
    size = 64 * 1024;
  }
  return parts.length === 1 && parts[0] ? parts[0] : Buffer.concat(parts, got);
}

/** A folder's identity, to tell whether it was swapped between two moments of a save. */
export function folderId(dir: string): string {
  const real = realpathSync.native(dir);
  const st = lstatSync(real);
  return `${real}\0${st.dev}\0${st.ino}`;
}
