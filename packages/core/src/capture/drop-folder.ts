// Captures from a phone (docs/drop-folder-plan.md, section 1): the drop folder, `Pompom Inbox`,
// a folder a sync service the user already uses keeps in step with their phone. This module
// is the folder itself: which services are on this computer, choosing a folder (only a new or
// empty one, by the user), the refusals, the marker that tells another computer's Pompom to keep
// off, and the folder's state. Taking what arrives is the reader's (step 2), not this module's.
//
// The choice is a machine setting in the user's own machine folder (rule 2), never a vault file,
// so neither a sync nor an agent writing vault files can point Pompom at a folder.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { listGrants } from "../opened/grants.ts";
import { parts, samePlace, within } from "../opened/path-shape.ts";
import {
  askedForm,
  cloudDrives,
  iCloudDrive,
  inPackage,
  type OwnPlaces,
  type PlaceEnv,
  placeEnv,
  placeFor,
} from "../opened/places.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import type { SystemName } from "../platform/types.ts";
import { pathKey } from "../vault/paths.ts";
import { randomId } from "../vault/settings.ts";

/** The folder's name when Pompom makes it. */
export const INBOX = "Pompom Inbox";
/** The marker Pompom writes in the folder: whose Pompom takes from it. Ignored by the reader. */
export const MARKER = ".pompom-inbox";

/**
 * How a folder was chosen: `found` when Pompom made a new `Pompom Inbox` in a service it found
 * (Use this), `panel` through the system's own folder picker, `cli` a path typed at the terminal.
 */
export type DropBy = "found" | "panel" | "cli";

/** A sync service's folder on this computer, as the Settings row lists it. */
export interface FoundPlace {
  /** Stable for this computer: what the page sends back, never a path. */
  id: string;
  /** The service, in its own name. */
  service: "iCloud Drive" | "Google Drive" | "Dropbox" | "OneDrive" | "Syncthing";
  /** The account, where the service has several (from its folder's name), for the row. */
  account?: string;
  /** Where `Pompom Inbox` would be made. Never sent to the page. */
  root: string;
}

/** The choice, as kept in the machine folder. */
export interface DropSetting {
  v: 1;
  /** The real path, resolved when chosen. */
  path: string;
  /** Its identity when chosen (device and inode, or Windows' volume and file id), as decimal text. */
  dev: string;
  ino: string;
  /** When it was chosen, ms: only files made after are taken (section 1). */
  at: number;
  by: DropBy;
  service?: FoundPlace["service"];
  /** The vault it feeds. */
  vault: string;
}

/** The marker's contents: this person on this computer, and the vault. */
interface Marker {
  v: 1;
  owner: string;
  vault: string;
}

export type DropState =
  | { state: "off" }
  | { state: "ready"; setting: DropSetting }
  | { state: "gone"; setting: DropSetting }
  | { state: "changed"; setting: DropSetting }
  | { state: "another"; setting: DropSetting }
  | { state: "unreadable"; setting: DropSetting; message: string };

/** A refusal, in words for the user, with a reason a test or the page can tell apart. */
export class DropRefused extends Error {
  readonly reason: string;
  constructor(message: string, reason: string) {
    super(message);
    this.reason = reason;
  }
}

const settingFile = (machine: string) => join(machine, "drop-folder.json");
const ownerFile = (machine: string) => join(machine, "drop-owner");

/** This person's id on this computer, made once: what the marker names. */
export function ownerId(machine = machineDir()): string {
  const file = ownerFile(machine);
  try {
    const id = readFileSync(file, "utf8").trim();
    if (/^[0-9a-z]{16}$/.test(id)) return id;
  } catch {
    // Made below.
  }
  const id = randomId(16);
  writePrivateFile(join(makePrivateDir(machine), "drop-owner"), `${id}\n`);
  return id;
}

function validSetting(v: unknown): v is DropSetting {
  const o = v as DropSetting;
  return (
    typeof o === "object" &&
    o !== null &&
    o.v === 1 &&
    typeof o.path === "string" &&
    (o.path.startsWith("/") || /^[A-Za-z]:\\/.test(o.path)) &&
    typeof o.dev === "string" &&
    /^\d+$/.test(o.dev) &&
    typeof o.ino === "string" &&
    /^\d+$/.test(o.ino) &&
    typeof o.at === "number" &&
    (o.by === "found" || o.by === "panel" || o.by === "cli") &&
    typeof o.vault === "string"
  );
}

/** The folder chosen, or none: a record Pompom did not write is dropped, never trusted. */
export function readDropSetting(machine = machineDir()): DropSetting | undefined {
  try {
    const v: unknown = JSON.parse(readFileSync(settingFile(machine), "utf8"));
    return validSetting(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function writeDropSetting(setting: DropSetting | undefined, machine: string): void {
  const dir = makePrivateDir(machine);
  writePrivateFile(join(dir, "drop-folder.json"), `${JSON.stringify(setting ?? null, null, 2)}\n`);
}

type Identity = { dev: string; ino: string };

/** A folder's identity, as text so a 64-bit inode survives JSON. Never through a link. */
function identity(path: string): Identity {
  const st = lstatSync(path, { bigint: true });
  if (!st.isDirectory()) throw new DropRefused(CHANGED, "changed");
  return { dev: st.dev.toString(), ino: st.ino.toString() };
}

const sameId = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

/** Names a service or system puts in a new folder by itself: the folder still counts as empty. */
const SYSTEM_JUNK = new Set([".ds_store", ".localized", "desktop.ini", "thumbs.db", "icon\r"]);

/**
 * A marker's name, or a sync program's copy of it (`.pompom-inbox 2`, `.pompom-inbox (1)`,
 * Dropbox's "conflicted copy"), in any case: on a disk that ignores case `.POMPOM-INBOX` is one.
 */
const isMarkerName = (name: string) => name.normalize("NFC").toLowerCase().startsWith(MARKER);

/** Whether `folder` holds nothing but the system's own files and this Pompom's own marker. */
function emptyEnough(folder: string, mine: Marker): boolean {
  for (const name of readdirSync(folder)) {
    if (SYSTEM_JUNK.has(name.toLowerCase())) continue;
    if (isMarkerName(name) && sameMarker(readMarker(join(folder, name)), mine)) continue;
    return false;
  }
  return true;
}

const sameMarker = (m: Marker | undefined, mine: Marker) =>
  m !== undefined && m.owner === mine.owner && m.vault === mine.vault;

/**
 * Markers in the folder naming someone else, under any of a marker's names. One whose contents
 * cannot be read, or that is not a small plain file, counts as someone else's: it is not this
 * Pompom's to ignore.
 */
function otherMarkers(folder: string, mine: Marker): boolean {
  for (const name of readdirSync(folder)) {
    if (isMarkerName(name) && !sameMarker(readMarker(join(folder, name)), mine)) return true;
  }
  return false;
}

/** A marker is a line of JSON: anything larger is not one. */
const MARKER_MAX = 4096;

/**
 * A marker's contents, read with care since anything synced into the folder may be there under
 * its name: only a small plain file, never through a link, and never waiting on a pipe or device.
 */
function readMarker(file: string): Marker | undefined {
  let fd: number;
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MARKER_MAX) return undefined;
    fd = openSync(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return undefined;
  }
  try {
    // The file opened, not the name looked at: checked again.
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MARKER_MAX) return undefined;
    const buf = Buffer.alloc(MARKER_MAX + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n > MARKER_MAX) return undefined;
    const m = JSON.parse(buf.subarray(0, n).toString("utf8")) as Marker;
    return m?.v === 1 && typeof m.owner === "string" && typeof m.vault === "string" ? m : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Claims the folder with this Pompom's marker: an existing one of its own is kept as it is, never
 * rewritten; a new one is made only where no marker is (O_EXCL), so one arriving from another
 * computer a moment before is never overwritten. Returns the identity of a marker this call made,
 * for `unclaim`, or undefined when it kept one already there.
 */
function claim(folder: string, mine: Marker): Identity | undefined {
  const file = join(folder, MARKER);
  if (sameMarker(readMarker(file), mine)) return undefined;
  // Written in place, never renamed in: a temporary file would sync to the phone and back.
  // Never through a link left in its place (O_NOFOLLOW where the system has it).
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = openSync(file, flags, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new DropRefused(ANOTHER, "another");
    throw error;
  }
  let made: Identity | undefined;
  try {
    const st = fstatSync(fd, { bigint: true });
    made = { dev: st.dev.toString(), ino: st.ino.toString() };
    writeSync(fd, `${JSON.stringify(mine)}\n`);
    return made;
  } catch (error) {
    closeSync(fd);
    fd = -1;
    if (made) unclaim(folder, made, mine);
    throw error;
  } finally {
    if (fd !== -1) closeSync(fd);
  }
}

/**
 * Removes the marker `claim` made, and only that one: the same file, still saying what this Pompom
 * wrote, so neither a marker synced in since nor its own file rewritten in place by another
 * computer's sync is ever removed.
 */
function unclaim(folder: string, made: Identity, mine: Marker): void {
  const file = join(folder, MARKER);
  try {
    const st = lstatSync(file, { bigint: true });
    if (
      st.isFile() &&
      st.dev.toString() === made.dev &&
      st.ino.toString() === made.ino &&
      sameMarker(readMarker(file), mine)
    )
      unlinkSync(file);
  } catch {
    // Gone already.
  }
}

/** A name a sync program gives a second copy of `Pompom Inbox`: `Pompom Inbox 2`, `(1)`. */
const INBOX_LIKE = /^pompom inbox(?: \d+| \(\d+\)|.*conflicted copy.*)?$/i;

/** The services' folders on this computer, where a new `Pompom Inbox` can be made. */
export function foundPlaces(
  home: string,
  system: SystemName,
  env: { windowsOneDrive?: readonly string[] } = {},
  isDir: (p: string) => boolean = isDirectory,
): FoundPlace[] {
  const found: FoundPlace[] = [];
  const add = (p: FoundPlace) => {
    if (isDir(p.root)) found.push(p);
  };
  if (system === "darwin") {
    add({ id: "icloud", service: "iCloud Drive", root: iCloudDrive(home) });
    let accounts: string[] = [];
    try {
      accounts = readdirSync(cloudDrives(home)).sort();
    } catch {
      accounts = [];
    }
    for (const name of accounts) {
      const top = join(cloudDrives(home), name);
      const key = name.toLowerCase();
      if (key.startsWith("googledrive-")) {
        // Its own folder, My Drive, whatever the language calls it: the first folder that is not
        // Shared drives or the other computers' backups.
        const mine = myDrive(top, isDir);
        if (mine)
          add({
            id: `google:${name.slice(12)}`,
            service: "Google Drive",
            account: name.slice(12),
            root: mine,
          });
      } else if (key === "dropbox" || key.startsWith("dropbox-")) {
        // A team's Dropbox is named for the team; a personal one plain or "Personal", exactly.
        if (key === "dropbox" || key === "dropbox-personal")
          add({ id: `dropbox:${name}`, service: "Dropbox", root: top });
      } else if (key === "onedrive-personal") {
        // An organisation's OneDrive (`OneDrive-<organisation>`) is shared by design: not offered.
        add({ id: "onedrive", service: "OneDrive", root: top });
      }
    }
  } else if (system === "linux") {
    add({ id: "dropbox", service: "Dropbox", root: join(home, "Dropbox") });
    add({ id: "syncthing", service: "Syncthing", root: join(home, "Sync") });
  } else if (system === "win32") {
    add({ id: "icloud", service: "iCloud Drive", root: join(home, "iCloudDrive") });
    add({ id: "dropbox", service: "Dropbox", root: join(home, "Dropbox") });
    for (const top of env.windowsOneDrive ?? [])
      if (!/ - /.test(parts(top).at(-1) ?? ""))
        add({ id: "onedrive", service: "OneDrive", root: top });
  }
  return found;
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * My Drive in the languages Google Drive for desktop names it in. Its other top folders (Shared
 * drives, Other computers) are never the user's own, so a folder is found only by one of these
 * names.
 */
const MY_DRIVE = new Set(
  [
    "My Drive",
    "Meine Ablage",
    "Mon Drive",
    "Mi unidad",
    "Il mio Drive",
    "Meu Drive",
    "Mijn Drive",
    "Min enhet",
    "Mit drev",
    "Oma Drive",
    "Mój dysk",
    "Мой диск",
    "マイドライブ",
    "내 드라이브",
    "我的云端硬盘",
    "我的雲端硬碟",
  ].map((n) => n.normalize("NFC")),
);

/** Google Drive's own drive folder inside an account folder, if it can be told. */
function myDrive(account: string, isDir: (p: string) => boolean): string | undefined {
  let names: string[];
  try {
    names = readdirSync(account).filter((n) => !n.startsWith(".") && isDir(join(account, n)));
  } catch {
    return undefined;
  }
  // Only a name known to be My Drive: an account showing nothing but Shared drives, in a language
  // not listed, has no folder Pompom can tell is the user's own.
  const mine = names.find((n) => MY_DRIVE.has(n.normalize("NFC")));
  return mine !== undefined ? join(account, mine) : undefined;
}

/**
 * Whether `real` is a shared folder where it can be told: Google Drive's Shared drives and Shared
 * with me, an organisation's OneDrive, a team's Dropbox. Anyone it is shared with could read what
 * is saved there and add to the user's captures.
 */
function sharedFolder(real: string, home: string, system: SystemName): boolean {
  const ps = parts(real).map((p) => pathKey(p));
  if (
    ps.some(
      (p) => p === "shared drives" || p === "shared with me" || p === ".shortcut-targets-by-id",
    )
  )
    return true;
  if (system === "darwin" && within(real, cloudDrives(home))) {
    const account = parts(real)[parts(cloudDrives(home)).length] ?? "";
    const key = account.toLowerCase();
    // In a Google account only its own drive, whatever the language calls Shared drives.
    if (key.startsWith("googledrive-")) {
      const mine = myDrive(join(cloudDrives(home), account), isDirectory);
      if (!mine || !within(real, mine)) return true;
    }
    if (key.startsWith("onedrive-") && key !== "onedrive-personal") return true;
    if (key.startsWith("dropbox-") && key !== "dropbox-personal") return true;
  }
  if (system === "win32" && parts(real).some((p) => /^onedrive - /i.test(p))) return true;
  // A team's Dropbox off a Mac: `Dropbox (Acme)`, unless it is exactly the user's own.
  if (parts(real).some((p) => /^dropbox \(.+\)$/i.test(p) && !/^dropbox \(personal\)$/i.test(p)))
    return true;
  return false;
}

/** A whole service's folder: only a folder inside one is chosen. */
function wholeService(
  real: string,
  home: string,
  system: SystemName,
  found: FoundPlace[],
): boolean {
  if (found.some((f) => samePlace(f.root, real))) return true;
  if (system === "linux" || system === "win32")
    return [join(home, "Dropbox"), join(home, "Sync"), join(home, "iCloudDrive")].some((t) =>
      samePlace(t, real),
    );
  return false;
}

/**
 * Whether `real`, a folder's real path, may be the drop folder: Any Markdown file's rules
 * (`placeFor`, with all their refusals), plus the drop folder's own (docs/drop-folder-plan.md,
 * section 1, "Refused"). Throws `DropRefused`.
 */
export function checkDropFolder(
  real: string,
  own: OwnPlaces,
  by: DropBy,
  vaultId: string,
  env: PlaceEnv = placeEnv(),
  found: FoundPlace[] = [],
): void {
  // The current drop folder is not Pompom's own place for this check: choosing it again is fine.
  const ownHere: OwnPlaces = { ...own, drop: own.vault };
  // `found` is Pompom's own act, as the system's picker is: the terminal's guarded places are
  // refused only to a typed path.
  const answer = placeFor(real, "folder", ownHere, by === "cli" ? "cli" : "panel", env);
  if (!answer.ok) {
    if ("note" in answer)
      throw new DropRefused("That folder is inside your vault.", "inside-vault");
    throw new DropRefused(answer.message, answer.reason);
  }
  if (inPackage(real, "folder", existsSync, env.system))
    throw new DropRefused("Pompom does not use a folder inside an app or a package.", "package");
  if (parts(real).some((p) => p.startsWith(".")))
    throw new DropRefused("Pompom does not use hidden folders.", "hidden");
  if (sharedFolder(real, own.home, env.system))
    throw new DropRefused(
      "That folder is shared. Choose a folder only you can reach: anyone it is shared with could read what you save and add to your captures.",
      "shared",
    );
  if (wholeService(real, own.home, env.system, found))
    throw new DropRefused(
      "Choose a folder in your cloud drive, not all of it. Use this makes one for you.",
      "drive-top",
    );
  for (const g of listGrants(vaultId)) {
    if (within(real, g.path) || within(g.path, real))
      throw new DropRefused(
        "That folder overlaps a file or folder you opened from outside the vault. Close it in Files first, or choose another folder.",
        "overlaps-grant",
      );
  }
}

export interface ChooseOptions {
  own: OwnPlaces;
  vaultId: string;
  env?: PlaceEnv;
  machine?: string;
  now?: number;
  found?: FoundPlace[];
}

/**
 * Use this: make a new `Pompom Inbox` in a service Pompom found, and choose it. Refused when that
 * name, or a sync program's copy of it, is there already: a copy made from another computer may
 * not have listed its files yet.
 */
export function useFoundPlace(place: FoundPlace, o: ChooseOptions): DropSetting {
  let names: string[];
  try {
    names = readdirSync(place.root);
  } catch {
    throw new DropRefused(`Pompom could not read ${place.service} on this computer.`, "unreadable");
  }
  if (names.some((n) => INBOX_LIKE.test(n.normalize("NFC"))))
    throw new DropRefused(
      `${place.service} already has a folder named ${INBOX}. If it is yours from another computer, choose it with Choose a folder once it is empty; otherwise rename it.`,
      "exists",
    );
  const folder = join(place.root, INBOX);
  let made: Identity;
  try {
    mkdirSync(folder);
    made = identity(folder);
  } catch {
    throw new DropRefused(`Pompom could not make ${INBOX} in ${place.service}.`, "unwritable");
  }
  try {
    return choose(realpathSync.native(folder), "found", o, place.service);
  } catch (error) {
    // Pompom made it a moment ago: leave nothing behind. `choose` has removed its own marker;
    // the folder goes only if it is still the one made and empty, so anything synced in stays.
    try {
      if (sameId(identity(folder), made)) rmdirSync(folder);
    } catch {
      // Not empty, replaced or gone: left as it is.
    }
    throw error;
  }
}

/** Choose a folder named by the system's picker (`panel`) or typed at the terminal (`cli`). */
export function chooseFolder(path: string, by: "panel" | "cli", o: ChooseOptions): DropSetting {
  // Its form first, before the disk is asked anything: on Windows a typed `\\server\share` would
  // reach the server with the user's credentials, and `\\?\` loses its prefix.
  const form = askedForm(path, (o.env ?? placeEnv()).system);
  if (form && !form.ok && "reason" in form) throw new DropRefused(form.message, form.reason);
  let real: string;
  try {
    real = realpathSync.native(path);
  } catch {
    throw new DropRefused("Nothing is at that path.", "not-found");
  }
  if (!isDirectory(real)) throw new DropRefused("Choose a folder, not a file.", "not-folder");
  const service = (o.found ?? []).find((f) => within(real, f.root))?.service;
  return choose(real, by, o, service);
}

function choose(
  real: string,
  by: DropBy,
  o: ChooseOptions,
  service: FoundPlace["service"] | undefined,
): DropSetting {
  const machine = o.machine ?? machineDir();
  const env = o.env ?? placeEnv();
  // The folder is held by its identity from here: every check is of this folder, and it must
  // still be this folder, at this path, when the setting is saved.
  const id = identity(real);
  const still = () => {
    if (realpathSync.native(real) !== real || !sameId(identity(real), id))
      throw new DropRefused(CHANGED, "changed");
  };
  checkDropFolder(real, o.own, by, o.vaultId, env, o.found ?? []);
  const mine: Marker = { v: 1, owner: ownerId(machine), vault: o.vaultId };
  const checked = () => {
    if (otherMarkers(real, mine)) throw new DropRefused(ANOTHER, "another");
    if (!emptyEnough(real, mine))
      throw new DropRefused(
        "Choose an empty folder: Pompom takes and then removes what it finds there, so move its files out first.",
        "not-empty",
      );
  };
  checked();
  still();
  const made = claim(real, mine);
  try {
    // Again with the marker in: nothing arrived meanwhile, and the folder was not swapped.
    still();
    checked();
    still();
    const setting: DropSetting = {
      v: 1,
      path: real,
      ...id,
      at: o.now ?? Date.now(),
      by,
      ...(service ? { service } : {}),
      vault: o.vaultId,
    };
    writeDropSetting(setting, machine);
    return setting;
  } catch (error) {
    // Refused or failed: only the marker this attempt made goes, never one already there.
    if (made) unclaim(real, made, mine);
    throw error;
  }
}

const ANOTHER = "Another computer's Pompom uses this folder.";
const CHANGED = "That folder changed while it was being chosen. Choose it again.";

/** Stop watching: the setting goes; the folder and the marker stay as they are. */
export function dropFolderOff(machine = machineDir()): boolean {
  const had = readDropSetting(machine) !== undefined;
  writeDropSetting(undefined, machine);
  return had;
}

/**
 * The folder's state now, read by whoever asks (the server, for Ready: section 1, permissions).
 * Gone when its path no longer resolves to itself; changed when it resolves to another folder or
 * through a link; another when a marker names someone else.
 */
export function dropFolderState(machine = machineDir(), vaultId?: string): DropState {
  const setting = readDropSetting(machine);
  if (!setting) return { state: "off" };
  // One setting per person on this computer: chosen for another vault, this one takes nothing.
  if (vaultId !== undefined && setting.vault !== vaultId) return { state: "another", setting };
  let real: string;
  try {
    real = realpathSync.native(setting.path);
  } catch {
    return { state: "gone", setting };
  }
  if (real !== setting.path) return { state: "changed", setting };
  try {
    const id = identity(real);
    if (id.dev !== setting.dev || id.ino !== setting.ino) return { state: "changed", setting };
  } catch (error) {
    // A file, not a folder, in its place.
    if (error instanceof DropRefused) return { state: "changed", setting };
    return { state: "gone", setting };
  }
  try {
    const mine: Marker = { v: 1, owner: ownerId(machine), vault: setting.vault };
    if (otherMarkers(real, mine)) return { state: "another", setting };
    // A real read, by this process: on a Mac the service's may be refused where the terminal's is not.
    readdirSync(real);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      state: "unreadable",
      setting,
      message:
        code === "EPERM" || code === "EACCES"
          ? "Pompom is not allowed to read this folder. Allow it in the system's privacy settings, then try again."
          : "Pompom could not read this folder.",
    };
  }
  return { state: "ready", setting };
}

/** The drop folder as Pompom's own place for Any Markdown file: the chosen one, else the default. */
export function dropPlace(home: string, machine = machineDir()): string {
  return readDropSetting(machine)?.path ?? join(iCloudDrive(home), INBOX);
}
