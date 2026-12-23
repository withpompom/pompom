// The default app for Markdown on Linux, read and written by the freedesktop rules themselves
// (docs/markdown-reader-step4-plan.md, part 3, "The default app, by one mechanism"; the mime-apps
// specification): the lookup of `mimeapps.list` files, the choice of a default, and an edit of the
// user's own file that keeps every other byte, as a safe write.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { Changed, writeAtomic } from "./linux-desktop.ts";

/** Where the lookup reads, as the user's environment gives it. */
export interface MimeDirs {
  configHome: string;
  configDirs: string[];
  dataHome: string;
  dataDirs: string[];
  /** `XDG_CURRENT_DESKTOP`'s names, lowercased, in order. */
  desktops: string[];
}

const full = (dirs: string | undefined, fallback: string[]) => {
  const list = (dirs ?? "").split(":").filter((d) => d.startsWith("/"));
  return list.length ? list : fallback;
};

/** The directories from the environment, with the specification's defaults. */
export function mimeDirs(home: string, env: NodeJS.ProcessEnv): MimeDirs {
  return {
    configHome: env.XDG_CONFIG_HOME?.startsWith("/") ? env.XDG_CONFIG_HOME : join(home, ".config"),
    configDirs: full(env.XDG_CONFIG_DIRS, ["/etc/xdg"]),
    dataHome: env.XDG_DATA_HOME?.startsWith("/")
      ? env.XDG_DATA_HOME
      : join(home, ".local", "share"),
    dataDirs: full(env.XDG_DATA_DIRS, ["/usr/local/share", "/usr/share"]),
    desktops: (env.XDG_CURRENT_DESKTOP ?? "")
      .split(":")
      .map((d) => d.trim().toLowerCase())
      .filter((d) => /^[a-z0-9_-]{1,40}$/.test(d)),
  };
}

/** A `mimeapps.list` in the lookup, and whether it is the user's own (written by Pompom). */
export interface ListFile {
  path: string;
  own: boolean;
}

/** The files in the specification's order: each folder's desktop-specific lists, then its own. */
export function listFiles(d: MimeDirs): ListFile[] {
  const out: ListFile[] = [];
  const add = (dir: string, own: boolean) => {
    for (const desktop of d.desktops)
      out.push({ path: join(dir, `${desktop}-mimeapps.list`), own });
    out.push({ path: join(dir, "mimeapps.list"), own });
  };
  add(d.configHome, true);
  for (const c of d.configDirs) add(c, false);
  add(join(d.dataHome, "applications"), true);
  for (const s of d.dataDirs) add(join(s, "applications"), false);
  return out;
}

/** The folders desktop entries are installed in, the user's first. */
export function applicationDirs(d: MimeDirs): string[] {
  return [join(d.dataHome, "applications"), ...d.dataDirs.map((s) => join(s, "applications"))];
}

/** One group's lines: `key=value` pairs, in order, as written. */
export function readGroup(text: string, group: string): Map<string, string> {
  const out = new Map<string, string>();
  let inside = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "").trim();
    if (line.startsWith("[")) {
      inside = line === `[${group}]`;
      continue;
    }
    if (!inside || line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0) {
      const key = line.slice(0, eq).trim();
      // The first of a key in a group counts, as GLib reads it.
      if (!out.has(key)) out.set(key, line.slice(eq + 1).trim());
    }
  }
  return out;
}

/** A list value's entries: `a.desktop;b.desktop;`, empty ones left out. */
export const entries = (value: string | undefined) =>
  (value ?? "")
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);

/** A desktop entry as the lookup needs it. */
export interface Installed {
  path: string;
  /** The applications folder it was found in. */
  dir: string;
  name?: string;
  types: string[];
  /** `Hidden=true`: deleted, as if not installed. (OnlyShowIn and NotShowIn are about menus.) */
  hidden: boolean;
}

/** The desktop files under one applications folder, by path relative to it. */
export function desktopFiles(dir: string): string[] {
  const out: string[] = [];
  // Every depth, as the specification allows; a linked folder is not walked into, so no loop.
  const walk = (rel: string) => {
    let names: import("node:fs").Dirent[];
    try {
      names = readdirSync(join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const r = rel ? `${rel}/${n.name}` : n.name;
      if (n.isDirectory()) walk(r);
      else if (n.name.endsWith(".desktop") && (n.isFile() || n.isSymbolicLink())) out.push(r);
    }
  };
  walk("");
  return out;
}

/**
 * Every installed desktop id and its file: the id is the path below an applications folder with
 * `/` made `-` (the specification's naming), and a folder earlier in the order hides the same id in
 * a later one.
 */
export function appIndex(
  d: MimeDirs,
  list: (dir: string) => string[] = desktopFiles,
): Map<string, { path: string; dir: string }> {
  const index = new Map<string, { path: string; dir: string }>();
  for (const dir of applicationDirs(d))
    for (const rel of list(dir)) {
      const id = rel.replace(/\//g, "-");
      if (DESKTOP_ID.test(id) && !index.has(id)) index.set(id, { path: join(dir, rel), dir });
    }
  return index;
}

const DESKTOP_ID = /^[A-Za-z0-9_.-]{1,200}\.desktop$/;

/** The installed entry for `id`; null where none is. */
export function findEntry(
  id: string,
  read: (path: string) => string | null,
  index: Map<string, { path: string; dir: string }>,
): Installed | null {
  const at = index.get(id);
  if (!at) return null;
  const text = read(at.path);
  if (text === null) return null;
  const main = readGroup(text, "Desktop Entry");
  return {
    ...at,
    ...(main.get("Name") ? { name: main.get("Name") as string } : {}),
    types: entries(main.get("MimeType")),
    hidden: main.get("Hidden") === "true",
  };
}

/**
 * The apps associated with `type`, in order, by the specification's algorithm: each folder in turn,
 * its `mimeapps.list` (never a desktop's own list) adding its Added Associations and then barring
 * its Removed ones, then, in an applications folder, the entries there that declare the type; an
 * app barred is never added after.
 */
export function associated(
  type: string,
  d: MimeDirs,
  read: (path: string) => string | null,
  index: Map<string, { path: string; dir: string }>,
): string[] {
  const results: string[] = [];
  const barred = new Set<string>();
  const add = (id: string) => {
    if (barred.has(id) || results.includes(id)) return;
    const e = findEntry(id, read, index);
    if (e && !e.hidden) results.push(id);
  };
  const appsDirs = new Set(applicationDirs(d));
  const folders = [d.configHome, ...d.configDirs, ...applicationDirs(d)];
  for (const folder of folders) {
    const text = read(join(folder, "mimeapps.list"));
    if (text !== null) {
      for (const id of entries(readGroup(text, "Added Associations").get(type))) add(id);
      for (const id of entries(readGroup(text, "Removed Associations").get(type))) barred.add(id);
    }
    if (appsDirs.has(folder)) {
      const here = [...index]
        .filter(([, at]) => at.dir === folder)
        .map(([id]) => id)
        .sort();
      for (const id of here) if (findEntry(id, read, index)?.types.includes(type)) add(id);
      // Every entry of this folder barred after it: a later folder's additions cannot give a type
      // to an app this folder defines without it (the specification; Codex recheck).
      for (const id of here) barred.add(id);
    }
  }
  return results;
}

/** What decides a type's default now: the app and the file whose line chose it, if a line did. */
export interface Decided {
  id?: string;
  name?: string;
  path?: string;
  /** The list file whose `[Default Applications]` line chose it. */
  file?: ListFile;
}

/**
 * The default app for `type` by the specification: each list file in order, its `[Default
 * Applications]` entries in turn, the first that is associated with the type; with none, the first
 * associated app (within one folder, by name: the desktops' own order there is not specified).
 * `lineOnly` names an app that is the default only where a line names it: desktops do not agree on
 * the fallback for an entry in the user's own folder (GLib sees its types only once that folder's
 * `mimeinfo.cache` lists them; the VM check, 5 November 2026), so it is never assumed.
 */
export function defaultFor(
  type: string,
  d: MimeDirs,
  read: (path: string) => string | null,
  index: Map<string, { path: string; dir: string }> = appIndex(d),
  lineOnly?: string,
): Decided {
  // Each file read once in a lookup, however often the rules ask for it.
  const seen = new Map<string, string | null>();
  const once = read;
  read = (p) => {
    if (!seen.has(p)) seen.set(p, once(p));
    return seen.get(p) as string | null;
  };
  const assoc = associated(type, d, read, index);
  const decided = (id: string, file?: ListFile): Decided => {
    const e = findEntry(id, read, index) as Installed;
    return { id, path: e.path, ...(e.name ? { name: e.name } : {}), ...(file ? { file } : {}) };
  };
  for (const f of listFiles(d)) {
    const text = read(f.path);
    if (text === null) continue;
    for (const id of entries(readGroup(text, "Default Applications").get(type)))
      if (assoc.includes(id)) return decided(id, f);
  }
  const fallback = assoc.find((id) => id !== lineOnly);
  return fallback !== undefined ? decided(fallback) : {};
}

/**
 * `text` with `key`'s line in `group` set to `value`, or removed for null; every other byte kept.
 * The group is added at the end where there is none.
 */
export function withLine(text: string, group: string, key: string, value: string | null): string {
  const lines = text.split("\n");
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] as string).replace(/\r$/, "").trim();
    if (!t.startsWith("[")) continue;
    if (start >= 0) {
      end = i;
      break;
    }
    if (t === `[${group}]`) start = i;
  }
  const cr = /\r$/.test(lines[0] ?? "") ? "\r" : "";
  if (start < 0) {
    if (value === null) return text;
    const head = text === "" || text.endsWith("\n") ? text : `${text}\n`;
    const gap = head === "" || head.endsWith("\n\n") || head.endsWith("\r\n\r\n") ? "" : `${cr}\n`;
    return `${head}${gap}[${group}]${cr}\n${key}=${value}${cr}\n`;
  }
  const at = lines.findIndex(
    (l, i) => i > start && i < end && l.replace(/\r$/, "").split("=")[0]?.trim() === key,
  );
  if (at >= 0) {
    if (value === null) lines.splice(at, 1);
    else lines[at] = `${key}=${value}${/\r$/.test(lines[at] as string) ? "\r" : ""}`;
    return lines.join("\n");
  }
  if (value === null) return text;
  // After the group's last line that is not blank, so its spacing stays as it was.
  let last = start;
  for (let i = start + 1; i < end; i++) if ((lines[i] as string).trim() !== "") last = i;
  lines.splice(last + 1, 0, `${key}=${value}${cr}`);
  return lines.join("\n");
}

/** `type`'s line in `[Default Applications]`, as withLine. */
export const withDefault = (text: string, type: string, value: string | null) =>
  withLine(text, "Default Applications", type, value);

/** The file changed between reading and writing every time it was tried. */
export class StillChanging extends Error {
  override name = "StillChanging";
}

/** A list file that is not the user's own to change: outside their folders, or someone else's. */
export class NotTheirs extends Error {
  override name = "NotTheirs";
}

/** The file's bytes, null only where it is not there; any other failure to read is thrown. */
export function readIfThere(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** A path by its real folders: its own real path, or its nearest folder that is there's, joined. */
function realOrNearest(path: string): string {
  let up = path;
  for (;;) {
    try {
      return join(realpathSync(up), relative(up, path));
    } catch {
      if (dirname(up) === up) return path;
      up = dirname(up);
    }
  }
}

/**
 * Change one list file safely (rule 6). Through a link to the file itself, only where that is in
 * the user's own folders (`within`) and theirs; its mode kept. Read, changed, and written only if
 * its bytes are still those read at the moment of the rename (writeAtomic's check), else read again
 * and changed again, a few times. An unreadable file is never taken as absent.
 */
export function editList(
  path: string,
  change: (text: string) => string,
  io: {
    read?: (path: string) => Buffer | null;
    write?: (path: string, data: string, expect: Buffer | null) => void;
    within?: string[];
  } = {},
): boolean {
  const read = io.read ?? readIfThere;
  if (!io.read) {
    let real: string | undefined;
    try {
      real = realpathSync(path);
    } catch {
      // Not there yet: made where asked.
    }
    // Not there yet: the nearest folder that is must be in the user's own folders, so a linked
    // folder on the way cannot carry the new file elsewhere (Codex recheck).
    if (real === undefined && io.within) real = realOrNearest(path);
    if (real !== undefined) {
      const roots = (io.within ?? []).map(realOrNearest);
      const inside = roots.some((r) => real === r || real.startsWith(`${r}/`));
      const owner = (() => {
        try {
          return statSync(real).uid;
        } catch {
          return process.getuid?.();
        }
      })();
      if ((io.within && !inside) || owner !== process.getuid?.())
        throw new NotTheirs(`${path} is not in your own folders, so Pompom leaves it as it is.`);
      path = real;
    }
  }
  const write =
    io.write ??
    ((p: string, data: string, expect: Buffer | null) => {
      let mode = 0o644;
      try {
        mode = statSync(p).mode & 0o777;
      } catch {
        // A new file.
      }
      writeAtomic(p, data, mode, expect);
    });
  for (let tries = 0; tries < 5; tries++) {
    const before = read(path);
    const text = before?.toString("utf8") ?? "";
    const next = change(text);
    if (next === text) return false;
    try {
      write(path, next, before);
      return true;
    } catch (error) {
      if (!(error instanceof Changed)) throw error;
    }
  }
  throw new StillChanging(`${path} kept changing while Pompom wrote it.`);
}

/** What the Linux default app needs of an app: as `opened/default-app.ts`'s App, by desktop id. */
interface LinuxApp {
  bundle: string;
  path?: string;
  name?: string;
}

/** Pompom's own desktop id, as its entry is named. */
export const OWN_ID = "pompom.desktop";
/** On Linux every Markdown extension is the one type shared-mime-info gives it. */
export const MARKDOWN_TYPE = "text/markdown";

const listValue = (ids: string[]) => (ids.length ? ids.map((e) => `${e};`).join("") : null);
const lineOf = (text: string, group: string, type: string) =>
  entries(readGroup(text, group).get(type));

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // For looking up only: an unreadable list counts for nothing, as the desktop reads it.
    return null;
  }
};

/**
 * The default app's operations on Linux (opened/default-app.ts's DefaultApps), by the rules above,
 * with the folders read at each operation (a desktop signed in after the server started is seen).
 * Only the user's own files are written. Set puts Pompom in front of the line that decides (else
 * a new one in ~/.config/mimeapps.list) and takes Pompom out of the user's own removals; Put back
 * takes only Pompom out of the line, and puts the recorded app in front of what is left where that
 * alone does not give the type back to it.
 */
export function linuxDefaultApps(
  dirs: () => MimeDirs | Promise<MimeDirs>,
  read: (path: string) => string | null = readText,
  edit: typeof editList = editList,
) {
  // Pompom is the default only where a line names it (defaultFor's lineOnly): Settings never says
  // it opens Markdown on a desktop that may not, and Set always writes the line.
  const decided = (d: MimeDirs, type: string) => defaultFor(type, d, read, appIndex(d), OWN_ID);
  const within = (d: MimeDirs) => [d.configHome, d.dataHome, homedir()];
  const appOf = (x: Decided): LinuxApp | undefined =>
    x.id === undefined
      ? undefined
      : { bundle: x.id, ...(x.path ? { path: x.path } : {}), ...(x.name ? { name: x.name } : {}) };
  /** Pompom taken out of every own file whose line it leads; the first such file. */
  const takeOut = (d: MimeDirs, type: string): string | undefined => {
    let first: string | undefined;
    for (const f of listFiles(d).filter((f) => f.own))
      if (lineOf(read(f.path) ?? "", "Default Applications", type)[0] === OWN_ID) {
        const changed = edit(
          f.path,
          // Still Pompom's at the moment of the edit, else left (Codex review).
          (t) =>
            lineOf(t, "Default Applications", type)[0] === OWN_ID
              ? withDefault(
                  t,
                  type,
                  listValue(lineOf(t, "Default Applications", type).filter((e) => e !== OWN_ID)),
                )
              : t,
          { within: within(d) },
        );
        // Only a file Pompom's choice was really taken out of is written back to (Codex recheck).
        if (changed) first ??= f.path;
      }
    return first;
  };
  return {
    own: OWN_ID,
    async status(extensions: readonly string[]) {
      const app = appOf(decided(await dirs(), MARKDOWN_TYPE));
      return extensions.map((ext) => ({ ext, type: MARKDOWN_TYPE, ...(app ? { app } : {}) }));
    },
    async set(types: string[]) {
      const d = await dirs();
      return types.map((type) => {
        try {
          // A removal of Pompom in the user's own lists would bar it: taken out (Codex review).
          for (const f of listFiles(d).filter((f) => f.own && f.path.endsWith("/mimeapps.list")))
            if (lineOf(read(f.path) ?? "", "Removed Associations", type).includes(OWN_ID))
              edit(
                f.path,
                (t) =>
                  withLine(
                    t,
                    "Removed Associations",
                    type,
                    listValue(lineOf(t, "Removed Associations", type).filter((e) => e !== OWN_ID)),
                  ),
                { within: within(d) },
              );
          const now = decided(d, type);
          const file = now.file?.own ? now.file.path : join(d.configHome, "mimeapps.list");
          // In front of the user's own list, which Put back gives back whole (Claude review).
          edit(
            file,
            (t) =>
              withDefault(
                t,
                type,
                listValue([
                  OWN_ID,
                  ...lineOf(t, "Default Applications", type).filter((e) => e !== OWN_ID),
                ]),
              ),
            { within: within(d) },
          );
          return { type, ok: decided(d, type).id === OWN_ID };
        } catch {
          return { type, ok: false };
        }
      });
    },
    async restore(type: string, app: LinuxApp) {
      const d = await dirs();
      try {
        const was = takeOut(d, type);
        // Given back by a line alone: with none, a desktop may fall back to Pompom's own entry.
        const left = decided(d, type);
        if (left.id === app.bundle && left.file) return true;
        // Pompom's choice was changed meanwhile by the desktop's settings: theirs stands.
        if (was === undefined) return false;
        if (!findEntry(app.bundle, read, appIndex(d))) return false;
        // In front of what is left in the file Pompom's line was in, which decided before; the
        // rest of that line kept (Codex review).
        edit(
          was,
          (t) =>
            withDefault(
              t,
              type,
              listValue([
                app.bundle,
                ...lineOf(t, "Default Applications", type).filter((e) => e !== app.bundle),
              ]),
            ),
          { within: within(d) },
        );
        return decided(d, type).id === app.bundle;
      } catch {
        return false;
      }
    },
    /** No app before: only Pompom is taken out of its line, and the desktop chooses again. */
    async clear(type: string) {
      try {
        takeOut(await dirs(), type);
        return true;
      } catch {
        return false;
      }
    },
  };
}
