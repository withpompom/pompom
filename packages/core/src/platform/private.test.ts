import { execFileSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlainError } from "../commands/registry.ts";
import { Records } from "../write/records.ts";
import { parseAccessList } from "./macos.ts";
import {
  type GroupFiles,
  groupAlone,
  groupFilesForTests,
  holds,
  ownFilesOnly,
} from "./own-group.ts";
import {
  checkPrivate,
  checkPrivateTree,
  closeOwnFile,
  lookPrivateTree,
  makePrivateDir,
  NotPrivate,
  openFix,
  privateDatabase,
  readableDatabase,
  writePrivateFile,
} from "./private.ts";

const posix = typeof process.getuid === "function";
const hasSetfacl = () => {
  try {
    execFileSync("setfacl", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const mode = (p: string) => statSync(p).mode & 0o777;

let dir: string;
let etc: string;

/**
 * Users and groups as a test says, read instead of the system's: by default this user's group has
 * another member too, so a folder its group can change is refused on every system, as it is
 * wherever the group is not the user's alone.
 */
function groups(
  opts: {
    members?: string;
    otherPrimary?: boolean;
    nsswitch?: string;
    userdb?: boolean;
    services?: string[];
    /** What the folder's attributes say: none, an access list, or nothing could be asked. */
    list?: "none" | "acl" | "unaskable" | "real";
    /** Another account with the same name as this user. */
    sameName?: boolean;
    /** The folder's file system: one that lists access lists, or NFS. */
    fs?: "ext4" | "nfs" | "real";
    container?: "mark" | "userns" | "overlay";
    /** A process of another account that holds this user's group, or processes hidden. */
    holder?: boolean;
    hidepid?: boolean;
  } = {},
): GroupFiles {
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const passwd = [
    "root:x:0:0:root:/root:/bin/bash",
    `me:x:${uid}:${gid}:Me:/home/me:/bin/bash`,
    ...(opts.otherPrimary ? [`ann:x:${uid + 1}:${gid}:Ann:/home/ann:/bin/bash`] : []),
    ...(opts.sameName ? [`me:x:${uid + 2}:${gid + 2}:Other:/home/other:/bin/bash`] : []),
  ];
  const group = ["root:x:0:", `me:x:${gid}:${opts.members ?? "me,ann"}`, "sudo:x:27:me"];
  const files: GroupFiles = {
    passwd: join(etc, "passwd"),
    group: join(etc, "group"),
    nsswitch: join(etc, "nsswitch.conf"),
    userdb: [join(etc, "userdb")],
    services: join(etc, "services"),
    python:
      opts.list === "real"
        ? "/usr/bin/python3"
        : opts.list === "unaskable"
          ? join(etc, "absent-python")
          : join(etc, "python"),
    proc: join(etc, "proc"),
    containerMarks: [join(etc, "dockerenv")],
    fsType: (p) =>
      opts.fs === "real"
        ? statfsSync(p).type
        : opts.fs === "nfs"
          ? 0x6969
          : p === "/" && opts.container === "overlay"
            ? 0x794c7630
            : 0xef53,
  };
  // A /proc of this process only, as a system with no one else logged in has, unless asked.
  rmSync(files.proc, { recursive: true, force: true });
  mkdirSync(join(files.proc, "self"), { recursive: true });
  writeFileSync(
    join(files.proc, "self", "uid_map"),
    opts.container === "userns"
      ? "         0       1000          1\n"
      : "         0          0 4294967295\n",
  );
  writeFileSync(
    join(files.proc, "self", "mountinfo"),
    `22 1 0:21 / /proc rw,nosuid shared:12 - proc proc rw${opts.hidepid ? ",hidepid=invisible" : ""}\n`,
  );
  const task = (pid: number, u: number, g: number, more: string) => {
    mkdirSync(join(files.proc, String(pid)));
    writeFileSync(
      join(files.proc, String(pid), "status"),
      `Name:\tbash\nUid:\t${u}\t${u}\t${u}\t${u}\nGid:\t${g}\t${g}\t${g}\t${g}\nGroups:\t${more}\n`,
    );
  };
  task(1, 0, 0, "");
  task(100, uid, gid, `${gid} 27`);
  task(200, uid + 5, uid + 5, opts.holder ? `${uid + 5} ${gid}` : `${uid + 5}`);
  rmSync(join(etc, "dockerenv"), { force: true });
  if (opts.container === "mark") writeFileSync(join(etc, "dockerenv"), "");
  // Stands in for Python's listing of a folder's attributes: the number of system ones.
  writeFileSync(join(etc, "python"), `#!/bin/sh\necho ${opts.list === "acl" ? 1 : 0}\n`, {
    mode: 0o755,
  });
  rmSync(files.services, { recursive: true, force: true });
  if (opts.services) {
    mkdirSync(files.services);
    for (const name of opts.services) writeFileSync(join(files.services, name), "");
  }
  writeFileSync(files.passwd, `${passwd.join("\n")}\n`);
  writeFileSync(files.group, `${group.join("\n")}\n`);
  writeFileSync(
    files.nsswitch,
    opts.nsswitch ??
      "passwd:         files systemd\ngroup:          files systemd\nhosts: files dns\n",
  );
  rmSync(files.userdb[0] as string, { recursive: true, force: true });
  if (opts.userdb) {
    mkdirSync(files.userdb[0] as string);
    writeFileSync(join(files.userdb[0] as string, "ann:me.membership"), "");
  }
  groupFilesForTests(files);
  return files;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-private-"));
  etc = mkdtempSync(join(tmpdir(), "pompom-etc-"));
  // Folders made here take this user's own primary group, whatever the folder above has.
  if (posix) chownSync(dir, process.getuid?.() ?? 0, process.getgid?.() ?? 0);
  groups();
});
afterEach(() => {
  groupFilesForTests(null);
  rmSync(dir, { recursive: true, force: true });
  rmSync(etc, { recursive: true, force: true });
});

describe("the refusal's words", () => {
  it("are Pompom's own, so a terminal without the grant sees them, not a fixed sentence", () => {
    // A friend's Windows 11 (30 October 2026): start said only "Something went wrong."
    const refusal = new NotPrivate(
      "C:\\Users\\me\\AppData\\Local\\Pompom",
      "can be read by someone else",
    );
    expect(refusal).toBeInstanceOf(PlainError);
    expect(refusal.message).toContain("will not write to it until only you can read it");
  });
});

describe("who is in a group", () => {
  const passwd = "root:x:0:0::/root:/bin/sh\nme:x:1000:1000::/home/me:/bin/bash\n";
  it("is the user alone only by the system's files, with no other member or primary", () => {
    expect(groupAlone(passwd, "me:x:1000:\n", 1000, 1000)).toBe(true);
    expect(groupAlone(passwd, "me:x:1000:me\n", 1000, 1000)).toBe(true);
    expect(groupAlone(passwd, "me:x:1000:me,ann\n", 1000, 1000)).toBe(false);
    expect(groupAlone(passwd, "me:x:1000:\nalso:x:1000:\n", 1000, 1000)).toBe(false);
    expect(groupAlone(passwd, "other:x:1001:\n", 1000, 1000)).toBe(false);
    expect(groupAlone(passwd, "me:x:1000:\n", 1000, 1001)).toBe(false);
    expect(groupAlone(`${passwd}+@admins\n`, "me:x:1000:\n", 1000, 1000)).toBe(false);
    expect(groupAlone(passwd, "me:x:1000:\n+:::\n", 1000, 1000)).toBe(false);
    expect(
      groupAlone(`${passwd}ann:x:1001:1000::/home/ann:/bin/sh\n`, "me:x:1000:\n", 1000, 1000),
    ).toBe(false);
    expect(groupAlone("me:x:1000\n", "me:x:1000:\n", 1000, 1000)).toBe(false);
    expect(groupAlone("me:x: 1000:1000::/h:/bin/sh\n", "me:x:1000:\n", 1000, 1000)).toBe(false);
    // Two accounts of one name: membership by name would let the other in.
    expect(groupAlone(`${passwd}me:x:1001:1001::/h:/bin/sh\n`, "me:x:1000:me\n", 1000, 1000)).toBe(
      false,
    );
    // An id the C library could wrap round to this one.
    expect(groupAlone(passwd, "me:x:1000:\nx:x:4294968296:ann\n", 1000, 1000)).toBe(false);
  });
  it("counts a process as holding the group by its status, line by line", () => {
    const st = (name: string, u: string, g: string, groups: string) =>
      `Name:\t${name}\nUmask:\t0002\nUid:\t${u}\nGid:\t${g}\nGroups:\t${groups}\n`;
    expect(
      holds(st("bash", "1000\t1000\t1000\t1000", "1000\t1000\t1000\t1000", "1000 27"), 1000, 1000),
    ).toBe(false);
    expect(holds(st("sudo", "1000\t0\t0\t0", "1000\t1000\t1000\t1000", "1000"), 1000, 1000)).toBe(
      false,
    );
    expect(
      holds(
        st("bash", "1001\t1001\t1001\t1001", "1001\t1001\t1001\t1001", "1001 1000"),
        1000,
        1000,
      ),
    ).toBe(true);
    expect(
      holds(st("bash", "1001\t1001\t1001\t1001", "1001\t1001\t1001\t1001", "1001"), 1000, 1000),
    ).toBe(false);
    // Root's own (the login manager's worker holds the user's groups as root) is not counted;
    // another's setuid program run by this user is.
    expect(
      holds(st("gdm-session-wor", "0\t0\t0\t0", "1000\t1000\t1000\t1000", "1000"), 1000, 1000),
    ).toBe(false);
    expect(
      holds(st("theirs", "1000\t1001\t1001\t1001", "1000\t1000\t1000\t1000", "1000"), 1000, 1000),
    ).toBe(true);
    // A name that tries to pass for a line of its own (Codex).
    expect(
      holds(
        st(
          "x\rUid:\t1000\t1000\t1000\t1000",
          "1001\t1001\t1001\t1001",
          "1001\t1001\t1001\t1001",
          "1000",
        ),
        1000,
        1000,
      ),
    ).toBe(true);
    // Not the kernel's shape.
    expect(holds("Name:\tbash\n", 1000, 1000)).toBe(true);
  });

  it("takes users and groups from files and systemd only", () => {
    expect(ownFilesOnly("passwd: files systemd\ngroup: files [SUCCESS=merge] systemd\n")).toBe(
      true,
    );
    expect(ownFilesOnly("passwd: files\ngroup: files # local\n")).toBe(true);
    expect(ownFilesOnly("passwd: files ldap\ngroup: files ldap\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\ngroup: files winbind\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\n")).toBe(false);
    expect(ownFilesOnly("")).toBe(false);
    // Said twice, which line counts is the C library's to say.
    expect(ownFilesOnly("passwd: files\ngroup: files\ngroup: files\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\ngroup: files sss\ngroup: files\n")).toBe(false);
    // Named without a colon, or in capitals, as the C library also reads it.
    expect(ownFilesOnly("passwd: files\ngroup: files\ninitgroups files sss\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\ngroup: files\ngroup files sss\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\ngroup: files\nGROUP: files sss\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\ngroup: files\nnetgroup: nis\n")).toBe(true);
    // Supplementary groups from elsewhere.
    expect(ownFilesOnly("passwd: files\ngroup: files\ninitgroups: files sss\n")).toBe(false);
    expect(ownFilesOnly("passwd: files\ngroup: files\ninitgroups: files\n")).toBe(true);
  });
});

describe.skipIf(!posix)("files only you can read", () => {
  it("makes new folders owner-only and closes an existing open one", () => {
    const made = makePrivateDir(join(dir, "a", "b"));
    expect(mode(made)).toBe(0o700);
    const open = join(dir, "open");
    mkdirSync(open, { mode: 0o777 });
    chmodSync(open, 0o777);
    expect(checkPrivate(open)).toBe(true);
    expect(mode(open)).toBe(0o700);
    expect(checkPrivate(open)).toBe(false);
  });

  it("writes files 0600 even over one that was readable by others", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, "old", { mode: 0o644 });
    chmodSync(file, 0o644);
    writePrivateFile(file, "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(mode(file)).toBe(0o600);
  });

  it("refuses a link in place of a folder, and never follows it", () => {
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o755 });
    chmodSync(elsewhere, 0o755);
    const link = join(dir, "cache");
    symlinkSync(elsewhere, link);
    expect(() => checkPrivate(link)).toThrow(NotPrivate);
    expect(() => new Records(link)).toThrow("is a link to somewhere else");
    const report = checkPrivateTree(dir);
    expect(report.refused.map((r) => r.path)).toEqual([link]);
    // What the link leads to was looked at as itself, not through the link.
    expect(report.repaired).toContain(elsewhere);
  });

  it("takes the install script's current link to a version beside it, and no other link", () => {
    const root = join(dir, "pompom");
    mkdirSync(join(root, "versions", "0.1.0", "bin"), { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    symlinkSync("versions/0.1.0", join(root, "current"));
    expect(checkPrivateTree(root).refused).toEqual([]);
    expect(lookPrivateTree(root).foreign).toEqual([]);
    // Anywhere else, or leading anywhere else, a link is still refused.
    symlinkSync("../versions/0.1.0", join(root, "versions", "current"));
    symlinkSync(join(root, "versions", "0.1.0"), join(root, "current-abs"));
    rmSync(join(root, "current"));
    symlinkSync("/etc", join(root, "current"));
    expect(
      checkPrivateTree(root)
        .refused.map((r) => r.path)
        .sort(),
    ).toEqual([
      join(root, "current"),
      join(root, "current-abs"),
      join(root, "versions", "current"),
    ]);
    rmSync(join(root, "current"));
    symlinkSync("versions/../../elsewhere", join(root, "current"));
    expect(lookPrivateTree(root).foreign).toContain(join(root, "current"));
  });

  it("takes the two old paths kept as links into the Pompom app, each only to its own place", () => {
    const root = join(dir, "Pompom");
    const helpers = join(root, "Pompom.app", "Contents", "Helpers");
    const launcher = join(helpers, "Pompom Service.app", "Contents", "MacOS", "pompom-launcher");
    const notifier = join(helpers, "Pompom Notify.app");
    mkdirSync(join(launcher, ".."), { recursive: true, mode: 0o700 });
    mkdirSync(notifier, { recursive: true, mode: 0o700 });
    writeFileSync(launcher, "");
    mkdirSync(join(root, "bin"), { mode: 0o700 });
    mkdirSync(join(root, "Notifier"), { mode: 0o700 });
    chmodSync(root, 0o700);
    symlinkSync(launcher, join(root, "bin", "pompom-launcher"));
    symlinkSync(notifier, join(root, "Notifier", "Pompom.app"));
    expect(lookPrivateTree(root).foreign).toEqual([]);
    expect(checkPrivateTree(root).refused).toEqual([]);
    // Swapped: each to the other's place, and so refused.
    rmSync(join(root, "bin", "pompom-launcher"));
    symlinkSync(notifier, join(root, "bin", "pompom-launcher"));
    expect(lookPrivateTree(root).foreign).toEqual([join(root, "bin", "pompom-launcher")]);
  });

  it("takes the launcher named Pompom with its old name as a link beside it, and bin's link to either", () => {
    const root = join(dir, "Pompom");
    const macos = join(
      root,
      "Pompom.app",
      "Contents",
      "Helpers",
      "Pompom Service.app",
      "Contents",
      "MacOS",
    );
    mkdirSync(macos, { recursive: true, mode: 0o700 });
    mkdirSync(join(root, "bin"), { mode: 0o700 });
    chmodSync(root, 0o700);
    writeFileSync(join(macos, "Pompom"), "");
    symlinkSync("Pompom", join(macos, "pompom-launcher"));
    symlinkSync(join(macos, "Pompom"), join(root, "bin", "pompom-launcher"));
    expect(lookPrivateTree(root).foreign).toEqual([]);
    // bin's link from before the rebuild, to the old name, is taken too.
    rmSync(join(root, "bin", "pompom-launcher"));
    symlinkSync(join(macos, "pompom-launcher"), join(root, "bin", "pompom-launcher"));
    expect(lookPrivateTree(root).foreign).toEqual([]);
    // The old name leading anywhere but Pompom beside it is refused.
    rmSync(join(macos, "pompom-launcher"));
    symlinkSync("/bin/sh", join(macos, "pompom-launcher"));
    expect(lookPrivateTree(root).foreign).toEqual([join(macos, "pompom-launcher")]);
  });

  it("takes the old name's link in an app being built beside it, and nowhere deeper", () => {
    const root = join(dir, "Pompom");
    const tail = ["Pompom.app", "Contents", "Helpers", "Pompom Service.app", "Contents", "MacOS"];
    const staged = join(root, ".app-build-a1B2c3", ...tail);
    const deeper = join(root, ".app-build-a1B2c3", "x", ...tail);
    for (const d of [staged, deeper]) {
      mkdirSync(d, { recursive: true, mode: 0o700 });
      writeFileSync(join(d, "Pompom"), "");
    }
    chmodSync(root, 0o700);
    symlinkSync("Pompom", join(staged, "pompom-launcher"));
    symlinkSync("Pompom", join(deeper, "pompom-launcher"));
    expect(lookPrivateTree(root).foreign).toEqual([join(deeper, "pompom-launcher")]);
    rmSync(join(staged, "pompom-launcher"));
    symlinkSync("/bin/sh", join(staged, "pompom-launcher"));
    expect(lookPrivateTree(root).foreign).toContain(join(staged, "pompom-launcher"));
  });

  it("closes a whole tree to others and keeps the owner's own bits, programs included", () => {
    const root = join(dir, "Pompom");
    mkdirSync(join(root, "logs"), { recursive: true });
    chmodSync(root, 0o755);
    chmodSync(join(root, "logs"), 0o775);
    writeFileSync(join(root, "logs", "a.log"), "x");
    chmodSync(join(root, "logs", "a.log"), 0o644);
    writeFileSync(join(root, "launcher"), "#!/bin/sh\n");
    chmodSync(join(root, "launcher"), 0o755);
    const report = checkPrivateTree(root);
    expect(report.repaired.length).toBe(4);
    expect(report.refused).toEqual([]);
    expect(mode(root)).toBe(0o700);
    expect(mode(join(root, "logs"))).toBe(0o700);
    expect(mode(join(root, "logs", "a.log"))).toBe(0o600);
    expect(mode(join(root, "launcher"))).toBe(0o700);
    expect(checkPrivateTree(root).repaired).toEqual([]);
  });

  it("says which folders it could not look into, and carries on", () => {
    const root = join(dir, "Pompom");
    mkdirSync(join(root, "shut"), { recursive: true });
    writeFileSync(join(root, "open.log"), "x");
    chmodSync(join(root, "open.log"), 0o644);
    chmodSync(join(root, "shut"), 0o000);
    try {
      const report = checkPrivateTree(root);
      expect(report.refused.map((r) => r.path)).toEqual([join(root, "shut")]);
      expect(report.refused[0]?.why).toMatch(/could not be read/);
      expect(mode(join(root, "open.log"))).toBe(0o600);
    } finally {
      chmodSync(join(root, "shut"), 0o700);
    }
  });

  it("writes through a new file each time, never one already beside it", () => {
    const file = join(dir, "server.json");
    writePrivateFile(file, "one");
    writePrivateFile(file, "two", 0o700);
    expect(readFileSync(file, "utf8")).toBe("two");
    expect(mode(file)).toBe(0o700);
    expect(readdirSync(dir)).toEqual(["server.json"]);
  });

  it.skipIf(!posix)(
    "tells a file others could read from one inside a folder they cannot open (security review, area 5)",
    () => {
      const root = join(dir, "pompom");
      mkdirSync(join(root, "inner"), { recursive: true });
      chmodSync(root, 0o755);
      chmodSync(join(root, "inner"), 0o700);
      const reached = join(root, "reached.txt");
      const behind = join(root, "inner", "behind.txt");
      for (const f of [reached, behind]) {
        writeFileSync(f, "x");
        chmodSync(f, 0o644);
      }
      let look = lookPrivateTree(root);
      expect(look.open).toEqual(expect.arrayContaining([root, reached]));
      expect(look.open).not.toContain(behind);
      expect(look.closedIn).toEqual([behind]);
      // With the root itself closed, nothing in it can be reached.
      chmodSync(root, 0o700);
      look = lookPrivateTree(root);
      expect(look.open).toEqual([]);
      expect(look.closedIn).toEqual(expect.arrayContaining([reached, behind]));
      // A file with a second name may be reached through that name's folder: never out of reach (Codex).
      linkSync(behind, join(dir, "second name.txt"));
      expect(lookPrivateTree(root).open).toContain(behind);
    },
  );

  it.skipIf(!posix)(
    "closes a file of your own another program made open, and leaves a link alone",
    () => {
      const file = join(dir, "made.txt");
      writeFileSync(file, "x");
      chmodSync(file, 0o644);
      closeOwnFile(file);
      expect(mode(file)).toBe(0o600);
      const target = join(dir, "target.txt");
      writeFileSync(target, "x");
      chmodSync(target, 0o644);
      const link = join(dir, "link.txt");
      symlinkSync(target, link);
      closeOwnFile(link);
      expect(mode(target)).toBe(0o644);
      closeOwnFile(join(dir, "not there"));
    },
  );

  it.skipIf(!posix)("makes a new database and its WAL owner-only, whatever the umask", () => {
    const old = process.umask(0o022);
    try {
      const file = join(dir, "lock.db");
      const db = new Database(privateDatabase(file));
      db.pragma("journal_mode = WAL");
      db.exec("CREATE TABLE t (x)");
      expect(mode(file)).toBe(0o600);
      expect(mode(`${file}-wal`)).toBe(0o600);
      db.close();
    } finally {
      process.umask(old);
    }
  });

  it("refuses a database that is a link, and replaces a file rather than writing through a link", () => {
    const cache = join(dir, "cache");
    makePrivateDir(cache);
    const outside = join(dir, "outside.db");
    writeFileSync(outside, "");
    symlinkSync(outside, join(cache, "records.db"));
    expect(() => new Records(cache)).toThrow("is a link to somewhere else");
    const kept = join(dir, "kept.json");
    writeFileSync(kept, "theirs");
    symlinkSync(kept, join(cache, "server.json"));
    writePrivateFile(join(cache, "server.json"), "ours");
    expect(readFileSync(kept, "utf8")).toBe("theirs");
    expect(readFileSync(join(cache, "server.json"), "utf8")).toBe("ours");
  });

  it("changes nothing under a folder other users can change", () => {
    const shared = join(dir, "shared");
    mkdirSync(join(shared, "Pompom"), { recursive: true });
    chmodSync(shared, 0o777);
    writeFileSync(join(shared, "Pompom", "a.log"), "x");
    chmodSync(join(shared, "Pompom", "a.log"), 0o644);
    const report = checkPrivateTree(join(shared, "Pompom"));
    expect(report.refused[0]?.why).toMatch(/which other users can change/);
    expect(mode(join(shared, "Pompom", "a.log"))).toBe(0o644);
    chmodSync(shared, 0o1777); // with the sticky bit, others cannot swap what is not theirs
    expect(checkPrivateTree(join(shared, "Pompom")).refused).toEqual([]);
  });

  it.each(["relative", "absolute"])(
    "checks every %s link target's parents, even when the final target is private",
    (kind) => {
      const safe = join(realpathSync(dir), "safe");
      const shared = join(realpathSync(dir), "shared");
      const cache = join(safe, "data", "cache");
      mkdirSync(cache, { recursive: true, mode: 0o700 });
      mkdirSync(shared, { mode: 0o700 });
      const file = join(cache, "a.log");
      writeFileSync(file, "kept bytes", { mode: 0o644 });
      // Neither the written path nor its final real path names shared, but its hop can be replaced.
      symlinkSync(kind === "relative" ? "../safe/data" : join(safe, "data"), join(shared, "hop"));
      symlinkSync(kind === "relative" ? "../shared/hop" : join(shared, "hop"), join(safe, "link"));
      const viaLink = join(safe, "link", "cache");
      expect(lookPrivateTree(viaLink).exposed).toBeNull();
      chmodSync(shared, 0o775);
      expect(lookPrivateTree(viaLink).exposed).toBe(shared);
      expect(checkPrivateTree(viaLink).refused).toEqual([
        {
          path: viaLink,
          why: expect.stringContaining(`is inside ${shared}, which other users can change`),
        },
      ]);
      expect(() => makePrivateDir(viaLink)).toThrow(NotPrivate);
      expect(() => privateDatabase(join(viaLink, "records.db"))).toThrow(NotPrivate);
      expect(mode(file)).toBe(0o644);
      expect(readFileSync(file, "utf8")).toBe("kept bytes");
      expect(existsSync(join(cache, "records.db"))).toBe(false);
      chmodSync(shared, 0o700);
      expect(checkPrivateTree(viaLink).refused).toEqual([]);
      expect(mode(file)).toBe(0o600);
    },
  );

  it("refuses a folder its group can change, even the user's own group, and says how to close it", () => {
    // Ubuntu's umask of 002 leaves ~/.local/share so: who else is in a group is never guessed.
    const shared = join(dir, "group");
    mkdirSync(join(shared, "Pompom"), { recursive: true });
    chmodSync(shared, 0o775);
    const refused = checkPrivateTree(join(shared, "Pompom")).refused;
    expect(refused).toHaveLength(1);
    expect(refused[0]?.why).toContain(`is inside ${shared}, which other users can change`);
    expect(refused[0]?.why).toContain(`run: chmod g-w '${shared}'`);
    expect(lookPrivateTree(join(shared, "Pompom")).exposed).toBe(shared);
    chmodSync(shared, 0o777);
    expect(openFix(shared)).toContain("chmod go-w");
    // Folders of the user's own open above it are named in the same command, not one at a time.
    chmodSync(shared, 0o775);
    chmodSync(join(shared, "Pompom"), 0o775);
    expect(openFix(join(shared, "Pompom"))).toBe(
      `if only you should change them, run: chmod g-w '${shared}' '${join(shared, "Pompom")}'`,
    );
    chmodSync(join(shared, "Pompom"), 0o700);
    chmodSync(shared, 0o755);
    expect(checkPrivateTree(join(shared, "Pompom")).refused).toEqual([]);
  });

  it("accepts a folder its group can change when the group is the user's alone (Ubuntu's own group)", () => {
    // 11 November 2026: Ubuntu's umask of 002 leaves ~/.local/share writable by a group with
    // no one else in it, which is no more open than a folder only its owner can change.
    const own = join(dir, "share");
    mkdirSync(join(own, "Pompom"), { recursive: true });
    chmodSync(own, 0o775);
    for (const members of ["", "me"]) {
      groups({ members });
      expect(checkPrivateTree(join(own, "Pompom")).refused).toEqual([]);
      expect(lookPrivateTree(join(own, "Pompom")).exposed).toBeNull();
      expect(makePrivateDir(join(own, "Pompom", "cache"))).toBe(join(own, "Pompom", "cache"));
      expect(privateDatabase(join(own, "Pompom", "cache", "x.db"))).toContain("x.db");
    }
    // Everyone's write is still refused, and the fix names only what is open to others.
    groups({ members: "" });
    chmodSync(own, 0o777);
    expect(checkPrivateTree(join(own, "Pompom")).refused[0]?.why).toContain(
      `run: chmod go-w '${own}'`,
    );
    // A folder above open to the group alone is not named: only what others can change is.
    chmodSync(own, 0o775);
    chmodSync(join(own, "Pompom"), 0o777);
    expect(openFix(join(own, "Pompom"))).toBe(
      `if only you should change it, run: chmod go-w '${join(own, "Pompom")}'`,
    );
    chmodSync(join(own, "Pompom"), 0o700);
    chmodSync(own, 0o775);
    expect(openFix(own)).toBe("remove its access list, which lets others in");
  });

  it.each([
    ["another member", { members: "me,ann" }],
    ["a member who is not the user", { members: "ann" }],
    ["another account's primary group", { members: "", otherPrimary: true }],
    [
      "users from a directory service",
      { members: "", nsswitch: "passwd: files sss\ngroup: files sss\n" },
    ],
    ["users from NIS lines", { members: "", nsswitch: "passwd: compat\ngroup: compat\n" }],
    ["no say on where groups come from", { members: "", nsswitch: "passwd: files\n" }],
    ["systemd records that add members", { members: "", userdb: true }],
    ["a systemd service that answers for users", { members: "", services: ["io.systemd.Home"] }],
    ["an access list on the folder", { members: "", list: "acl" as const }],
    ["no way to ask about an access list", { members: "", list: "unaskable" as const }],
    ["a folder on NFS, which may hide its access list", { members: "", fs: "nfs" as const }],
    ["another account of the user's name", { members: "", sameName: true }],
    ["a process of another account still holding it", { members: "", holder: true }],
    ["others' processes hidden", { members: "", hidepid: true }],
    ["a container's own account files (a mark)", { members: "", container: "mark" as const }],
    ["a container's own account files (ids mapped)", { members: "", container: "userns" as const }],
    [
      "a container's own account files (an overlay root)",
      { members: "", container: "overlay" as const },
    ],
  ])("refuses a folder its group can change when the group has %s", (_, opts) => {
    const own = join(dir, "share");
    mkdirSync(join(own, "Pompom"), { recursive: true });
    chmodSync(own, 0o775);
    groups(opts);
    const refused = checkPrivateTree(join(own, "Pompom")).refused;
    expect(refused).toHaveLength(1);
    expect(refused[0]?.why).toContain(`run: chmod g-w '${own}'`);
    expect(lookPrivateTree(join(own, "Pompom")).exposed).toBe(own);
    expect(() => makePrivateDir(join(own, "Pompom", "cache"))).toThrow(NotPrivate);
  });

  it("accepts systemd's own plain services, which only pass on the files", () => {
    const own = join(dir, "share");
    mkdirSync(join(own, "Pompom"), { recursive: true });
    chmodSync(own, 0o775);
    groups({
      members: "",
      services: [
        "io.systemd.DynamicUser",
        "io.systemd.Multiplexer",
        "io.systemd.NameServiceSwitch",
      ],
    });
    expect(lookPrivateTree(join(own, "Pompom")).exposed).toBeNull();
  });

  it.skipIf(process.platform !== "linux" || !hasSetfacl())(
    "refuses a folder whose access list lets another user in, though its group is the user's alone",
    () => {
      // The group bits are then the list's mask: an entry for another user is what they allow.
      const own = join(dir, "share");
      mkdirSync(join(own, "Pompom"), { recursive: true });
      chmodSync(own, 0o775);
      groups({ members: "", list: "real", fs: "real" });
      expect(lookPrivateTree(join(own, "Pompom")).exposed).toBeNull();
      execFileSync("setfacl", ["-m", "u:nobody:rwx", own]);
      expect(lookPrivateTree(join(own, "Pompom")).exposed).toBe(own);
      execFileSync("setfacl", ["-b", own]);
      expect(lookPrivateTree(join(own, "Pompom")).exposed).toBeNull();
    },
  );

  it("refuses a group-writable folder whose group is not the user's primary one", () => {
    const own = join(dir, "share");
    mkdirSync(join(own, "Pompom"), { recursive: true });
    const other = (process.getgroups?.() ?? []).find((g) => g !== process.getgid?.());
    if (other === undefined) return; // the user is in no other group to try
    chownSync(own, process.getuid?.() ?? 0, other);
    chmodSync(own, 0o775);
    groups({ members: "" });
    expect(lookPrivateTree(join(own, "Pompom")).exposed).toBe(own);
  });

  it("opens no database and makes no records inside a folder others can change", () => {
    // Said at start is not enough: what opens private databases refuses it too, CLI and server alike.
    const shared = join(dir, "group-cache");
    mkdirSync(shared);
    chmodSync(shared, 0o775);
    const cache = join(shared, "cache");
    expect(() => makePrivateDir(cache)).toThrow(NotPrivate);
    expect(() => privateDatabase(join(shared, "other", "x.db"))).toThrow(
      `is inside ${shared}, which other users can change`,
    );
    expect(() => new Records(join(shared, "records"))).toThrow(/run: chmod g-w/);
    expect(existsSync(join(shared, "other", "x.db"))).toBe(false);
    expect(existsSync(join(shared, "records", "records.db"))).toBe(false);
    chmodSync(shared, 0o755);
    expect(makePrivateDir(cache)).toBe(cache);
  });

  it("looks at the folders above again at every private open, not once", () => {
    // Opened to others after a first open in this run: the next open in the same cache is refused.
    const above = join(dir, "above");
    const cache = join(above, "cache");
    makePrivateDir(cache);
    privateDatabase(join(cache, "a.db"));
    chmodSync(above, 0o775);
    expect(() => makePrivateDir(cache)).toThrow(`is inside ${above}, which other users can change`);
    expect(() => privateDatabase(join(cache, "b.db"))).toThrow(NotPrivate);
    expect(existsSync(join(cache, "b.db"))).toBe(false);
    chmodSync(above, 0o755);
    expect(makePrivateDir(cache)).toBe(cache);
  });

  it("reads a database to look only under the same guard, changing nothing", () => {
    const above = join(dir, "look");
    const cache = join(above, "cache");
    makePrivateDir(cache);
    const db = join(cache, "index.db");
    writeFileSync(db, "x", { mode: 0o644 });
    expect(readableDatabase(db)).toBe(db);
    // Others reading it is said by doctor, never changed here.
    expect(mode(db)).toBe(0o644);
    chmodSync(above, 0o775);
    expect(() => readableDatabase(db)).toThrow(`is inside ${above}, which other users can change`);
    chmodSync(above, 0o755);
    rmSync(db);
    writeFileSync(join(dir, "elsewhere.db"), "x");
    symlinkSync(join(dir, "elsewhere.db"), db);
    expect(() => readableDatabase(db)).toThrow("is a link to somewhere else");
  });

  it("above Pompom's folders, only an access list that lets others change entries is refused", () => {
    const listing = (rights: string) =>
      `drwxr-x---+ 3 me  staff  96 17 Oct 20:00 me\n 0: group:everyone deny delete\n 1: group:friends allow ${rights}\n`;
    // A name with a space in it, which `ls` prints as it is (Codex).
    expect(
      parseAccessList(
        "drwx------+ 3 me  staff  96 17 Oct 20:00 c\n 0: group:Domain Users allow search\n",
        "me",
      ),
    ).toBe("group:Domain Users");
    // Reading, listing and searching take nothing away, inherited or not.
    expect(
      parseAccessList(listing("list,search,readattr,readextattr,readsecurity"), "me", true),
    ).toBeNull();
    expect(
      parseAccessList(listing("list,search,file_inherit,directory_inherit"), "me", true),
    ).toBeNull();
    for (const right of [
      "add_file",
      "add_subdirectory",
      "delete_child",
      "delete",
      "writesecurity",
      "chown",
      "write",
      "writeattr",
    ])
      expect(parseAccessList(listing(`list,${right}`), "me", true)).toBe("group:friends");
    // A right not known is taken as one that changes something.
    expect(parseAccessList(listing("list,something_new"), "me", true)).toBe("group:friends");
    // Pompom's own folders keep the strict check: reading is letting in.
    expect(parseAccessList(listing("list,search"), "me")).toBe("group:friends");
  });

  it.skipIf(process.platform !== "darwin")(
    "on a Mac, a home shared to read and the system's 'everyone deny delete' are not refused; one others can add to is",
    () => {
      const home = join(dir, "home");
      const support = join(home, "Library", "Application Support");
      mkdirSync(support, { recursive: true });
      for (const f of [home, join(home, "Library"), support])
        execFileSync("/bin/chmod", ["+a", "group:everyone deny delete", f]);
      execFileSync("/bin/chmod", ["+a", "group:staff allow list,search,readattr", home]);
      const own = join(support, "Pompom", "vaults", "abc");
      try {
        expect(makePrivateDir(own)).toBe(own);
        privateDatabase(join(own, "records.db"));
        expect(checkPrivateTree(join(support, "Pompom")).refused).toEqual([]);
        expect(lookPrivateTree(join(support, "Pompom")).exposed).toBeNull();
        // Letting others add to a folder above is refused, at the next open.
        execFileSync("/bin/chmod", ["+a", "group:staff allow add_file", home]);
        expect(() => makePrivateDir(own)).toThrow(
          `is inside ${home}, which other users can change`,
        );
        execFileSync("/bin/chmod", ["-a#", "0", home]);
        execFileSync("/bin/chmod", ["-N", home]);
        expect(makePrivateDir(own)).toBe(own);
        // Pompom's own folder still may not let others read.
        execFileSync("/bin/chmod", ["+a", "group:staff allow list,search", own]);
        expect(() => makePrivateDir(own)).toThrow(/access list that lets group:staff in/);
      } finally {
        // Removed, so the folder can be: "deny delete" holds against its owner too.
        execFileSync("/bin/chmod", ["-R", "-N", home]);
      }
    },
  );

  it("reads a Mac access list: others allowed in are named, denials and the owner are not", () => {
    const listing = [
      "drwx------+ 3 me  staff  96 17 Oct 20:00 cache",
      " 0: group:everyone deny delete",
      " 1: user:me allow list,add_file",
      " 2: group:staff inherited allow list,search,file_inherit,directory_inherit",
    ].join("\n");
    expect(parseAccessList(listing, "me")).toBe("group:staff");
    expect(parseAccessList(listing.split("\n").slice(0, 3).join("\n"), "me")).toBeNull();
    expect(parseAccessList("-rw-------  1 me  staff  0 17 Oct a\n", "me")).toBeNull();
  });

  it.skipIf(process.platform !== "darwin")(
    "on a Mac, refuses a folder whose access list lets others in, and changes nothing under it",
    () => {
      const root = join(dir, "Listed");
      mkdirSync(root);
      writeFileSync(join(root, "a.log"), "x");
      chmodSync(join(root, "a.log"), 0o644);
      execFileSync("/bin/chmod", ["+a", "group:everyone allow read", root]);
      expect(() => makePrivateDir(root)).toThrow(/access list that lets group:everyone in/);
      expect(checkPrivateTree(root).refused[0]?.why).toMatch(/access list/);
      expect(mode(join(root, "a.log"))).toBe(0o644);
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "on a Mac, counts a file as reached through a closed folder whose access list lets others pass",
    () => {
      const root = join(dir, "pompom");
      const inner = join(root, "inner");
      mkdirSync(inner, { recursive: true });
      chmodSync(root, 0o755);
      chmodSync(inner, 0o700);
      const file = join(inner, "behind.txt");
      writeFileSync(file, "x");
      chmodSync(file, 0o644);
      expect(lookPrivateTree(root).closedIn).toEqual([file]);
      execFileSync("/bin/chmod", ["+a", "group:everyone allow search", inner]);
      const look = lookPrivateTree(root);
      expect(look.open).toContain(file);
      expect(look.closedIn).toEqual([]);
    },
  );

  it("opens records in a folder it has made private", () => {
    const cache = join(dir, "cache");
    mkdirSync(cache, { mode: 0o777 });
    chmodSync(cache, 0o777);
    const records = new Records(cache);
    records.db.close();
    expect(mode(cache)).toBe(0o700);
  });
});
