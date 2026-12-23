// On this Mac (docs/markdown-reader-plan.md, "Finding and choosing files from Pompom", 1): Markdown
// files and folders elsewhere on the Mac found by name through Spotlight, for the command bar. Names
// only: nothing found is looked at on disk until it is chosen, the page is given ids, names and
// shortened folders, never a full path, and nothing found is kept beyond the ids' half minute.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { basename, dirname } from "node:path";
import type { GuardedFolders } from "./guarded-find.ts";
import { isMarkdownName, type OwnPlaces, within } from "./places.ts";

/** The most matches read from Spotlight, the rows kept, and the words a query may hold. */
export const FIND_CAP = 300;
export const FIND_SHOWN = 8;
export const QUERY_MAX = 200;
/** How long Spotlight may take, and the most it may print, before it is stopped. */
export const FIND_TIMEOUT_MS = 5000;
export const FIND_OUTPUT_CAP = 4 * 1024 * 1024;

const MDFIND = "/usr/bin/mdfind";
const EXTENSIONS = ["md", "markdown", "mdown", "mkd"];
const LAST_USED = "kMDItemLastUsedDate";
const CHANGED = "kMDItemContentModificationDate";
const TYPE = "kMDItemContentType";

/**
 * Spotlight's query for the user's words, taken as plain text: every character Spotlight's query language
 * reads specially inside a quoted value (`\`, `"`, `*`, `?`, `$`) is escaped, line breaks and other
 * control characters dropped, and spaces kept as they are. Undefined when nothing is left to ask.
 */
export function spotlightQuery(words: string): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
  const plain = words.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (plain === "" || plain.length > QUERY_MAX) return undefined;
  const value = plain.replace(/[\\"*?$]/g, (c) => `\\${c}`);
  const kinds = [
    `(kMDItemContentType == "public.folder")`,
    ...EXTENSIONS.map((e) => `(kMDItemFSName == "*.${e}"c)`),
  ].join(" || ");
  return `(kMDItemFSName == "*${value}*"cd) && (${kinds}) && (kMDItemContentTypeTree != "com.apple.package")`;
}

/**
 * One match as Spotlight gave it: its path, when it was last used and changed, if known, and
 * whether Spotlight calls it a folder (a folder named `notes.md` is still a folder, Claude review).
 */
export interface Found {
  path: string;
  used?: number;
  changed?: number;
  folder?: boolean;
}

const DATE = String.raw`\(null\)|\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}`;
const RECORD = new RegExp(
  String.raw`^(/.*)   ${LAST_USED} = (${DATE})   ${CHANGED} = (${DATE})   ${TYPE} = (\(null\)|[\w.-]+)$`,
  "s",
);

function dateOf(v: string): number | undefined {
  if (v === "(null)") return undefined;
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/.exec(v);
  if (!m) return undefined;
  const t = Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  return Number.isNaN(t) ? undefined : t;
}

/**
 * Spotlight's records, each ended by a NUL: the path, then the two dates and the type by name. Read from the
 * right, so a name holding spaces, a tab or a new line stays one name; a record not in that shape
 * is dropped.
 */
export function parseFound(out: string): Found[] {
  const found: Found[] = [];
  for (const record of out.split("\0")) {
    const m = RECORD.exec(record);
    if (!m) continue;
    const used = dateOf(m[2] as string);
    const changed = dateOf(m[3] as string);
    const type = m[4] as string;
    found.push({
      path: m[1] as string,
      ...(used !== undefined ? { used } : {}),
      ...(changed !== undefined ? { changed } : {}),
      ...(type !== "(null)" ? { folder: type === "public.folder" } : {}),
    });
  }
  return found;
}

/** Folders the Finder shows as one file, by name: left out of the rows (Grants decides for real). */
const PACKAGE_NAMES =
  /\.(app|appex|bundle|framework|plugin|kext|xpc|prefpane|component|qlgenerator|mdimporter|photoslibrary|musiclibrary|tvlibrary|imovielibrary|lrlibrary|fcpbundle|logicx|band|rtfd|pages|numbers|key|xcarchive|sparsebundle)$/i;

/**
 * Whether a match is left out of the rows, by its path's words alone (nothing is looked at): the
 * vault, Pompom's own places, hidden folders and what is in them, `~/Library` apart from iCloud
 * Drive below its top, `node_modules`, packages, and anything not a Markdown file or a folder.
 * Only for showing sensible rows: choosing one judges the real place again (Grants).
 */
export function leftOut(path: string, own: OwnPlaces, isFolder: boolean): boolean {
  if (!path.startsWith(`${own.home}/`)) return true;
  if (!isFolder && !isMarkdownName(path)) return true;
  for (const place of [own.vault, own.cache, own.machine, own.backups, own.drop])
    if (within(path, place) || within(place, path)) return true;
  const parts = path.slice(own.home.length + 1).split("/");
  if (parts.some((p) => p.startsWith(".") || p === "node_modules" || PACKAGE_NAMES.test(p)))
    return true;
  if (parts[0] === "Library") {
    const drive = `${own.home}/Library/Mobile Documents/com~apple~CloudDocs`;
    return !(within(path, drive) && path !== drive);
  }
  return false;
}

/** A folder as the rows show it: `~/project/docs`, or iCloud Drive by its own name. */
export function shortFolder(folder: string, home: string): string {
  const drive = `${home}/Library/Mobile Documents/com~apple~CloudDocs`;
  if (folder === drive) return "iCloud Drive";
  if (folder.startsWith(`${drive}/`)) return `iCloud Drive/${folder.slice(drive.length + 1)}`;
  if (folder === home) return "~";
  if (folder.startsWith(`${home}/`)) return `~/${folder.slice(home.length + 1)}`;
  return folder;
}

/** A match kept as a row: whether it is a folder is told by its name (no look at the disk). */
export interface FoundRow {
  path: string;
  name: string;
  folder: boolean;
  when: number;
}

/**
 * The rows for what Spotlight found: left-out places dropped, the most recently used or changed
 * first (the later of the two, as only some apps record use), at most eight. A match is a folder
 * when Spotlight says so, or, with no type given, when its name is not a Markdown file's.
 */
export function rowsOf(found: readonly Found[], own: OwnPlaces): FoundRow[] {
  const rows: FoundRow[] = [];
  for (const f of found) {
    const folder = f.folder ?? !isMarkdownName(f.path);
    if (leftOut(f.path, own, folder)) continue;
    rows.push({
      path: f.path,
      name: basename(f.path),
      folder,
      when: Math.max(f.used ?? 0, f.changed ?? 0),
    });
  }
  rows.sort((a, b) => b.when - a.when || a.name.localeCompare(b.name));
  return rows.slice(0, FIND_SHOWN);
}

/** How a find went, as the command bar says it. */
export type Spotlight = "ok" | "off" | "slow";

/** What a find gives: the rows, whether the cap was reached, and how Spotlight answered. */
export interface FindResult {
  rows: FoundRow[];
  more: boolean;
  spotlight: Spotlight;
}

/** How Spotlight is asked: by default `/usr/bin/mdfind`; tests give a stand-in. */
export type Spawn = (program: string, args: string[]) => ChildProcess;

/**
 * Asks Spotlight, one query at a time for the whole server: a new query stops the one before (its
 * process ended, its answer dropped as stale). Each has a time limit and a cap on what it prints.
 */
export class SpotlightFinder {
  #current: { child: ChildProcess; stop: () => void } | undefined;
  readonly #spawn: Spawn;
  readonly #timeout: number;

  constructor(o: { spawn?: Spawn; timeout?: number } = {}) {
    this.#spawn =
      o.spawn ?? ((program, args) => spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] }));
    this.#timeout = o.timeout ?? FIND_TIMEOUT_MS;
  }

  /** Spotlight processes asked to stop that have not closed yet (Codex recheck). */
  readonly #ending = new Set<ChildProcess>();

  /** Stop the query running now, if any, and make every process still stopping end, as the server stops. */
  stop(): void {
    this.#current?.stop();
    for (const child of this.#ending) child.kill("SIGKILL");
  }

  /**
   * End a Spotlight process: asked to stop, then made to a second later if it has not (Codex
   * review), and counted until it closes. The timer never keeps the server running.
   */
  #end(child: ChildProcess): void {
    this.#ending.add(child);
    child.kill();
    const hard = setTimeout(() => {
      if (child.exitCode === null && child.signalCode == null) child.kill("SIGKILL");
    }, 1000);
    hard.unref?.();
    child.once?.("close", () => {
      clearTimeout(hard);
      this.#ending.delete(child);
    });
  }

  /** Matches for `words` in `home`; "stale" when a newer query took its place. */
  find(
    words: string,
    home: string,
  ): Promise<{ found: Found[]; more: boolean; spotlight: Spotlight } | "stale"> {
    this.#current?.stop();
    const query = spotlightQuery(words);
    if (query === undefined) return Promise.resolve({ found: [], more: false, spotlight: "ok" });
    // Never more than a few at once: while earlier ones are still stopping, a new one waits for the
    // next key, said as Spotlight not answering (Codex recheck).
    if (this.#ending.size >= ENDING_MAX)
      return Promise.resolve({ found: [], more: false, spotlight: "slow" });
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = this.#spawn(MDFIND, [
          "-0",
          "-onlyin",
          home,
          "-attr",
          LAST_USED,
          "-attr",
          CHANGED,
          "-attr",
          TYPE,
          query,
        ]);
      } catch {
        resolve({ found: [], more: false, spotlight: "off" });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let records = 0;
      let done = false;
      let more = false;
      let stale = false;
      const finish = (spotlight: Spotlight) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (this.#current?.child === child) this.#current = undefined;
        if (child.exitCode === null) this.#end(child);
        if (stale) return resolve("stale");
        // Too slow: what arrived is partial and unsorted, so none of it is shown (Claude review).
        if (spotlight === "slow") return resolve({ found: [], more: false, spotlight });
        const found = parseFound(Buffer.concat(chunks).toString("utf8")).slice(0, FIND_CAP);
        resolve({ found, more, spotlight });
      };
      const timer = setTimeout(() => finish("slow"), this.#timeout);
      this.#current = {
        child,
        stop: () => {
          stale = true;
          finish("ok");
        },
      };
      child.stdout?.on("data", (b: Buffer) => {
        if (done) return;
        let take = b;
        for (let i = 0; i < b.length; i++)
          if (b[i] === 0 && ++records >= FIND_CAP) {
            take = b.subarray(0, i + 1);
            more = true;
            break;
          }
        size += take.length;
        chunks.push(take);
        if (more) return finish("ok");
        if (size > FIND_OUTPUT_CAP) {
          more = true;
          finish("ok");
        }
      });
      // Spotlight's own words are never passed on: they can hold paths.
      child.stderr?.resume();
      child.on("error", () => finish("off"));
      child.on("close", (code) => finish(code === 0 || records > 0 ? "ok" : "off"));
    });
  }
}

/** At most this many Spotlight processes still stopping before a new one starts. */
export const ENDING_MAX = 2;

/** How long a row's id lasts, and how many are kept for a page's session at once. */
export const ROW_ID_MS = 30_000;
export const ROW_IDS_MAX = 50;

/**
 * The rows' ids, random and bound to the page's session, lasting 30 seconds, at most 50 kept: the
 * page sends an id back, never a path, and the server works out what it means.
 */
export class FoundIds {
  readonly #rows = new Map<
    string,
    { session: string; path: string; folder: boolean; until: number }
  >();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A new id for `row`, for `session`; the oldest go past the cap. */
  add(session: string, row: { path: string; folder: boolean }): string {
    const now = this.#now();
    for (const [id, r] of this.#rows) if (r.until <= now) this.#rows.delete(id);
    while (this.#rows.size >= ROW_IDS_MAX) {
      const oldest = this.#rows.keys().next().value as string;
      this.#rows.delete(oldest);
    }
    const id = randomBytes(12).toString("base64url");
    this.#rows.set(id, { session, path: row.path, folder: row.folder, until: now + ROW_ID_MS });
    return id;
  }

  /** The row an id names, for this session and in time; undefined otherwise. */
  get(session: string, id: string): { path: string; folder: boolean } | undefined {
    const r = this.#rows.get(id);
    if (!r || r.session !== session || r.until <= this.#now()) return undefined;
    return { path: r.path, folder: r.folder };
  }
}

/** The folder a row's arrow opens: a folder row's own, a file row's folder. */
export const folderOfRow = (row: { path: string; folder: boolean }) =>
  row.folder ? row.path : dirname(row.path);

/**
 * Limits on what the page may ask (the plan's "Limits on the page"): six panels a minute for all
 * tabs, refused while one shows, and ten finds a second.
 */
export class PageLimits {
  readonly #panels: number[] = [];
  readonly #finds: number[] = [];
  readonly #opens: number[] = [];
  #showing = false;
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Whether a panel may show now; if so it counts and holds the one-at-a-time until `done`. */
  takePanel(): boolean {
    const now = this.#now();
    while (this.#panels.length && (this.#panels[0] as number) <= now - 60_000) this.#panels.shift();
    if (this.#showing || this.#panels.length >= 6) return false;
    this.#panels.push(now);
    this.#showing = true;
    return true;
  }

  panelDone(): void {
    this.#showing = false;
  }

  /** A panel taken but never shown (another program's was showing): it does not count (Codex recheck). */
  panelNotShown(): void {
    this.#panels.pop();
    this.#showing = false;
  }

  /**
   * Whether a found file may open at once now (twenty a minute): with no panel to slow it, a flaw in
   * the page could otherwise open every file a find shows (Claude review, 26 November 2026).
   */
  takeOpen(): boolean {
    const now = this.#now();
    while (this.#opens.length && (this.#opens[0] as number) <= now - 60_000) this.#opens.shift();
    if (this.#opens.length >= 20) return false;
    this.#opens.push(now);
    return true;
  }

  /** Whether a find may run now (ten a second). */
  takeFind(): boolean {
    const now = this.#now();
    while (this.#finds.length && (this.#finds[0] as number) <= now - 1000) this.#finds.shift();
    if (this.#finds.length >= 10) return false;
    this.#finds.push(now);
    return true;
  }
}

/**
 * What the server holds for On this Mac: one Spotlight finder for all tabs, the rows' ids, and the
 * guarded folders Spotlight may leave out (none in tests that do not give them).
 */
export interface OnThisMac {
  finder: SpotlightFinder;
  ids: FoundIds;
  guarded?: GuardedFolders;
}
