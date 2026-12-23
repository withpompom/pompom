import { describe, expect, it } from "vitest";
import {
  askedForm,
  inPackage,
  isGuarded,
  type OwnPlaces,
  obsidianVaultOf,
  type PlaceEnv,
  packageAbove,
  placeFor,
  within,
} from "./places.ts";

/** The Mac's rules, whichever system the tests run on. */
const mac: PlaceEnv = { system: "darwin", mounts: () => [] };

const home = "/Users/person";
const own: OwnPlaces = {
  home,
  vault: "/Users/person/Pompom",
  cache: "/Users/person/Library/Application Support/Pompom/vaults/abc",
  machine: "/Users/person/Library/Application Support/Pompom",
  backups: "/Users/person/Pompom Backups",
  drop: "/Users/person/Library/Mobile Documents/com~apple~CloudDocs/Pompom Inbox",
};
const ok = { ok: true };
const refused = (a: ReturnType<typeof placeFor>) => ("message" in a ? a.message : "");

describe("where a grant may be made (markdown-reader-plan, Grants)", () => {
  it("compares paths in one Unicode form and case, and only at folder boundaries", () => {
    expect(within("/Users/PERSON/pompom/a.md", "/Users/person/Pompom")).toBe(true);
    expect(within("/Users/person/Pompom2/a.md", "/Users/person/Pompom")).toBe(false);
    // é composed and decomposed are one name.
    expect(within("/Users/person/Café/a.md", "/Users/person/Café")).toBe(true);
  });

  it("opens a file inside the vault as its note, with no grant", () => {
    expect(placeFor("/Users/person/Pompom/Projects/Plan.md", "file", own, "cli", mac)).toEqual({
      ok: false,
      note: "Projects/Plan.md",
    });
    expect(placeFor("/users/person/POMPOM/Plan.md", "file", own, "finder", mac)).toEqual({
      ok: false,
      note: "Plan.md",
    });
  });

  it("refuses folders inside or holding the vault, the cache, the machine folder, the backups and the drop folder", () => {
    expect(refused(placeFor("/Users/person/Pompom/Projects", "folder", own, "panel", mac))).toMatch(
      /inside your vault/,
    );
    expect(
      refused(placeFor("/Users/person/Pompom Backups/2026", "folder", own, "panel", mac)),
    ).toMatch(/backups/);
    expect(
      refused(placeFor("/Users/person/Pompom Backups/x.md", "file", own, "panel", mac)),
    ).toMatch(/backups/);
    expect(refused(placeFor(`${own.drop}/note.md`, "file", own, "finder", mac))).toMatch(
      /Pompom Inbox/,
    );
    expect(refused(placeFor(`${own.cache}/x.md`, "file", own, "finder", mac))).toMatch(/cache/);
    expect(refused(placeFor(`${own.machine}/grants`, "folder", own, "panel", mac))).toMatch(
      /Pompom's own folder/,
    );
    // A folder holding the vault or another of Pompom's places.
    const holder = {
      ...own,
      vault: "/Users/person/work/Pompom",
      backups: "/Users/person/work/Pompom Backups",
    };
    expect(refused(placeFor("/Users/person/work", "folder", holder, "cli", mac))).toMatch(
      /holds your vault/,
    );
  });

  it("refuses very broad folders: the root, home, Users, a whole volume, Library, all of iCloud Drive", () => {
    for (const p of [
      "/",
      "/Users",
      home,
      "/Volumes",
      "/Volumes/Backup",
      "/private",
      "/tmp",
      "/opt",
    ])
      expect(refused(placeFor(p, "folder", own, "panel", mac)), p).not.toBe("");
    expect(refused(placeFor(home, "folder", own, "panel", mac))).toBe(
      "Choose the folder you want to read, not your whole home folder.",
    );
    expect(refused(placeFor(`${home}/Library`, "folder", own, "panel", mac))).toMatch(/Library/);
    expect(refused(placeFor(`${home}/Library/Preferences`, "folder", own, "panel", mac))).toMatch(
      /Library/,
    );
    expect(
      refused(
        placeFor(
          `${home}/Library/Mobile Documents/com~apple~CloudDocs`,
          "folder",
          own,
          "panel",
          mac,
        ),
      ),
    ).toMatch(/iCloud Drive, not all of it/);
    // Below iCloud Drive's top is allowed.
    expect(
      placeFor(
        `${home}/Library/Mobile Documents/com~apple~CloudDocs/Writing`,
        "folder",
        own,
        "panel",
        mac,
      ),
    ).toEqual(ok);
  });

  it("opens a folder in a cloud drive, never all of one (8 November 2026)", () => {
    const clouds = `${home}/Library/CloudStorage`;
    const google = `${clouds}/GoogleDrive-person@example.com`;
    for (const p of [
      clouds,
      `${clouds}/Dropbox`,
      google,
      `${google}/My Drive`,
      `${google}/Shared drives`,
      `${google}/Other computers`,
      `${google}/Meine Ablage`,
      `${google}/マイドライブ`,
    ])
      expect(refused(placeFor(p, "folder", own, "panel", mac)), p).toBe(
        "Choose a folder in your cloud drive, not all of it.",
      );
    for (const p of [
      `${google}/My Drive/Notes`,
      `${google}/Shared drives/Team`,
      `${clouds}/Dropbox/Writing`,
      `${clouds}/OneDrive-Personal/Writing/Drafts`,
    ])
      expect(placeFor(p, "folder", own, "panel", mac), p).toEqual(ok);
    // An app's own iCloud folder: a folder in its Documents, never all of it.
    const app = `${home}/Library/Mobile Documents/iCloud~md~obsidian`;
    expect(placeFor(`${app}/Documents/Vault`, "folder", own, "panel", mac)).toEqual(ok);
    expect(refused(placeFor(`${app}/Documents`, "folder", own, "panel", mac))).toBe(
      "Choose a folder in your cloud drive, not all of it.",
    );
    // Elsewhere in Library stays refused, an app's data outside its Documents included.
    for (const p of [
      `${home}/Library/Preferences/x`,
      `${home}/Library/Mobile Documents`,
      app,
      `${app}/Data/x`,
    ])
      expect(refused(placeFor(p, "folder", own, "panel", mac)), p).toMatch(/Library/);
  });

  it("refuses system folders and anything in them", () => {
    for (const p of ["/System/Library", "/usr/share/doc", "/Library/Documentation", "/bin"])
      expect(refused(placeFor(p, "folder", own, "panel", mac)), p).toMatch(/system folders/);
    expect(refused(placeFor("/usr/share/doc/README.md", "file", own, "panel", mac))).toMatch(
      /system/,
    );
  });

  it("refuses a folder in a hidden folder, but opens one file there named by the user", () => {
    expect(refused(placeFor(`${home}/.config/tool`, "folder", own, "cli", mac))).toMatch(/hidden/);
    expect(refused(placeFor(`${home}/code/.github`, "folder", own, "cli", mac))).toMatch(/hidden/);
    expect(placeFor(`${home}/.config/tool/README.md`, "file", own, "cli", mac)).toEqual(ok);
  });

  it("opens Markdown only, by its extension in any case", () => {
    expect(placeFor(`${home}/code/README.MD`, "file", own, "cli", mac)).toEqual(ok);
    expect(placeFor(`${home}/code/notes.mdown`, "file", own, "cli", mac)).toEqual(ok);
    expect(refused(placeFor(`${home}/code/notes.txt`, "file", own, "cli", mac))).toMatch(
      /Markdown/,
    );
    expect(refused(placeFor(`${home}/code/.env`, "file", own, "cli", mac))).toMatch(/Markdown/);
  });

  it("refuses the terminal in guarded places, which Finder and the open panel may open", () => {
    const places = [
      `${home}/Documents/a.md`,
      `${home}/Desktop/a.md`,
      `${home}/downloads/a.md`,
      `${home}/Library/Mobile Documents/com~apple~CloudDocs/Writing/a.md`,
      `${home}/Library/CloudStorage/Dropbox/a.md`,
      `${home}/Library/Containers/com.example/Data/a.md`,
      "/Volumes/USB/a.md",
    ];
    for (const p of places) {
      expect(isGuarded(p, home, "darwin"), p).toBe(true);
      expect(refused(placeFor(p, "file", own, "cli", mac)), p).toMatch(
        /Open it from Finder or with Cmd-O/,
      );
      expect(placeFor(p, "file", own, "finder", mac), p).toEqual(ok);
      expect(placeFor(p, "file", own, "panel", mac), p).toEqual(ok);
    }
    expect(refused(placeFor(`${home}/Documents/a.md`, "file", own, "cli", mac))).toBe(
      "macOS guards your Documents folder. Open it from Finder or with Cmd-O.",
    );
    expect(isGuarded(`${home}/code/a.md`, home, "darwin")).toBe(false);
    expect(placeFor(`${home}/code/docs`, "folder", own, "cli", mac)).toEqual(ok);
  });

  it("finds apps and other packages, and any folder or file inside one (markdown-reader-plan, Finding, 3)", () => {
    const dirs = new Set([
      "/Users/person/Apps/Notes.app/Contents",
      "/Users/person/Kit.framework/Versions",
      "/Users/person/code/Filter.component/Contents",
      "/Users/person/Paper/Contents",
      "/Users/person/code/manual-v1.2/Contents",
      "/Users/person/Tools/Odd.thing/Contents",
      "/Users/person/Tools/Odd.thing/Contents/Info.plist",
    ]);
    const isDir = (p: string) => dirs.has(p);
    expect(packageAbove("/Users/person/Apps/Notes.app", "folder", isDir)).toBe(
      "/Users/person/Apps/Notes.app",
    );
    expect(packageAbove("/Users/person/Apps/Notes.app/Contents/Resources", "folder", isDir)).toBe(
      "/Users/person/Apps/Notes.app",
    );
    expect(packageAbove("/Users/person/Kit.framework/Headers", "folder", isDir)).toBe(
      "/Users/person/Kit.framework",
    );
    // Any bundle by its Contents, whatever its extension, and a Markdown file inside it.
    expect(
      packageAbove(
        "/Users/person/code/Filter.component/Contents/Resources/README.md",
        "file",
        isDir,
      ),
    ).toBe("/Users/person/code/Filter.component");
    // Any extension with Contents/Info.plist is a bundle; a dotted name with a plain Contents
    // folder is not (Codex recheck).
    expect(packageAbove("/Users/person/Tools/Odd.thing/Contents/a.md", "file", isDir)).toBe(
      "/Users/person/Tools/Odd.thing",
    );
    expect(
      packageAbove("/Users/person/code/manual-v1.2/Contents/README.md", "file", isDir),
    ).toBeUndefined();
    expect(packageAbove("/Users/person/code/manual-v1.2", "folder", isDir)).toBeUndefined();
    // A folder with no extension is never one, even holding a folder called Contents.
    expect(packageAbove("/Users/person/Paper/Contents/notes.md", "file", isDir)).toBeUndefined();
    // Libraries and document packages by their name alone, files inside them too.
    expect(
      packageAbove("/Users/person/Photos Library.photoslibrary", "folder", isDir),
    ).toBeDefined();
    expect(packageAbove("/Users/person/Talk.KEY/notes.md", "file", isDir)).toBe(
      "/Users/person/Talk.KEY",
    );
    // A repository named for a .app domain has no Contents: a folder like any other.
    expect(packageAbove("/Users/person/code/withpompom.app/docs", "folder", isDir)).toBeUndefined();
    // A name with a dot is not a package unless the Finder treats it as one.
    expect(packageAbove("/Users/person/v1.2 notes", "folder", isDir)).toBeUndefined();
    // The Mac's alone (Codex): a folder of that name on Linux or Windows is a folder.
    expect(inPackage("/Users/person/Talk.KEY/notes.md", "file", isDir, "darwin")).toBe(true);
    expect(inPackage("/home/person/research.pages", "folder", isDir, "linux")).toBe(false);
    expect(inPackage("D:\\archive.photoslibrary\\a.md", "file", isDir, "win32")).toBe(false);
    expect(packageAbove("/Users/person/Talk.key.md", "file", isDir)).toBeUndefined();
  });

  it("gives every refusal a reason from the fixed list, which names nothing", () => {
    const cases: [string, "file" | "folder", string][] = [
      ["x.md", "file", "path"],
      ["/Users/person/a.txt", "file", "not-markdown"],
      ["/Users/person/Pompom/Projects", "folder", "inside-vault"],
      [`${own.cache}/x.md`, "file", "own-place"],
      ["/System/Library", "folder", "system"],
      ["/Users/person", "folder", "broad"],
      ["/Volumes/Backup", "folder", "whole-disk"],
      ["/Users/person/Library/Fonts", "folder", "library"],
      ["/Users/person/Library/Mobile Documents/com~apple~CloudDocs", "folder", "icloud-top"],
      ["/Users/person/.config/notes", "folder", "hidden"],
    ];
    for (const [p, kind, reason] of cases)
      expect(placeFor(p, kind, own, "finder", mac), p).toMatchObject({ ok: false, reason });
    expect(placeFor("/Users/person/Documents/a.md", "file", own, "cli", mac)).toMatchObject({
      reason: "guarded",
    });
    const nested: OwnPlaces = { ...own, vault: "/Users/person/Writing/Pompom" };
    expect(placeFor("/Users/person/Writing", "folder", nested, "finder", mac)).toMatchObject({
      reason: "holds-vault",
    });
    expect(
      placeFor("/Users/person/Library/Application Support", "folder", own, "finder", mac),
    ).toMatchObject({
      reason: "library",
    });
  });

  it("finds another app's vault at or above a file or folder", () => {
    const has = (p: string) => p === "/Users/person/Obsidian/.obsidian";
    expect(obsidianVaultOf("/Users/person/Obsidian/Notes/a.md", "file", has)).toBe(
      "/Users/person/Obsidian",
    );
    expect(obsidianVaultOf("/Users/person/Obsidian", "folder", has)).toBe("/Users/person/Obsidian");
    expect(obsidianVaultOf("/Users/person/Other/a.md", "file", has)).toBeUndefined();
  });
});

describe("where a grant may be made on Linux (markdown-reader-step4-plan, part 1)", () => {
  const lhome = "/home/person";
  const lown: OwnPlaces = {
    home: lhome,
    vault: "/home/person/Pompom",
    cache: "/home/person/.local/share/pompom/vaults/abc",
    machine: "/home/person/.local/share/pompom",
    backups: "/home/person/Pompom Backups",
    drop: "/home/person/.local/share/pompom/no-drop",
  };
  const mounts = [
    "/",
    "/home",
    "/boot",
    "/media/person/USB",
    "/run/media/person/Disk",
    "/mnt/data",
  ];
  const linux: PlaceEnv = { system: "linux", mounts: () => mounts };
  const reason = (p: string, kind: "file" | "folder", o = lown) => {
    const a = placeFor(p, kind, o, "cli", linux);
    return "reason" in a ? a.reason : a.ok ? "ok" : "note";
  };

  it("refuses the system's own folders, whatever is inside them", () => {
    for (const p of [
      "/proc/self",
      "/sys/kernel",
      "/dev/shm",
      "/boot/grub",
      "/run/user/1000/doc/abc",
      "/usr/share/doc",
      "/etc/nginx",
      "/var/lib/docker",
      "/lib64/x",
      "/snap/core",
      "/nix/store/x",
      "/sysroot/ostree/deploy/fedora/deploy/abc/etc",
      "/ostree/repo",
      "/root/notes",
      "/efi/EFI",
    ])
      expect(reason(p, "folder"), p).toBe("system");
    expect(reason("/usr/share/doc/README.md", "file")).toBe("system");
    expect(reason("/run/user/1000/gvfs/README.md", "file")).toBe("system");
  });

  it("refuses the tops, the home and its parent, as too broad", () => {
    for (const p of [
      "/",
      "/home",
      "/media",
      "/media/person",
      "/run/media",
      "/run/media/person",
      "/mnt",
    ])
      expect(reason(p, "folder"), p).toBe("broad");
    expect(reason(lhome, "folder")).toBe("broad");
    // Fedora Silverblue: the home is really /var/home/person, so /var/home is every person's home.
    const silver = { ...lown, home: "/var/home/person", vault: "/var/home/person/Pompom" };
    const a = placeFor("/var/home", "folder", silver, "cli", linux);
    expect(a).toMatchObject({ reason: "broad" });
  });

  it("refuses a whole disk, and opens folders on it", () => {
    for (const p of ["/media/person/USB", "/run/media/person/Disk", "/mnt/data"])
      expect(reason(p, "folder"), p).toBe("whole-disk");
    expect(reason("/media/person/USB/notes", "folder")).toBe("ok");
    expect(reason("/run/media/person/Disk/notes/a.md", "file")).toBe("ok");
    expect(reason("/mnt/data/docs", "folder")).toBe("ok");
  });

  it("guards nothing: the terminal opens Documents, Desktop and Downloads", () => {
    for (const f of ["Documents", "Desktop", "Downloads"]) {
      expect(reason(`${lhome}/${f}/notes`, "folder")).toBe("ok");
      expect(isGuarded(`${lhome}/${f}/a.md`, lhome, "linux")).toBe(false);
    }
    // ~/Library means nothing on Linux: a folder of that name is a folder.
    expect(reason(`${lhome}/Library/notes`, "folder")).toBe("ok");
  });

  it("keeps the rules every system shares: Pompom's places, hidden folders, the vault", () => {
    expect(reason("/home/person/Pompom/a.md", "file")).toBe("note");
    expect(reason("/home/person/.local/share/pompom/x", "folder")).toBe("own-place");
    expect(
      refused(placeFor("/home/person/.local/share/pompom/x", "folder", lown, "cli", linux)),
    ).toMatch(/on this computer/);
    expect(reason("/home/person/.config/notes", "folder")).toBe("hidden");
    expect(reason("/home/person/.config/notes/a.md", "file")).toBe("ok");
    expect(reason("/home/person/code/README.md", "file")).toBe("ok");
    // Folded for refusals on Linux too (a vfat drive ignores case), but a note only at its exact
    // place: POMPOM beside Pompom is another folder there.
    expect(reason("/home/person/POMPOM/a.md", "file")).toBe("inside-vault");
    expect(reason("/home/person/POMPOM", "folder")).toBe("inside-vault");
  });
});

describe("a path as given, judged before the disk is asked (Codex)", () => {
  it("refuses a Windows share or device path before any look at it", () => {
    expect(askedForm("\\\\srv\\share\\a.md", "win32")).toMatchObject({ reason: "network" });
    expect(askedForm("\\\\?\\C:\\Users\\person\\a.md", "win32")).toMatchObject({ reason: "path" });
    expect(askedForm("\\\\.\\C:\\a.md", "win32")).toMatchObject({ reason: "path" });
    expect(askedForm("C:\\Users\\person\\a.md:secret", "win32")).toMatchObject({ reason: "name" });
    expect(askedForm("C:\\Users\\person\\a.md", "win32")).toBeUndefined();
    expect(askedForm("//srv/share/a.md", "darwin")).toBeUndefined();
  });
});
