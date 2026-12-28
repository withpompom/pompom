// Any Markdown file (docs/markdown-reader-plan.md, Editing): a small writer of its own for files
// that are not Pompom's, with the vault writer's promises (rule 6). Each save checks the file has
// not changed since it was read, stores the version it replaces first (Earlier saves), copies the
// original beside itself keeping its Finder tags, ACL and permissions (ditto: Node's cloning copy
// drops them, seen in the spike), writes the new text into the copy, flushes it, hashes the
// original once more and checks its status unchanged just before the rename (and before each try
// while another program holds it), and renames the copy into place. Every read goes
// through readReached, so a name swapped for a link between the check and the read is caught; the
// folder is checked to be the same folder before the copy and before the rename.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chownSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { platform } from "../platform/platform.ts";
import type { SystemName } from "../platform/types.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { type EarlierSaves, fsyncDir, writeAll } from "./earlier.ts";
import { folderId, hereIs, inFolder, ReachMoved, readCapped, readReached } from "./reach.ts";
import { askDownload, isDataless, onNetworkVolume } from "./volumes.ts";
import {
  forgetFacts,
  knownPlain,
  securityDiffers,
  type WinFacts,
  windowsFacts,
} from "./windows-facts.ts";

/** The home folder's real path and device, once: what the cloud and network checks compare with. */
let homeFacts: { home: string; dev: number } | undefined;
function home(): { home: string; dev: number } {
  if (!homeFacts) {
    const h = realpathSync.native(userInfo().homedir);
    homeFacts = { home: h, dev: statSync(h).dev };
  }
  return homeFacts;
}

/**
 * Linux's extended attributes a save by rename would drop, an access list among them
 * (`system.posix_acl_access`): a file with any opens read-only (docs/markdown-reader-step4-plan.md,
 * part 1), rather than lose them as the parent plan promises not to. The SELinux label is on every
 * file on Fedora and the new file takes its folder's, so it does not count. Read with getfattr, else
 * Python's os.listxattr; with neither (undefined), the file saves as before. Null: they could not
 * be read (a time-out, no access), so the file opens read-only and is asked again next time.
 */
export type AttributesOf = (real: string) => string[] | undefined | null;

const KEPT_BY_RENAME = new Set(["security.selinux"]);

/** getfattr's names: a "# file:" line, then one name a line, then a blank line. */
export const parseGetfattr = (out: string) =>
  out.split("\n").filter((l) => l !== "" && !l.startsWith("# file:"));

/** A file system with no extended attributes at all says so: nothing there to lose. */
const NO_ATTRIBUTES = /not supported|ENOTSUP|EOPNOTSUPP/i;

const readAttributes: AttributesOf = (real) => {
  const run = (program: string, args: string[]) => {
    const r = spawnSync(program, args, {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (r.status === 0) return r.stdout;
    return NO_ATTRIBUTES.test(r.stderr ?? "") ? "" : null;
  };
  if (existsSync("/usr/bin/getfattr")) {
    const out = run("/usr/bin/getfattr", ["--absolute-names", "-m", "-", "--", real]);
    return out === null ? null : parseGetfattr(out);
  }
  if (existsSync("/usr/bin/python3")) {
    const out = run("/usr/bin/python3", [
      "-I",
      "-c",
      "import os,sys\nfor n in os.listxattr(sys.argv[1], follow_symlinks=False): print(n)",
      real,
    ]);
    return out === null ? null : out.split("\n").filter(Boolean);
  }
  return undefined;
};

const attributesSeen = new Map<string, { ctimeMs: number; names: string[] | undefined }>();

/**
 * Every extended attribute of one file with its value in hex (`name` to `0x…`), read with getfattr,
 * else Python; undefined with neither, null when they could not be read.
 */
export type AttributeDump = (path: string) => Map<string, string> | undefined | null;

/** getfattr -d -e hex's lines: "# file:", then `name=0x…` (or a bare name for an empty value). */
export function parseGetfattrDump(out: string): Map<string, string> {
  const got = new Map<string, string>();
  for (const line of out.split("\n")) {
    if (line === "" || line.startsWith("# file:")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) got.set(line, "");
    else got.set(line.slice(0, eq), line.slice(eq + 1));
  }
  return got;
}

const dumpAttributes: AttributeDump = (path) => {
  const run = (program: string, args: string[]) => {
    const r = spawnSync(program, args, {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (r.status === 0) return r.stdout;
    return NO_ATTRIBUTES.test(r.stderr ?? "") ? "" : null;
  };
  if (existsSync("/usr/bin/getfattr")) {
    const out = run("/usr/bin/getfattr", [
      "--absolute-names",
      "-d",
      "-e",
      "hex",
      "-m",
      "-",
      "--",
      path,
    ]);
    return out === null ? null : parseGetfattrDump(out);
  }
  if (existsSync("/usr/bin/python3")) {
    const out = run("/usr/bin/python3", [
      "-I",
      "-c",
      "import os,sys\np=sys.argv[1]\nfor n in os.listxattr(p, follow_symlinks=False): print(n+'=0x'+os.getxattr(p, n, follow_symlinks=False).hex())",
      path,
    ]);
    return out === null ? null : parseGetfattrDump(out);
  }
  return undefined;
};

/**
 * What a save on Linux learns from its copy before the copy takes the file's name (Codex): a
 * refusal if the copy's SELinux label is not the original's, or if it carries an attribute the
 * original has not (a folder's default access list gives it one), either of which the rename would
 * change; else the copy's attributes, recorded for the saved file (undefined when no program
 * reads them).
 */
export function copyAttributes(
  original: string,
  copy: string,
  dump: AttributeDump = dumpAttributes,
): { refuse: string } | { names: string[] | undefined } {
  const o = dump(original);
  const c = dump(copy);
  if (o === undefined || c === undefined) return { names: undefined };
  if (o === null || c === null)
    return { refuse: "Pompom could not read this file's attributes, so it did not save." };
  const label = o.get("security.selinux");
  if (label !== undefined && c.get("security.selinux") !== label)
    return {
      refuse: "Saving here would change this file's SELinux label, so Pompom did not save.",
    };
  // The copy given what the original has not (a folder's default access list): saving would
  // change who may read it, refused as on Windows (Claude review: recorded only, it changed once).
  const names = [...c.keys()].filter((n) => !KEPT_BY_RENAME.has(n));
  if (names.some((n) => o.get(n) !== c.get(n)))
    return { refuse: "Saving here would change who may read this file, so Pompom did not save." };
  return { names };
}

/** Pompom's own saved file at `real`: its attributes as its copy had them, as of its status time. */
function attributesAt(real: string, ctimeMs: number, names: string[] | undefined): void {
  if (names === undefined) attributesSeen.delete(real);
  else attributesSeen.set(real, { ctimeMs, names });
}

/** The attributes of `real` that a rename would lose, asked again only when its status changed. */
export function extraAttributes(
  real: string,
  ctimeMs: number,
  read: AttributesOf = readAttributes,
): string[] | undefined | null {
  const seen = attributesSeen.get(real);
  if (seen && seen.ctimeMs === ctimeMs) return seen.names;
  const got = read(real);
  // Not known this time: read-only now, and asked again at the next look.
  if (got === null) return null;
  const names = got?.filter((n) => !KEPT_BY_RENAME.has(n));
  if (attributesSeen.size > 1000) attributesSeen.clear();
  attributesSeen.set(real, { ctimeMs, names });
  return names;
}

/** Larger files open read-only, to keep typing within its budget. */
export const MAX_BYTES = 2 * 1024 * 1024;
/** Larger files are not read at all: Pompom says so rather than load them into the server. */
export const MAX_READ = 20 * 1024 * 1024;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** The writer's own temporary files: found and swept when the grant is next opened. */
const TEMP = /^\.(.+)\.pompom-[0-9a-f]{8}(?:[0-9a-f]{8})?\.tmp$/;

export const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export interface OpenedText {
  /** The text the editor shows: no byte-order mark, lines separated by "\n". */
  text: string;
  /** The hash of the bytes on disk, to give back with a write. */
  hash: string;
  /** How the bytes differ from `text`, put back on saving. */
  bom: boolean;
  eol: "\n" | "\r\n";
  /** Why it cannot be written, in one line, if it cannot. */
  readOnly?: string;
}

/** What `cannotWrite` asks of the system beyond the file, given by tests. */
export interface WriteFacts {
  system: SystemName;
  attributes: AttributesOf;
  /** This person's groups, their own first. */
  groups: () => number[];
  /** Windows: the file's attributes and access list (null: not read). */
  windows?: (real: string) => WinFacts | null;
}

const liveFacts = (): WriteFacts => ({
  system: platform().system,
  attributes: readAttributes,
  groups: () => [process.getgid?.() ?? -1, ...(process.getgroups?.() ?? [])],
  windows: (real) => windowsFacts([], [real]).get(real) ?? null,
});

/** Why a file cannot be written in place, from what the disk says of it, or undefined. */
export function cannotWrite(real: string, facts: WriteFacts = liveFacts()): string | undefined {
  const st = statSync(real);
  const linux = facts.system === "linux";
  if (st.size > MAX_BYTES) return "Over 2 MB: Pompom shows it, read only, to keep typing fast.";
  if (st.nlink > 1) return "This file has other hard links, so saving here would part them.";
  if (process.getuid && st.uid !== process.getuid())
    return `This file belongs to someone else on this ${facts.system === "darwin" ? "Mac" : "computer"}.`;
  if (linux && !facts.groups().includes(st.gid))
    return "This file's group is one you are not in, so saving here would change who may read it.";
  if (linux) {
    const extra = extraAttributes(real, st.ctimeMs, facts.attributes);
    if (extra === null)
      return "Pompom could not read this file's attributes, so it opens read only for now.";
    if (extra && extra.length > 0)
      return "This file has an access list or attributes of its own, which saving here would lose.";
  }
  if (facts.system === "win32") {
    // Windows' copy keeps the file's attributes and named streams (the internet mark among them)
    // but gives the copy its folder's access list, so a file with one of its own opens read-only
    // rather than lose it (part 1, the writer).
    const w = facts.windows?.(real) ?? null;
    if (!w || w.ownAcl === undefined || !w.sddl || !w.owner || !w.me)
      return "Pompom could not read this file's access list, so it opens read only for now.";
    // Another's file: a copy would be the user's (Codex: the parent plan refuses a foreign owner). The
    // copy is owned by the owner Windows gives what Pompom makes (the last of `me`), so a file
    // owned otherwise could never be saved without changing its owner (Claude review).
    if (w.owner !== w.me[w.me.length - 1])
      return "This file belongs to someone else on this computer.";
    if (w.ownAcl) return "This file has an access list of its own, which saving here would lose.";
  }
  if (onNetworkVolume(real, st, home().dev))
    return "This file is on a network drive, where Pompom cannot save it safely.";
  try {
    accessSync(real, constants.W_OK);
  } catch {
    return "This file is read only.";
  }
  try {
    accessSync(dirname(real), constants.W_OK);
  } catch {
    return "Pompom cannot save beside this file: its folder is read only.";
  }
  return undefined;
}

const OBSIDIAN =
  "This is part of an Obsidian vault: Pompom shows its files; Import brings a copy into Pompom.";

/** A cloud file not downloaded yet: Pompom asked macOS for it; the page asks again in a moment. */
export class OpenedNotDownloaded extends Error {
  constructor() {
    super(
      "This file is in the cloud and not downloaded yet: Pompom asked macOS to download it. It opens in a moment.",
    );
    this.name = "OpenedNotDownloaded";
  }
}

/** Read a file for the editor, saying why it is read only if it is. */
export function readOpened(real: string, otherVault?: string): OpenedText {
  const st = statSync(real);
  if (st.size > MAX_READ) throw new Error("This file is over 20 MB, so Pompom does not open it.");
  // Reading it would wait on the network inside the server: ask for it instead.
  if (isDataless(real, st, home().home)) {
    askDownload(real);
    throw new OpenedNotDownloaded();
  }
  const bytes = readReached(real, MAX_READ);
  if (bytes.length > MAX_READ)
    throw new Error("This file is over 20 MB, so Pompom does not open it.");
  const hash = hashOf(bytes);
  const bom = bytes.subarray(0, 3).equals(BOM);
  const body = bom ? bytes.subarray(3) : bytes;
  let readOnly: string | undefined;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(body);
    readOnly = "This file is not UTF-8 text, so it is shown with replacement characters.";
  }
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length;
  const bareCr = (text.match(/\r(?!\n)/g) ?? []).length;
  let eol: "\n" | "\r\n" = "\n";
  if (crlf > 0 && crlf === lf && bareCr === 0) {
    eol = "\r\n";
    text = text.replace(/\r\n/g, "\n");
  } else if (crlf > 0 || bareCr > 0) {
    readOnly ??= "This file mixes line endings, so Pompom shows it read only.";
  }
  // UTF-16 with no mark reads as plain letters with empty bytes between: words typed there would be lost.
  if (!savedAsUtf8(bytes)) readOnly ??= "This file is not saved as UTF-8 text, so it is read only.";
  // A second byte-order mark, or one left in the text, cannot be kept byte for byte.
  if (text.startsWith("﻿")) readOnly ??= "This file starts with two byte-order marks.";
  if (otherVault) readOnly ??= OBSIDIAN;
  readOnly ??= cannotWrite(real);
  return { text, hash, bom, eol, ...(readOnly ? { readOnly } : {}) };
}

/**
 * Why text from the editor cannot be saved byte for byte, or undefined: readOpened never gives out
 * a carriage return or a leading byte-order mark, so one arriving was not typed in Pompom.
 */
export function badText(text: string): string | undefined {
  if (text.includes("\r"))
    return "Lines are separated by \\n: the file's own endings are put back on saving.";
  if (text.startsWith("﻿"))
    return "The text starts with a byte-order mark: the file's own is put back on saving.";
  return undefined;
}

/** The bytes a save writes: the text with the file's own line separator and byte-order mark. */
export function bytesFor(text: string, shape: { bom: boolean; eol: "\n" | "\r\n" }): Buffer {
  const bad = badText(text);
  if (bad) throw new Error(bad);
  const body = Buffer.from(shape.eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text, "utf8");
  return shape.bom ? Buffer.concat([BOM, body]) : body;
}

export class OpenedConflict extends Error {
  constructor() {
    super("The file changed since it was read: Pompom reads it again rather than overwrite it.");
    this.name = "OpenedConflict";
  }
}

/** A save that could not be made, said in fixed words: never a path or a program's own message. */
export class OpenedSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenedSaveError";
  }
}

export interface SaveOptions {
  /** Where the version replaced is kept first; a save that cannot keep it does not happen. */
  earlier: EarlierSaves;
  /** For tests: called in the folder just before the copy is made. */
  beforeCopy?: () => void;
  /** For tests: called after the copy is made, before it is opened to write. */
  afterCopy?: () => void;
  /** For tests: called after the copy is written, just before the folder and hash checks. */
  beforeRename?: () => void;
  /** For tests: called before each try of the rename, the first included. */
  beforeTry?: (i: number) => void;
  /** For tests: the error codes of a file another program holds (else the system's). */
  heldCodes?: readonly string[];
}

/** A file of the working folder, read without following a link, at most limit + 1 bytes. */
function readHere(name: string, limit: number): Buffer {
  // Not blocking: a name swapped for a FIFO must not hold the save (see openIn).
  const fd = openSync(
    name,
    constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!fstatSync(fd).isFile()) throw new ReachMoved();
    return readCapped(fd, limit);
  } finally {
    closeSync(fd);
  }
}

function fsyncFolder(dir: string): void {
  try {
    fsyncDir(dir);
  } catch {
    // Some file systems do not flush a folder; the rename has still happened.
  }
}

/** Remove a temporary file of the working folder only if it holds one of `mine`, unlinked. */
function removeOurs(tmp: string, mine: Buffer[]): void {
  try {
    const st = lstatSync(tmp);
    if (!st.isFile() || st.nlink !== 1) return;
    const got = readHere(tmp, Math.max(0, ...mine.map((m) => m.length)));
    if (mine.some((m) => m.length > 0 && got.equals(m)) || st.size === 0) rmSync(tmp);
  } catch {
    // Gone, or not Pompom's: left.
  }
}

/** The writer's facts of a file on Windows, known from the look cannotWrite just took. */
const windowsDeep = (real: string) => windowsFacts([], [real]).get(real) ?? null;

/** How long a rename waits while another program holds the file on Windows, as the vault's writer. */
const HELD_WAITS_MS = [10, 20, 40, 80, 150, 250];

/**
 * Rename `tmp` over `name`, waiting a moment while another program holds it (Windows: an editor
 * or a virus check that opened it without letting it be replaced). `still` is asked before every
 * try, so a file changed meanwhile is never replaced. Never a fallback to writing in place.
 */
function renameWhileHeld(
  tmp: string,
  name: string,
  still: () => void,
  o: Pick<SaveOptions, "beforeTry" | "heldCodes"> = {},
): void {
  const codes = o.heldCodes ?? platform().heldCodes;
  for (let i = 0; ; i++) {
    try {
      o.beforeTry?.(i);
      still();
      renameSync(tmp, name);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const wait = HELD_WAITS_MS[i];
      if (!code || !codes.includes(code)) throw e;
      if (wait === undefined)
        throw new OpenedSaveError(
          "Another program has this file open and will not let it be replaced. Close it there, then save again.",
        );
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

const tempName = (name: string) => `.${name}.pompom-${randomBytes(8).toString("hex")}.tmp`;

/**
 * Write `bytes` over the file at `real` if it still hashes to `expected`. Returns the new hash.
 * Throws OpenedConflict if it changed, ReachMoved if the name or its folder was swapped, and
 * OpenedSaveError, in fixed words, if it may not or could not be written.
 */
/**
 * The file's status moved during a save while its bytes stayed as they were (a sync client marking
 * it, its permissions changed): the save starts again, so its copy carries the new status.
 */
class StatusMoved extends Error {}

/** How many times a save starts again when the file's status moved under it. */
const STATUS_TRIES = 3;

export function saveOpened(real: string, bytes: Buffer, expected: string, o: SaveOptions): string {
  for (let i = 0; ; i++) {
    try {
      return saveOnce(real, bytes, expected, o, i === 0);
    } catch (e) {
      if (!(e instanceof StatusMoved)) throw e;
      // Moving each time: another program is busy with it; read again rather than race it.
      if (i + 1 >= STATUS_TRIES) throw new OpenedConflict();
    }
  }
}

function saveOnce(
  real: string,
  bytes: Buffer,
  expected: string,
  o: SaveOptions,
  first: boolean,
): string {
  const system = platform().system;
  // The file's status before anything is judged: a change of its permissions, owner, group,
  // attributes or access list during the save moves it, and the save then stops (Codex: the copy
  // would otherwise put back what the file had at the start, the held-file waits included).
  const atStart = lstatSync(real);
  const why = cannotWrite(real);
  if (why) throw new OpenedSaveError(why);
  // Windows: what the copy carries and must match, known from the look cannotWrite just took.
  const win = system === "win32" ? windowsDeep(real) : null;
  if (system === "win32" && (!win?.sddl || !win.me))
    throw new OpenedSaveError("Pompom could not read this file's access list, so it did not save.");
  const folder = dirname(real);
  const name = basename(real);
  const id = folderId(folder);
  if (id.split("\0")[0] !== folder) throw new ReachMoved();
  // Capped: a file grown past what Pompom opens cannot match the hash it was opened with.
  const before = readReached(real, MAX_READ);
  if (hashOf(before) !== expected) throw new OpenedConflict();
  if (bytes.equals(before)) return expected;
  // The version replaced is kept first; if it cannot be, nothing is written. Once: a save that
  // starts again replaces the same version.
  if (first) o.earlier.keep(real, before);
  // This save itself is held aside before the file is replaced, so once it is, it can be had back
  // even if another app writes over it before Pompom's next save (hunt W, finding 8). Held first,
  // as the version replaced is kept first (Codex: held after, a full disk lost it unseen, and a
  // save held late could take the place of a later one's).
  try {
    o.earlier.made(real, bytes);
  } catch {
    throw new OpenedSaveError("Pompom could not keep a copy of this save, so it did not save.");
  }
  const started = Date.now();
  inFolder(folder, id, () => {
    sweepHere();
    const tmp = tempName(name);
    try {
      o.beforeCopy?.();
      try {
        // "./": a name starting with "-" is a file, never an option (Codex).
        if (platform().system === "darwin")
          execFileSync("/usr/bin/ditto", [`./${name}`, `./${tmp}`], {
            stdio: "ignore",
            timeout: 10_000,
          });
        else {
          copyFileSync(name, tmp, constants.COPYFILE_EXCL);
          // On Windows the copy (CopyFileW) keeps the file's named streams, the "downloaded from
          // the internet" mark among them, and its attributes; truncating it below empties only
          // its text.
          // The copy is this person's, with their own group: given the original's group back
          // where they may (they are in it), so who may read it stays as it was.
          if (system === "linux") {
            const gid = statSync(name).gid;
            try {
              if (lstatSync(tmp).gid !== gid) chownSync(tmp, -1, gid);
            } catch {
              throw new OpenedSaveError(
                "Pompom could not give its copy this file's group, so it did not save.",
              );
            }
          }
        }
      } catch (e) {
        if (e instanceof OpenedSaveError) throw e;
        throw new OpenedSaveError(
          "Pompom could not make its copy beside this file, so it did not save.",
        );
      }
      o.afterCopy?.();
      // What the copy carries that the saved file will: on Linux its attributes and SELinux
      // label, on Windows its owner and access list, each checked against the original's.
      let linuxNames: string[] | undefined;
      if (system === "linux") {
        const got = copyAttributes(`./${name}`, `./${tmp}`);
        if ("refuse" in got) throw new OpenedSaveError(got.refuse);
        linuxNames = got.names;
      }
      let winSddl = win?.sddl;
      if (system === "win32" && win?.sddl && !win.verified) {
        const copyPath = join(folder, tmp);
        const copy = windowsDeep(copyPath);
        forgetFacts(copyPath);
        if (!copy?.sddl)
          throw new OpenedSaveError(
            "Pompom could not read its copy's access list, so it did not save.",
          );
        if (securityDiffers(win.sddl, copy.sddl))
          throw new OpenedSaveError(
            "Saving here would change who may read this file, so Pompom did not save.",
          );
        winSddl = copy.sddl;
      }
      const fd = openSync(
        tmp,
        constants.O_RDWR | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0),
      );
      try {
        // The copy must be Pompom's own new file: one name only, the one just made, made during
        // this save and holding exactly the version being replaced (Codex: a hard link, or another
        // file moved onto its name, would otherwise be truncated). Whatever file could pass this
        // held only the bytes Earlier saves has just kept.
        const st = fstatSync(fd);
        const at = lstatSync(tmp);
        if (
          !st.isFile() ||
          st.nlink !== 1 ||
          at.dev !== st.dev ||
          at.ino !== st.ino ||
          // Made during this save (a copy left over from another is not this one). On the Mac and
          // Linux by its status change: not its birth time, which ditto copies from the original
          // (a file made weeks ago could never be saved; browser test). On Windows by its birth
          // time: CopyFileW gives the copy the original's change time (windows-facts.test.ts).
          // Neither time keeps out a file moved onto the copy's name (a rename moves the change
          // time; NTFS name tunnelling and SetFileTime give a birth time): one name only, the
          // same file as the name, and exactly the bytes just kept do.
          (system === "win32" ? st.birthtimeMs : st.ctimeMs) < started - 2000 ||
          st.size !== before.length ||
          !readCapped(fd, before.length).equals(before)
        )
          throw new ReachMoved();
        ftruncateSync(fd, 0);
        writeAll(fd, bytes);
        fsyncSync(fd);
        o.beforeRename?.();
        // The last moment, before every try, the waits for a held file included (Codex): the same
        // folder, the same copy, still Pompom's alone, and the file unchanged in its bytes and in
        // its status. Another program's change in the few milliseconds after this is the one
        // window left, stated as such in the plan.
        renameWhileHeld(
          tmp,
          name,
          () => {
            hereIs(id);
            const copy = lstatSync(tmp);
            if (copy.dev !== st.dev || copy.ino !== st.ino || copy.nlink !== 1)
              throw new ReachMoved();
            // Capped: a file grown past what Pompom opens cannot match the hash it was opened with.
            if (hashOf(readHere(name, MAX_READ)) !== expected) throw new OpenedConflict();
            // The same bytes, but its status moved (a sync client's mark, a permission changed):
            // started again, so the copy carries what the file has now (Claude review).
            const now = lstatSync(name);
            if (
              now.dev !== atStart.dev ||
              now.ino !== atStart.ino ||
              now.ctimeMs !== atStart.ctimeMs
            )
              throw new StatusMoved();
          },
          o,
        );
      } finally {
        closeSync(fd);
      }
      // The saved file carries what its copy did: known, so the next save asks no program for
      // what Pompom has just seen (Claude review: one per autosave otherwise). After the handle
      // is closed, which on Windows moves the file's times (Claude review).
      if (system === "linux") attributesAt(real, lstatSync(name).ctimeMs, linuxNames);
      if (system === "win32" && win && winSddl) knownPlain(real, win, winSddl);
    } catch (e) {
      // Only Pompom's own copy is taken away: a file another program moved onto its name stays.
      removeOurs(tmp, [before, bytes]);
      if (
        e instanceof OpenedConflict ||
        e instanceof ReachMoved ||
        e instanceof OpenedSaveError ||
        e instanceof StatusMoved
      )
        throw e;
      throw new OpenedSaveError("Pompom could not save this file.");
    }
    fsyncFolder(".");
  });
  return hashOf(bytes);
}

/**
 * Make a new Markdown file at `real` (its folder already reached inside the grant), never over a
 * file that is there: the text is written and flushed in a temporary file first, then given its
 * name by a hard link, which fails if the name is taken, so the name never shows a part-written
 * file (Codex). Returns the new file's hash.
 */
export function createOpened(
  real: string,
  bytes: Buffer,
  o: { beforeLink?: () => void } = {},
): string {
  const folder = dirname(real);
  const name = basename(real);
  const id = folderId(folder);
  if (id.split("\0")[0] !== folder) throw new ReachMoved();
  inFolder(folder, id, () => {
    const tmp = tempName(name);
    let made: { dev: number; ino: number } | undefined;
    try {
      const fd = openSync(
        tmp,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o644,
      );
      try {
        writeAll(fd, bytes);
        fsyncSync(fd);
        o.beforeLink?.();
        hereIs(id);
        // The name is given to the very file written, still open here (Codex: a file put in its
        // place before the link would be published as the user's).
        const ours = fstatSync(fd);
        made = ours;
        const at = lstatSync(tmp);
        if (!at.isFile() || at.dev !== ours.dev || at.ino !== ours.ino || at.nlink !== 1)
          throw new ReachMoved();
        try {
          linkSync(tmp, name);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new OpenedExists();
          throw e;
        }
        // Swapped in the moment between the look and the link: what got the name is not the user's.
        const named = lstatSync(name);
        if (named.dev !== ours.dev || named.ino !== ours.ino) {
          takeBack(name, tmp);
          throw new ReachMoved();
        }
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      if (e instanceof OpenedExists || e instanceof ReachMoved) throw e;
      throw new OpenedSaveError("Pompom could not make this file.");
    } finally {
      // The temporary name of the file written goes; anything else put there stays.
      try {
        const t = lstatSync(tmp);
        if (made && t.dev === made.dev && t.ino === made.ino) rmSync(tmp);
        else removeOurs(tmp, [bytes]);
      } catch {
        // Gone.
      }
    }
    fsyncFolder(".");
  });
  return hashOf(bytes);
}

/**
 * A new file's name got another program's file (put at the temporary name just before the link):
 * the name is taken back, never by removing whatever holds it after a look (Codex review 3: a file
 * put there after the look would be removed). What holds the name is first moved to a name of
 * Pompom's own that no other program knows, and only there judged: removed if it is the very file
 * still at the temporary name (so it lives on there), else given its name back if that is free, and
 * otherwise left where it is, under a name the orphan sweep never takes.
 */
function takeBack(name: string, tmp: string): void {
  const held = `.${name}.pompom-held-${randomBytes(8).toString("hex")}`;
  try {
    renameSync(name, held);
  } catch {
    return;
  }
  try {
    const h = lstatSync(held);
    let t: { dev: number; ino: number } | undefined;
    try {
      t = lstatSync(tmp);
    } catch {
      t = undefined;
    }
    if (t && h.dev === t.dev && h.ino === t.ino && h.nlink >= 2) {
      rmSync(held);
      return;
    }
    // Not shown to be the file the link gave the name: put back, never over another.
    linkSync(held, name);
    rmSync(held);
  } catch {
    // The name was taken again meanwhile: the file stays under Pompom's held name.
  }
}

/** A new file's name is taken. */
export class OpenedExists extends Error {
  constructor() {
    super("A file of that name is already there.");
    this.name = "OpenedExists";
  }
}

/**
 * Sweep the writer's temporary files a crash left in a folder: returns how many went. Judged by
 * when the temporary file was made (ditto keeps the original's modification time on the copy).
 */
export function sweepOrphans(folder: string, olderThanMs = 60_000, now = Date.now()): number {
  let id: string;
  try {
    id = folderId(folder);
  } catch {
    return 0;
  }
  if (id.split("\0")[0] !== folder) return 0;
  try {
    return inFolder(folder, id, () => sweepHere(olderThanMs, now));
  } catch {
    return 0;
  }
}

/** The sweep, in the working folder inFolder() checked: names only, so nothing outside is reached. */
function sweepHere(olderThanMs = 60_000, now = Date.now()): number {
  let n = 0;
  let names: string[];
  try {
    names = readdirSync(".");
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!TEMP.test(name)) continue;
    try {
      const st = lstatSync(name);
      // When it was last written, not its birth time, which ditto copies from the original.
      if (st.isFile() && now - st.mtimeMs > olderThanMs) {
        rmSync(name);
        n++;
      }
    } catch {
      // Gone meanwhile.
    }
  }
  return n;
}
