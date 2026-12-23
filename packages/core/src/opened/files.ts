// Any Markdown file (docs/markdown-reader-plan.md, Folders and Grants): an opened folder's files
// for the Files panel. Hidden files and folders never, node_modules always skipped, each folder's
// .gitignore respected, at most 20,000 files listed per grant (Pompom says so when there are more).
// Only Markdown is listed; the pictures and PDFs it shows are reached through it, not listed.
import {
  closeSync,
  constants,
  type Dirent,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { join } from "node:path";
import ignore, { type Ignore } from "ignore";
import { platform } from "../platform/platform.ts";
import { isNodeModules } from "./path-shape.ts";
import { hiddenOnWindows, isMarkdownName, within } from "./places.ts";
import { readCapped } from "./reach.ts";
import {
  datalessAmong,
  type FlagsOfMany,
  flagsWithin,
  maybeDataless,
  mountTable,
  realHome,
} from "./volumes.ts";

export const MAX_FILES = 20_000;

export interface FolderListing {
  /** Markdown files by their names inside the grant, in folder then name order. */
  files: string[];
  /** More files were there than the cap. */
  capped: boolean;
  /**
   * Some folder could not be read whole for a reason that may pass (Codex): the listing is not all
   * the grant holds. A folder that is gone, or that macOS or its permissions keep Pompom out of
   * altogether, is not counted: nothing in it can be opened either.
   */
  incomplete: boolean;
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code ?? "";
/** Reading a folder's names failed only because nothing in it can be reached. */
const unreachable = (e: unknown) => ["ENOENT", "ENOTDIR", "EPERM"].includes(code(e));
/** Going into a folder failed only because nothing in it can be reached. */
const shut = (e: unknown) => unreachable(e) || code(e) === "EACCES";

/** How the listing finds out about a cloud file; a test tells it. */
export interface CloudLook {
  home?: string;
  lstat?: (path: string) => Stats;
  flagsOfMany?: FlagsOfMany;
}

/**
 * A folder's .gitignore, read without following a link, and only if it is a small plain file. The
 * name is looked at first and the file opened checked to be the one looked at, since Windows has
 * no O_NOFOLLOW (Codex: a link there to a file outside the grant was read). One whose words are
 * not known to be on this computer is left unread, as if the folder had none: the walk holds the
 * server's thread, and reading it would wait on the network.
 */
function rules(
  dir: string,
  awayFrom: (st: Stats) => boolean,
  look?: CloudLook,
): Ignore | undefined {
  let fd: number | undefined;
  try {
    const path = join(dir, ".gitignore");
    const at = (look?.lstat ?? lstatSync)(path);
    if (!at.isFile() || awayFrom(at)) return undefined;
    // Not blocking: a .gitignore swapped for a FIFO after the look must not hold the listing.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.dev !== at.dev || st.ino !== at.ino || st.size > 1024 * 1024)
      return undefined;
    // Capped too: one grown since its size was looked at is not read whole.
    const bytes = readCapped(fd, 1024 * 1024);
    if (bytes.length > 1024 * 1024) return undefined;
    return ignore().add(bytes.toString("utf8"));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The Markdown below `root` (a real path, already granted). Symbolic links are not followed while
 * listing: a link is reached, if at all, through the grant's one table (reach.ts) when opened.
 */
export function listFolder(
  root: string,
  cap = MAX_FILES,
  o: {
    gitignore?: boolean;
    hidden?: boolean;
    mounts?: () => readonly string[];
    /** Windows' hidden and system attributes of each path (undefined: not told); PowerShell's there. */
    attrs?: (paths: readonly string[]) => (boolean | undefined)[];
    cloud?: CloudLook;
  } = {},
): FolderListing {
  const useIgnore = o.gitignore ?? true;
  // On Linux a bind mount brings a folder or file from elsewhere on the same disk: every mount
  // point below the grant is left out, as another disk is (part 1, "No way out through a mount").
  const known =
    o.mounts || platform().system === "linux"
      ? (o.mounts ?? (() => mountTable().map((m) => m.point)))()
      : undefined;
  // No mount known at all (the kernel's list unreadable): nothing is listed rather than a bind
  // mount's files.
  if (known?.length === 0) return { files: [], capped: false, incomplete: true };
  const mounted = new Set(
    (known ?? []).filter((m) => m !== root && within(m, root, false)).map((m) => join(m)),
  );
  // Joined by the system's own separator, so a Windows path matches its mount (CI on Windows).
  const isMounted = (rel: string) => mounted.size > 0 && mounted.has(join(root, rel));
  const files: string[] = [];
  let capped = false;
  let incomplete = false;
  // One limit over the whole walk, begun at the first question: most folders never ask one.
  let flags: FlagsOfMany | undefined;
  const awayAt = (rel: string, st: Stats) => {
    const home = o.cloud?.home ?? (platform().system === "darwin" ? realHome() : "");
    const real = join(root, rel, ".gitignore");
    if (!maybeDataless(real, st, home)) return false;
    flags ??= o.cloud?.flagsOfMany ?? flagsWithin();
    const { away, unknown } = datalessAmong([{ real, st }], home, flags);
    return away.size > 0 || unknown.size > 0;
  };
  // The walk goes folder by folder with the process inside each (Node has no openat), so every
  // name it reads, .gitignore included, is one name in the very folder it checked: a folder swapped
  // for a link, or another disk mounted below, is never walked (Codex). Synchronous throughout, so
  // nothing else of this process runs while the working folder is changed.
  const back = process.cwd();
  let rootSt: { dev: number; ino: number };
  try {
    rootSt = lstatSync(root);
    process.chdir(root);
  } catch {
    return { files, capped, incomplete: true };
  }
  /** The working folder is the folder `want` names. */
  const here = (want: { dev: number; ino: number }) => {
    const st = statSync(".");
    return st.dev === want.dev && st.ino === want.ino;
  };
  let lost = false;
  try {
    if (!here(rootSt) || realpathSync.native(".") !== root)
      return { files, capped, incomplete: true };
    // Each level's .gitignore applies to the names below it, relative to that folder.
    const walk = (rel: string, inherited: { base: string; ig: Ignore }[]): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(".", { withFileTypes: true });
      } catch (e) {
        if (!unreachable(e)) incomplete = true;
        return;
      }
      const own = useIgnore ? rules(".", (st) => awayAt(rel, st), o.cloud) : undefined;
      const scopes = own ? [...inherited, { base: rel, ig: own }] : inherited;
      const ignored = (name: string, folder: boolean) =>
        scopes.some(({ base, ig }) => {
          const p = (rel ? `${rel}/${name}` : name).slice(base ? base.length + 1 : 0);
          return ig.ignores(folder ? `${p}/` : p);
        });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const self = statSync(".");
      for (const e of entries) {
        if (capped || lost) return;
        // The watcher counts what it covers, hidden folders and node_modules too (`hidden`).
        if (!o.hidden && (e.name.startsWith(".") || isNodeModules(e.name))) continue;
        if (e.isDirectory()) {
          if (ignored(e.name, true)) continue;
          let child: {
            dev: number;
            ino: number;
            isDirectory(): boolean;
            isSymbolicLink(): boolean;
          };
          try {
            child = lstatSync(e.name);
          } catch (err) {
            if (code(err) !== "ENOENT") incomplete = true;
            continue;
          }
          // Another disk mounted here is not part of the grant; a link is never followed.
          if (!child.isDirectory() || child.isSymbolicLink() || child.dev !== rootSt.dev) continue;
          if (isMounted(rel ? `${rel}/${e.name}` : e.name)) continue;
          try {
            process.chdir(e.name);
          } catch (err) {
            if (!shut(err)) incomplete = true;
            continue;
          }
          if (here(child)) walk(rel ? `${rel}/${e.name}` : e.name, scopes);
          else incomplete = true;
          process.chdir("..");
          // Back in the folder it came from, or the walk stops: names from elsewhere are not listed.
          if (!here(self)) {
            lost = true;
            incomplete = true;
          }
        } else if (
          e.isFile() &&
          isMarkdownName(e.name) &&
          !ignored(e.name, false) &&
          !isMounted(rel ? `${rel}/${e.name}` : e.name)
        ) {
          if (files.length >= cap) {
            capped = true;
            return;
          }
          files.push(rel ? `${rel}/${e.name}` : e.name);
        }
      }
    };
    walk("", []);
    if (o.hidden) return { files, capped, incomplete };
    const attrs = o.attrs ?? (platform().system === "win32" ? hiddenOnWindows : undefined);
    if (!attrs || files.length === 0) return { files, capped, incomplete };
    // Windows' hidden and system attributes, for every folder on the way and every file, in one
    // ask: anything hidden is left out, and anything not told too, saying the listing is not whole.
    const asked = new Set<string>();
    for (const f of files) {
      const names = f.split("/");
      for (let i = 1; i <= names.length; i++) asked.add(names.slice(0, i).join("/"));
    }
    const rels = [...asked];
    const answers = attrs(rels.map((r) => join(root, ...r.split("/"))));
    const hiddenRel = new Map(rels.map((r, i) => [r, answers[i]]));
    const shown = files.filter((f) => {
      const names = f.split("/");
      for (let i = 1; i <= names.length; i++) {
        const h = hiddenRel.get(names.slice(0, i).join("/"));
        if (h === undefined) incomplete = true;
        if (h !== false) return false;
      }
      return true;
    });
    return { files: shown, capped, incomplete };
  } finally {
    try {
      process.chdir(back);
    } catch {
      process.chdir("/");
    }
  }
}
