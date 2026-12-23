// Site icons for links (docs/link-titles-plan.md, section 4.5): one file a site in the cache, named
// by the hexadecimal of the host, so a name can hold no separator or dot-dot and is never decoded
// into a path. The folder is the list and each file's time its age. Only a picture of a kind
// browsers show safely is kept, judged by its bytes: never SVG, which can carry script.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { kindOf, type PictureKind } from "../capture/picture-bytes.ts";
import { shapeOf } from "../markdown/picture-shape.ts";

export type IconKind = PictureKind | "ico";

/** The largest icon kept, in bytes and in pixels a side. */
export const ICON_BYTES = 128 * 1024;
export const ICON_PIXELS = 512;
/** How many sites are kept, the oldest going first. */
export const ICON_SITES = 5000;
/** A press within this time asks the site for nothing new. */
export const ICON_FRESH_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * A site's icon names a site Pompom fetched, so it is kept no longer than the Call log keeps a
 * site: about three months from when it was last got (ultrareview: a second store of sites).
 */
export const ICON_KEEP_MS = 92 * 24 * 60 * 60 * 1000;

const TYPES: Record<IconKind, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
};

/** A name in the folder: the hexadecimal of a host, and nothing else. */
const NAME = /^(?:[0-9a-f]{2})+$/;

/** Every picture in an ICO is within the limits, each one read from its own header. */
function icoFits(b: Buffer): boolean {
  if (b.length < 6) return false;
  const count = b.readUInt16LE(4);
  const entries = 6 + 16 * count;
  if (count < 1 || entries > b.length) return false;
  for (let at = 6; at < entries; at += 16) {
    const size = b.readUInt32LE(at + 8);
    const offset = b.readUInt32LE(at + 12);
    if (size === 0 || offset < entries || offset + size > b.length) return false;
    const picture = b.subarray(offset, offset + size);
    if (kindOf(picture) === "png") {
      const shape = shapeOf(picture);
      if (!shape || shape.width > ICON_PIXELS || shape.height > ICON_PIXELS) return false;
    } else {
      // A bitmap with no file header: its height counts the mask too, so it is twice the picture's.
      if (picture.length < 40 || picture.readUInt32LE(0) < 40) return false;
      const width = Math.abs(picture.readInt32LE(4));
      const height = Math.abs(picture.readInt32LE(8)) / 2;
      if (width > ICON_PIXELS || height > ICON_PIXELS) return false;
    }
  }
  return true;
}

/** What kind of icon these bytes are, whatever the server said; null if it is not one Pompom keeps. */
export function iconKind(b: Buffer): IconKind | null {
  if (b.length === 0 || b.length > ICON_BYTES) return null;
  const kind = kindOf(b);
  if (kind) {
    const shape = shapeOf(b);
    return shape && shape.width <= ICON_PIXELS && shape.height <= ICON_PIXELS ? kind : null;
  }
  const ico = b.length >= 4 && b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1;
  return ico && icoFits(b) ? "ico" : null;
}

/** The host an icon is kept under: as the address has it, without `www.`. */
export function iconHost(address: string): string {
  return new URL(address).hostname.toLowerCase().replace(/^www\./, "");
}

const nameOf = (host: string) => Buffer.from(host, "utf8").toString("hex");
const folder = (cacheDir: string) => join(cacheDir, "site-icons");

const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/**
 * The plain files in the folder that are named as icons are. The folder itself must be a plain
 * folder: through a link put in its place, nothing is listed and nothing deleted (Codex review).
 * A folder that is not there holds none; one that cannot be read throws, so Clear never says it
 * cleared what it could not see.
 */
function kept(dir: string): { name: string; at: number }[] {
  const self = lstatSync(dir, { throwIfNoEntry: false });
  if (!self) return [];
  if (!self.isDirectory()) throw new Error("The site icons' folder is not a plain folder.");
  const out: { name: string; at: number }[] = [];
  for (const name of readdirSync(dir)) {
    if (!NAME.test(name)) continue;
    try {
      const st = lstatSync(join(dir, name));
      if (st.isFile()) out.push({ name, at: st.mtimeMs });
    } catch (e) {
      // Gone since the listing; anything else is not known to be gone.
      if (!gone(e)) throw e;
    }
  }
  return out;
}

/** Removed with the same retries as the Call log's own files (Windows may hold a file a moment). */
function remove(path: string) {
  rmSync(path, { force: true, maxRetries: 5, retryDelay: 100 });
}

const aged = (at: number, now: number) => now - at >= ICON_KEEP_MS;

/** Icons got more than about three months ago go; the list and each new icon call this. */
function prune(dir: string, now: number): { name: string; at: number }[] {
  const left: { name: string; at: number }[] = [];
  for (const k of kept(dir)) {
    if (aged(k.at, now)) remove(join(dir, k.name));
    else left.push(k);
  }
  return left;
}

/**
 * The server's housekeeping: aged icons go even if no icon is listed or kept again, as with the
 * Call log's months (Fable review). Never throws; what fails is tried again next time.
 */
export function pruneIcons(cacheDir: string, now = Date.now()): void {
  try {
    prune(folder(cacheDir), now);
  } catch {
    // Tried again at the next housekeeping.
  }
}

/**
 * Whether any site's icon is kept, so Clear is offered while one is (Fable review); when the
 * folder cannot be read, Clear is offered, and says what went wrong if it fails.
 */
export function iconsKept(cacheDir: string, now = Date.now()): boolean {
  try {
    return kept(folder(cacheDir)).some((k) => !aged(k.at, now));
  } catch {
    return true;
  }
}

/** When Clear last ran, kept beside the folder so the server and a terminal both see it. */
const clearedFile = (cacheDir: string) => join(cacheDir, "site-icons-cleared");

/** When the icons were last cleared, or 0. */
function clearedAt(cacheDir: string): number {
  return lstatSync(clearedFile(cacheDir), { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

/**
 * Clear in the Call log: every site's icon goes with the sites' names, and an icon whose download
 * began before now is not kept when it arrives (Codex review). Throws if any is left.
 */
export function clearIcons(cacheDir: string, now = Date.now()): void {
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const mark = clearedFile(cacheDir);
  if (lstatSync(mark, { throwIfNoEntry: false })?.isFile() === false)
    rmSync(mark, { recursive: true });
  writeFileSync(mark, "", { mode: 0o600 });
  utimesSync(mark, now / 1000, now / 1000);
  const dir = folder(cacheDir);
  for (const k of kept(dir)) remove(join(dir, k.name));
  if (kept(dir).length) throw new Error("Some sites' icons could not be removed.");
}

/** Whether this site's icon was got recently enough not to ask again. */
export function iconFresh(cacheDir: string, host: string, now = Date.now()): boolean {
  try {
    const st = lstatSync(join(folder(cacheDir), nameOf(host)));
    return st.isFile() && now - st.mtimeMs < ICON_FRESH_MS;
  } catch {
    return false;
  }
}

/**
 * Keeps a checked icon for a site, written whole; false if these bytes are not one, or if the
 * icons were cleared after `asked` (when it was asked for).
 */
export function keepIcon(
  cacheDir: string,
  host: string,
  bytes: Buffer,
  now = Date.now(),
  asked = now,
): boolean {
  if (!iconKind(bytes)) return false;
  // Cleared after it was asked for. A mark from the future (the clock set back) stops nothing.
  const cleared = clearedAt(cacheDir);
  if (cleared > asked && cleared <= now) return false;
  const dir = folder(cacheDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Never written through a link put in the folder's place.
  if (!lstatSync(dir).isDirectory()) return false;
  // Not a name the folder's list would take for an icon.
  const tmp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  const path = join(dir, nameOf(host));
  try {
    // A link or a folder put in its place is not written through.
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === false) return false;
    writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  const all = prune(dir, now);
  if (all.length > ICON_SITES) {
    all.sort((a, b) => a.at - b.at);
    for (const old of all.slice(0, all.length - ICON_SITES)) {
      if (old.name !== nameOf(host)) rmSync(join(dir, old.name), { force: true });
    }
  }
  return true;
}

/** The sites with an icon, each with the name its picture address is built from. */
export function iconSites(cacheDir: string, now = Date.now()): { host: string; name: string }[] {
  return prune(folder(cacheDir), now)
    .map(({ name }) => ({ host: Buffer.from(name, "hex").toString("utf8"), name }))
    .sort((a, b) => (a.host < b.host ? -1 : 1));
}

/** The icon under a name in the folder, checked again by its bytes; null if there is none. */
export function readIconNamed(
  cacheDir: string,
  name: string,
  now = Date.now(),
): { type: string; bytes: Buffer } | null {
  if (!NAME.test(name)) return null;
  if (!lstatSync(folder(cacheDir), { throwIfNoEntry: false })?.isDirectory()) return null;
  const path = join(folder(cacheDir), name);
  let fd: number;
  try {
    if (!lstatSync(path).isFile()) return null;
    // Windows has no such flag; the check just above is what it gets.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    // One past keeping is not shown, even before housekeeping removes it.
    if (!st.isFile() || st.size > ICON_BYTES || aged(st.mtimeMs, now)) return null;
    const bytes = Buffer.alloc(st.size);
    if (readSync(fd, bytes, 0, st.size, 0) !== st.size) return null;
    const kind = iconKind(bytes);
    return kind ? { type: TYPES[kind], bytes } : null;
  } finally {
    closeSync(fd);
  }
}

/** The icon of a site, by its host; null if there is none. */
export function readIcon(cacheDir: string, host: string, now = Date.now()) {
  // Through the same `URL` as `iconHost`, so "bücher.de" finds the icon kept under its punycode.
  let h: string;
  try {
    h = iconHost(`http://${host}`);
  } catch {
    return null;
  }
  return readIconNamed(cacheDir, nameOf(h), now);
}
