// Files only you can read (release plan, section 4). Everything Pompom keeps outside the vault, the
// records with recent versions of private notes and the server's token among them, is readable by
// its owner only: folders 0700, files 0600 (a program 0700). Making them so is not enough for what
// already exists, so the folders are checked at start, repaired where they can be, and records are
// refused in a folder others can read or write. On Windows the access lists are checked instead
// (platform/windows.ts).
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  writeSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { CommandError, PlainError } from "../commands/registry.ts";
import { folderListFree, groupIsMine } from "./own-group.ts";
import { platform } from "./platform.ts";

export const PRIVATE_DIR = 0o700;
export const PRIVATE_FILE = 0o600;

/** Whether the system has owners and modes as Unix does (macOS and Linux). */
const posix = typeof process.getuid === "function";

/** Others' access in a mode: group and everyone else. */
const OPEN = 0o077;

/**
 * A folder or file others can reach, and Pompom could not make private. Its words are Pompom's own
 * and name only Pompom's own folders, so the terminal without the grant sees them too, rather than
 * "Something went wrong." (a friend's Windows 11, 30 October 2026: start said nothing else).
 */
export class NotPrivate extends PlainError {
  readonly path: string;
  readonly why: string;
  constructor(path: string, why: string) {
    super(
      "failed",
      `${path} ${why}. Pompom keeps recent versions of your notes there, so it will not write to it until only you can read it.`,
    );
    this.path = path;
    this.why = why;
  }
}

/**
 * Check one folder or file: owned by this user and closed to others. Others' access is taken away
 * when it can be; anything owned by someone else is refused, never changed. Symbolic links are
 * refused too, since what they lead to could be anyone's. Returns whether it was repaired.
 */
export function checkPrivate(path: string): boolean {
  // On Windows a file's own access list is read, and one that lets others in is refused, so a
  // records file is never opened with it (Codex: only the folder's was checked).
  if (!posix) {
    // A file that is not there has no list to read: said as missing, as lstat says it on a Mac
    // (Codex: SQLite's absent -wal and -shm files were refused, so no database could open).
    lstatSync(path);
    const who = platform().othersAllowed(path);
    if (!who) return false;
    // Gone while its list was read (SQLite removes a -wal when its last connection closes): missing,
    // not refused (a friend's Windows 11, 5 November 2026: the graph's -wal, every time).
    lstatSync(path);
    throw new NotPrivate(path, `has an access list that lets ${who} in`);
  }
  const st = lstatSync(path);
  if (st.isSymbolicLink()) throw new NotPrivate(path, "is a link to somewhere else");
  if (st.uid !== process.getuid?.()) throw new NotPrivate(path, "belongs to another user");
  if ((st.mode & OPEN) === 0) return false;
  const closed = st.mode & 0o7700;
  // Changed through a descriptor opened without following a link, and checked to be the file just
  // looked at, so a link swapped in meanwhile is never followed. A socket or a file that cannot be
  // opened for reading is changed by its path once seen to be the same file.
  // A socket's access is its folder's, which is checked too.
  if (st.isSocket()) return false;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP")
      throw new NotPrivate(path, "is a link to somewhere else");
    throw new NotPrivate(path, "can be read by other users and could not be opened to change it");
  }
  try {
    const now = fstatSync(fd);
    if (!same(st, now)) throw new NotPrivate(path, "changed while it was being checked");
    fchmodSync(fd, closed);
  } catch (error) {
    if (error instanceof NotPrivate) throw error;
    throw new NotPrivate(path, "can be read by other users and could not be changed");
  } finally {
    closeSync(fd);
  }
  const after = lstatSync(path);
  if (!same(st, after) || (after.mode & OPEN) !== 0)
    throw new NotPrivate(path, "can be read by other users and could not be changed");
  return true;
}

const same = (a: Stats, b: Stats) => a.ino === b.ino && a.dev === b.dev;

/** What an access list was found to allow, kept while its folder is unchanged (a change to an access list changes the folder's ctime). */
const lists = new Map<string, { seen: string; who: string | null }>();

/**
 * Who a folder's access list lets in (or, with `change`, lets change its entries), asked again only
 * when the folder is another one or has changed since it was last asked.
 */
function listAllows(path: string, st: Stats, change: boolean): string | null {
  // Windows keeps the lists itself, read again in the background when a folder changes (windows.ts).
  if (!posix) return change ? platform().othersMayChange(path) : platform().othersAllowed(path);
  const key = `${change ? "c" : "a"}\0${path}`;
  const seen = `${st.dev}:${st.ino}:${st.ctimeMs}:${st.mode}`;
  const was = lists.get(key);
  if (was?.seen === seen) return was.who;
  const who = change ? platform().othersMayChange(path) : platform().othersAllowed(path);
  lists.set(key, { seen, who });
  return who;
}

/**
 * Make a folder (and any missing above it) owner-only, and check the folder itself, its access list
 * included: an access list inherited from a shared folder would let others into what is made in it.
 * A folder inside one other users can change is refused: they could put a link in its place, so
 * nothing private (records, databases, the server's files) is opened or written there. The folders
 * above are looked at every time (a few `lstat` calls; an access list is read again only when its
 * folder changed), since one can be opened to others while Pompom runs.
 */
export function makePrivateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: PRIVATE_DIR });
  // On Windows there are no modes: the access lists say it all (listsOnly).
  refuseOpenAbove(path);
  checkPrivate(path);
  const who = listAllows(path, lstatSync(path), false);
  if (who) throw new NotPrivate(path, `has an access list that lets ${who} in`);
  return path;
}

function refuseOpenAbove(path: string) {
  const open = openAbove(path);
  if (open)
    throw new NotPrivate(
      path,
      `is inside ${open}, which other users can change (${openFix(open)})`,
    );
}

/**
 * A database to read and never change, as `doctor` and the routes that only read open one: the
 * same guard as a private open, changing nothing. Its folder, and every folder above, must be one
 * no other user can change, and the file must be the user's own and not a link. Others being able
 * to read it is said by `doctor`, and closed by the next private open, not refused here.
 */
export function readableDatabase(path: string): string {
  // Its own folder is the first one looked at.
  refuseOpenAbove(path);
  if (!posix) return path;
  const st = lstatSync(path);
  if (st.isSymbolicLink()) throw new NotPrivate(path, "is a link to somewhere else");
  if (st.uid !== process.getuid?.()) throw new NotPrivate(path, "belongs to another user");
  if (!st.isFile()) throw new NotPrivate(path, "is not a file");
  return path;
}

/**
 * A database to open: its folder made private, and the file with SQLite's own files beside it,
 * where they are there, Pompom's own, closed to others and not links. Nothing else can put a file
 * in the folder once it is private.
 */
export function privateDatabase(path: string): string {
  makePrivateDir(dirname(path));
  // A new database starts as an empty file made owner-only here, since SQLite would make it with
  // the umask's mode; its journal and WAL files then take this file's mode.
  try {
    const fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      PRIVATE_FILE,
    );
    try {
      if (posix) fchmodSync(fd, PRIVATE_FILE);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  for (const p of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
    try {
      checkPrivate(p);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return path;
}

/** Write a file owner-only, durably and atomically: a new temporary file beside it, then a rename. */
/** What Windows says while another program (a virus scanner, a reader) holds a file open. */
const HELD = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * A rename into place. On Windows a file another program holds open for a moment (Defender scans
 * each new file) cannot be replaced: tried again for about a second before giving up, as the vault
 * writer does (a friend's pompom open, 3 November 2026).
 */
export function renameOver(from: string, to: string, waitMs = 1000): void {
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !HELD.has(code) || Date.now() >= end) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export function writePrivateFile(path: string, data: string | Uint8Array, mode = PRIVATE_FILE) {
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  // A new file only, never one already there or a link, so nothing else's mode or place is used.
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    mode,
  );
  try {
    try {
      // The mode given to open is narrowed by the umask, never widened; set it exactly, before the data.
      if (posix) fchmodSync(fd, mode);
      const bytes = typeof data === "string" ? Buffer.from(data) : data;
      for (let at = 0; at < bytes.length; ) {
        const n = writeSync(fd, bytes, at, bytes.length - at);
        if (n <= 0) throw new Error(`${path} could not be written in full.`);
        at += n;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameOver(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  flushFolder(dirname(path));
}

/** Make a rename in a folder durable; where a folder cannot be opened, the rename stands as it is. */
function flushFolder(dir: string) {
  let fd: number;
  try {
    fd = openSync(dir, constants.O_RDONLY);
  } catch {
    return;
  }
  try {
    fsyncSync(fd);
  } catch {
    // Some systems cannot flush a folder; the file itself was flushed.
  } finally {
    closeSync(fd);
  }
}

/** What a check of a whole folder found. */
export interface PrivateReport {
  /** Folders and files whose access by others was taken away. */
  repaired: string[];
  /** Ones that could not be made private, with why. */
  refused: Array<{ path: string; why: string }>;
}

/**
 * The install script's own link in the machine folder (Linux, `docs/linux-build.md`): `current`,
 * owned by this user, leading to one of the versions beside it (`versions/<version>`), the stable
 * path Pompom's command and the login service go through, and on a Mac the old paths kept as
 * links into the app (and the launcher's old name beside it inside the app). The only links Pompom's folders may hold;
 * never followed here, since the version it leads to is checked as itself.
 */
export function isInstallLink(root: string, path: string, st: Stats): boolean {
  if (!st.isSymbolicLink() || st.uid !== process.getuid?.()) return false;
  // On a Mac, the paths an older Pompom uses, kept as links into the Pompom app (macapp/app.ts
  // linkOldPaths), each to its one place there.
  const helpers = join(root, "Pompom.app", "Contents", "Helpers");
  const launchers = join(helpers, "Pompom Service.app", "Contents", "MacOS");
  // From app version 5 the launcher's program is Pompom, its old name a link to it in the same
  // folder, and bin/pompom-launcher names either. Taken a release ahead of that app, so a Pompom
  // rolled back past it (pompom update --back keeps the newer app) still finds its own links.
  const into: Record<string, string[]> = {
    [join(root, "bin", "pompom-launcher")]: [
      join(launchers, "Pompom"),
      join(launchers, "pompom-launcher"),
    ],
    [join(launchers, "pompom-launcher")]: ["Pompom"],
    [join(root, "Notifier", "Pompom.app")]: [join(helpers, "Pompom Notify.app")],
  };
  try {
    const target = readlinkSync(path);
    if (into[path] !== undefined) return into[path].includes(target);
    // The same old name in an app being built beside it (macapp/app.ts, `.app-build-…`), or left
    // there by a build cut short until the next build sweeps it.
    const staged = /^\.app-build-[^/]+$/;
    const tail = join(
      "Pompom.app",
      "Contents",
      "Helpers",
      "Pompom Service.app",
      "Contents",
      "MacOS",
      "pompom-launcher",
    );
    const rel = relative(root, path);
    if (rel.endsWith(`/${tail}`) && staged.test(rel.slice(0, -tail.length - 1)))
      return target === "Pompom";
    return path === join(root, "current") && /^versions\/[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(target);
  } catch {
    return false;
  }
}

/** Every file and folder under `root`, links left out and never followed. */
function pathsUnder(root: string): string[] {
  const out: string[] = [];
  const look = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = join(dir, name);
      try {
        const st = lstatSync(p);
        if (st.isSymbolicLink()) continue;
        out.push(p);
        if (st.isDirectory()) look(p);
      } catch {
        // Gone since the folder was read.
      }
    }
  };
  look(root);
  return out;
}

/**
 * Check a folder and everything in it, as at start and in `doctor`. Links are not followed, and a
 * folder that cannot be made private is not looked into.
 */
export function checkPrivateTree(root: string): PrivateReport {
  const report: PrivateReport = { repaired: [], refused: [] };
  // A folder others can change above the root could swap a folder under the walk for a link, and
  // the walk would follow it: then nothing is changed.
  const open = openAbove(root);
  if (open) {
    report.refused.push({
      path: root,
      why: `is inside ${open}, which other users can change (${openFix(open)})`,
    });
    return report;
  }
  const who = platform().othersAllowed(root);
  if (who) {
    report.refused.push({ path: root, why: `has an access list that lets ${who} in` });
    return report;
  }
  // On Windows each file and folder below has its own list too (Codex: a restored file can carry
  // its own "Users: Read", which a private folder above does not stop). Checked when this runs (at
  // start and by doctor), never on a hot path: the lists are read together first, since one program
  // run for each file made a start on Windows grow by a third of a second with every file kept.
  if (!posix) {
    platform().readAccessLists?.(pathsUnder(root));
    const walk = (dir: string) => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        const p = join(dir, name);
        let st: Stats;
        try {
          st = lstatSync(p);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          report.refused.push({ path: p, why: "is a link to somewhere else" });
          continue;
        }
        const others = platform().othersAllowed(p);
        if (others)
          report.refused.push({ path: p, why: `has an access list that lets ${others} in` });
        if (st.isDirectory()) walk(p);
      }
    };
    walk(root);
    return report;
  }
  const visit = (path: string) => {
    let st: Stats;
    try {
      if (isInstallLink(root, path, lstatSync(path))) return;
      if (checkPrivate(path)) report.repaired.push(path);
      st = lstatSync(path);
    } catch (error) {
      if (error instanceof NotPrivate) report.refused.push({ path, why: error.why });
      else if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        // Unreadable, such as inside a folder of yours closed to you too: said, never fatal.
        report.refused.push({ path, why: `could not be checked (${(error as Error).message})` });
      return;
    }
    if (!st.isDirectory()) return;
    let entries: string[];
    try {
      entries = readdirSync(path);
      // Still the folder that was checked, not a link put in its place while it was being read.
      if (!same(st, lstatSync(path))) throw new Error("changed");
    } catch (error) {
      report.refused.push({ path, why: `could not be read (${(error as Error).message})` });
      return;
    }
    for (const name of entries) visit(join(path, name));
  };
  visit(root);
  return report;
}

/**
 * The nearest folder above `path` that another user could change (writable by others without the
 * sticky bit, or owned by someone other than this user or the system), or null.
 */
function openAbove(path: string): string | null {
  // Both the way the path is written, link by link, and where it leads: a link is only as safe as
  // the folder it sits in, and what it leads to must be safe too.
  const lexical = chainOpen(resolve(dirname(path)), true);
  if (lexical) return lexical;
  // Every link on the way, one at a time: the folder each link's target sits in is checked too
  // (Codex: a link to a link in a shared folder went unchecked between the written path and the
  // real one).
  try {
    let at = resolve(dirname(path));
    for (let hops = 0; hops < 40; hops++) {
      const parts = at.split("/");
      let link: string | undefined;
      for (let i = 2; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join("/") || "/";
        if (lstatSync(prefix).isSymbolicLink()) {
          link = prefix;
          break;
        }
      }
      if (!link) break;
      const target = resolve(dirname(link), readlinkSync(link));
      const open = chainOpen(dirname(target), true);
      if (open) return open;
      at = join(target, at.slice(link.length));
    }
    return chainOpen(realpathSync(dirname(path)), false);
  } catch {
    return dirname(path);
  }
}

function chainOpen(from: string, links: boolean): string | null {
  if (!posix) return listsOpen(from, (at, st) => listAllows(at, st, true));
  const me = process.getuid?.();
  for (let at = from; ; at = dirname(at)) {
    let st: Stats;
    try {
      st = lstatSync(at);
    } catch {
      return at;
    }
    const owner = st.uid === me || st.uid === 0;
    // A link's own mode means nothing; who can replace it is its folder's question, asked next.
    const shared = !(links && st.isSymbolicLink()) && othersWrite(at, st) !== 0;
    if (!owner || shared) return at;
    // Only a right to change what is in it counts here: reading and listing take nothing away.
    if (!st.isSymbolicLink() && listAllows(at, st, true)) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * Which of a folder's write bits let someone else change what is in it: everyone's, and its
 * group's unless that group is the user's alone (Ubuntu's group of one's own, which its umask of
 * 002 leaves able to change `~/.local/share`; 11 November 2026). Who is in any other group is
 * never guessed: a group the user shares, or one that cannot be known for sure (a directory
 * service may add members), is refused with how to close it (`openFix`). The sticky bit stops
 * anyone replacing what is not theirs.
 */
function othersWrite(path: string, st: Stats): number {
  if (st.mode & 0o1000) return 0;
  const bits = st.mode & 0o022;
  if (bits !== 0o020) return bits;
  // With an access list the group bits are its mask, and an entry could let another user in.
  return groupIsMine(st.gid) && folderListFree(path, st) ? 0 : bits;
}

/**
 * Where only access lists say who may change a folder (Windows, which has no owner-only modes):
 * the nearest folder from `from` up whose list lets someone else change what is in it, or one
 * that cannot be looked at, or null. Exported for tests, which give the lists.
 */
export function listsOpen(
  from: string,
  mayChange: (at: string, st: Stats) => string | null,
): string | null {
  for (let at = from; ; at = dirname(at)) {
    let st: Stats;
    try {
      st = lstatSync(at);
    } catch {
      return at;
    }
    if (mayChange(at, st)) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * How to close a folder above Pompom's that others can change, in plain words: the command when it
 * is the user's own (a folder its group can change, when that group is not the user's alone, or
 * one anyone can change), else whose it is.
 */
export function openFix(path: string): string {
  if (!posix)
    return "if only you should change it, remove the entries that let others change it (its Properties, Security, Advanced), or set POMPOM_HOME to a folder of your own";
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch {
    return "it could not be looked at";
  }
  if (st.uid !== process.getuid?.() && st.uid !== 0)
    return "it belongs to another user; set POMPOM_HOME to a folder of your own instead";
  if (st.uid === 0) return "ask whoever looks after this computer to close it";
  if (othersWrite(path, st) === 0) return "remove its access list, which lets others in";
  // Every folder of the user's own above it that others can change too, so one command does.
  const open: string[] = [];
  let bits = 0;
  for (let at = path; ; at = dirname(at)) {
    let up: Stats;
    try {
      up = lstatSync(at);
    } catch {
      break;
    }
    if (up.uid !== process.getuid?.()) break;
    const write = up.isSymbolicLink() ? 0 : othersWrite(at, up);
    if (write) {
      open.push(`'${at.replace(/'/g, "'\\''")}'`);
      bits |= write;
    }
    if (dirname(at) === at) break;
  }
  const who = `${bits & 0o020 ? "g" : ""}${bits & 0o002 ? "o" : ""}`;
  return `if only you should change ${open.length > 1 ? "them" : "it"}, run: chmod ${who}-w ${open.reverse().join(" ")}`;
}

/**
 * A file of Pompom's own that another program (git, SQLite, a copy) made with the umask's mode or
 * its source's: closed to everyone else at once, rather than at the next start (security review,
 * area 5, finding 3). Only the user's own plain file is changed; anything else is left alone.
 */
export function closeOwnFile(path: string): void {
  if (!posix) return;
  let fd: number;
  try {
    // Opened without following a link, and changed through what was opened, so a name swapped
    // in between is never followed.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP") return;
    throw error;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & OPEN) === 0) return;
    fchmodSync(fd, st.mode & ~OPEN & 0o7777);
  } finally {
    closeSync(fd);
  }
}

/**
 * As `closeOwnFile`, by the file's name alone, never opening it: for a database file SQLite holds
 * locks on, which any descriptor closed in this process would let go. Its folder must be one only
 * the user can change, as Pompom's own are, since a name swapped for a link would be followed.
 */
export function closeOwnPath(path: string): void {
  if (!posix) return;
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st?.isFile() || st.uid !== process.getuid?.() || (st.mode & OPEN) === 0) return;
  chmodSync(path, st.mode & ~OPEN & 0o7777);
}

/** What a look at a folder found, changing nothing: for `doctor`. */
export interface PrivateLook {
  /** Folders and files others can read or change: open themselves, and every folder on the way in too. */
  open: string[];
  /**
   * Open by their own modes, but inside a folder of this tree that others cannot pass through, so
   * no one else can reach them (security review, area 5, finding 3: doctor said these could be read).
   */
  closedIn: string[];
  /** Links, and what belongs to another user. */
  foreign: string[];
  /** What could not be looked into. */
  unreadable: string[];
  /** The folder sits in one other users can change, or its access list lets others in. */
  exposed: string | null;
}

/** Look at a folder and everything in it as the start-up check would, changing nothing. */
export function lookPrivateTree(root: string): PrivateLook {
  const look: PrivateLook = { open: [], closedIn: [], foreign: [], unreadable: [], exposed: null };
  const above = openAbove(root);
  const who = above ? null : platform().othersAllowed(root);
  look.exposed = above ?? (who ? root : null);
  const me = process.getuid?.();
  // `reachable`: every folder from the root down to this one lets others pass (search, x). The
  // folders above the root are not counted on: a home folder's group may pass.
  const visit = (path: string, reachable: boolean) => {
    let st: Stats;
    try {
      st = lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") look.unreadable.push(path);
      return;
    }
    if (isInstallLink(root, path, st)) return;
    if (st.isSymbolicLink() || (posix && st.uid !== me)) {
      look.foreign.push(path);
      return;
    }
    if (posix ? !st.isSocket() && (st.mode & OPEN) !== 0 : platform().othersAllowed(path))
      // A file with another name (a hard link) may be reached through a folder outside this tree:
      // never said to be out of reach (Codex).
      (reachable || (st.isFile() && st.nlink > 1) ? look.open : look.closedIn).push(path);
    if (!st.isDirectory()) return;
    let entries: string[];
    try {
      entries = readdirSync(path);
    } catch {
      look.unreadable.push(path);
      return;
    }
    // On Windows the access lists decide alone: every entry counts as reached.
    // A folder closed by its modes may still let others pass by an access list (macOS, Linux ACLs).
    const passable =
      !posix || (reachable && ((st.mode & 0o011) !== 0 || platform().othersAllowed(path) !== null));
    for (const name of entries) visit(join(path, name), passable);
  };
  visit(root, true);
  return look;
}
