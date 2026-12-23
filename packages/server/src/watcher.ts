import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  closeSync,
  type Dirent,
  type FSWatcher,
  fstatSync,
  watch as fsWatch,
  futimesSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  type Stats,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import { clashKey, platform } from "@pompom/core";

const HIDDEN = (path: string) => path.split("/").some((p) => p.startsWith("."));
/** Kinds of file the vault holds. A path that is gone and has none of these may have been a folder. */
const FILE_KIND =
  /\.(md|png|jpe?g|gif|webp|avif|heic|heif|bmp|svg|pdf|txt|csv|json|mp3|m4a|mp4|mov|webm|zip|docx?|xlsx?|pptx?|canvas|base)$/i;

/** How often the folders are checked against the watches held: often while some are not watched. */
const PASS = { degraded: 60_000, healthy: 600_000 } as const;

export interface WatchOptions {
  /** How long changes are gathered before they are told, so a save that writes several times is read once. */
  delayMs?: number;
  /** One watch per folder, kept by Pompom (Linux); otherwise Node's recursive watch (FSEvents). */
  eachFolder?: boolean;
  /** Whether a folder's own "change" can be only a read (Windows); tests set it, otherwise the platform says. */
  folderChangeIsNoise?: boolean;
  /**
   * Whether a full check is running. Its own reads are what a folder's "change" reports then, and
   * read against a half-built index they would name every file in the folder as new.
   */
  fullCheckRunning?: () => boolean;
  /**
   * What changed under a path an event named that is a folder, or is gone or replaced and may have
   * been one. The server's index answers it as the full check would (`SearchIndex.changedUnder`):
   * unchanged files left out, files gone named; `shallow` only the files directly in it. Without
   * it, a folder that is there has its files read, and a path gone that was no kind of file asks
   * for the whole vault to be checked.
   */
  folder?: (folder: string, o?: { shallow?: boolean }) => string[] | "all";
  /** Where a problem with watching is said: each kind once. */
  log?: (message: string) => void;
  /** Tests give their own `fs.watch`. */
  watch?: typeof fsWatch;
  /** Tests give a small inotify queue; otherwise the system's (`max_queued_events`). */
  queue?: number;
  /** Tests give short intervals for the check of folders against watches, and for catching up. */
  passMs?: { degraded?: number; healthy?: number };
  /**
   * Whether each start of the recursive watch is proved live by a probe file of its own before the
   * vault is checked again (docs/watcher-start-plan.md): FSEvents reports nothing for its first
   * seconds, and what changes then is never told. On by default on a Mac with the recursive watch.
   */
  probe?: boolean;
  /** Tests give short times for the probe: how long before the vault is checked anyway, and when the probe goes. */
  probeMs?: { bound?: number; cap?: number; touch?: number };
  /** Tests are told when a start of the watch counts as live, by an event or at the bound. */
  onProbe?: (state: "live" | "bound") => void;
}

/** The probe's name: a fresh one at each start, and only exactly this shape is ever cleaned up. */
const PROBE = /^\.pompom-watch-probe-[0-9a-f]{16}$/;
const PROBE_TIMES = { bound: 5000, cap: 60_000, touch: 200 } as const;

/** How many folders held during a full check are read through at once. */
const HELD_BATCH = 16;

/** What watching may run into, said once each. */
export const WATCH_PROBLEMS = {
  limit:
    "This computer's limit on file watches is reached (fs.inotify.max_user_watches), so folders Pompom could not watch are checked once a minute instead. pompom doctor says how to raise it.",
  overflow:
    "So many files changed at once that the system may have dropped some of their names, so Pompom checks the whole vault.",
  error:
    "Changes made outside Pompom could not be watched for a moment; Pompom tries again and checks the whole vault when it can.",
  slow: "The file watch did not confirm it was working; Pompom checked the vault again.",
} as const;

/**
 * Watch a vault folder with Node's recursive watcher, which uses FSEvents on macOS, or one folder at
 * a time where the platform says so (Linux, below). FSEvents can merge events or leave a name out,
 * so an event is a hint: a file is re-read; a folder that is there has what changed under it read
 * (`folder`); a path gone or replaced, whatever its name, may have been a folder, so what the index
 * had under it is read too; no name, or an error, asks for the whole vault to be checked. A path is
 * taken only through real folders from the vault down: a link is never followed, to a folder or
 * anywhere else, even one swapped in above a path an event names. Names are kept exactly as the file
 * system spells them.
 *
 * When watching fails it is tried again, less often each time, and once it works again the vault is
 * checked once, for what changed while nothing watched; while it is down, the vault is checked once
 * a minute.
 */
export function watchVault(
  root: string,
  onChange: (paths: string[] | "all") => void,
  o: WatchOptions = {},
): { close(): void } {
  const delayMs = o.delayMs ?? 75;
  const eachFolder = o.eachFolder ?? platform().watchEachFolder;
  const folderChangeIsNoise = o.folderChangeIsNoise ?? platform().folderChangeIsNoise;
  const watchFn = o.watch ?? fsWatch;
  const degradedMs = o.passMs?.degraded ?? PASS.degraded;
  const said = new Set<keyof typeof WATCH_PROBLEMS>();
  const say = (kind: keyof typeof WATCH_PROBLEMS) => {
    if (said.has(kind)) return;
    said.add(kind);
    o.log?.(WATCH_PROBLEMS[kind]);
  };
  const folderChanges =
    o.folder ??
    ((f: string, how?: { shallow?: boolean }) =>
      realFolder(root, f) ? filesIn(root, f, how?.shallow) : ("all" as const));
  /** What the index had under a path that is no folder now: a folder gone or replaced has its files named. */
  const formerly = (path: string, there: boolean): string[] | "all" =>
    o.folder ? o.folder(path) : there || FILE_KIND.test(path) ? [] : ("all" as const);
  let pending = new Set<string>();
  let all = false;
  let timer: NodeJS.Timeout | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let downTimer: NodeJS.Timeout | undefined;
  let retry = 1000;
  let startedAt = 0;
  let watcher: FSWatcher | undefined;
  let failed = false;
  let closed = false;
  // The recursive watch only: one watch per folder is live as each is added (Linux).
  const probing = !eachFolder && (o.probe ?? platform().watchStartsDeaf);
  const boundMs = o.probeMs?.bound ?? PROBE_TIMES.bound;
  const capMs = o.probeMs?.cap ?? PROBE_TIMES.cap;
  const touchMs = o.probeMs?.touch ?? PROBE_TIMES.touch;
  /** Each start of the watch is a generation: anything of an earlier one, or after close, does nothing. */
  let generation = 0;
  let probe:
    | {
        gen: number;
        name?: string | undefined;
        /**
         * The file Pompom made, held open: touched through its descriptor, so never through a link
         * put in its place, and deleted only while its name is still that same empty file.
         */
        made?: { fd: number; dev: number; ino: number } | undefined;
        live: boolean;
        touch?: NodeJS.Timeout | undefined;
        bound?: NodeJS.Timeout;
        cap?: NodeJS.Timeout;
        minute?: NodeJS.Timeout;
      }
    | undefined;

  const flush = () => {
    timer = undefined;
    if (closed) return;
    const paths = [...pending];
    pending = new Set();
    if (all) {
      all = false;
      onChange("all");
    } else if (paths.length) onChange(paths);
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(flush, delayMs);
  };
  const checkAll = () => {
    if (closed) return;
    all = true;
    schedule();
  };
  /**
   * A folder that is there (made, moved in, or only touched; on Windows a folder's own "change"
   * during a full check never gets here, see fullCheckRunning) has what changed under it read, since
   * what was written into it before it was watched may never be told. Anything else, a file, a link
   * or nothing, is re-read as itself, never looked through, and may have been a folder: what the
   * index had under it is read again. A path with a link or no folder above it is taken as gone.
   */
  const classify = (path: string, shallow = false): "all" | string[] => {
    if (path === "") return folderChanges("", { shallow: true });
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    let st: Stats | undefined;
    if (realFolder(root, parent))
      try {
        st = lstatSync(join(root, path));
      } catch {
        st = undefined;
      }
    if (st?.isDirectory()) return folderChanges(path, shallow ? { shallow } : undefined);
    const under = formerly(path, !!st);
    return under === "all" ? "all" : [path, ...under];
  };
  const onEvent = (name: string | Buffer | null, how?: { shallow?: boolean }) => {
    if (name === null || (!name && !how?.shallow)) return checkAll();
    const path = String(name).split("\\").join("/");
    if (HIDDEN(path)) return;
    const kind = classify(path, how?.shallow);
    if (kind === "all") all = true;
    else for (const p of kind) pending.add(p);
    schedule();
  };
  /** Whether an event's path is a folder now. A link is not: it is judged as itself. */
  const isFolder = (name: string | Buffer | null): boolean => {
    if (!name) return false;
    try {
      return lstatSync(join(root, String(name))).isDirectory();
    } catch {
      return false;
    }
  };
  /** A folder that said "change" during a full check: judged once it ends, against a whole index. */
  const held = new Set<string>();
  let heldTimer: NodeJS.Timeout | undefined;
  const holdUntilChecked = (name: string) => {
    held.add(name.split("\\").join("/"));
    if (!heldTimer) heldTimer = setTimeout(letHeldGo, 250);
  };
  const letHeldGo = () => {
    heldTimer = undefined;
    if (closed) return;
    if (o.fullCheckRunning?.()) {
      heldTimer = setTimeout(letHeldGo, 250);
      return;
    }
    // A few at a time, since each is read through at once: whatever is asked meanwhile is answered.
    // A folder inside another that is held is covered by it, so only the outermost are read.
    const batch: string[] = [];
    for (const name of [...held]) {
      let covered = false;
      for (let i = name.lastIndexOf("/"); i > 0 && !covered; i = name.lastIndexOf("/", i - 1))
        covered = held.has(name.slice(0, i));
      if (covered) held.delete(name);
      else if (batch.length < HELD_BATCH) batch.push(name);
    }
    for (const name of batch) {
      held.delete(name);
      onEvent(name);
    }
    if (held.size) heldTimer = setTimeout(letHeldGo, 0);
  };
  /** Watching failed: the whole vault is checked, and watching starts again, less often each time. */
  const again = () => {
    say("error");
    // The failed stream's probe goes with it: the next start probes afresh.
    endProbe();
    // The first failure checks the vault at once; while it goes on, the timer below does.
    if (!failed) checkAll();
    failed = true;
    // While nothing watches, the vault is checked once a minute.
    if (!downTimer) {
      downTimer = setInterval(checkAll, degradedMs);
      downTimer.unref();
    }
    // A watch that ran for a minute was a good one: the next failure is retried soon again.
    if (Date.now() - startedAt > 60_000) retry = 1000;
    retryTimer = setTimeout(start, retry);
    retryTimer.unref();
    retry = Math.min(retry * 2, 60_000);
  };
  /** Whether the probe's path is still the empty file Pompom made, not something put in its place. */
  const stillOurs = (p: NonNullable<typeof probe>): boolean => {
    if (!p.name || !p.made) return false;
    try {
      const st = lstatSync(join(root, p.name));
      return st.isFile() && st.size === 0 && st.dev === p.made.dev && st.ino === p.made.ino;
    } catch {
      return false;
    }
  };
  /** The probe's file goes, only if it is still Pompom's; a delete that fails is left for a later start. */
  const dropProbeFile = (p: NonNullable<typeof probe>) => {
    clearInterval(p.touch);
    p.touch = undefined;
    if (p.name && stillOurs(p))
      try {
        unlinkSync(join(root, p.name));
      } catch {
        // Gone already, or held for a moment by another program.
      }
    if (p.made)
      try {
        closeSync(p.made.fd);
      } catch {
        // Closed already.
      }
    p.name = undefined;
    p.made = undefined;
  };
  /** A start's probe ended: its timers stop and its file goes. */
  const endProbe = () => {
    if (!probe) return;
    clearInterval(probe.touch);
    clearTimeout(probe.bound);
    clearTimeout(probe.cap);
    clearInterval(probe.minute);
    dropProbeFile(probe);
    probe = undefined;
  };
  /**
   * Probes left by a start that never ended (a crash): only exactly the probe's own name, an empty
   * regular file (never a folder, never through a link), and over a minute old, since a younger one
   * may be another process's, waiting for its own event. Anything else is left alone.
   */
  const cleanProbes = () => {
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return;
    }
    for (const n of names) {
      if (!PROBE.test(n)) continue;
      try {
        const st = lstatSync(join(root, n));
        if (st.isFile() && st.size === 0 && Date.now() - st.mtimeMs > 60_000)
          unlinkSync(join(root, n));
      } catch {
        // Gone meanwhile, or not ours to delete.
      }
    }
  };
  /** The current start's stream has told something: it is live, so what changed before is checked now. */
  const proved = (gen: number) => {
    const p = probe;
    if (!p || p.gen !== gen || p.live) return;
    p.live = true;
    endProbe();
    checkAll();
    o.onProbe?.("live");
  };
  /**
   * A start of the recursive watch writes a file of its own, so the stream is certain to tell one,
   * and touches it every 200 ms until it does: FSEvents never reports what happened in its first
   * seconds, so the write alone would usually go unseen.
   */
  const startProbe = (gen: number) => {
    endProbe();
    cleanProbes();
    const p: NonNullable<typeof probe> = { gen, live: false };
    probe = p;
    const name = `.pompom-watch-probe-${randomBytes(8).toString("hex")}`;
    try {
      // Made new (never an existing path), and known by what was opened, not by its name.
      const fd = openSync(join(root, name), "wx");
      const st = fstatSync(fd);
      p.name = name;
      p.made = { fd, dev: st.dev, ino: st.ino };
    } catch {
      // A folder that cannot be written: the bound alone applies.
    }
    if (p.name) {
      p.touch = setInterval(() => {
        if (closed || probe !== p || !p.name) return;
        if (!stillOurs(p)) {
          // Replaced or changed by something else: left alone (never deleted), and the bound applies.
          p.name = undefined;
          dropProbeFile(p);
          return;
        }
        try {
          const now = new Date();
          futimesSync(p.made?.fd as number, now, now);
        } catch {
          // Gone meanwhile: the bound applies.
        }
      }, touchMs);
      p.touch.unref();
    }
    p.bound = setTimeout(() => {
      if (closed || probe !== p) return;
      say("slow");
      checkAll();
      o.onProbe?.("bound");
      // Listening goes on: a stream that proves live later brings one more check. After the cap
      // the probe goes, and until the stream's first event the vault is checked once a minute.
      p.cap = setTimeout(
        () => {
          if (closed || probe !== p) return;
          dropProbeFile(p);
          p.minute = setInterval(checkAll, degradedMs);
          p.minute.unref();
        },
        Math.max(0, capMs - boundMs),
      );
      p.cap.unref();
    }, boundMs);
    p.bound.unref();
  };
  const start = () => {
    retryTimer = undefined;
    if (closed) return;
    startedAt = Date.now();
    const gen = ++generation;
    let w: FSWatcher;
    try {
      w = eachFolder
        ? watchFolders(root, onEvent, {
            watch: watchFn,
            problem: (kind) => say(kind),
            ...(o.queue ? { queue: o.queue } : {}),
            ...(o.passMs ? { passMs: o.passMs } : {}),
          })
        : watchFn(root, { recursive: true }, (event, name) => {
            if (closed || gen !== generation) return;
            // Any event of this stream proves it live; the probe's own is hidden, so goes no further.
            if (probing) proved(gen);
            if (
              event === "change" &&
              folderChangeIsNoise &&
              o.fullCheckRunning?.() &&
              isFolder(name)
            ) {
              holdUntilChecked(String(name));
              return;
            }
            onEvent(name);
          });
    } catch {
      return again();
    }
    watcher = w;
    w.on("error", () => {
      if (closed || watcher !== w) return;
      watcher = undefined;
      // The failed stream's events count for nothing from now.
      generation++;
      w.close();
      again();
    });
    if (probing) startProbe(gen);
    if (failed) {
      // Watching again: what changed while nothing watched is checked once, by the probe once the
      // new stream proves live (a check before that would come too early to count).
      failed = false;
      clearInterval(downTimer);
      downTimer = undefined;
      if (!probing) checkAll();
    }
  };
  start();
  return {
    close() {
      closed = true;
      generation++;
      endProbe();
      if (timer) clearTimeout(timer);
      if (heldTimer) clearTimeout(heldTimer);
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(downTimer);
      watcher?.close();
    },
  };
}

/**
 * A folder of the vault itself, reached only through real folders from the vault's own down (each
 * looked at with `lstat`, so a link anywhere on the way, swapped in at any moment before, refuses
 * it), or null. The vault's own folder ("") is taken as given.
 */
function realFolder(root: string, rel: string): Stats | null {
  try {
    let st = statSync(root);
    if (!st.isDirectory()) return null;
    if (!rel) return st;
    let at = root;
    for (const part of rel.split("/")) {
      at = join(at, part);
      st = lstatSync(at);
      if (!st.isDirectory()) return null;
    }
    return st;
  } catch {
    return null;
  }
}

/** The files under a folder of the vault (or directly in it), hidden ones and links to folders left out. */
function filesIn(root: string, folder: string, shallow = false): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(rel ? join(root, rel) : root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!shallow) walk(child);
      } else out.push(child);
    }
  };
  walk(folder);
  return out;
}

/** The size of the system's inotify queue, past which it drops events and says so only to C. */
function queueSize(): number {
  try {
    const n = Number(readFileSync("/proc/sys/fs/inotify/max_queued_events", "utf8"));
    return Number.isInteger(n) && n > 0 ? n : 16_384;
  } catch {
    return 16_384;
  }
}

/** The non-hidden folders directly in a folder (a link to a folder is none), or null if unreadable. */
function foldersIn(root: string, rel: string): string[] | null {
  try {
    return readdirSync(rel ? join(root, rel) : root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => (rel ? `${rel}/${e.name}` : e.name));
  } catch {
    return null;
  }
}

/**
 * Watch a vault one folder at a time, as Linux needs: Node's own recursive watching there takes an
 * inotify watch for every file as well as every folder, so a vault of 100,000 notes runs past the
 * system's limit and nothing is seen at all (docs/linux-build.md). Here each folder takes one watch,
 * hidden folders (`.git`, the trash) and links none, and a folder made later is watched as it
 * appears, then read, so a file written into it before its watch began is still told.
 *
 * Events are hints, and the system can lose them (a full queue, the limit on watches, a watch that
 * fails, a folder deleted and made again with the old one's inode number). So besides them, one
 * check brings the watches in line with the folders that are there: real folders and what they are
 * (device, inode, time) against the watches held. It adds missing watches, ends dead ones, renews a
 * watch whose folder changed while it heard nothing, and has the index read what changed directly
 * in each folder that changed or is not watched. It runs soon after any trouble (an error, the
 * limit, a full queue), every minute while some folder is not watched, and every 10 minutes
 * otherwise; it costs one `lstat` per folder, and a read only of folders that changed. An error on
 * the vault's own folder's watch is the whole watcher's: it is started again, less often each
 * time. Events name paths from the vault's root, as the recursive watcher's do.
 */
export function watchFolders(
  root: string,
  onEvent: (name: string | null, how?: { shallow?: boolean }) => void,
  o: {
    watch?: typeof fsWatch;
    problem?: (kind: "limit" | "overflow") => void;
    queue?: number;
    passMs?: { degraded?: number; healthy?: number };
  } = {},
): FSWatcher {
  const watchFn = o.watch ?? fsWatch;
  const degradedMs = o.passMs?.degraded ?? PASS.degraded;
  const healthyMs = o.passMs?.healthy ?? PASS.healthy;
  /** Each watch, what it watches, and whether it has heard anything since the last check. */
  const watchers = new Map<string, { w: FSWatcher; dev: number; ino: number; heard: boolean }>();
  /** Each real folder as the last check (or its watch's start) saw it, with the folders in it. */
  let seen = new Map<string, { dev: number; ino: number; mtimeMs: number; subs: string[] }>();
  const facade = new EventEmitter() as FSWatcher;
  const fail = (error: Error) => {
    if (facade.listenerCount("error")) facade.emit("error", error);
  };
  let closed = false;
  let limited = false;
  let passTimer: NodeJS.Timeout | undefined;
  let passAt = 0;
  /** After trouble the check runs soon, then less often while the trouble goes on. */
  let soon = Math.min(1000, degradedMs);
  // Half the queue in one go: the kernel may have dropped the rest, and Node never says.
  const burstLimit = Math.max(2, Math.floor((o.queue ?? queueSize()) / 2));
  let burst = 0;
  const counted = () => {
    if (burst++ === 0)
      setImmediate(() => {
        burst = 0;
      });
    if (burst === burstLimit) {
      o.problem?.("overflow");
      onEvent(null);
      // Events naming new folders may have been lost with the rest: their watches are added.
      trouble();
    }
  };
  /** Run the check in `ms`, or sooner if it is already due sooner. */
  const passIn = (ms: number) => {
    if (closed) return;
    const at = Date.now() + ms;
    if (passTimer && passAt <= at) return;
    if (passTimer) clearTimeout(passTimer);
    passAt = at;
    passTimer = setTimeout(pass, ms);
    passTimer.unref();
  };
  const trouble = () => {
    passIn(soon);
    soon = Math.min(soon * 2, degradedMs);
  };
  const drop = (rel: string) => {
    for (const [k, x] of watchers)
      if (k === rel || k.startsWith(`${rel}/`)) {
        x.w.close();
        watchers.delete(k);
      }
  };
  /**
   * Bring one folder's watch in line with what is there now: dropped when it is gone, no folder, or
   * another folder than the one watched; watched (with all in it) when it is a folder not watched.
   */
  const refresh = (rel: string) => {
    const st = realFolder(root, rel);
    const had = watchers.get(rel);
    if (had && (!st || st.ino !== had.ino || st.dev !== had.dev)) drop(rel);
    if (st && !watchers.has(rel)) scan(rel);
  };
  const add = (rel: string): boolean => {
    if (closed || watchers.has(rel)) return false;
    let w: FSWatcher;
    try {
      w = watchFn(rel ? join(root, rel) : root, (_event, name) => {
        counted();
        // A watch dropped since: its folder has been watched again, or is gone.
        const mine = watchers.get(rel);
        if (mine?.w !== w) return;
        mine.heard = true;
        if (!name) return onEvent(null);
        const n = String(name);
        const child = rel ? `${rel}/${n}` : n;
        // inotify names a folder's own deletion or move by the folder's own name, as it would a
        // child of that name, and a folder made again at once may have the old one's inode number.
        // So an event of that name renews the folder's watches, and what changed under it is read.
        if (n === basename(rel || root)) {
          if (!rel) {
            const st = realFolder(root, "");
            // The vault's own folder gone or replaced: the whole watcher starts again.
            if (!st || st.ino !== mine.ino || st.dev !== mine.dev)
              return void fail(new Error("The vault's folder changed."));
          } else {
            drop(rel);
            refresh(rel);
            return onEvent(rel);
          }
        }
        if (HIDDEN(child)) return;
        refresh(child);
        onEvent(child);
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOSPC") {
        // Past the limit: what is watched stays watched; said once, the vault checked once, and
        // the folders not watched are checked by the regular check until they can be.
        if (!limited) {
          limited = true;
          o.problem?.("limit");
          onEvent(null);
          trouble();
        }
        return false;
      }
      // Gone, unreadable or no longer a folder: nothing to watch.
      return false;
    }
    const st = realFolder(root, rel);
    if (!st) {
      w.close();
      return false;
    }
    w.on("error", () => {
      if (watchers.get(rel)?.w !== w) return;
      // The vault's own folder's watch is the whole watcher's: started again, with a pause.
      if (!rel) return void fail(new Error("The vault's folder's watch failed."));
      drop(rel);
      trouble();
    });
    watchers.set(rel, { w, dev: st.dev, ino: st.ino, heard: false });
    return true;
  };
  /** Watch a folder and every folder in it: each watch begins before the folder is read. */
  const scan = (rel: string) => {
    if (closed || watchers.has(rel)) return;
    // Past the limit a folder is not watched, but what is in it is still known, for the check.
    add(rel);
    const st = realFolder(root, rel);
    if (!st) return;
    const subs = foldersIn(root, rel);
    if (!subs) {
      // Not readable for now (too many files open, say): read again by the check, soon.
      seen.set(rel, { dev: st.dev, ino: st.ino, mtimeMs: Number.NaN, subs: [] });
      trouble();
      return;
    }
    seen.set(rel, { dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, subs });
    for (const sub of subs) scan(sub);
  };
  /**
   * Bring every watch in line with the folders that are there. A folder is read only when it is
   * new, another folder than before, or its time changed (something was added, removed or renamed
   * in it); otherwise the folders it had last time are taken as they were.
   */
  const pass = () => {
    passTimer = undefined;
    if (closed) return;
    const next = new Map<string, { dev: number; ino: number; mtimeMs: number; subs: string[] }>();
    /** Folders whose own files the index reads again, and folders gone whose files it had. */
    const shallow: string[] = [];
    const deep: string[] = [];
    let unwatched = false;
    let degraded = false;
    const walk = (rel: string) => {
      const st = realFolder(root, rel);
      if (!st) return;
      const was = seen.get(rel);
      const same = !!was && was.dev === st.dev && was.ino === st.ino;
      const changed = !same || was.mtimeMs !== st.mtimeMs;
      const read = same && !changed ? was.subs : foldersIn(root, rel);
      // A folder that could not be read keeps the folders it had, never an empty list: it is
      // marked to be read again (a time no folder has), and the check comes back soon.
      const subs = read ?? (same ? was.subs : []);
      if (!read) degraded = true;
      next.set(rel, { dev: st.dev, ino: st.ino, mtimeMs: read ? st.mtimeMs : Number.NaN, subs });
      const w = watchers.get(rel);
      // Another folder than the one watched, or one that changed while its watch heard nothing:
      // a dead watch (a folder made again with the old inode number). Renewed, not trusted.
      if (w && (w.dev !== st.dev || w.ino !== st.ino || (changed && !w.heard))) drop(rel);
      const watched = watchers.has(rel) || add(rel);
      if (!watched) unwatched = true;
      // Changed, not watched, or watched afresh: what is directly in it is read again.
      if (changed || !watched || watchers.get(rel) !== w) shallow.push(rel);
      for (const sub of subs) walk(sub);
    };
    walk("");
    for (const k of [...watchers.keys()])
      if (!next.has(k)) {
        drop(k);
        deep.push(k);
      }
    for (const k of seen.keys()) if (!next.has(k) && !deep.includes(k)) deep.push(k);
    for (const x of watchers.values()) x.heard = false;
    seen = next;
    if (!next.has("")) {
      // The vault's own folder is gone or no longer a folder: the whole watcher starts again.
      fail(new Error("The vault's folder is gone."));
      return;
    }
    // Told a folder at a time, giving way between them, so a long list never holds the server up.
    const tell = [
      ...deep
        .filter((d) => !deep.some((e) => e !== d && d.startsWith(`${e}/`)))
        .map((f) => () => onEvent(f)),
      ...shallow.map((f) => () => onEvent(f, { shallow: true })),
    ];
    const step = () => {
      if (closed) return;
      const next = tell.shift();
      if (!next) return;
      next();
      setImmediate(step);
    };
    step();
    if (degraded) trouble();
    else if (unwatched) passIn(degradedMs);
    else {
      soon = Math.min(1000, degradedMs);
      passIn(healthyMs);
    }
  };
  const top = statSync(root);
  scan("");
  if (!watchers.has("") && !limited) throw new Error("The vault's folder could not be watched.");
  if (!seen.has("")) seen.set("", { dev: top.dev, ino: top.ino, mtimeMs: top.mtimeMs, subs: [] });
  passIn(limited ? soon : healthyMs);
  facade.close = () => {
    closed = true;
    if (passTimer) clearTimeout(passTimer);
    for (const x of watchers.values()) x.w.close();
    watchers.clear();
  };
  return facade;
}

/** What a job may report besides success: paths the index could not read this time. */
export interface JobResult {
  failed?: string[];
}

/**
 * The most outside paths one job takes when none can be a move's half: about half a second of
 * reading at 100,000 notes (docs/save-wait-step3-plan.md, Part C).
 */
export const OUTSIDE_JOB_SIZE = 200;

/**
 * How long one outside job should take, ms, when the scheduler sizes them by time: a save waits for
 * at most the job running when it came (docs/save-wait-step3-plan.md, Part C3).
 */
export const OUTSIDE_JOB_MS = 300;

/** The fewest paths an outside job sized by time takes, so a slow vault still moves on. */
export const OUTSIDE_JOB_MIN = 10;

/**
 * The outside paths waiting, in the order they came, with their kinds counted as they come and go,
 * so a job is chosen without looking at the whole set (Part C: a checkout of 30,000 files would
 * otherwise cost the main thread millions of lookups over its jobs). A rewritten path whose name
 * matches a new one's, as the systems that ignore case see it, counts as gone: a case-only rename.
 */
class Outside {
  readonly #map = new Map<string, Entry>();
  #gone = 0;
  #new = 0;
  /** Each name key, with how many new (or rewritten) paths have it. */
  readonly #newKeys = new Map<string, number>();
  readonly #rewrittenKeys = new Map<string, number>();
  /** Keys held by both a new and a rewritten path. */
  #overlap = 0;
  /** A new or unsure path has come in since every rewritten path was last looked at. */
  #fresh = false;

  get size(): number {
    return this.#map.size;
  }
  /** How many waiting paths may be a move's old half: gone, or unsure. */
  get goneWaiting(): number {
    return this.#gone;
  }
  get(p: string): Entry | undefined {
    return this.#map.get(p);
  }
  has(p: string): boolean {
    return this.#map.has(p);
  }
  values(): IterableIterator<Entry> {
    return this.#map.values();
  }
  entries(): IterableIterator<[string, Entry]> {
    return this.#map.entries();
  }
  /** Put or replace a path's entry; a path told again keeps its place. */
  set(p: string, e: Entry) {
    const was = this.#map.get(p);
    if (was) this.#count(p, was, -1);
    this.#map.set(p, e);
    this.#count(p, e, 1);
  }
  delete(p: string) {
    const was = this.#map.get(p);
    if (!was) return;
    this.#map.delete(p);
    this.#count(p, was, -1);
  }

  #count(p: string, e: Entry, by: 1 | -1) {
    const kind = e.kind ?? "new";
    if (kind === "gone") {
      this.#gone += by;
      return;
    }
    // A path that could not be looked up may be either half of a move: counted as both.
    if (kind === "unsure") this.#gone += by;
    const key = clashKey(p);
    if (kind === "new" || kind === "unsure") {
      this.#new += by;
      this.#bump(this.#newKeys, this.#rewrittenKeys, key, by);
    } else this.#bump(this.#rewrittenKeys, this.#newKeys, key, by);
  }
  #bump(mine: Map<string, number>, other: Map<string, number>, key: string, by: 1 | -1) {
    const before = mine.get(key) ?? 0;
    const after = before + by;
    if (after > 0) mine.set(key, after);
    else mine.delete(key);
    if (other.has(key)) {
      if (before === 0 && after > 0) this.#overlap++;
      else if (before > 0 && after === 0) this.#overlap--;
    }
  }

  #kindOf(p: string, e: Entry): Kind {
    if (e.kind === "rewritten" && this.#overlap > 0 && this.#newKeys.has(clashKey(p)))
      return "gone";
    return e.kind ?? "new";
  }

  /**
   * The next outside job, taken out of the set. Rewritten paths, and gone or new ones with no
   * partner of the other kind waiting, go at most `size` at a time, so a save waits for one such
   * job at most. Gone and new paths waiting together may be moves: all of them go in one job, as
   * before (a found move cannot be held safely across calls), when the first waiting path is one.
   *
   * A path sorted rewritten may have been renamed since, its own event sorted before the rename was
   * done (Codex), and a move's new names may come before its old ones are told again. So while new
   * paths wait, the rewritten paths chosen are looked at again with `recheck`, and if a new path has
   * come since the last look, or a chosen one turns out gone, every rewritten path waiting is looked
   * at once (a stat each) before the job is chosen, at most twice a take, never in a loop (Codex
   * recheck): a move's old names are never left out of the job that reads its new ones.
   */
  take(size: number, recheck: (p: string) => Kind): [string, Entry][] {
    if (this.#fresh && this.#new > 0 && (this.#gone > 0 || this.#overlap > 0))
      this.#recheckAll(recheck);
    let out = this.#choose(size);
    if (this.#new > 0) {
      let changed = false;
      for (const [p, e] of out)
        if (e.kind === "rewritten") {
          const now = recheck(p);
          if (now !== "rewritten") {
            this.set(p, { ...e, kind: now });
            changed = true;
          }
        }
      if (changed) {
        this.#recheckAll(recheck);
        out = this.#choose(size);
      }
    }
    for (const [p] of out) this.delete(p);
    return out;
  }

  /** A new (or unsure) path has come in: the next take that may hold a move looks at every rewritten path. */
  fresh() {
    this.#fresh = true;
  }

  #recheckAll(recheck: (p: string) => Kind) {
    this.#fresh = false;
    for (const [p, e] of this.#map)
      if (e.kind === "rewritten") {
        const now = recheck(p);
        if (now !== "rewritten") this.set(p, { ...e, kind: now });
      }
  }

  #choose(size: number): [string, Entry][] {
    const out: [string, Entry][] = [];
    if (this.#new === 0 || (this.#gone === 0 && this.#overlap === 0)) {
      for (const x of this.#map) {
        out.push(x);
        if (out.length >= size) break;
      }
    } else {
      const first = this.#map.entries().next().value as [string, Entry];
      const moves = this.#kindOf(...first) !== "rewritten";
      for (const x of this.#map) {
        if ((this.#kindOf(...x) !== "rewritten") !== moves) continue;
        out.push(x);
        if (!moves && out.length >= size) break;
      }
    }
    return out;
  }
}

/** The key a whole check's tries are counted under. */
const ALL = "\u0000all";

/**
 * A waiting change to a path, and whether Pompom wrote it: `seq` is its earliest change, which sets the order and what the waits
 * cover; `last` is its latest own change (0 if none), which a failure is recorded against, so a
 * failed second write is never taken for an older one (Codex, 16 November 2026).
 */
type Entry = { seq: number; own: boolean; last: number; kind?: Kind | undefined };
/**
 * What an outside path is, sorted as it comes in (docs/save-wait-step3-plan.md, Part C): known and
 * on the disk in exactly that spelling (rewritten), not on the disk in it (gone: a known note's old
 * name, or a vanished folder that may have held some), or not known and there (new); unsure when
 * the lookup failed, which may be either half of a move. Rewritten paths are taken in jobs of a
 * bounded size; gone and new ones waiting together may be moves, found within one call, so they go
 * in one job.
 */
type Kind = "rewritten" | "gone" | "new" | "unsure";
type Job = {
  job: string[] | "all";
  min: number;
  ownMin: number;
  /** The own paths it carries, each with the number of its latest own change. */
  own: Map<string, number>;
};
type Waiter = {
  /** Every change numbered up to this is to have run; Infinity: until none is waiting at all. */
  target: number;
  ownOnly: boolean;
  /** For the Private rule's waits: false while any path whose job threw has not been read since. */
  strict: boolean;
  /** For the page's wait: false if an own change numbered after this failed and is not read since. */
  since: number | undefined;
  /** For the page's wait: the paths its request wrote, when known; only their failures count. */
  paths: Set<string> | undefined;
  ok: boolean;
  resolve: (ok: boolean) => void;
};

/**
 * Runs indexing jobs one at a time and merges whatever arrives meanwhile into a single next job, with
 * "all" taking over from individual paths, so a burst of saves never builds a queue.
 *
 * Pompom's own writes to notes the index knows go first, in a job of their own, but overtake at most
 * one outside job in a row, so a bulk write through Pompom cannot hold back other programs' changes
 * (docs/save-wait-plan.md, step 2). An own write with a path the index does not know yet goes with the
 * outside changes, so a whole check or a move's gone partner is read beside it, as before.
 *
 * Waits: `caughtUp()` for every change added before the call, however many arrive after (step 1);
 * `ownCaughtUp()` for Pompom's own changes added before the call; `ownIdle()` until no own change
 * waits at all; `idle()` until nothing waits at all.
 */
export class ChangeScheduler {
  #running = false;
  #checkingAll = false;
  #seq = 0;
  /** Own changes to notes the index knows. */
  #own = new Map<string, Entry>();
  /** The watcher's changes, and own changes to paths the index does not know. */
  #outside = new Outside();
  /** A whole check waiting, with the number of the first change asking for it. */
  #all: number | undefined;
  #current: Job | undefined;
  /**
   * An own job running beside a whole check (Part D): the host reads it between two of the check's
   * slices, so a save waits for one slice, not the whole check. One at a time.
   */
  #side: { job: Job; done: Promise<void> } | undefined;
  /** Paths whose own job beside a whole check failed: that check's end does not clear them. */
  readonly #failedBeside = new Set<string>();
  /** How many gone or unsure paths the whole check running took with it. */
  #checkTookGone = 0;
  #lastWasOwn = false;
  /** Paths whose job threw, until a job reads them without one; "all" when a whole check threw. */
  readonly #failed = new Set<string>();
  #failedAll = false;
  /** Own paths whose job threw, with the number of the own change, until a job reads them. */
  readonly #failedOwn = new Map<string, number>();
  /** How many times in a row each path has failed, so one that keeps failing is tried less often. */
  readonly #tries = new Map<string, number>();
  /** Retries waiting for their time, one per path (or the whole check), and the one timer for them. */
  readonly #later = new Map<string, { due: number; own: boolean }>();
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  readonly #waiters: Waiter[] = [];
  /** A job; it may resolve with a `JobResult`. */
  readonly #run: (job: string[] | "all") => Promise<unknown>;
  readonly #known: (path: string) => boolean;
  readonly #exists: (path: string) => boolean;
  readonly #spelt: (path: string) => string | undefined;
  readonly #jobSize: number;
  readonly #jobMs: number | undefined;
  readonly #clock: () => number;
  /** What one path of the last outside jobs cost, ms, averaged; undefined until one has run. */
  #perPath: number | undefined;
  readonly #retryMs: number;

  constructor(
    run: (job: string[] | "all") => Promise<unknown>,
    options: {
      known?: (path: string) => boolean;
      /** Whether a path is on the disk: an own job hands a gone one to the outside changes. */
      exists?: (path: string) => boolean;
      /**
       * The path as the disk spells it, or undefined when it is not there: on a disk that ignores
       * case a file renamed by case alone is still found by its old name, which is then gone.
       */
      spelt?: (path: string) => string | undefined;
      /** The most outside paths one job takes, where none of them can be a move's half. */
      jobSize?: number;
      /**
       * How long an outside job should take, ms: each job's size then follows what a path cost in the
       * last ones, between OUTSIDE_JOB_MIN and `jobSize` (Part C3). Without it every job is `jobSize`.
       */
      jobMs?: number;
      /** The clock jobs are timed by; tests give their own. */
      clock?: () => number;
      retryMs?: number;
    } = {},
  ) {
    this.#run = run;
    this.#known = options.known ?? (() => false);
    this.#exists = options.exists ?? (() => true);
    this.#spelt = options.spelt ?? ((p) => (this.#exists(p) ? p : undefined));
    this.#jobSize = options.jobSize ?? OUTSIDE_JOB_SIZE;
    this.#jobMs = options.jobMs;
    this.#clock = options.clock ?? (() => performance.now());
    this.#retryMs = options.retryMs ?? 60_000;
  }

  /** Whether a job that threw has paths not read since: the index may hold rows older than the files. */
  get failing(): boolean {
    return this.#failedAll || this.#failed.size > 0;
  }

  /** Whether the job running now is a check of the whole vault. */
  get checkingAll(): boolean {
    return this.#checkingAll;
  }

  /** The number of the latest change: give it to `ownCaughtUp()` to hear of failures of changes after it. */
  mark(): number {
    return this.#seq;
  }

  /** Resolves once every change added so far has been run, including those that arrive meanwhile. */
  idle(): Promise<void> {
    return this.#wait(Number.POSITIVE_INFINITY, false, false, undefined).then(() => undefined);
  }

  /**
   * Resolves once every change added before the call has run, however many arrive after. False when
   * a job it covered failed, or a path whose job failed has not been read since.
   */
  caughtUp(): Promise<boolean> {
    return this.#wait(this.#seq, false, true, undefined);
  }

  /**
   * Resolves once every own change added before the call has run. False when a job it covered failed,
   * or, given `since` (from `mark()`), an own change after it failed and has not been read since.
   * Given `paths` (what the request wrote), only failures of those count, so another tab's failed
   * save does not refuse this one (Codex recheck).
   */
  ownCaughtUp(since?: number, paths?: Set<string>): Promise<boolean> {
    return this.#wait(this.#seq, true, false, since, paths);
  }

  /** Resolves once no own change waits or runs, including those made meanwhile; as `caughtUp()` for failures. */
  ownIdle(): Promise<boolean> {
    return this.#wait(Number.POSITIVE_INFINITY, true, true, undefined);
  }

  add(change: string[] | "all", from: "outside" | "own" = "outside") {
    if (this.#closed) return;
    const seq = ++this.#seq;
    if (change === "all") this.#all ??= seq;
    else {
      const own = from === "own";
      // A change with a path the index does not know (a note made, or a move's new name, which
      // comes with its old one) goes whole with the outside changes, so a move is read as one.
      // A lookup that fails sends it there too: never dropped (Codex).
      let first = false;
      try {
        // During a whole check (a first build above all), a note the index has not reached yet is no
        // move's half when it is there in exactly that spelling and no gone path waits: it runs
        // beside the check too, read between two slices (Part D).
        // Gone paths the check took count too: its begin may not have paired them yet (review).
        const beside =
          this.#checkingAll && this.#outside.goneWaiting === 0 && this.#checkTookGone === 0;
        // With a path not known, every path of the batch is to be there in exactly its spelling,
        // so no half of a move made by Pompom (an undo taking a known note to a new name) is split
        // from the other (Codex).
        first =
          own &&
          (change.every((p) => this.#known(p)) ||
            (beside && change.every((p) => this.#spelt(p) === p)));
      } catch {
        first = false;
      }
      const set = first ? this.#own : this.#outside;
      for (const p of change) {
        const was = set.get(p);
        // The earliest number stays: the change it stands for has not run yet. An outside path is
        // sorted again: it may have gone, or come back, since.
        const kind = first ? undefined : this.#sorted(p);
        set.set(
          p,
          was
            ? { seq: was.seq, own: was.own || own, last: own ? seq : was.last, kind }
            : { seq, own, last: own ? seq : 0, kind },
        );
      }
    }
    if (!this.#running) void this.#drain();
    else this.#beside();
  }

  /** Stops retries; jobs already asked for still run. */
  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#later.clear();
  }

  #wait(
    target: number,
    ownOnly: boolean,
    strict: boolean,
    since: number | undefined,
    paths?: Set<string>,
  ): Promise<boolean> {
    const w: Waiter = { target, ownOnly, strict, since, paths, ok: true, resolve: () => {} };
    if (this.#done(w)) return Promise.resolve(this.#answer(w));
    return new Promise((resolve) => {
      w.resolve = resolve;
      this.#waiters.push(w);
    });
  }

  #answer(w: Waiter): boolean {
    if (!w.ok || (w.strict && this.failing)) return false;
    if (w.since !== undefined)
      for (const [p, seq] of this.#failedOwn)
        if (seq > w.since && (!w.paths || w.paths.has(p))) return false;
    return true;
  }

  /** The lowest number still waiting or running, own changes only or all. */
  #lowest(ownOnly: boolean): number {
    let low = Number.POSITIVE_INFINITY;
    for (const job of [this.#current, this.#side?.job])
      if (job) low = Math.min(low, ownOnly ? job.ownMin : job.min);
    if (!ownOnly && this.#all !== undefined) low = Math.min(low, this.#all);
    for (const set of [this.#own, this.#outside])
      for (const e of set.values()) if (!ownOnly || e.own) low = Math.min(low, e.seq);
    return low;
  }

  #done(w: Waiter): boolean {
    const low = this.#lowest(w.ownOnly);
    return w.target === Number.POSITIVE_INFINITY
      ? low === Number.POSITIVE_INFINITY
      : low > w.target;
  }

  #wake() {
    for (let i = this.#waiters.length - 1; i >= 0; i--) {
      const w = this.#waiters[i] as Waiter;
      if (!this.#done(w)) continue;
      this.#waiters.splice(i, 1);
      w.resolve(this.#answer(w));
    }
  }

  /**
   * What an outside path is, looked at as it comes in. A name like a journal's staging folder is
   * sorted as any other: only the index, with the journal, knows whether it is one (Codex). A path
   * neither known nor there can be no move's new name: gone, so a folder deleted with its notes is
   * split like any deletion (Codex). A lookup that fails is unsure: either half of a move (Codex).
   */
  #sort(path: string): Kind {
    let there: boolean;
    try {
      there = this.#spelt(path) === path;
    } catch {
      return "unsure";
    }
    // Not there in this spelling: gone, whatever the index knows, so a failing index cannot turn a
    // deletion into one long job (Codex recheck).
    if (!there) return "gone";
    try {
      return this.#known(path) ? "rewritten" : "new";
    } catch {
      return "unsure";
    }
  }

  /** Sort an outside path, and say so to the set when it may be a move's new name. */
  #sorted(path: string): Kind {
    const kind = this.#sort(path);
    if (kind === "new" || kind === "unsure") this.#outside.fresh();
    return kind;
  }

  /** A path sorted rewritten, looked at again as its job is chosen: still there in its spelling? */
  #recheck = (path: string): Kind => {
    try {
      return this.#spelt(path) === path ? "rewritten" : "gone";
    } catch {
      return "unsure";
    }
  };

  /**
   * An own path gone from the disk may have been renamed by another program meanwhile: it goes
   * with the outside changes, where its new name can be paired with it. A stat that fails counts
   * as gone, the safe side.
   */
  #ownGone() {
    for (const [p, e] of this.#own) {
      let there = false;
      try {
        there = this.#exists(p);
      } catch {
        there = false;
      }
      if (there) continue;
      this.#own.delete(p);
      const was = this.#outside.get(p);
      // Known (own changes are to notes the index knows) and not on the disk: gone.
      this.#outside.set(
        p,
        was
          ? {
              seq: Math.min(was.seq, e.seq),
              own: true,
              last: Math.max(was.last, e.last),
              kind: "gone",
            }
          : { ...e, kind: "gone" },
      );
    }
  }

  /** The waiting own changes as one job. */
  #ownJob(): Job {
    const taken = [...this.#own];
    this.#own = new Map();
    return this.#job(
      taken.map(([p]) => p),
      taken,
    );
  }

  #job(job: string[] | "all", taken: [string, Entry][]): Job {
    let min = Number.POSITIVE_INFINITY;
    let ownMin = Number.POSITIVE_INFINITY;
    const own = new Map<string, number>();
    for (const [p, e] of taken) {
      min = Math.min(min, e.seq);
      if (e.own) {
        ownMin = Math.min(ownMin, e.seq);
        // A whole check may take one path from both sets: its latest own change counts (Codex recheck).
        own.set(p, Math.max(own.get(p) ?? 0, e.last));
      }
    }
    return { job, min, ownMin, own };
  }

  /**
   * While a whole check runs, waiting own changes run beside it, one job at a time (Part D): the
   * host reads them between two of its slices. Own paths gone from the disk wait for after it,
   * with the outside changes.
   */
  #beside() {
    if (this.#side || !this.#checkingAll || this.#own.size === 0) return;
    this.#ownGone();
    if (this.#own.size === 0) return;
    const job = this.#ownJob();
    const done = (async () => {
      let threw = false;
      let result: JobResult | undefined;
      try {
        const r = await this.#run(job.job);
        if (r && typeof r === "object") result = r as JobResult;
      } catch {
        threw = true;
      }
      this.#side = undefined;
      this.#ended(job, threw, result, true);
      this.#wake();
      this.#beside();
    })();
    this.#side = { job, done };
  }

  /** The next job: own first, but never twice in a row while outside work waits. */
  #take(): Job | undefined {
    this.#ownGone();
    const outsideWaiting = this.#all !== undefined || this.#outside.size > 0;
    let taken: [string, Entry][];
    let job: string[] | "all";
    if (this.#own.size > 0 && (!this.#lastWasOwn || !outsideWaiting)) {
      // An own batch names no journal staging path, so the index skips syncHeld for it: a held note
      // stays held until the next outside job or whole check, which is on the safe side.
      const next = this.#ownJob();
      this.#lastWasOwn = true;
      return next;
    } else if (this.#all !== undefined) {
      // A whole check reads every path, so it takes the outside changes waiting too. Own changes
      // stay in their set and run beside it (Part D), each answered once it is read.
      job = "all";
      this.#checkTookGone = this.#outside.goneWaiting;
      taken = [[ALL, { seq: this.#all, own: false, last: 0 }], ...this.#outside.entries()];
      this.#all = undefined;
      this.#outside = new Outside();
      this.#lastWasOwn = false;
    } else if (this.#outside.size > 0) {
      taken = this.#outside.take(this.#outsideSize(), this.#recheck);
      job = taken.map(([p]) => p);
      this.#lastWasOwn = false;
    } else return undefined;
    return this.#job(job, taken);
  }

  /** How many outside paths the next job takes: `jobSize`, or as many as fit in `jobMs` (Part C3). */
  #outsideSize(): number {
    if (this.#jobMs === undefined || this.#perPath === undefined) return this.#jobSize;
    const fit = Math.floor(this.#jobMs / Math.max(this.#perPath, 1e-6));
    return Math.max(Math.min(fit, this.#jobSize), Math.min(OUTSIDE_JOB_MIN, this.#jobSize));
  }

  async #drain() {
    this.#running = true;
    for (let next = this.#take(); next; next = this.#take()) {
      // An outside job is timed, so the next one is sized by what a path cost (Part C3).
      const timed = next.job !== "all" && !this.#lastWasOwn && next.job.length > 0;
      const started = timed ? this.#clock() : 0;
      this.#current = next;
      this.#checkingAll = next.job === "all";
      this.#beside();
      let threw = false;
      let result: JobResult | undefined;
      try {
        const r = await this.#run(next.job);
        if (r && typeof r === "object") result = r as JobResult;
      } catch {
        // The job logs its own failure; its paths are read again and the waits it covered say so.
        threw = true;
      }
      if (timed && !threw) {
        const per = (this.#clock() - started) / next.job.length;
        this.#perPath = this.#perPath === undefined ? per : (this.#perPath + per) / 2;
      }
      this.#checkingAll = false;
      this.#checkTookGone = 0;
      // An own job beside the check ends first, so the check's end knows what it failed.
      if (this.#side) await this.#side.done;
      this.#current = undefined;
      this.#ended(next, threw, result);
      this.#wake();
    }
    this.#running = false;
    this.#wake();
  }

  #ended(job: Job, threw: boolean, result: JobResult | undefined, beside = false) {
    // A failure beside a whole check is newer than that check's start: its end keeps it.
    if (beside) {
      const failed = threw ? job.own.keys() : (result?.failed ?? []);
      for (const p of failed) this.#failedBeside.add(p);
    }
    if (threw) {
      for (const w of this.#waiters)
        if ((w.ownOnly ? job.ownMin : job.min) <= w.target) {
          // A page's wait that knows its paths: a job holding none of them is not its failure.
          if (w.paths && ![...job.own.keys()].some((p) => w.paths?.has(p))) continue;
          w.ok = false;
        }
      if (job.job === "all") this.#failedAll = true;
      else for (const p of job.job) this.#failed.add(p);
      // The latest failed change of each path, so a request after an earlier failure hears of its own.
      for (const [p, seq] of job.own)
        this.#failedOwn.set(p, Math.max(seq, this.#failedOwn.get(p) ?? 0));
      this.#again(job.job === "all" ? [ALL] : job.job, new Set(job.own.keys()));
      return;
    }
    // Read without a fault: forgotten, except what the index could not read this time, which keeps
    // its count so a file that stays unreadable is tried less and less often (Codex).
    const unread = new Set(result?.failed ?? []);
    // An own write the index could not read is its wait's failure, as if its job threw, and stays
    // so until a job reads it; its retry keeps it as own (Codex, Part C review: before, the wait
    // answered good with the saved words not in the index).
    const unreadOwn = new Map([...job.own].filter(([p]) => unread.has(p)));
    if (unreadOwn.size > 0) {
      for (const w of this.#waiters)
        if (job.ownMin <= w.target) {
          if (w.paths && ![...unreadOwn.keys()].some((p) => w.paths?.has(p))) continue;
          w.ok = false;
        }
      for (const [p, seq] of unreadOwn) {
        this.#failed.add(p);
        this.#failedOwn.set(p, Math.max(seq, this.#failedOwn.get(p) ?? 0));
      }
    }
    const read = (k: string) => {
      if (unread.has(k)) return;
      if (job.job === "all" && this.#failedBeside.has(k)) return;
      this.#failed.delete(k);
      this.#failedOwn.delete(k);
      this.#tries.delete(k);
      this.#later.delete(k);
    };
    if (job.job === "all") {
      this.#failedAll = false;
      for (const k of [...this.#failed]) read(k);
      for (const k of [...this.#failedOwn.keys()]) read(k);
      for (const k of [...this.#tries.keys()]) read(k);
      for (const k of [...this.#later.keys()]) read(k);
      this.#failedBeside.clear();
    } else for (const p of job.job) read(p);
    // A note the index could not read this time (a file being written, an iCloud placeholder) is
    // read again without waiting for another change to it.
    if (unread.size) this.#again([...unread], new Set(unreadOwn.keys()));
  }

  /**
   * Queue failed paths again (ALL for a whole check): at once the first time, then after 1 s, 5 s,
   * and at most once a retry interval (a minute) after that, until a job reads them. One retry per
   * path waits at a time; a newer failure moves it.
   */
  #again(keys: string[], own: Set<string>) {
    if (this.#closed) return;
    const now = Date.now();
    const soon: string[] = [];
    for (const k of keys) {
      const n = this.#tries.get(k) ?? 0;
      this.#tries.set(k, n + 1);
      const delay = Math.min([0, 1000, 5000][n] ?? this.#retryMs, this.#retryMs);
      if (delay === 0) {
        this.#later.delete(k);
        soon.push(k);
      } else
        this.#later.set(k, {
          due: now + delay,
          own: own.has(k) || this.#later.get(k)?.own === true,
        });
    }
    if (soon.length) this.#requeue(soon, own);
    this.#arm();
  }

  /** One timer, for the earliest retry waiting. */
  #arm() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#closed || this.#later.size === 0) return;
    let due = Number.POSITIVE_INFINITY;
    for (const r of this.#later.values()) due = Math.min(due, r.due);
    this.#timer = setTimeout(() => this.#fire(), Math.max(0, due - Date.now()));
    this.#timer.unref?.();
  }

  #fire() {
    this.#timer = undefined;
    if (this.#closed) return;
    const now = Date.now();
    const keys: string[] = [];
    const own = new Set<string>();
    for (const [k, r] of this.#later)
      if (r.due <= now) {
        keys.push(k);
        if (r.own) own.add(k);
      }
    for (const k of keys) this.#later.delete(k);
    if (keys.length) this.#requeue(keys, own);
    this.#arm();
    if (keys.length && !this.#running) void this.#drain();
  }

  /** Back into the outside set with a fresh number, so waits already begun do not wait for the retry. */
  #requeue(keys: string[], own: Set<string>) {
    const seq = ++this.#seq;
    for (const k of keys) {
      if (k === ALL) {
        this.#all ??= seq;
        continue;
      }
      const was = this.#outside.get(k);
      // A path waiting already keeps its number, place and owner, but is sorted afresh (Codex).
      // It is not made own: a wait begun before the retry would then wait for its old place in the
      // queue; the failure is kept against the own write until a job reads the path (Codex recheck).
      this.#outside.set(
        k,
        was
          ? { ...was, kind: this.#sorted(k) }
          : { seq, own: own.has(k), last: own.has(k) ? seq : 0, kind: this.#sorted(k) },
      );
    }
  }
}
