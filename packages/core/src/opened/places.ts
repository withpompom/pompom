// Any Markdown file (docs/markdown-reader-plan.md, Grants): where a grant may be made. Pure rules on
// real paths, already resolved by the caller (realpath, so links, `..` and letter case are gone);
// names are compared in one Unicode form and one case, as the Mac's disk sees them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, posix, win32 } from "node:path";
import { platform } from "../platform/platform.ts";
import type { SystemName } from "../platform/types.ts";
import { system32, windowsDir } from "../platform/windows-programs.ts";
import { pathKey } from "../vault/paths.ts";
import {
  isWindowsPath,
  parentOf,
  parts,
  prefix,
  relInside,
  rootOf,
  samePlace,
  within,
} from "./path-shape.ts";
import { mountTable } from "./volumes.ts";
import { attrsHidden, windowsFacts } from "./windows-facts.ts";

export { within };

/** The places Pompom keeps for itself, as real paths: a grant may neither contain nor sit inside them. */
export interface OwnPlaces {
  home: string;
  vault: string;
  cache: string;
  /** Pompom's machine folder: grants, secrets' records, the service. */
  machine: string;
  /** `Pompom Backups` beside the vault. */
  backups: string;
  /** The phone drop folder in iCloud Drive. */
  drop: string;
}

/** Who made the grant: the user at the terminal, or the user in macOS's own dialogs (Finder, the open panel). */
export type GrantedBy = "cli" | "finder" | "panel";

export { PLACE_REASONS, type PlaceReason } from "./place-reasons.ts";

import type { PlaceReason } from "./place-reasons.ts";

export type PlaceAnswer =
  | { ok: true }
  /** A file inside the vault: it opens as that note, with no grant. */
  | { ok: false; note: string }
  | { ok: false; message: string; reason: PlaceReason };

/**
 * Folders the Finder shows as a single file (apps and their parts, plug-ins, libraries, documents
 * kept as folders): never a grant, nor any folder or file inside one (markdown-reader-plan,
 * Finding, 3). A bundle is a folder with an extension holding its own `Contents` folder (a
 * framework: `Versions`), whatever the extension (`.app`, `.component`, `.qlgenerator`…), so a
 * repository named for a `.app` domain still opens; libraries and document packages go by their
 * extension alone.
 */
const LIBRARIES = new Set([
  ".photoslibrary",
  ".musiclibrary",
  ".tvlibrary",
  ".imovielibrary",
  ".lrlibrary",
  ".fcpbundle",
  ".logicx",
  ".band",
  ".rtfd",
  ".pages",
  ".numbers",
  ".key",
  ".xcarchive",
  ".sparsebundle",
]);

/** Bundles by their extension, once they hold a Contents folder (a repository named `x.app` does not). */
const BUNDLES = new Set([
  ".app",
  ".appex",
  ".bundle",
  ".plugin",
  ".kext",
  ".xpc",
  ".prefpane",
  ".component",
  ".qlgenerator",
  ".mdimporter",
  ".saver",
  ".driver",
  ".systemextension",
]);

/**
 * Whether `folder`, a real path, is a package; `isAt` says whether something is at a path. A
 * library or document package by its extension alone; a bundle by its extension and its Contents
 * folder, or by any extension with `Contents/Info.plist`, so a plain `manual-v1.2/Contents` is a
 * folder like any other (Codex recheck); a framework by its Versions folder.
 */
export function isPackage(folder: string, isAt: (p: string) => boolean): boolean {
  const ext = extname(folder).toLowerCase();
  if (ext === "") return false;
  if (LIBRARIES.has(ext)) return true;
  if (ext === ".framework") return isAt(`${folder}/Versions`) || isAt(`${folder}/Contents`);
  if (BUNDLES.has(ext) && isAt(`${folder}/Contents`)) return true;
  return isAt(`${folder}/Contents/Info.plist`);
}

/** The first package on the way to `real` (or `real` itself, for a folder), if any. */
export function packageAbove(
  real: string,
  kind: "file" | "folder",
  isAt: (p: string) => boolean,
): string | undefined {
  const ps = parts(real);
  const folders = kind === "file" ? ps.slice(0, -1) : ps;
  for (let i = 1; i <= folders.length; i++) {
    const p = prefix(real, i);
    if (isPackage(p, isAt)) return p;
  }
  return undefined;
}

/** A package's refusal, for the grant's maker to return (placeFor itself reads no disk). */
export const PACKAGE_REFUSED = {
  ok: false,
  message: "Pompom does not open apps or packages, only folders of files.",
  reason: "package",
} as const satisfies PlaceAnswer;

/** The file types a grant opens and writes. Not `.txt` (decided 15 October 2026). */
export const MARKDOWN = new Set([".md", ".markdown", ".mdown", ".mkd"]);

export const isMarkdownName = (name: string) =>
  MARKDOWN.has((isWindowsPath(name) ? win32 : posix).extname(name).toLowerCase());

export const iCloudDrive = (home: string) => `${home}/Library/Mobile Documents/com~apple~CloudDocs`;

/** Where macOS keeps Google Drive, Dropbox, OneDrive and the like, one folder for each account. */
export const cloudDrives = (home: string) => `${home}/Library/CloudStorage`;

/**
 * An app's own folder in iCloud, as the Finder shows it: `<container>/Documents` in Mobile Documents.
 * "whole" is that Documents folder itself; "inside" a folder in it. iCloud Drive has its own rule.
 */
function appICloud(real: string, home: string): "whole" | "inside" | undefined {
  const top = `${home}/Library/Mobile Documents`;
  if (!within(real, top) || within(real, iCloudDrive(home))) return undefined;
  const below = parts(real).slice(parts(top).length);
  if (below.length < 2 || pathKey(below[1] ?? "") !== "documents") return undefined;
  return below.length === 2 ? "whole" : "inside";
}

/**
 * Whether a folder is all of someone's cloud drives, all of one account, or Google Drive's own
 * top folders (My Drive and the rest), rather than a folder in one.
 */
function wholeCloudDrive(real: string, home: string): boolean {
  const top = cloudDrives(home);
  if (!within(real, top)) return false;
  const below = parts(real).slice(parts(top).length);
  if (below.length < 2) return true;
  // Every folder directly in a Google account is a whole drive, whatever its language calls it.
  return below.length === 2 && pathKey(below[0] ?? "").startsWith("googledrive-");
}

/** Windows' own places, named from its variables and OneDrive's record, never a fixed `C:\`. */
export interface WindowsPlaces {
  /** Never a grant, nor anything inside: the Windows folder, the program folders, ProgramData, AppData. */
  trees: string[];
  /** OneDrive's top folders (`OneDrive`, `OneDrive - <organisation>`): only below, never one. */
  oneDrive: string[];
}

/** What the rules need of the system beyond the path. */
export interface PlaceEnv {
  system: SystemName;
  /** The mount points, asked only where a folder might be a whole disk (Linux). */
  mounts: () => readonly string[];
  /** Windows' places. */
  windows?: () => WindowsPlaces;
  /**
   * Whether each folder has Windows' hidden or system attribute (undefined: it could not be told,
   * refused). Asked of the folders on the way to a folder grant in one call, never of a drive's root.
   */
  hidden?: (reals: readonly string[]) => (boolean | undefined)[];
}

/** This computer's own. */
export const placeEnv = (): PlaceEnv => {
  const system = platform().system;
  return {
    system,
    mounts: () => mountTable().map((m) => m.point),
    ...(system === "win32" ? { windows: windowsPlaces, hidden: hiddenOnWindows } : {}),
  };
};

/** Windows' hidden and system attributes of each path, in one ask. */
export function hiddenOnWindows(reals: readonly string[]): (boolean | undefined)[] {
  const got = windowsFacts(reals);
  return reals.map((p) => {
    const f = got.get(p);
    return f ? attrsHidden(f.attrs) : undefined;
  });
}

/** A variable's value when it names a full Windows path on a drive, else nothing. */
const winVar = (env: NodeJS.ProcessEnv, name: string) => {
  const v = env[name];
  return v && /^[A-Za-z]:\\/.test(v) ? v.replace(/\\+$/, "") : undefined;
};

/**
 * OneDrive's `UserFolder` values from `reg export` (one per account): a file in UTF-16, so a folder
 * named in any script reads whole (Codex: `reg query` writes in the console's code page, which
 * garbled a non-ASCII name, and the account's folder was then grantable). Strings are written
 * `"UserFolder"="C:\\Users\\person\\OneDrive"`, a backslash and a quote escaped by a backslash.
 */
export function parseOneDriveFolders(exported: string): string[] {
  const found: string[] = [];
  for (const line of exported.split(/\r?\n/)) {
    const m = /^"UserFolder"="((?:[^"\\]|\\.)*)"$/i.exec(line.trim());
    const folder = m?.[1]?.replace(/\\(.)/g, "$1");
    if (folder && /^[A-Za-z]:\\/.test(folder)) found.push(folder);
  }
  return found;
}

/**
 * Windows' places from the variables given (and, on Windows itself, OneDrive's accounts as the
 * registry lists them): each as named and, where it is there, at its real path too. The usual
 * folders on `C:` are refused besides, whatever the variables say, so a variable set wrong
 * refuses more, never less.
 */
export function windowsPlacesFrom(
  env: NodeJS.ProcessEnv,
  oneDriveFolders: readonly string[] = [],
  real: (p: string) => string | undefined = () => undefined,
): WindowsPlaces {
  const both = (ps: (string | undefined)[]) => {
    const out = new Set<string>();
    for (const p of ps) {
      if (!p) continue;
      out.add(p);
      const r = real(p);
      if (r) out.add(r);
    }
    return [...out];
  };
  const profile = winVar(env, "USERPROFILE");
  return {
    trees: both([
      windowsDir(env),
      winVar(env, "SystemRoot"),
      winVar(env, "windir"),
      winVar(env, "ProgramFiles"),
      winVar(env, "ProgramFiles(x86)"),
      winVar(env, "ProgramW6432"),
      winVar(env, "ProgramData"),
      profile && `${profile}\\AppData`,
      "C:\\Windows",
      "C:\\Program Files",
      "C:\\Program Files (x86)",
      "C:\\ProgramData",
    ]),
    oneDrive: both([
      winVar(env, "OneDrive"),
      winVar(env, "OneDriveConsumer"),
      winVar(env, "OneDriveCommercial"),
      ...oneDriveFolders,
    ]),
  };
}

let winPlaces: { at: number; places: WindowsPlaces } | undefined;

/** A `.reg` file's text: UTF-16 little-endian with its byte-order mark, as `reg export` writes. */
export function decodeRegFile(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  return bytes.toString("utf8");
}

/**
 * This Windows' places, read again every ten minutes (a OneDrive account added meanwhile).
 * OneDrive's accounts are read by `reg export` to a file of Pompom's own, in UTF-16, which keeps
 * any folder name whole; the variables, which Node reads whole too, name the usual accounts.
 */
function windowsPlaces(): WindowsPlaces {
  const now = Date.now();
  if (winPlaces && now - winPlaces.at < 600_000) return winPlaces.places;
  let folders: string[] = [];
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(tmpdir(), "pompom-reg-"));
    const file = join(dir, "onedrive.reg");
    // Read only, so run for real on the Windows test runner too.
    execFileSync(
      system32("reg.exe"),
      ["export", "HKCU\\Software\\Microsoft\\OneDrive\\Accounts", file, "/y"],
      { timeout: 5000, windowsHide: true, stdio: "ignore" },
    );
    folders = parseOneDriveFolders(decodeRegFile(readFileSync(file))).filter((f) => existsSync(f));
  } catch {
    // No OneDrive accounts, or reg could not be run: the variables still name them.
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return undefined;
    }
  };
  const places = windowsPlacesFrom(process.env, folders, real);
  winPlaces = { at: now, places };
  return places;
}

/** System folders a grant never reaches, nor anything inside them. */
const SYSTEM_TREES = ["/System", "/usr", "/bin", "/sbin", "/dev", "/Library", "/cores"];
/**
 * Linux's (part 1's table). `/run` holds the document portal and gvfs, refused; its `media`
 * folder, where Fedora and Arch mount removable drives, is a top instead (LINUX_TOPS).
 */
const LINUX_TREES = [
  "/proc",
  "/sys",
  "/dev",
  "/boot",
  "/run",
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/libx32",
  "/etc",
  "/var/lib",
  "/snap",
  "/nix",
  "/gnu",
  // Fedora Silverblue's second way to every deployment's /etc and /usr, and the rest of the root's.
  "/sysroot",
  "/ostree",
  "/root",
  "/lost+found",
  "/efi",
];
const LINUX_TOPS = ["/", "/home", "/media", "/run/media", "/mnt", "/opt", "/srv", "/var", "/tmp"];
/** Top folders that may hold a grant below them, never be one themselves. */
const SYSTEM_TOPS = [
  "/",
  "/Users",
  "/Volumes",
  "/private",
  "/private/var",
  "/private/etc",
  "/private/tmp",
  "/var",
  "/etc",
  "/tmp",
  "/opt",
  "/Applications",
  "/Network",
];

/**
 * The guarded places macOS asks about: Documents, Desktop, Downloads, all of ~/Library (iCloud
 * Drive, the cloud drives of CloudStorage, other apps' containers), and other volumes. The terminal
 * may not make a grant there, nor reach there through one: any program running as the user can use the
 * CLI, so only Finder or the open panel, where macOS asked the user, may.
 */
export function isGuarded(real: string, home: string, system = platform().system): boolean {
  // Linux and Windows ask nothing before a program reads these folders, so a guard would add
  // nothing there (part 1, "Why nothing is guarded off a Mac").
  if (system !== "darwin") return false;
  if (["Documents", "Desktop", "Downloads", "Library"].some((f) => within(real, `${home}/${f}`)))
    return true;
  return within(real, "/Volumes");
}

/** Whether any folder on the way to `real` (or `real` itself) is hidden: `.config`, `.git`. */
/** Whether any folder on the way to `real` (or `real` itself) is hidden: `.config`, `.git`. */
const hiddenFolder = (real: string, kind: "file" | "folder") => {
  const ps = parts(real);
  const folders = kind === "file" ? ps.slice(0, -1) : ps;
  return folders.some((p) => p.startsWith("."));
};

/** Names Windows keeps for devices, with or without an extension (`CON`, `nul.md`, `COM1.txt`). */
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\..*)?$/i;

/**
 * Why Windows would read `name`, one name in a path, as other than the name it is, or undefined: a
 * colon names a stream of a file; Windows drops a dot or space at the end (so `a.md.` would land on
 * `a.md`); device names; characters no Windows name holds.
 */
export function badWindowsName(name: string): string | undefined {
  if (name.includes(":"))
    return "A name with a colon names a hidden part of a file, which Pompom does not open.";
  if (/[. ]$/.test(name))
    return "Windows drops a dot or space at the end of a name, so Pompom does not use one.";
  if (DEVICE.test(name)) return "Windows keeps that name for a device.";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the characters no Windows name holds
  if (/[<>"|?*\u0000-\u001f]/.test(name)) return "Windows does not allow that name.";
  return undefined;
}

/** Windows' own path forms, refused before anything else, each with its reason. */
function windowsForm(real: string): PlaceAnswer | undefined {
  if (/^\\\\[?.]\\/.test(real) || /^\\\\[?.]$/.test(real))
    return {
      ok: false,
      message: "Give the file's full path, starting with its drive.",
      reason: "path",
    };
  if (real.startsWith("\\\\"))
    return {
      ok: false,
      message:
        "Pompom does not open files on a network share yet, since it cannot save them safely there.",
      reason: "network",
    };
  if (!/^[A-Za-z]:\\/.test(real))
    return { ok: false, message: "Give the file's full path.", reason: "path" };
  for (const name of parts(real)) {
    const bad = badWindowsName(name);
    if (bad) return { ok: false, message: bad, reason: "name" };
  }
  return undefined;
}

/**
 * A path as given, before anything on disk is asked of it (Codex: on Windows a share's path would
 * reach its server at the first look, and `\\?\C:\…` lost its prefix on the way to the real
 * path): refused in the same words as the real path would be. Off Windows, nothing.
 */
export function askedForm(asked: string, system = platform().system): PlaceAnswer | undefined {
  return system === "win32" ? windowsForm(asked) : undefined;
}

/** A Mac package above or at `real` (a file of `.pages`, a `.photoslibrary`): the Mac's alone. */
export function inPackage(
  real: string,
  kind: "file" | "folder",
  isThere: (p: string) => boolean,
  system = platform().system,
): boolean {
  return system === "darwin" && packageAbove(real, kind, isThere) !== undefined;
}

/**
 * Whether a grant may be made at `real`, a real path, for a file or a folder, by whom. A file in
 * the vault opens as its note; one in Pompom's other places, or any folder overlapping them, is
 * refused saying what the place is; a very broad folder is refused; a folder in a hidden folder is
 * refused, while a single file there, named by the user, may open; the terminal is refused in guarded
 * places.
 */
export function placeFor(
  real: string,
  kind: "file" | "folder",
  own: OwnPlaces,
  by: GrantedBy,
  env: PlaceEnv = placeEnv(),
): PlaceAnswer {
  const mac = env.system === "darwin";
  const win = env.system === "win32";
  if (win) {
    const form = windowsForm(real);
    if (form) return form;
  } else if (!real.startsWith("/"))
    return { ok: false, message: "Give the file's full path.", reason: "path" };
  if (kind === "file" && !isMarkdownName(real))
    return {
      ok: false,
      message: "Pompom opens Markdown files: .md, .markdown, .mdown or .mkd.",
      reason: "not-markdown",
    };

  // Pompom's own places first, so the message says what the place is.
  if (within(real, own.vault)) {
    // A note only at its exact place: on Linux's case-sensitive disks `POMPOM/a.md` beside the
    // vault `Pompom` is another file, refused rather than taken for a note.
    if (kind === "file" && env.system === "linux" && !within(real, own.vault, false))
      return {
        ok: false,
        message: "That name differs from your vault's only in case. Rename one of them.",
        reason: "inside-vault",
      };
    if (kind === "file") return { ok: false, note: relInside(real, own.vault) };
    return {
      ok: false,
      message: "That folder is inside your vault: its notes are already in Pompom.",
      reason: "inside-vault",
    };
  }
  const ownPlaces: [string, string][] = [
    [own.cache, "Pompom's cache"],
    [own.machine, `Pompom's own folder on this ${mac ? "Mac" : "computer"}`],
    [own.backups, "Pompom's backups"],
    [own.drop, "the phone drop folder, Pompom Inbox"],
  ];
  for (const [place, name] of ownPlaces)
    if (within(real, place))
      return { ok: false, message: `That is inside ${name}.`, reason: "own-place" };
  const winPlaces = win ? env.windows?.() : undefined;
  if (systemFolder(real, env.system, winPlaces))
    return { ok: false, message: "Pompom does not open system folders.", reason: "system" };
  if (kind === "folder") {
    const broad = "Choose the folder you want to read, not your whole home folder.";
    // The home's own parent too: every person's home (on Fedora Silverblue `/home` leads to
    // `/var/home`, which is no top of the table's; on Windows `C:\Users`).
    const tops = [...(mac ? SYSTEM_TOPS : win ? [] : LINUX_TOPS), parentOf(own.home)];
    if (tops.some((t) => samePlace(t, real))) return { ok: false, message: broad, reason: "broad" };
    if (samePlace(real, own.home)) return { ok: false, message: broad, reason: "broad" };
    const wholeDisk = {
      ok: false,
      message: "Choose a folder on the disk, not the whole disk.",
      reason: "whole-disk",
    } as const;
    const ps = parts(real);
    // A whole volume: /Volumes/<name> on a Mac; a drive's root on Windows (`D:\`).
    if (mac && ps.length === 2 && pathKey(ps[0] ?? "") === "volumes") return wholeDisk;
    if (win && ps.length === 0) return wholeDisk;
    if (win && winPlaces?.oneDrive.some((t) => samePlace(t, real)))
      return {
        ok: false,
        message: "Choose a folder in OneDrive, not all of it.",
        reason: "cloud-top",
      };
    if (env.system === "linux") {
      // On Linux a person's own drives folder (`/media/<user>`, `/run/media/<user>`) holds disks,
      // never a grant; any mount point is a whole disk (`/media/me/USB`, `/mnt/data`).
      const key = pathKey(real.replace(/\/+$/, "") || "/");
      if (
        (ps.length === 2 && pathKey(ps[0] ?? "") === "media") ||
        (ps.length === 3 && key.startsWith("/run/media/"))
      )
        return { ok: false, message: broad, reason: "broad" };
      if (env.mounts().some((m) => m !== "/" && samePlace(m, real))) return wholeDisk;
    }
    // ~/Library and all of it, except iCloud Drive, the cloud drives and an app's own iCloud folder,
    // below their tops (a Mac's alone; 8 November 2026, for the last two).
    const lib = `${own.home}/Library`;
    if (mac && within(real, lib)) {
      const drive = iCloudDrive(own.home);
      const inApp = appICloud(real, own.home);
      if (wholeCloudDrive(real, own.home) || inApp === "whole")
        return {
          ok: false,
          message: "Choose a folder in your cloud drive, not all of it.",
          reason: "drive-top",
        };
      if (
        !inApp &&
        !within(real, cloudDrives(own.home)) &&
        !(within(real, drive) && !samePlace(real, drive))
      )
        return {
          ok: false,
          ...(samePlace(real, drive)
            ? {
                message: "Choose a folder in iCloud Drive, not all of it.",
                reason: "icloud-top" as const,
              }
            : {
                message: "Pompom does not open folders inside Library.",
                reason: "library" as const,
              }),
        };
    }
  }
  if (kind === "folder") {
    if (within(own.vault, real))
      return {
        ok: false,
        message: "That folder holds your vault. Choose a folder beside it.",
        reason: "holds-vault",
      };
    for (const [place, name] of ownPlaces)
      if (within(place, real))
        return {
          ok: false,
          message: `That folder holds ${name}. Choose a folder inside it.`,
          reason: "holds-own",
        };
    // A folder holding a system folder would reach it through the grant (Codex: `D:\Apps` with
    // the program folders at `D:\Apps\Programs`), so it is refused as Pompom's own places are.
    if (systemTrees(env.system, winPlaces).some((t) => within(t, real)))
      return {
        ok: false,
        message: "That folder holds system folders. Choose a folder inside it.",
        reason: "system",
      };
  }

  if (kind === "folder" && hiddenFolder(real, "folder"))
    return { ok: false, message: "Pompom does not open hidden folders.", reason: "hidden" };
  if (kind === "folder" && env.hidden) {
    // Windows' hidden and system attributes, on every folder on the way but the drive's root
    // (which Windows marks both).
    const folders = parts(real).map((_, i) => prefix(real, i + 1));
    const hidden = env.hidden(folders);
    if (hidden.some((h) => h === true))
      return { ok: false, message: "Pompom does not open hidden folders.", reason: "hidden" };
    if (hidden.length !== folders.length || hidden.some((h) => h === undefined))
      return {
        ok: false,
        message: "Pompom could not tell whether that folder is hidden. Try again.",
        reason: "hidden",
      };
  }

  if (by === "cli" && isGuarded(real, own.home, env.system))
    return {
      ok: false,
      message: `macOS guards ${guardedName(real, own.home)}. Open it from Finder or with Cmd-O.`,
      reason: "guarded",
    };
  return { ok: true };
}

/** Folders Windows keeps on every drive: the recycle bin, restore points. */
const WINDOWS_ON_EVERY_DRIVE = ["$recycle.bin", "system volume information", "recovery"];

/** The system folders of `system`'s that hold nothing a grant may reach. */
function systemTrees(system: SystemName, win?: WindowsPlaces): readonly string[] {
  if (system === "darwin") return SYSTEM_TREES;
  if (system === "win32") return win?.trees ?? [];
  return LINUX_TREES;
}

/** Whether `real` is in a system folder of `system`'s, where no grant ever reaches. */
function systemFolder(real: string, system: SystemName, win?: WindowsPlaces): boolean {
  if (system === "win32") {
    const first = pathKey(parts(real)[0] ?? "");
    if (WINDOWS_ON_EVERY_DRIVE.includes(first)) return true;
  }
  if (system === "linux" && within(real, "/run/media", false)) return false;
  return systemTrees(system, win).some((t) => within(real, t));
}

/** How a guarded place is named to the user: "your Documents folder", "iCloud Drive", "the disk X". */
export function guardedName(real: string, home: string): string {
  for (const f of ["Documents", "Desktop", "Downloads"])
    if (within(real, `${home}/${f}`)) return `your ${f} folder`;
  if (within(real, iCloudDrive(home))) return "iCloud Drive";
  if (within(real, cloudDrives(home))) return "your cloud drives";
  if (within(real, `${home}/Library`)) return "your Library folder";
  return `the disk ${parts(real)[1] ?? rootOf(real)}`;
}

/**
 * Whether `real` (a file or folder) is part of another app's vault: a folder at or above it holding
 * `.obsidian`. Such files open read-only (decision 1). `hasFolder` is asked about each candidate.
 */
export function obsidianVaultOf(
  real: string,
  kind: "file" | "folder",
  hasFolder: (path: string) => boolean,
): string | undefined {
  const ps = parts(real);
  const sep = isWindowsPath(real) ? "\\" : "/";
  for (let n = kind === "file" ? ps.length - 1 : ps.length; n >= 1; n--) {
    const dir = prefix(real, n);
    if (hasFolder(`${dir}${sep}.obsidian`)) return dir;
  }
  return undefined;
}
