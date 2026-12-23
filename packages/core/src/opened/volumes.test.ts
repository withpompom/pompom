// The two read-only cases the disk decides (markdown-reader-plan, Editing): a cloud file not yet
// downloaded is not read, and a file on a network volume is not written.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  datalessAmong,
  fileSystemOf,
  flagsWithin,
  inCloud,
  isDataless,
  mountTable,
  onNetworkVolume,
  parseMountInfo,
  parseMounts,
  useMountInfo,
} from "./volumes.ts";

const HOME = "/Users/person";
const icloud = `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/Notes/a.md`;
const mac = process.platform === "darwin";

describe("cloud files not downloaded", () => {
  it("knows the cloud places", () => {
    expect(inCloud(icloud, HOME)).toBe(true);
    expect(inCloud(`${HOME}/Library/CloudStorage/Dropbox/a.md`, HOME)).toBe(true);
    expect(inCloud(`${HOME}/project/a.md`, HOME)).toBe(false);
  });

  it.runIf(mac)("asks for the flags only for a cloud file with a size and no blocks", () => {
    const asked: string[] = [];
    const flags = (p: string) => {
      asked.push(p);
      return 0x40000000;
    };
    expect(isDataless(icloud, { size: 120, blocks: 0 }, HOME, flags)).toBe(true);
    expect(isDataless(icloud, { size: 120, blocks: 8 }, HOME, flags)).toBe(false);
    expect(isDataless(`${HOME}/project/a.md`, { size: 120, blocks: 0 }, HOME, flags)).toBe(false);
    expect(isDataless(icloud, { size: 0, blocks: 0 }, HOME, flags)).toBe(false);
    expect(asked).toEqual([icloud]);
    // No blocks but not dataless (a compressed file): read as usual.
    expect(isDataless(icloud, { size: 120, blocks: 0 }, HOME, () => 0x20)).toBe(false);
    expect(isDataless(icloud, { size: 120, blocks: 0 }, HOME, () => undefined)).toBe(false);
  });
});

describe("many cloud files at once", () => {
  const away = 0x40000000;
  const here = { size: 120, blocks: 0 };

  it.runIf(mac)("asks only about files that may be away, and sorts by the flags", () => {
    const a = `${HOME}/Library/Mobile Documents/a.md`;
    const b = `${HOME}/Library/Mobile Documents/b.md`;
    const c = `${HOME}/Library/Mobile Documents/c.md`;
    const d = `${HOME}/Library/Mobile Documents/d.md`;
    const asked: string[][] = [];
    const got = datalessAmong(
      [
        { real: a, st: here },
        { real: b, st: here },
        { real: c, st: { size: 120, blocks: 8 } },
        { real: d, st: here },
      ],
      HOME,
      (reals) => {
        asked.push(reals);
        return new Map([
          [a, away],
          [b, 0x20],
        ]);
      },
    );
    expect(asked).toEqual([[a, b, d]]);
    expect([...got.away]).toEqual([a]);
    expect([...got.unknown]).toEqual([d]);
  });

  it.runIf(mac)("reads real flags, whatever the names, and knows a file that is gone", () => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), "pompom-volumes-"));
    const dir = join(home, "Library", "Mobile Documents", "a folder");
    mkdirSync(dir, { recursive: true });
    const named = join(dir, "筆記 with space.md");
    const plain = join(dir, "plain.md");
    const broken = join(dir, "plain.md\nzzz.md");
    writeFileSync(named, "x");
    writeFileSync(plain, "x");
    writeFileSync(broken, "x");
    const gone = join(dir, "gone.md");
    const got = datalessAmong(
      [named, gone, plain, broken].map((real) => ({ real, st: here })),
      home,
    );
    expect([...got.away]).toEqual([]);
    expect([...got.unknown]).toEqual([gone]);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("the time limit on looking at many files", () => {
  it.runIf(mac)("holds over every call: past it nothing more is asked", () => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), "pompom-volumes-"));
    const plain = join(home, "plain.md");
    const broken = join(home, "with\nbreak.md");
    writeFileSync(plain, "x");
    writeFileSync(broken, "x");
    let time = 0;
    const flags = flagsWithin(1000, () => time);
    expect(new Set(flags([plain, broken]).keys())).toEqual(new Set([plain, broken]));
    time = 1000;
    expect(flags([plain, broken]).size).toBe(0);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("network volumes", () => {
  const table = parseMounts(
    [
      "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
      "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
      "//person@nas._smb._tcp.local/Share on /Volumes/Share (smbfs, nodev, nosuid, mounted by person)",
      "/dev/disk5s1 on /Volumes/Stick (msdos, local, nodev, nosuid, noowners)",
      "nas:/export on /Volumes/Share/nfs in it (nfs, nodev)",
    ].join("\n"),
  );

  it("reads the mount table and finds the deepest mount above a file", () => {
    expect(table).toHaveLength(5);
    expect(fileSystemOf("/Volumes/Share/docs/a.md", table)).toBe("smbfs");
    expect(fileSystemOf("/Volumes/Share/nfs in it/a.md", table)).toBe("nfs");
    expect(fileSystemOf("/Volumes/Stick/a.md", table)).toBe("msdos");
    expect(fileSystemOf("/Volumes/Sharer/a.md", table)).toBe("apfs");
  });

  it.runIf(mac)(
    "is read only on a network volume, and asks nothing on the home folder's disk",
    () => {
      let asked = 0;
      const t = () => {
        asked++;
        return table;
      };
      expect(onNetworkVolume("/Volumes/Share/docs/a.md", { dev: 9 }, 1, t)).toBe(true);
      expect(onNetworkVolume("/Volumes/Stick/a.md", { dev: 7 }, 1, t)).toBe(false);
      expect(asked).toBe(2);
      expect(onNetworkVolume(`${HOME}/a.md`, { dev: 1 }, 1, t)).toBe(false);
      expect(asked).toBe(2);
    },
  );
});

describe("network drives on Linux (markdown-reader-step4-plan, part 1)", () => {
  const info = [
    "22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
    "30 22 0:40 / /home rw,relatime shared:9 - nfs4 nas:/home rw,vers=4.2",
    "31 22 0:41 / /mnt/share\\040here rw,relatime shared:10 - cifs //nas/share rw",
    "32 22 8:17 / /media/person/USB rw,nosuid shared:11 - vfat /dev/sdb1 rw",
    "33 22 0:42 / /home/person/remote rw,nosuid shared:12 master:3 - fuse.sshfs person@box: rw",
    // No optional fields at all, and an automount with the NFS share it mounted on top.
    "34 22 0:43 / /srv/nas rw - autofs systemd-1 rw",
    "35 34 0:44 / /srv/nas rw,relatime shared:13 - nfs4 nas:/export rw",
  ].join("\n");
  const table = parseMountInfo(info);

  it("reads the kernel's mount list, spaces in a mount point included", () => {
    expect(table.map((m) => m.point)).toEqual([
      "/",
      "/home",
      "/mnt/share here",
      "/media/person/USB",
      "/home/person/remote",
      "/srv/nas",
      "/srv/nas",
    ]);
    // The last at one point is the one on top.
    expect(fileSystemOf("/srv/nas/a.md", table)).toBe("nfs4");
    expect(fileSystemOf("/mnt/share here/a.md", table)).toBe("cifs");
    expect(fileSystemOf("/home/person/remote/a.md", table)).toBe("fuse.sshfs");
  });

  it("is read only on NFS, CIFS and sshfs, a network-mounted home included", () => {
    const t = () => table;
    expect(onNetworkVolume("/mnt/share here/a.md", { dev: 9 }, 1, t, "linux")).toBe(true);
    expect(onNetworkVolume("/home/person/remote/a.md", { dev: 9 }, 1, t, "linux")).toBe(true);
    // The home's own disk is NFS here: asked even on the home's device.
    expect(onNetworkVolume("/home/person/notes/a.md", { dev: 1 }, 1, t, "linux")).toBe(true);
    expect(onNetworkVolume("/media/person/USB/a.md", { dev: 8 }, 1, t, "linux")).toBe(false);
  });

  it("reads the kernel's list again at every look, so a mount made a moment ago counts (Codex)", () => {
    let reads = 0;
    let lines = info;
    useMountInfo(() => {
      reads++;
      return lines;
    });
    try {
      const now = Date.now();
      expect(mountTable(now, "linux").some((m) => m.point === "/home/person/notes/bound")).toBe(
        false,
      );
      lines = `${info}\n36 22 259:2 /etc /home/person/notes/bound rw - ext4 /dev/nvme0n1p2 rw`;
      expect(mountTable(now + 1, "linux").some((m) => m.point === "/home/person/notes/bound")).toBe(
        true,
      );
      expect(reads).toBe(2);
    } finally {
      useMountInfo(undefined);
    }
  });
});
