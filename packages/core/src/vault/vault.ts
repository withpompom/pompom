import {
  closeSync,
  constants,
  type Dirent,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, sep } from "node:path";
import {
  clashKey,
  hasHiddenPart,
  inside,
  nativeRootOf,
  PathError,
  pathKey,
  resolveInVault,
  toVaultPath,
} from "./paths.ts";

export interface VaultFile {
  /** Vault-relative and `/`-separated, exactly as named on disk. */
  path: string;
  size: number;
  mtimeMs: number;
}

export interface VaultScan {
  files: VaultFile[];
  /** Folders that could not be read. Their files are unknown, not deleted. */
  unreadable: string[];
}

/** What Windows keeps at the top of a drive, never notes: its recycle bin and its records. */
const WINDOWS_OWN = /^(\$RECYCLE\.BIN|System Volume Information|\$Recycle\.Bin)$/i;

/**
 * What a folder's entry is: a file, a folder, a link, or something else. On Windows Node lists
 * every reparse point as a link, and OneDrive's files and folders kept "on demand" are reparse
 * points even once downloaded: such an entry is looked at again with lstat, which says link only
 * for a real one (a symbolic link or a junction). `o` is for tests.
 */
export function entryKind(
  dir: string,
  e: Dirent,
  o: {
    windows?: boolean;
    lstat?: (p: string) => { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean };
  } = {},
): "file" | "folder" | "link" | "other" {
  if (e.isSymbolicLink()) {
    if (!(o.windows ?? sep === "\\")) return "link";
    try {
      const st = (o.lstat ?? lstatSync)(join(dir, e.name));
      if (st.isSymbolicLink()) return "link";
      return st.isDirectory() ? "folder" : st.isFile() ? "file" : "other";
    } catch {
      return "link";
    }
  }
  return e.isDirectory() ? "folder" : e.isFile() ? "file" : "other";
}

/**
 * A vault folder's real path, as everything that names its cache must take it. On Windows, as the
 * disk spells it (its case, an upper-case drive letter), so `c:\notes` and `C:\Notes` are one vault
 * with one cache; where the system cannot give that (some virtual drives, such as Google Drive for
 * desktop's or a RAM disk, refuse it), as Node finds it. Elsewhere unchanged: a Mac's caches are
 * named by it.
 */
export function vaultRootOf(
  root: string,
  o: {
    windows?: boolean;
    native?: (p: string) => string;
    plain?: (p: string) => string;
  } = {},
): string {
  const plain = o.plain ?? realpathSync;
  if (!(o.windows ?? sep === "\\")) return plain(root);
  try {
    return (o.native ?? realpathSync.native)(root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw error;
    return plain(root);
  }
}

/**
 * The vault path of `full` as the disk spells it, where that differs from `asked` only as a disk
 * that ignores case or Unicode form sees it (`clashKey`, as APFS and NTFS match names); otherwise
 * `asked` as given (a link above it, or anything else).
 */
function asSpelt(nativeRoot: string, full: string, asked: string): string {
  const disk = toVaultPath(nativeRoot, realpathSync.native(full));
  return disk !== asked && clashKey(disk) === clashKey(asked) && !hasHiddenPart(disk)
    ? disk
    : asked;
}

/**
 * Read access to a vault folder. Every read goes through the path policy. Folders and files whose
 * names start with a dot are not part of the vault, and symbolic links are not followed when listing.
 */
export class Vault {
  readonly root: string;

  constructor(root: string) {
    this.root = vaultRootOf(root);
  }

  /**
   * Every file in the vault, sorted by path, and any folder that could not be read. Given a folder
   * of the vault, only what is under it: nothing when it is not a folder of the vault itself (gone,
   * hidden, or reached through a link), so a link never leads the walk outside. `shallow` lists
   * only the files directly in it.
   */
  scan(folder = "", o: { shallow?: boolean } = {}): VaultScan {
    const files: VaultFile[] = [];
    const unreadable: string[] = [];
    let start = this.root;
    if (folder) {
      if (hasHiddenPart(folder)) return { files, unreadable };
      start = join(this.root, folder);
      try {
        if (this.resolve(folder) !== start || !statSync(start).isDirectory())
          return { files, unreadable };
      } catch {
        return { files, unreadable };
      }
      // Walked as the disk spells it (`native`): after a folder's rename by case alone, its notes
      // come under the new spelling whichever one was told, never twice (5 November 2026).
      // Where the disk cannot say (a virtual drive, say), the folder is walked as told (Codex).
      try {
        this.#nativeRoot ??= realpathSync.native(this.root);
        start = join(this.root, ...asSpelt(this.#nativeRoot, start, folder).split("/"));
      } catch {}
    }
    const walk = (dir: string) => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        unreadable.push(toVaultPath(this.root, dir));
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        // What Windows keeps at the top of a drive: its bin and its own records.
        if (sep === "\\" && dir === this.root && WINDOWS_OWN.test(entry.name)) continue;
        const full = join(dir, entry.name);
        const kind = entryKind(dir, entry);
        if (kind === "link") continue;
        if (kind === "folder") {
          if (!o.shallow) walk(full);
        } else if (kind === "file") {
          try {
            const st = statSync(full);
            files.push({ path: toVaultPath(this.root, full), size: st.size, mtimeMs: st.mtimeMs });
          } catch {
            // Gone between listing and stat: it will be seen, or not, on the next scan.
          }
        }
      }
    };
    walk(start);
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { files, unreadable };
  }

  files(): VaultFile[] {
    return this.scan().files;
  }

  notes(): VaultFile[] {
    return this.files().filter((f) => f.path.toLowerCase().endsWith(".md"));
  }

  /** Size and time of one file, or undefined if it is not there or is not part of the vault. */
  stat(path: string): VaultFile | undefined {
    try {
      const real = this.resolve(path);
      const st = statSync(real);
      return st.isFile() ? { path, size: st.size, mtimeMs: st.mtimeMs } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * `stat`, with the path as the disk spells it. On a disk that ignores case (a Mac's, Windows'),
   * a file renamed by case or Unicode form alone is still reached by its old spelling; the index
   * takes the file under its own (5 November 2026). A link, a path through a linked folder,
   * or one the disk does not spell as the same name is given as told.
   */
  statAsSpelt(path: string): VaultFile | undefined {
    const f = this.stat(path);
    if (!f) return undefined;
    try {
      const full = join(this.root, ...path.split("/"));
      if (lstatSync(full).isSymbolicLink()) return f;
      this.#nativeRoot ??= realpathSync.native(this.root);
      // The path policy's answer first: asked again where the vault's folder changed its case.
      const disk = asSpelt(nativeRootOf(this.root) ?? this.#nativeRoot, full, path);
      return disk === path ? f : { ...f, path: disk };
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : f;
    }
  }
  #nativeRoot: string | undefined;

  /** The real location of a vault path, after the path policy. Throws `PathError` if it is refused. */
  resolve(path: string): string {
    return resolveInVault(this.root, path);
  }

  /**
   * Read a file's bytes. The file is opened without following a final symlink, and after opening,
   * its real path is checked again and must be the same file, so a folder swapped for a link between
   * the check and the read is caught. A hard link to a file elsewhere cannot be told apart.
   */
  /**
   * Open a file for reading after the path policy, and check again once it is open that it is the
   * same file, inside the vault. The caller owns the descriptor and must close it.
   */
  open(path: string, o: { exact?: boolean } = {}): { fd: number; size: number } {
    const checked = this.resolve(path);
    let fd: number;
    try {
      // Never waiting: a pipe put where a file was would otherwise hold the server for good (Codex).
      fd = openSync(
        checked,
        constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOOP")
        throw new PathError("Path is a link", path);
      throw error;
    }
    try {
      const opened = fstatSync(fd);
      const real = realpathSync(checked);
      const now = statSync(real);
      if (
        !opened.isFile() ||
        !inside(this.root, real) ||
        hasHiddenPart(toVaultPath(this.root, real)) ||
        now.ino !== opened.ino ||
        now.dev !== opened.dev ||
        // Exact: the file opened is the one at this very path, reached through no linked folder.
        // Checked against the file that was opened, so a folder swapped for a link at any moment
        // is caught.
        (o.exact && pathKey(toVaultPath(this.root, real)) !== pathKey(path))
      ) {
        throw new PathError("Path changed while it was being read", path);
      }
      return { fd, size: opened.size };
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  /**
   * The path a file is really at, inside the vault: the same as `path` unless a folder on the way
   * is a link. Paths that reach a file through a link are not the file's own.
   */
  realPathOf(path: string): string {
    return toVaultPath(this.root, realpathSync(this.resolve(path)));
  }

  /** Whether this path reaches its file through a link (the last name or a folder on the way). */
  throughLink(path: string): boolean {
    try {
      return pathKey(this.realPathOf(path)) !== pathKey(path);
    } catch {
      return false;
    }
  }

  /** A file's bytes only if they are the file at this very path, reached through no link. */
  readExact(path: string): Buffer {
    const { fd } = this.open(path, { exact: true });
    try {
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /** A file's first bytes, at most `length`: enough to read a picture's size from its header. */
  readHead(path: string, length: number): Buffer {
    const { fd, size } = this.open(path);
    try {
      const out = Buffer.alloc(Math.min(length, size));
      const got = readSync(fd, out, 0, out.length, 0);
      return out.subarray(0, got);
    } finally {
      closeSync(fd);
    }
  }

  readBytes(path: string): Buffer {
    const { fd } = this.open(path);
    try {
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  read(path: string): string {
    return this.readBytes(path).toString("utf8");
  }
}
