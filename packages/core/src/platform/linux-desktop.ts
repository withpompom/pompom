// Pompom in a Linux desktop's applications and Open With (docs/markdown-reader-step4-plan.md, part
// 3): the desktop entry and the mascot's icons, for this person only, under $XDG_DATA_HOME. Written
// atomically and only where the file is Pompom's own or absent; removed only while still Pompom's.
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

/** The key that marks an entry as Pompom's own: an entry without it was made by hand. */
export const INSTALL_KEY = "X-Pompom-Install";
/** The entry's file name, which is also its id in `mimeapps.list`. */
export const DESKTOP_ID = "pompom.desktop";
/** The Markdown types the entry opens. */
export const MARKDOWN_TYPES = ["text/markdown", "text/x-markdown"] as const;
/** The icon sizes shipped, beside the drawn one. */
export const ICON_SIZES = [48, 128, 256] as const;

/** The user's data folder: $XDG_DATA_HOME when it is a full path, else ~/.local/share. */
export function dataHome(home: string, env: NodeJS.ProcessEnv): string {
  return env.XDG_DATA_HOME?.startsWith("/") ? env.XDG_DATA_HOME : join(home, ".local", "share");
}

/** Characters that make the desktop entry specification ask for an argument to be quoted. */
const RESERVED = /[\s"'\\><~|&;$*?#()`]/;

/**
 * One argument of an Exec line, as the desktop entry specification reads it: quoted where it has a
 * reserved character, with `"`, `` ` ``, `$` and `\` escaped inside the quotes; `%` doubled, since
 * a lone one is a field code; then the string rule, a backslash written twice. Null for what an
 * Exec line cannot carry (a line break or another control character).
 */
export function execArg(arg: string): string | null {
  if (arg === "" || /\p{Cc}/u.test(arg)) return null;
  const quoted = RESERVED.test(arg) ? `"${arg.replace(/["`$\\]/g, (c) => `\\${c}`)}"` : arg;
  return quoted.replace(/%/g, "%%").replace(/\\/g, "\\\\");
}

/**
 * The entry, naming `command` (the install's stable `pompom`). `--` ends the options, so whatever
 * the file manager passes is a path (Claude review of part 2).
 */
export function desktopEntry(command: string): string | null {
  // The specification allows no `=` in the program's path (Codex review).
  if (command.includes("=")) return null;
  const exec = execArg(command);
  if (exec === null) return null;
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Pompom",
    "Comment=Read and write your notes",
    "Icon=pompom",
    `Exec=${exec} open --launched -- %F`,
    `MimeType=${MARKDOWN_TYPES.join(";")};`,
    "Categories=Office;TextEditor;",
    "Terminal=false",
    `${INSTALL_KEY}=1`,
    "",
  ].join("\n");
}

/** Whether an entry's text is Pompom's own: its main group carries the install key. */
export function isOwnEntry(text: string): boolean {
  const main = /^\[Desktop Entry\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? "";
  return new RegExp(`^${INSTALL_KEY}\\s*=`, "m").test(main);
}

/** The command an entry's Exec line names first, read back as the specification quotes it. */
export function entryCommand(text: string): string | undefined {
  const line = /^Exec\s*=\s*(.*)$/m.exec(text)?.[1];
  if (line === undefined) return undefined;
  const value = line.replace(/\\(.)/g, (_, c: string) =>
    c === "\\" ? "\\" : c === "s" ? " " : c === "t" ? "\t" : `\\${c}`,
  );
  if (value.startsWith('"')) {
    let out = "";
    for (let i = 1; i < value.length; i++) {
      const c = value[i] as string;
      if (c === "\\" && i + 1 < value.length) out += value[++i];
      else if (c === '"') return out.replace(/%%/g, "%");
      else out += c;
    }
    return undefined;
  }
  return value.split(/\s/)[0]?.replace(/%%/g, "%");
}

/** The file was changed by someone else between Pompom's read and its write: nothing written. */
export class Changed extends Error {
  override name = "Changed";
}

/**
 * Written whole or not at all: a new file beside it, flushed, then put in place. With `expect`, only
 * while the file is still what was read, checked at the last moment (Codex review): bytes for a
 * file that was there, renamed over; null for one that was not, linked in so a file made meanwhile
 * is never replaced. Changed otherwise, and nothing is written.
 */
export function writeAtomic(
  path: string,
  data: string | Buffer,
  mode = 0o644,
  expect?: Buffer | null,
): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", mode);
  try {
    // The mode as asked, whatever the umask.
    fchmodSync(fd, mode);
    writeSync(fd, typeof data === "string" ? Buffer.from(data) : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    if (expect === null) {
      try {
        linkSync(tmp, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Changed(path);
        throw error;
      }
      rmSync(tmp, { force: true });
      return;
    }
    if (expect !== undefined) {
      const now = readThere(path);
      if (now === null || !now.equals(expect)) throw new Changed(path);
    }
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/**
 * A file's bytes; null only where it is not there. A link is not Pompom's file to follow (null is
 * never returned for one), and any other failure to read is thrown: an unreadable file is never
 * taken as absent and written over (Codex review).
 */
function readThere(path: string): Buffer | null {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Changed(`${path} is a link`);
    return readFileSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/**
 * Whether `file`'s folder is really where it is named under `data`, no folder on the way a link
 * elsewhere (Codex review); its folder made first when `make`.
 */
function inPlace(data: string, file: string, make: boolean): boolean {
  try {
    if (make) mkdirSync(dirname(file), { recursive: true });
    return realpathSync(dirname(file)) === join(realpathSync(data), relative(data, dirname(file)));
  } catch {
    return false;
  }
}

/** Where each icon goes under the data folder, and the file Pompom ships for it. */
export function iconPlaces(data: string): { to: string; from: string }[] {
  return [
    ...ICON_SIZES.map((n) => ({
      to: join(data, "icons", "hicolor", `${n}x${n}`, "apps", "pompom.png"),
      from: `design/mascot/linux/pompom-${n}.png`,
    })),
    {
      to: join(data, "icons", "hicolor", "scalable", "apps", "pompom.svg"),
      from: "design/mascot/linux/pompom.svg",
    },
  ];
}

export type EntryState = "written" | "same" | "hand-made" | "unwritable";

/**
 * The entry written for `command`, where none is there or Pompom's own names something else; one
 * made by hand, or a link, is left as it is. The icons written beside it where absent or still
 * Pompom's (their hashes as `written` records them); returns those hashes to record. Each write
 * checks at the last moment that the file is still what was read.
 */
export function writeDesktop(o: {
  data: string;
  command: string;
  /** A shipped file's bytes, by its place in the repository. */
  shippedFile: (repoPath: string) => Buffer;
  /** The icons' hashes as Pompom last wrote them, so one replaced since is left. */
  written: Record<string, string>;
}): { entry: EntryState; icons: Record<string, string> } {
  const text = desktopEntry(o.command);
  if (text === null) return { entry: "unwritable", icons: o.written };
  const file = join(o.data, "applications", DESKTOP_ID);
  if (!inPlace(o.data, file, true)) return { entry: "hand-made", icons: o.written };
  let now: Buffer | null;
  try {
    now = readThere(file);
  } catch {
    return { entry: "hand-made", icons: o.written };
  }
  let entry: EntryState;
  if (now !== null && !isOwnEntry(now.toString("utf8"))) entry = "hand-made";
  else if (now !== null && now.toString("utf8") === text) entry = "same";
  else {
    writeAtomic(file, text, 0o644, now);
    entry = "written";
  }
  const icons: Record<string, string> = {};
  // A hand-made entry keeps whatever icons are there: they may be its own.
  if (entry === "hand-made") return { entry, icons: o.written };
  for (const { to, from } of iconPlaces(o.data)) {
    const want = o.shippedFile(from);
    if (!inPlace(o.data, to, true)) continue;
    let there: Buffer | null;
    try {
      there = readThere(to);
    } catch {
      continue;
    }
    const wrote = o.written[to];
    if (there !== null && sha256(there) !== wrote && sha256(there) !== sha256(want)) continue;
    try {
      if (there === null || !there.equals(want)) writeAtomic(to, want, 0o644, there);
    } catch (error) {
      if (error instanceof Changed) continue;
      throw error;
    }
    icons[to] = sha256(want);
  }
  return { entry, icons };
}

/**
 * The entry and icons removed, each only while still Pompom's: an entry with the install key, an
 * icon whose hash is the one recorded, each in its own place and not a link. What was left, for
 * the uninstall's words. (The uninstall script keeps the same rules in sh.)
 */
export function removeDesktop(o: { data: string; written: Record<string, string> }): {
  removed: string[];
  kept: string[];
} {
  const removed: string[] = [];
  const kept: string[] = [];
  const take = (path: string, ours: (b: Buffer) => boolean) => {
    let there: Buffer | null | undefined;
    try {
      // Not in its own place, a link, or unreadable: kept (undefined).
      there = inPlace(o.data, path, false) ? readThere(path) : existsSync(path) ? undefined : null;
    } catch {
      there = undefined;
    }
    if (there === null) return;
    if (there === undefined || !ours(there)) {
      kept.push(path);
      return;
    }
    rmSync(path, { force: true });
    removed.push(path);
  };
  take(join(o.data, "applications", DESKTOP_ID), (b) => isOwnEntry(b.toString("utf8")));
  for (const { to } of iconPlaces(o.data))
    take(to, (b) => o.written[to] !== undefined && sha256(b) === o.written[to]);
  return { removed, kept };
}

/** What `doctor` says of the entry: there and naming `command`, missing, older, or hand-made. */
export function desktopState(
  data: string,
  command: string,
): "ok" | "missing" | "older" | "hand-made" {
  const file = join(data, "applications", DESKTOP_ID);
  let text: string;
  try {
    const b = readThere(file);
    if (b === null) return "missing";
    text = b.toString("utf8");
  } catch {
    return "hand-made";
  }
  if (!isOwnEntry(text)) return "hand-made";
  return text === desktopEntry(command) ? "ok" : "older";
}

/** The record of the icons Pompom wrote, beside the default app's in the machine folder. */
export const RECORD = "linux-desktop.json";

/** The icons' hashes as recorded; anything malformed left out. */
export function readIconRecord(machine: string): Record<string, string> {
  try {
    const raw = JSON.parse(readFileSync(join(machine, RECORD), "utf8")) as { icons?: unknown };
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries((raw.icons ?? {}) as Record<string, unknown>))
      if (k.startsWith("/") && typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/**
 * The entry and icons made or brought up to date for the installed `pompom` (`current/bin`, which
 * an update moves), at init, start, doctor --fix and an installed server's start. Nothing for a
 * development checkout, which has no stable command to name. The icons' hashes recorded one to a
 * line, so the uninstall script can read them without a JSON reader.
 */
export function refreshDesktop(o: {
  home: string;
  env: NodeJS.ProcessEnv;
  machine: string;
  shippedFile: (repoPath: string) => Buffer;
  /** Rebuilds an applications folder's `mimeinfo.cache` (update-desktop-database), best effort. */
  updateCache?: (applications: string) => void;
}): EntryState | "no install" {
  const command = join(o.machine, "current", "bin", "pompom");
  if (!existsSync(command)) return "no install";
  const before = readIconRecord(o.machine);
  const data = dataHome(o.home, o.env);
  const r = writeDesktop({ data, command, shippedFile: o.shippedFile, written: before });
  if (JSON.stringify(r.icons) !== JSON.stringify(before))
    writeAtomic(join(o.machine, RECORD), `${JSON.stringify({ icons: r.icons }, null, 2)}\n`);
  if ((r.entry === "written" || r.entry === "same") && !cacheLists(data)) {
    try {
      o.updateCache?.(join(data, "applications"));
    } catch {
      // Open With may miss Pompom until the next refresh; the default app does not need the cache.
    }
  }
  return r.entry;
}

/**
 * Whether the user's applications folder has a `mimeinfo.cache` naming Pompom's entry. GLib (GNOME's
 * Files and `gio open`) learns an entry's types there only from that cache, so without it Pompom is
 * missing from Open With (the VM check, 5 November 2026).
 */
export function cacheLists(data: string): boolean {
  try {
    return readFileSync(join(data, "applications", "mimeinfo.cache"), "utf8")
      .split("\n")
      .some(
        (line) =>
          /^text\/(x-)?markdown=/.test(line) &&
          line
            .slice(line.indexOf("=") + 1)
            .split(";")
            .includes(DESKTOP_ID),
      );
  } catch {
    return false;
  }
}
