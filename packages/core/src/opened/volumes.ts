// Any Markdown file (docs/markdown-reader-plan.md, Editing, "When a file opens read-only"): two
// cases the disk itself decides. An iCloud (or other cloud drive) file not downloaded yet is not
// read, since reading it would make the server wait on the network: Pompom asks macOS to download
// it and says so, and the page opens it when asked again. A file on a network volume, where a
// rename is not known to be atomic, opens read only.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, type Stats } from "node:fs";
import { userInfo } from "node:os";
import { platform } from "../platform/platform.ts";
import { within } from "./path-shape.ts";

/** macOS's flag for a file whose contents are still in the cloud (sys/stat.h). */
const SF_DATALESS = 0x40000000;

/** How long one `stat` may take. */
const STAT_MS = 2000;

let homeOnce: string | undefined;
/** This person's home folder, as a real path: what `inCloud` compares with. */
export const realHome = () => (homeOnce ??= realpathSync.native(userInfo().homedir));

/** The cloud places: iCloud Drive and the file providers in CloudStorage. */
export const inCloud = (real: string, home: string) =>
  within(real, `${home}/Library/Mobile Documents`) || within(real, `${home}/Library/CloudStorage`);

/**
 * A quick look that needs no program: a cloud file with a size but no blocks on disk may be
 * dataless, or only compressed: the flags decide (`isDataless`, `datalessAmong`).
 */
export const maybeDataless = (real: string, st: Pick<Stats, "size" | "blocks">, home: string) =>
  platform().system === "darwin" && st.size > 0 && st.blocks === 0 && inCloud(real, home);

/** The file's flags as macOS keeps them, or undefined if they cannot be read. */
export type FlagsOf = (real: string) => number | undefined;

const statFlags = (real: string, timeout = STAT_MS): number | undefined => {
  try {
    const out = execFileSync("/usr/bin/stat", ["-f", "%Xf", real], {
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const n = Number.parseInt(out.trim(), 16);
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
};

/** Many files' flags at once; the answer holds only the files whose flags could be read. */
export type FlagsOfMany = (reals: string[]) => Map<string, number>;

/** Arguments for one `stat`, well under the Mac's 1 MB limit on a program's arguments. */
const STAT_BYTES = 256 * 1024;

/** All of a listing's flags are asked for within this long: the server waits for them. */
const LOOK_MS = 5000;

/** A reader of flags with one time limit over all its calls; past it, the rest stay unknown. */
export function flagsWithin(limit = LOOK_MS, now: () => number = Date.now): FlagsOfMany {
  const end = now() + limit;
  const left = () => Math.min(STAT_MS, end - now());
  return (all) => {
    const flags = new Map<string, number>();
    // `stat` prints a name as it is, so a line break in one would read as another file's line:
    // those are asked one at a time, where the answer is the flags alone.
    for (const real of all) {
      if (!real.includes("\n")) continue;
      const ms = left();
      if (ms <= 0) return flags;
      const n = statFlags(real, ms);
      if (n !== undefined) flags.set(real, n);
    }
    const reals = all.filter((real) => !real.includes("\n"));
    const asked = new Set(reals);
    let start = 0;
    while (start < reals.length) {
      const timeout = left();
      if (timeout <= 0) break;
      let stop = start;
      let bytes = 0;
      while (stop < reals.length) {
        bytes += Buffer.byteLength(reals[stop] as string) + 1;
        if (bytes > STAT_BYTES && stop > start) break;
        stop++;
      }
      // `stat` goes on past a file it cannot read, which then has no line of its own.
      const run = spawnSync("/usr/bin/stat", ["-f", "%Xf %N", ...reals.slice(start, stop)], {
        encoding: "utf8",
        timeout,
        stdio: ["ignore", "pipe", "ignore"],
      });
      // Timed out: the rest are left unknown.
      if (run.error || run.signal) break;
      for (const line of run.stdout.split("\n")) {
        const at = line.indexOf(" ");
        const n = Number.parseInt(line.slice(0, at), 16);
        const real = line.slice(at + 1);
        if (at > 0 && Number.isFinite(n) && asked.has(real)) flags.set(real, n);
      }
      start = stop;
    }
    return flags;
  };
}

/** Whether the file's contents are still in the cloud: the quick look, then its flags. */
export function isDataless(
  real: string,
  st: Pick<Stats, "size" | "blocks">,
  home: string,
  flagsOf: FlagsOf = statFlags,
): boolean {
  return cloudState(real, st, home, flagsOf) === "away";
}

/**
 * Whether a cloud file's contents are here, away, or unknown (its flags could not be read): what a
 * read that must never wait on the network goes by, treating unknown as away.
 */
export function cloudState(
  real: string,
  st: Pick<Stats, "size" | "blocks">,
  home: string,
  flagsOf: FlagsOf = statFlags,
): "here" | "away" | "unknown" {
  if (!maybeDataless(real, st, home)) return "here";
  const flags = flagsOf(real);
  if (flags === undefined) return "unknown";
  return (flags & SF_DATALESS) !== 0 ? "away" : "here";
}

/**
 * `isDataless` for a whole listing, with one program for many files. A cloud file with a size and
 * no blocks may only be compressed, which is why the flags decide. `unknown` holds the files whose
 * flags could not be read.
 */
export function datalessAmong(
  files: { real: string; st: Pick<Stats, "size" | "blocks"> }[],
  home: string,
  flagsOfMany: FlagsOfMany = flagsWithin(),
): { away: Set<string>; unknown: Set<string> } {
  const away = new Set<string>();
  const unknown = new Set<string>();
  const maybe = files.filter((f) => maybeDataless(f.real, f.st, home)).map((f) => f.real);
  if (maybe.length === 0) return { away, unknown };
  const flags = flagsOfMany(maybe);
  for (const real of maybe) {
    const n = flags.get(real);
    if (n === undefined) unknown.add(real);
    else if ((n & SF_DATALESS) !== 0) away.add(real);
  }
  return { away, unknown };
}

/** Ask macOS to download a cloud file, without waiting for it. Never throws. */
export function askDownload(real: string): void {
  try {
    const child = spawn("/usr/bin/brctl", ["download", real], {
      stdio: "ignore",
      detached: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The page still says the file is not downloaded; Finder can download it.
  }
}

/**
 * File systems over a network, where Pompom does not trust a rename to be atomic: the Mac's names
 * and Linux's (docs/markdown-reader-step4-plan.md, part 1).
 */
const NETWORK = new Set([
  "smbfs",
  "nfs",
  "afpfs",
  "webdav",
  "ftp",
  "cifs",
  "osxfuse",
  "macfuse",
  "nfs4",
  "smb3",
  "smb2",
  "sshfs",
  "fuse.sshfs",
  "9p",
  "davfs",
  "fuse.davfs",
  "fuse.rclone",
  "afs",
  "ceph",
  "glusterfs",
  "fuse.glusterfs",
]);

export interface Mount {
  point: string;
  type: string;
}

let mounts: { at: number; list: Mount[] } | undefined;

let readMountInfo = () => readFileSync("/proc/self/mountinfo", "utf8");

/** For tests: read the kernel's mount list from here instead (undefined puts it back). */
export function useMountInfo(read: (() => string) | undefined): void {
  readMountInfo = read ?? (() => readFileSync("/proc/self/mountinfo", "utf8"));
}

/**
 * The mount table: on a Mac read from `mount` at most once a minute; on Linux from the kernel's
 * own list at every call, never kept, so a mount made inside a grant after it was made counts at
 * once (part 1, "No way out through a mount"; Codex: kept even two seconds, a bind mount made
 * meanwhile passed). The file is the kernel's, read without a program.
 */
export function mountTable(now = Date.now(), system = platform().system): Mount[] {
  if (system === "linux") {
    try {
      return parseMountInfo(readMountInfo());
    } catch {
      // Unreadable: no mount is known, so every mount check refuses (mountsKnown).
      return [];
    }
  }
  if (mounts && now - mounts.at < 60_000) return mounts.list;
  let list: Mount[] = [];
  try {
    const out = execFileSync("/sbin/mount", [], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    list = parseMounts(out);
  } catch {
    list = [];
  }
  mounts = { at: now, list };
  return list;
}

/**
 * Linux's `/proc/self/mountinfo` lines: "<id> <parent> <dev> <root> <point> <options> [fields] -
 * <type> <source> <options>", the point with space, tab, line break and backslash written in octal.
 */
export function parseMountInfo(out: string): Mount[] {
  const list: Mount[] = [];
  const octal = (s: string) =>
    s.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(Number.parseInt(o, 8)));
  for (const line of out.split("\n")) {
    const fields = line.split(" ");
    const dash = fields.indexOf("-", 6);
    const point = fields[4];
    const type = dash > 0 ? fields[dash + 1] : undefined;
    if (point?.startsWith("/") && type) list.push({ point: octal(point), type });
  }
  return list;
}

/** `mount`'s lines: "<what> on <point> (<type>, <options>)". */
export function parseMounts(out: string): { point: string; type: string }[] {
  const list: { point: string; type: string }[] = [];
  for (const line of out.split("\n")) {
    const m = / on (\/.*?) \(([^,)]+)/.exec(line);
    if (m?.[1] && m[2]) list.push({ point: m[1], type: m[2].trim() });
  }
  return list;
}

/** The type of the file system holding `real`: the deepest mount point above it. */
export function fileSystemOf(real: string, table: { point: string; type: string }[]) {
  let best: { point: string; type: string } | undefined;
  // `>=`: of mounts at one point the last listed is on top (autofs, then the NFS it mounted).
  for (const m of table)
    if (within(real, m.point, false) && (!best || m.point.length >= best.point.length)) best = m;
  return best?.type;
}

/**
 * Whether `real` is on a network volume. Only a file on another device than the home folder is
 * looked up, so the usual case asks no program.
 */
export function onNetworkVolume(
  real: string,
  st: Pick<Stats, "dev">,
  homeDev: number,
  table: () => Mount[] = () => mountTable(Date.now()),
  system = platform().system,
): boolean {
  // Windows: a share, or a mapped drive, has a real path starting with `\\` (part 1 refuses it).
  if (system === "win32") return real.startsWith("\\\\");
  // On a Mac the home's own disk is local; on Linux the home itself may be on NFS, so every file
  // is looked up (the table is a file read, no program).
  if (system === "darwin" && st.dev === homeDev) return false;
  const type = fileSystemOf(real, table());
  return type !== undefined && NETWORK.has(type);
}
