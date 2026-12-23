import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { PlainError } from "../commands/registry.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import {
  ownMachineFolders,
  refuseRealFolderInTests,
  refuseRealPathInTests,
} from "../platform/test-guard.ts";
import type { SyncedFolder } from "../platform/types.ts";
import { inside, realOrParent } from "../vault/paths.ts";

export interface CacheOptions {
  /** Use this folder for the cache. */
  cacheDir?: string;
}

/**
 * Where a vault's cache lives. Outside the vault by default, in the machine folder, keyed by the
 * vault's real path, because a live database must not sit in a synced folder; or `.pompom/` at the
 * vault root when the user chooses it with `--cache-dir`. From every source (`--cache-dir`, POMPOM_CACHE, the default) anywhere else at, inside or
 * around the vault is refused: the cache's clean-ups delete and move its folders whole, with no
 * history (Desk's audit of raw writes, 3 December 2026: `pompom forget` with the cache at the vault
 * root removed a top-level pictures folder).
 */
export function cacheDirFor(vaultRealPath: string, options: CacheOptions = {}): string {
  return checkCacheOutsideVault(cachePathFor(vaultRealPath, options), vaultRealPath);
}

/**
 * Where the cache would be, unchecked: only for looking (doctor) and for stopping a server an older
 * Pompom started there, never for writing, moving or deleting.
 */
export function cachePathFor(vaultRealPath: string, options: CacheOptions = {}): string {
  // Under the test runner a cache folder given (by option or POMPOM_CACHE) must not be this
  // account's real one by another name (Codex's review, 3 December 2026).
  const notReal = (dir: string, how: string) =>
    refuseRealPathInTests("cache folder", how, dir, ownMachineFolders);
  if (options.cacheDir) {
    notReal(options.cacheDir, "its own cache folder");
    return resolve(options.cacheDir);
  }
  const key = createHash("sha256").update(vaultRealPath).digest("hex").slice(0, 16);
  const set = process.env.POMPOM_CACHE;
  if (set === undefined) refuseRealFolderInTests("cache folder", "POMPOM_CACHE");
  else notReal(set, "POMPOM_CACHE");
  const base = set ?? join(platform().machineDir(homedir(), process.env), "vaults");
  return resolve(base, key);
}

/**
 * The cache as found, for looking only (doctor) and for stopping a server an older Pompom started
 * there: with the refusal's words when it is in or around the vault, instead of throwing, so the
 * user learns why and can still stop it (Codex, cache check round 1). Never for writing.
 */
export function lookForCache(
  vaultRealPath: string,
  options: CacheOptions = {},
): { cache: string; refused?: string } {
  const cache = cachePathFor(vaultRealPath, options);
  try {
    return { cache: checkCacheOutsideVault(cache, vaultRealPath) };
  } catch (error) {
    if (!(error instanceof PlainError)) throw error;
    return { cache, refused: error.message };
  }
}

/** The one folder in the vault a cache may be: `.pompom/` at its root (the design's own choice). */
export const IN_VAULT_CACHE = ".pompom";

/**
 * Refuses a cache folder that is the vault, holds it, or is inside it anywhere but `.pompom/` at its
 * root, and returns the path it checked, which is the one to use: absolute and with `..` taken out,
 * so the disk never reads it another way (`safe/link/../x` is checked as `safe/x`, and the disk
 * would follow the link). Both are compared by their real paths as the system itself resolves
 * them (the part that exists yet, so a link anywhere above counts, and on Windows short names and
 * junctions), and on a Mac or Windows without case and in one Unicode form, since their disks
 * ignore both by default: a case-sensitive disk there is refused a folder it could have kept apart,
 * never allowed one it could not (Codex, round 1).
 */
export function checkCacheOutsideVault(cacheDir: string, vaultRoot: string): string {
  const dir = resolve(cacheDir);
  // One Unicode form only on a Mac, whose disk keeps the two forms one name; Windows keeps them
  // apart (Codex, recheck).
  const system = platform().system;
  const fold = (p: string) =>
    system === "linux"
      ? p
      : system === "darwin"
        ? p.normalize("NFC").toLowerCase()
        : p.toLowerCase();
  const real = (p: string) => {
    try {
      return realOrParent(p, realpathSync.native);
    } catch {
      return realOrParent(p);
    }
  };
  const cache = fold(real(dir));
  const vault = fold(real(resolve(vaultRoot)));
  const own = join(vault, fold(IN_VAULT_CACHE));
  // Plain: it names only folders the user chose, so the terminal says it as it is.
  if (inside(vault, cache) && !inside(own, cache))
    throw new PlainError(
      "refused",
      `Pompom's cache cannot be inside the vault (${cacheDir}): its clean-ups would remove folders there. Choose a folder outside ${vaultRoot}, or ${join(vaultRoot, IN_VAULT_CACHE)}.`,
    );
  if (inside(cache, vault))
    throw new PlainError(
      "refused",
      `Pompom's cache cannot be a folder that holds the vault (${cacheDir}): its clean-ups would remove folders there. Choose a folder outside ${vaultRoot}, or ${join(vaultRoot, IN_VAULT_CACHE)}.`,
    );
  return dir;
}

const OWNER = "vault.json";

/**
 * Tie a cache to its vault by the vault's id. The cache is keyed by path, so a vault removed and
 * made again at the same path would otherwise inherit another vault's history state, undo and
 * records. A cache that belongs to another vault is moved aside whole, never deleted, and a fresh
 * one starts; its path is returned. A vault without an id yet, or a cache from before this mark,
 * is taken as it is.
 */
export function claimCache(
  dir: string,
  vaultId: string | undefined,
  now = Date.now(),
  /** Takes the vault lock for the move, returning its release, or null if a server holds it. */
  lock: () => (() => void) | null = () => () => {},
): string | null {
  if (!vaultId) return null;
  // The folder is checked first, and the folders above it: nothing is read or written in a cache
  // inside a folder others can change, where they could put a link in place of the mark.
  makePrivateDir(dir);
  const mark = join(dir, OWNER);
  let owner: string | undefined;
  try {
    owner = (JSON.parse(readOwnFile(mark)) as { vaultId?: string }).vaultId;
  } catch {
    owner = undefined;
  }
  if (owner === vaultId) return null;
  let aside: string | null = null;
  if (owner !== undefined) {
    // Never from under a running server: it has these files open.
    const release = lock();
    if (!release)
      throw new Error(
        "Pompom's cache belongs to another vault, and a Pompom server is using it. Stop that server first.",
      );
    try {
      aside = `${dir}.other-vault-${new Date(now).toISOString().replace(/[-:.]/g, "")}`;
      renameSync(dir, aside);
    } finally {
      release();
    }
    makePrivateDir(dir);
  }
  // A new file renamed into place: a link put there is replaced, never written through.
  try {
    writePrivateFile(mark, JSON.stringify({ vaultId }));
  } catch (error) {
    // Another process (a server starting) claimed it for this same vault at the same moment and
    // still holds its new mark: that claim stands.
    let now: string | undefined;
    try {
      now = (JSON.parse(readOwnFile(mark)) as { vaultId?: string }).vaultId;
    } catch {
      now = undefined;
    }
    if (now !== vaultId) throw error;
  }
  return aside;
}

/** A plain file's text, never read through a link. */
function readOwnFile(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a file.`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * The sync service that keeps this folder, if it is under one of the home's synced folders, as
 * written or once links are followed. Undefined when none does.
 */
export function syncedBy(dir: string, home = homedir()): SyncedFolder | undefined {
  const paths = [resolve(dir)];
  // The nearest folder that exists, followed through links, with the rest of the path after it.
  let at = paths[0] as string;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  try {
    // As the disk spells it: on a Mac `~/dropbox` is `~/Dropbox` (Codex).
    paths.push(join(realpathSync.native(at), relative(at, paths[0] as string)));
  } catch {
    // Not readable: the path as written is all there is to go on.
  }
  const homes = [home];
  try {
    homes.push(realpathSync.native(home));
  } catch {
    // As above.
  }
  return platform()
    .syncedFolders()
    .find((s) =>
      paths.some((p) =>
        homes.some((h) => {
          // Compared as the disk spells it, which the native real path gives: no folding of case,
          // so a disk that keeps `dropbox` apart from `Dropbox` keeps them apart here too.
          const first = relative(h, p).split(sep).slice(0, s.folder.split(sep).length).join(sep);
          return first === s.folder || first.startsWith(`${s.folder} `);
        }),
      ),
    );
}

/** A warning when a vault's folder is kept by a sync service, or undefined. */
export function vaultSyncedWarning(root: string): string | undefined {
  const s = syncedBy(root);
  if (!s) return undefined;
  return `This folder is kept by ${s.by}${s.when ? ` when ${s.when}` : ""}. Pompom needs your notes on this computer's own disk for now; syncing them can lose or double changes. Synced folders come in a later version.`;
}

/** A warning when a cache folder looks like it is inside a synced folder, or undefined. */
export function syncedFolderWarning(dir: string): string | undefined {
  const hit = syncedBy(dir);
  return hit
    ? `The cache folder ${dir} looks like it is in a folder ${hit.by} keeps${hit.when ? ` when ${hit.when}` : ""}. A database there can be damaged by syncing.`
    : undefined;
}
