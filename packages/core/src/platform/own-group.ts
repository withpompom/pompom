// A group that is the user's alone (11 November 2026). Ubuntu gives each user a group of
// their own name, and its umask of 002 leaves new folders, `~/.local/share` among them, writable by
// that group. Such a folder is no more open than one only its owner can change, so it is accepted
// above Pompom's own folders; any other group a folder can be changed by is refused as before.
//
// Accepted only when all of these hold, and refused whenever one cannot be known for sure:
// - the system is Linux, not a container (whose account files say nothing of the host's, which may
//   share its folders);
// - its users and groups come only from the system's own files (and systemd, with none of its
//   extra records or services), never a directory service, whose members cannot be listed;
// - the group is this user's primary group, by the process and by /etc/passwd, which names this
//   user once;
// - /etc/group has it once, with no member but this user;
// - no other account has it as its primary group;
// - no process of another account holds it now (a member taken out of the files keeps it in
//   whatever it already runs);
// - the folder is on a file system whose access lists can be listed (ext4, btrfs, XFS, tmpfs,
//   F2FS, ZFS) and has none (`folderListFree`): with one, the group bits are only its mask.
// Not seen: /etc/gshadow, which only root can read. A group password or a member named only there
// lets another user join with newgrp; setting either needs root, who can change anything anyway.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, type Stats, statfsSync, statSync } from "node:fs";
import { join } from "node:path";

/** Where the users and groups are read from: the system's own, or a test's. */
export interface GroupFiles {
  passwd: string;
  group: string;
  nsswitch: string;
  /** Folders of systemd's own user and group records, any of which could add a member. */
  userdb: string[];
  /** systemd's folder of services that answer for users and groups. */
  services: string;
  /** The program that lists a folder's extended attributes, an access list among them. */
  python: string;
  /** The processes' folder, /proc. */
  proc: string;
  /** Files that are there only inside a container. */
  containerMarks: string[];
  /** A file system's type, as statfs gives it. */
  fsType: (path: string) => number;
}

const SYSTEM: GroupFiles = {
  passwd: "/etc/passwd",
  group: "/etc/group",
  nsswitch: "/etc/nsswitch.conf",
  userdb: [
    "/etc/userdb",
    "/run/userdb",
    "/run/host/userdb",
    "/usr/local/lib/userdb",
    "/usr/lib/userdb",
  ],
  services: "/run/systemd/userdb",
  python: "/usr/bin/python3",
  proc: "/proc",
  containerMarks: ["/.dockerenv", "/run/.containerenv", "/run/systemd/container"],
  fsType: (path) => statfsSync(path).type,
};

/**
 * systemd's own services that only pass on what the files and systemd's own dynamic users say.
 * Any other there (systemd-homed, machined, a third party's) could name more members.
 */
const PLAIN_SERVICES = new Set([
  "io.systemd.DynamicUser",
  "io.systemd.Multiplexer",
  "io.systemd.NameServiceSwitch",
]);

/** File systems that list every access list a folder has as a `system.` attribute. */
export const LISTED_FS = new Set([
  0xef53, // ext2, ext3, ext4
  0x9123683e, // btrfs
  0x58465342, // XFS
  0x01021994, // tmpfs
  0xf2f52010, // F2FS
  0x2fc12fc1, // ZFS
]);
const OVERLAY_FS = 0x794c7630;

let testFiles: GroupFiles | null = null;

/**
 * For tests only: read users and groups from these files, on any system, or the system's own again
 * with null.
 */
export function groupFilesForTests(files: GroupFiles | null): void {
  testFiles = files;
  seen = null;
  lists.clear();
}

const source = (): GroupFiles | null => testFiles ?? (process.platform === "linux" ? SYSTEM : null);

let seen: { key: string; alone: boolean } | null = null;

/**
 * Whether the group `gid` is this user's own and no one else's. Read again only when one of the
 * files it was read from has changed: a process can gain the group only by being let in through
 * them (or by root), so one look at the processes holds until they change.
 */
export function groupIsMine(gid: number): boolean {
  const files = source();
  const uid = process.getuid?.();
  if (!files || uid === undefined || gid !== process.getgid?.()) return false;
  let key: string;
  try {
    key = [
      files.passwd,
      files.group,
      files.nsswitch,
      ...files.userdb,
      files.services,
      ...files.containerMarks,
    ]
      .map((p) => {
        try {
          const st = statSync(p);
          return `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return "-";
          throw error;
        }
      })
      .join("|");
  } catch {
    return false;
  }
  key = `${uid}:${gid}:${key}`;
  if (seen?.key === key) return seen.alone;
  const alone = readAlone(files, uid, gid);
  seen = { key, alone };
  return alone;
}

function readAlone(files: GroupFiles, uid: number, gid: number): boolean {
  try {
    if (inContainer(files)) return false;
    if (!ownFilesOnly(readFileSync(files.nsswitch, "utf8"))) return false;
    // systemd's records could add a member or a user: any there, and nothing is accepted.
    for (const dir of files.userdb) {
      try {
        if (readdirSync(dir).length > 0) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      }
    }
    try {
      if (readdirSync(files.services).some((name) => !PLAIN_SERVICES.has(name))) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    if (
      !groupAlone(readFileSync(files.passwd, "utf8"), readFileSync(files.group, "utf8"), uid, gid)
    )
      return false;
    return noOneElseHolds(files.proc, uid, gid);
  } catch {
    return false;
  }
}

/**
 * Whether this runs in a container or another view of its own: its account files then say
 * nothing of the accounts that share its folders from outside.
 */
function inContainer(files: GroupFiles): boolean {
  if (files.containerMarks.some((p) => existsSync(p))) return true;
  // A user namespace maps ids: anything but the whole range unchanged.
  const map = readFileSync(join(files.proc, "self", "uid_map"), "utf8")
    .trim()
    .split(/\s+/);
  if (map.join(" ") !== "0 0 4294967295") return true;
  return files.fsType("/") >>> 0 === OVERLAY_FS;
}

/**
 * Whether no process of another account (other than root) holds the group, as its primary or a
 * supplementary group, now. Refused when another's processes may be hidden (`hidepid`) or one
 * cannot be read.
 */
export function noOneElseHolds(proc: string, uid: number, gid: number): boolean {
  for (const line of readFileSync(join(proc, "self", "mountinfo"), "utf8").split("\n")) {
    const sep = line.indexOf(" - ");
    if (sep < 0) continue;
    const [type, , options = ""] = line.slice(sep + 3).split(" ");
    if (type !== "proc") continue;
    if (/(^|,)(hidepid=(?!0(,|$)|off(,|$))|subset=)/.test(options)) return false;
  }
  // Listed again until a listing shows no process not yet read: a holder that forks and ends
  // while being looked at leaves its child, which the next listing shows (Codex). One that cannot
  // be settled in a few rounds is refused.
  const read = new Set<string>();
  for (let round = 0; ; round++) {
    const fresh = readdirSync(proc).filter((name) => /^\d+$/.test(name) && !read.has(name));
    // Not even this process listed: /proc could not be read whole.
    if (fresh.length === 0) return round > 0;
    if (round === 8) return false;
    for (const name of fresh) {
      read.add(name);
      let status: string;
      try {
        status = readFileSync(join(proc, name, "status"), "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // Ended while being looked at.
        if (code === "ENOENT" || code === "ESRCH") continue;
        return false;
      }
      if (holds(status, uid, gid)) return false;
    }
  }
}

/**
 * Whether a process, by its /proc status, holds the group while being anything but this user's:
 * one whose every user id is this user's or root's is not counted (this user's own, sudo, and
 * root's own: the login manager's worker holds the user's groups as root, and root can change
 * anything anyway); another account's, its setuid program run by this user included, is. Read
 * line by line (the kernel
 * escapes a new line in a name, but a carriage return could pass for one in a pattern; Codex).
 */
export function holds(status: string, uid: number, gid: number): boolean {
  const field = (key: string) => {
    const line = status.split("\n").find((l) => l.startsWith(`${key}:`));
    return line === undefined
      ? null
      : line
          .slice(key.length + 1)
          .trim()
          .split(/[ \t]+/)
          .filter(Boolean);
  };
  const uids = field("Uid");
  const gids = field("Gid");
  const groups = field("Groups");
  // Not the shape the kernel writes: unsure.
  if (!uids || uids.length !== 4 || !gids || !groups) return true;
  const ids = uids.map(Number);
  if (ids.every((u) => u === uid || u === 0)) return false;
  return [...gids, ...groups].some((g) => Number(g) === gid);
}

/** What a folder's extended attributes were found to say, kept while the folder is unchanged. */
const lists = new Map<string, { seen: string; free: boolean }>();

/**
 * Whether a folder has no access list, so its group bits are its group's own: on a file system
 * that lists them (`LISTED_FS`; NFS may hide them, and others are not known), no `system.`
 * attribute at all (POSIX lists, NFSv4's and richacl among them). Asked of Python's
 * `os.listxattr`, as Node has no way to list a file's extended attributes; refused when that
 * cannot be asked. Asked again only when the folder has changed (a new list changes its ctime).
 */
export function folderListFree(path: string, st: Stats): boolean {
  const files = source();
  if (!files) return false;
  const seenAs = `${st.dev}:${st.ino}:${st.ctimeMs}`;
  const was = lists.get(path);
  if (was?.seen === seenAs) return was.free;
  let free = false;
  try {
    if (LISTED_FS.has(files.fsType(path) >>> 0)) {
      const out = execFileSync(
        files.python,
        [
          "-I",
          "-S",
          "-c",
          "import os,sys;print(sum(1 for a in os.listxattr(sys.argv[1],follow_symlinks=False) if a.startswith('system.')))",
          path,
        ],
        { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] },
      );
      free = out.trim() === "0";
    }
  } catch {
    free = false;
  }
  lists.set(path, { seen: seenAs, free });
  return free;
}

const DATABASES = new Set(["passwd", "group", "initgroups"]);

/**
 * Whether nsswitch.conf takes users and groups (and supplementary groups, `initgroups`, when it is
 * named) from the system's own files and systemd only.
 */
export function ownFilesOnly(nsswitch: string): boolean {
  const said = new Set<string>();
  for (const raw of nsswitch.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    // The C library reads a database's name up to a colon or a space, in any case: any line that
    // names one of these must be in the one plain form below, or nothing is accepted.
    const name = /^[^\s:]+/.exec(line)?.[0]?.toLowerCase();
    if (!name || !DATABASES.has(name)) continue;
    const m = /^(passwd|group|initgroups)[ \t]*:(.*)$/.exec(line);
    if (!m?.[1]) return false;
    // Named twice, which line counts is the C library's to say: unsure.
    if (said.has(m[1])) return false;
    // An action such as [NOTFOUND=return] is not a source.
    const list = (m[2] ?? "")
      .replace(/\[[^\]]*\]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (list.length === 0 || !list.every((s) => s === "files" || s === "systemd")) return false;
    said.add(m[1]);
  }
  // Not said is glibc's own default, which can include more than files: unsure, so refused.
  return said.has("passwd") && said.has("group");
}

/** An id as the files write it: plain decimal digits, below 2^32. */
const id = (text: string | undefined): number | null =>
  text !== undefined && /^\d{1,10}$/.test(text) && Number(text) < 2 ** 32 ? Number(text) : null;

/**
 * Whether, by these passwd and group files, `gid` is the primary group of `uid` and of no one
 * else, and lists no member but that user, who is named once.
 */
export function groupAlone(passwd: string, group: string, uid: number, gid: number): boolean {
  let me: string | null = null;
  let mine = 0;
  const names = new Map<string, number>();
  for (const raw of passwd.split("\n")) {
    if (raw.trim() === "") continue;
    // A +/- line pulls in entries from elsewhere (compat): unsure.
    if (/^[+-]/.test(raw)) return false;
    const f = raw.split(":");
    if (f.length < 7) return false;
    const u = id(f[2]);
    const g = id(f[3]);
    if (u === null || g === null) return false;
    const name = f[0] ?? "";
    names.set(name, (names.get(name) ?? 0) + 1);
    if (u === uid) {
      if (me !== null || g !== gid) return false;
      me = name;
    }
    if (g === gid) mine++;
  }
  // Membership is by name: another account of the same name would be let in too.
  if (!me || mine !== 1 || names.get(me) !== 1) return false;
  let found = 0;
  for (const raw of group.split("\n")) {
    if (raw.trim() === "") continue;
    if (/^[+-]/.test(raw)) return false;
    const f = raw.split(":");
    if (f.length < 4) return false;
    const g = id(f[2]);
    // An id that is not plain could be read as this one by the C library: unsure.
    if (g === null) return false;
    if (g !== gid) continue;
    found++;
    const members = (f[3] ?? "").split(",").filter((m) => m.trim() !== "");
    if (!members.every((m) => m.trim() === me)) return false;
  }
  return found === 1;
}
