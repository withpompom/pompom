// Any Markdown file (docs/markdown-reader-plan.md, Grants and Editing): another program editing an
// opened file (an IDE, `git pull`) is noticed by watching only the grants in use, at most 50,000
// files in all. A grant is in use while Pompom's page uses it (a file open, its folder listed or
// searched); one not used for a while is watched no more, and is looked at again when next shown.
// What changed is told by grant id alone: never a path.
import { type FSWatcher, lstatSync, watch } from "node:fs";
import { basename, dirname, extname, join, sep } from "node:path";
import { listFolder } from "./files.ts";
import { grantById } from "./grants.ts";
import { isNodeModules } from "./path-shape.ts";
import { type OwnPlaces, placeFor } from "./places.ts";
import { reach } from "./reach.ts";

/** At most this many files are watched in all (plan, Grants). */
export const MAX_WATCHED = 50_000;
/** A grant not used for this long is watched no more. */
export const IDLE_MS = 30 * 60 * 1000;
/** Changes close together are told once. */
const SETTLE_MS = 150;

/** What a change to may matter for a page: Markdown, and the pictures and PDFs it shows. */
const SHOWN = new Set([
  ".md",
  ".markdown",
  ".mdown",
  ".mkd",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".avif",
  ".heic",
  ".pdf",
]);

interface Watched {
  watcher: FSWatcher;
  /** The grant's real folder (a folder grant), where a changed name is looked at. */
  root?: string | undefined;
  files: number;
  usedAt: number;
  timer?: ReturnType<typeof setTimeout>;
  /** Something changed since its files were counted: counted again at the next sweep. */
  recount?: boolean;
}

interface WatcherOptions {
  max?: number;
  idleMs?: number;
  now?: () => number;
  /**
   * Told at once, at every change that may matter, before it settles: the quotation check holds
   * from the first event, not after the pause (Codex review 3). `changed` is told once it settles.
   */
  touched?: (grant: string) => void;
  /**
   * A watch that failed is let go (its watcher's error): told, so what relied on it (the Dock
   * menu's outside files, Codex's recheck of step 5) can judge again. Not told on stop.
   */
  lost?: (grant: string) => void;
}

export class OpenedWatcher {
  private readonly watched = new Map<string, Watched>();
  private readonly sweeper: ReturnType<typeof setInterval>;

  private readonly vaultId: string;
  private readonly own: () => OwnPlaces;
  private readonly changed: (grant: string) => void;
  private readonly o: WatcherOptions;

  constructor(
    vaultId: string,
    own: () => OwnPlaces,
    changed: (grant: string) => void,
    o: WatcherOptions = {},
  ) {
    this.vaultId = vaultId;
    this.own = own;
    this.changed = changed;
    this.o = o;
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref?.();
  }

  private now() {
    return this.o.now?.() ?? Date.now();
  }

  /** The files watched now, in all. */
  count(): number {
    let n = 0;
    for (const w of this.watched.values()) n += w.files;
    return n;
  }

  /** Whether a grant is being watched. */
  watching(grant: string): boolean {
    return this.watched.has(grant);
  }

  /**
   * The page used a grant: watched from now, if it is still one Pompom may reach and there is room
   * under the limit. False when it is not watched; it is then looked at again when next shown.
   */
  use(grantId: string): boolean {
    const kept = this.watched.get(grantId);
    if (kept) {
      kept.usedAt = this.now();
      return true;
    }
    const grant = grantById(this.vaultId, grantId);
    if (!grant) return false;
    const own = this.own();
    // Judged again as if made now, as every use of a grant is.
    if (!placeFor(grant.path, grant.kind, own, grant.by).ok) return false;
    const root = reach(grant, "", grant.kind === "folder" ? "list" : "read", {
      own,
      terminal: false,
    });
    if (!root.ok) return false;
    // Every Markdown file the watch covers, past the panel's cap and its .gitignore, counted only
    // as far as the room left (Codex review 3).
    const room = (this.o.max ?? MAX_WATCHED) - this.count();
    const files = grant.kind === "folder" ? this.countIn(root.real, room) : 1;
    if (files > room) return false;
    let watcher: FSWatcher;
    try {
      watcher =
        grant.kind === "folder"
          ? watch(root.real, { recursive: true, persistent: false }, (_e, name) =>
              this.seen(grantId, name ? String(name) : undefined),
            )
          : // One file: its folder, for that name alone (a save renames a new file over it).
            watch(dirname(root.real), { persistent: false }, (_e, name) => {
              if (name && String(name) === basename(root.real)) this.seen(grantId, undefined);
            });
    } catch {
      return false;
    }
    // A folder gone, or no longer readable: not watched; looked at again when next shown.
    watcher.on("error", () => {
      if (this.watched.get(grantId)?.watcher !== watcher) return;
      this.close(grantId);
      this.o.lost?.(grantId);
    });
    this.watched.set(grantId, {
      watcher,
      root: grant.kind === "folder" ? root.real : undefined,
      files,
      usedAt: this.now(),
    });
    return true;
  }

  /** The Markdown files below a folder, counted to one past `room` at most. */
  private countIn(root: string, room: number): number {
    // Hidden folders and node_modules too: the recursive watch covers them (Codex review 4).
    return listFolder(root, Math.max(0, room) + 1, { gitignore: false, hidden: true }).files.length;
  }

  /** A change under a watched grant: told once it settles, if it may show on a page. */
  private seen(grant: string, name: string | undefined) {
    const w = this.watched.get(grant);
    if (!w) return;
    if (name !== undefined) {
      const parts = name.split(sep);
      // Hidden files and folders, and node_modules, are never read: their changes are not news,
      // but what the watch covers may have grown, so it is counted again at the sweep.
      if (parts.some((p) => p.startsWith(".") || isNodeModules(p))) {
        if (w.root) w.recount = true;
        return;
      }
      // Another kind of file is not news; a folder is, whatever its name ("docs.v2" moved in may
      // bring Markdown), and so is a name gone, which may have been either (Codex review 3).
      const ext = extname(name).toLowerCase();
      if (ext !== "" && !SHOWN.has(ext) && w.root) {
        try {
          if (!lstatSync(join(w.root, name)).isDirectory()) return;
        } catch {
          // Gone: told.
        }
      }
    }
    w.recount = w.root !== undefined;
    this.o.touched?.(grant);
    clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      if (this.watched.get(grant) === w) this.changed(grant);
    }, SETTLE_MS);
    w.timer.unref?.();
  }

  /** Watched no more: closed, or gone. */
  close(grant: string) {
    const w = this.watched.get(grant);
    if (!w) return;
    clearTimeout(w.timer);
    try {
      w.watcher.close();
    } catch {
      // Closed already.
    }
    this.watched.delete(grant);
  }

  /**
   * Grants not used for a while are watched no more; a folder that changed is counted again, and
   * watched no more if it has grown past the room left.
   */
  sweep() {
    const idle = this.o.idleMs ?? IDLE_MS;
    const max = this.o.max ?? MAX_WATCHED;
    for (const [grant, w] of this.watched) {
      if (this.now() - w.usedAt > idle) {
        this.close(grant);
        continue;
      }
      if (!w.recount || !w.root) continue;
      w.recount = false;
      const room = max - (this.count() - w.files);
      w.files = this.countIn(w.root, room);
      if (w.files > room) this.close(grant);
    }
  }

  stop() {
    clearInterval(this.sweeper);
    for (const grant of [...this.watched.keys()]) this.close(grant);
  }
}
