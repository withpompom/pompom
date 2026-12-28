// The checker's side of reading a PDF (docs/capture-step4-plan.md, part A): it starts the text
// reader (pdf-text.ts) and the picture drawer (pdf-picture.ts) as processes of their own, owns
// every deadline, watches their memory from outside, reads their frames within limits, and keeps
// one PDF process running at a time across this process, every waiting PDF's first page before the
// rest of any. What it promises, and what it does not, is said in the plan: Node's limits are seat
// belts; on macOS the system's sandbox closes the network and writes.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inBackgroundBand } from "../../platform/low-priority.ts";
import { platform } from "../../platform/platform.ts";
import { isBundle } from "../../platform/shipped.ts";
import { FrameError, FrameReader } from "./frames.ts";
import { garbled, type Line } from "./lines.ts";

/** Limits, from the plan: per page, per PDF, restarts, memory and what a frame may hold. */
// The reader's version lives with the outcome (pdf-capture.ts), so the checker's worker can name it.
export { PDF_READER_VERSION } from "./pdf-capture.ts";

export const LIMITS = {
  pageMs: 10_000,
  openMs: 10_000,
  pdfMs: 100_000,
  pictureMs: 10_000,
  restarts: 3,
  pages: 500,
  rssBytes: 1024 * 1024 * 1024,
  heapMb: 512,
  frameBytes: 1024 * 1024,
  pictureFrameBytes: 64 * 1024 * 1024,
  totalBytes: 60 * 1024 * 1024,
  /** How long a first page may hold the lane before the next PDF's first page has its turn. */
  firstPageMs: 2_000,
};
export type Limits = typeof LIMITS;

/** One page as read: its lines, the text only the check reads, and how it went. */
export interface PdfPage {
  n: number;
  lines: Line[];
  check: string;
  /** Its links' addresses, checked as a clip's address is (a key in a query, a random part). */
  urls?: string[];
  /** Read; no text but something painted (scanned); letters the font hides; failed or too slow. */
  state: "read" | "scanned" | "garbled" | "failed";
}

/** What reading a PDF gives the checker. */
export interface PdfRead {
  /** The document could not be opened: locked, or not a PDF pdf.js can read. */
  failed?: "locked" | "unreadable";
  pages: number;
  title: string;
  /** Metadata, outline, labels, fields, actions, attachments' names: for the check only. */
  check: string;
  embedded: boolean;
  xfa: boolean;
  /** More text in the document's own parts (metadata, outline, fields) than is read: not read whole. */
  tooMuch?: boolean;
  read: PdfPage[];
  /** Pages never reached: past the 500th, or past the PDF's time. */
  unreached: number[];
  picture?: { png: Buffer; width: number; height: number } | undefined;
}

const here = dirname(fileURLToPath(import.meta.url));
const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
const req = createRequire(import.meta.url);

/** pdf.js's module, its package folder, and the canvas module with every folder it loads from. */
function places() {
  const pdfjsUrl = import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs");
  const pdfjsDir = realpathSync(fileURLToPath(new URL("../../", pdfjsUrl)));
  const canvasUrl = import.meta.resolve("@napi-rs/canvas");
  const canvasJson = req.resolve("@napi-rs/canvas/package.json");
  const canvasDirs = [realpathSync(dirname(canvasJson))];
  const suffix =
    platform().system === "linux" ? "-gnu" : platform().system === "win32" ? "-msvc" : "";
  try {
    const native = createRequire(canvasJson).resolve(
      `@napi-rs/canvas-${platform().system}-${process.arch}${suffix}/package.json`,
    );
    const nativeDir = realpathSync(dirname(native));
    canvasDirs.push(nativeDir);
    // Where the canvas package finds it, beside itself: a link there (pnpm's layout) is read by
    // Node by that name before it is followed, so that name must be allowed too.
    const link = join(dirname(canvasDirs[0] as string), basename(nativeDir));
    if (link !== nativeDir && existsSync(link)) canvasDirs.push(link);
  } catch {
    // No build for this platform: drawing fails, and the PDF has no picture.
  }
  return { pdfjsUrl, pdfjsDir, canvasUrl, canvasDirs };
}

/**
 * The folder holding the nearest package.json above this file: Node reads it to load the scripts.
 * In the bundle, its own lib/ folder, where the scripts are, and never a folder above the install.
 */
function packageRoot(): string {
  if (isBundle) return here;
  let dir = here;
  while (!existsSync(join(dir, "package.json"))) {
    const up = dirname(dir);
    if (up === dir) return here;
    dir = up;
  }
  return dir;
}

/** What every process needs to start and draw: the system's own libraries, data and fonts. */
const SYSTEM_READS = [
  "/System",
  "/usr/lib",
  "/usr/share",
  "/private/var/db/dyld",
  "/dev",
  "/Library/Fonts",
];

/**
 * A macOS sandbox profile: no network, no writes, no new processes, and no reads anywhere but the
 * system's own files and the places given (Codex, merge 1a: reads were refused only under the
 * folders people keep files in, so a vault elsewhere, under /opt or /Library, could be read by the
 * native drawing code, which Node's permissions do not cover). The folders above each place may
 * be looked at (their own facts, never what is in them): Node finds its script's real path by
 * looking at every folder on the way, and stops at the first it cannot.
 */
export function sandboxProfile(reads: string[]): string {
  const q = (s: string) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const above = new Set<string>();
  for (const r of reads) for (let d = dirname(r); d !== dirname(d); d = dirname(d)) above.add(d);
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny process-fork)",
    '(deny file-write* (require-not (literal "/dev/null")))',
    "(deny file-read*)",
    `(allow file-read* (literal "/") ${SYSTEM_READS.map((r) => `(subpath ${q(r)})`).join(" ")})`,
    ...(above.size
      ? [`(allow file-read-metadata ${[...above].map((d) => `(literal ${q(d)})`).join(" ")})`]
      : []),
    `(allow file-read* ${reads.map((r) => `(subpath ${q(r)})`).join(" ")})`,
    `(deny process-exec* (require-not (literal ${q(process.execPath)})))`,
  ].join("\n");
}

/** Whether this computer gives the PDF processes a system sandbox (Settings says which). */
export const systemSandbox = (): boolean =>
  platform().system === "darwin" && existsSync("/usr/bin/sandbox-exec");

/** How one process is started: the command, its arguments, and its environment (empty). */
export function launch(
  script: "pdf-text" | "pdf-picture",
  args: string[],
  pdf: string,
  o: { heapMb?: number; cpuSeconds?: number } = {},
): { command: string; args: string[] } {
  const p = places();
  const drawing = script === "pdf-picture";
  return launchWalled(join(here, `${script}.${ext}`), {
    reads: [p.pdfjsDir, pdf, ...(drawing ? p.canvasDirs : [])],
    addons: drawing,
    // As when the whole server was (docs/heavy-work-priority-plan.md).
    background: true,
    args: [...(drawing ? [p.pdfjsUrl, p.canvasUrl] : [p.pdfjsUrl]), ...args],
    heapMb: o.heapMb ?? LIMITS.heapMb,
    cpuSeconds: o.cpuSeconds ?? cpuFor(LIMITS.pdfMs),
  });
}

/**
 * How one of Pompom's own scripts is started in a process that reads only its own code and the
 * places given (`reads`), under the guard, Node's permissions and, on a Mac, the system's sandbox:
 * the PDF processes, and the clipper's page reader (capture/extract.ts).
 */
export function launchWalled(
  script: string,
  o: {
    reads: string[];
    args: string[];
    heapMb: number;
    cpuSeconds: number;
    addons?: boolean;
    /** In the Mac's background band: for work no one is waiting for. */
    background?: boolean;
  },
): { command: string; args: string[] } {
  const root = packageRoot();
  const reads = [root, ...o.reads];
  const node = [
    `--max-old-space-size=${o.heapMb}`,
    "--disallow-code-generation-from-strings",
    "--permission",
    ...reads.map((r) => `--allow-fs-read=${r}`),
    ...(o.addons ? ["--allow-addons"] : []),
    // A file address, never a path: on Windows Node takes "C:\..." as an address with the scheme
    // "c:" and refuses it, so every PDF there was unreadable (the bundle's smoke on the Windows 11 test machine).
    "--import",
    pathToFileURL(join(here, `guard.${ext}`)).href,
    script,
    ...o.args,
  ];
  const band = o.background ? inBackgroundBand : (how: { command: string; args: string[] }) => how;
  if (!systemSandbox())
    return withCpuLimit(band({ command: process.execPath, args: node }), o.cpuSeconds);
  // Node's own folder only: one above it may be the whole home folder (Node at ~/bin/node).
  const sandboxReads = [...reads, dirname(process.execPath)];
  return withCpuLimit(
    band({
      command: "/usr/bin/sandbox-exec",
      args: ["-p", sandboxProfile(sandboxReads), process.execPath, ...node],
    }),
    o.cpuSeconds,
  );
}

/** Seconds of processor time a PDF process has beyond its own time, before the system ends it. */
const CPU_SPARE_S = 5;

/**
 * The processor time a PDF process may use for `ms` of its own time. The system counts every
 * thread (the collector, the compiler) together, so a busy read can use more than its wall time;
 * three times it, and a few seconds, ends only one left running on.
 */
export const cpuFor = (ms: number): number => Math.ceil((3 * Math.max(0, ms)) / 1000) + CPU_SPARE_S;

/**
 * A process given a limit on its processor time by the system (`ulimit -t`, macOS and Linux), so a
 * PDF process left behind by a checker that was killed outright (kill -9, a crash) cannot run on:
 * one spinning in a loop is ended by the system once its time is spent, and an idle one ends itself
 * when its parent goes (guard.ts). Windows has no such limit here: its PDF processes are ended by
 * the checker and by their own watch on their parent only (said in the plan).
 */
export function withCpuLimit(
  how: { command: string; args: string[] },
  seconds: number,
): { command: string; args: string[] } {
  if (platform().system === "win32" || !existsSync("/bin/sh")) return how;
  const s = String(Math.max(1, Math.ceil(seconds)));
  return {
    command: "/bin/sh",
    args: ["-c", 'ulimit -t "$0" || exit 1; exec "$@"', s, how.command, ...how.args],
  };
}

/** A process's resident memory in bytes, measured from outside; null where it cannot be. */
export function residentBytes(pid: number): Promise<number | null> {
  if (platform().system === "linux") {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const kb = /VmRSS:\s+(\d+)/.exec(status)?.[1];
      return Promise.resolve(kb ? Number(kb) * 1024 : null);
    } catch {
      return Promise.resolve(null);
    }
  }
  if (platform().system === "darwin")
    return new Promise((resolve) =>
      execFile("/bin/ps", ["-o", "rss=", "-p", String(pid)], (err, out) => {
        const kb = Number(out.trim());
        resolve(err || !Number.isFinite(kb) || kb <= 0 ? null : kb * 1024);
      }),
    );
  // Windows: the heap limit only; the plan says the 1 GB is best effort there.
  return Promise.resolve(null);
}

/** The processes started and not yet ended: every one is ended when its run ends, however. */
const running = new Set<ChildProcess>();
process.once("exit", () => {
  for (const c of running) c.kill("SIGKILL");
});

type Ended = "end" | "time" | "memory" | "frames" | "crash" | "stopped";

/**
 * Run one process and hand each frame to `onFrame`. It ends when the process ends, a deadline
 * passes (`deadline()` is asked again after every frame), memory passes the limit, the frames break
 * a limit, or `stop()` says so after a frame. The process is always ended before this resolves.
 */
export function run(
  how: { command: string; args: string[] },
  o: {
    /** What the process is given on its input; none for a PDF process, which is given a path. */
    input?: Buffer;
    frameBytes: number;
    totalBytes: number;
    deadline: () => number;
    onFrame: (f: Record<string, unknown>) => void;
    stop?: () => boolean;
    rssBytes: number;
    signal?: AbortSignal | undefined;
  },
): Promise<Ended> {
  return new Promise((resolve) => {
    // Stopped while it waited for the lane: no process is started at all.
    if (o.signal?.aborted) {
      resolve("stopped");
      return;
    }
    const child = spawn(how.command, how.args, {
      stdio: [o.input ? "pipe" : "ignore", "pipe", "ignore"],
      // Nothing of the server's own: only the memory limit, which the guard holds from inside.
      env: { POMPOM_PDF_RSS: String(o.rssBytes) },
      windowsHide: true,
    });
    running.add(child);
    // A process gone before it read its input: its end is what says so, never a broken pipe here.
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input);
    const reader = new FrameReader(o.frameBytes, o.totalBytes);
    let ended: Ended | null = null;
    const end = (why: Ended) => {
      if (ended) return;
      ended = why;
      clearTimeout(timer);
      clearInterval(watch);
      o.signal?.removeEventListener("abort", abort);
      child.kill("SIGKILL");
      running.delete(child);
      resolve(why);
    };
    const abort = () => end("stopped");
    o.signal?.addEventListener("abort", abort);
    let timer = setTimeout(() => end("time"), Math.max(0, o.deadline() - Date.now()));
    const watch = setInterval(() => {
      if (child.pid === undefined) return;
      void residentBytes(child.pid).then((b) => {
        if (b !== null && b > o.rssBytes) end("memory");
      });
    }, 200);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (ended) return;
      let frames: unknown[];
      try {
        frames = reader.push(chunk);
      } catch (e) {
        if (e instanceof FrameError) return end("frames");
        throw e;
      }
      for (const f of frames) {
        if (ended) return;
        if (!f || typeof f !== "object" || Array.isArray(f)) return end("frames");
        o.onFrame(f as Record<string, unknown>);
        clearTimeout(timer);
        timer = setTimeout(() => end("time"), Math.max(0, o.deadline() - Date.now()));
        if (o.stop?.()) return end("stopped");
      }
    });
    child.on("error", () => end("crash"));
    // Only a reader that finished its work exits 0; one ended by its own memory guard exits 3, and
    // any other exit (a crash, the processor limit's signal) is a crash: never taken as finished.
    child.on("close", (code) =>
      end(reader.unfinished ? "frames" : code === 0 ? "end" : code === 3 ? "memory" : "crash"),
    );
  });
}

/** One process at a time across this process; a first page waits ahead of any later page. */
class Lane {
  #busy = false;
  #high: (() => void)[] = [];
  #low: (() => void)[] = [];

  /** Whether a first page is waiting: a reader on later pages gives way after its page. */
  get firstWaiting(): boolean {
    return this.#high.length > 0;
  }

  /**
   * Run `job` with the lane. Stopped while it waits (`signal`), it gives up its place and runs
   * without the lane: a stopped job starts no process (`run`), so it ends at once.
   */
  async run<T>(first: boolean, job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#busy) {
      const list = first ? this.#high : this.#low;
      const got = await new Promise<boolean>((go) => {
        if (signal?.aborted) return go(false);
        const stop = () => {
          const i = list.indexOf(take);
          if (i >= 0) list.splice(i, 1);
          go(false);
        };
        const take = () => {
          signal?.removeEventListener("abort", stop);
          go(true);
        };
        list.push(take);
        signal?.addEventListener("abort", stop, { once: true });
      });
      if (!got) return job();
    }
    this.#busy = true;
    try {
      return await job();
    } finally {
      const next = this.#high.shift() ?? this.#low.shift();
      if (next) next();
      else this.#busy = false;
    }
  }
}

/** Exported for tests only. */
export { Lane };

const lane = new Lane();

const str = (v: unknown, most = 2_000_000) => (typeof v === "string" ? v.slice(0, most) : "");

/** A page frame's lines, checked: text, place and size, nothing else. */
/** Characters a note's text never holds: C0 controls but tab, DEL, C1, and Unicode's separators. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it removes.
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]/g;

/** A page frame's lines, or null when they are not lines: that page is then not read. */
export function linesFrom(v: unknown): Line[] | null {
  if (!Array.isArray(v) || v.length > 5_000) return null;
  const out: Line[] = [];
  for (const l of v) {
    if (!l || typeof l !== "object") return null;
    const { text, y, size } = l as Record<string, unknown>;
    if (typeof text !== "string" || typeof y !== "number" || typeof size !== "number") return null;
    // Control characters (a NUL, a line or paragraph separator) never reach a note's file.
    out.push({ text: text.slice(0, 400_000).replace(CONTROLS, " "), y, size });
  }
  return out;
}

/**
 * Read a PDF: its first page (with the document's facts and its picture) at a first page's
 * priority, then the rest at a later page's, giving way after each page to any PDF's first page.
 * `onFirst` hears the first page as soon as it is read, for the card, and `onPage` each page as it
 * is read, for "Reading page 12 of 240…". Never throws for what is in
 * the PDF: what could not be read is said in the answer.
 */
export async function readPdf(
  given: string,
  o: {
    limits?: Partial<Limits>;
    picture?: boolean;
    onFirst?: (r: PdfRead) => void;
    /** Each page as it is read, with the page count the PDF gives (at most the pages read). */
    onPage?: (page: number, of: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<PdfRead> {
  const L = { ...LIMITS, ...o.limits };
  const result: PdfRead = {
    pages: 0,
    title: "",
    check: "",
    embedded: false,
    xfa: false,
    read: [],
    unreached: [],
  };
  // The sandbox and Node's permissions judge the real path (/var is /private/var on macOS).
  let pdf: string;
  try {
    pdf = realpathSync(given);
  } catch {
    result.failed = "unreadable";
    return result;
  }
  let spent = 0;
  let restarts = 0;
  let total = 0;
  const pageByN = new Map<number, PdfPage>();

  /** Read pages from `from` to `to`; how it ended and the last page done. */
  const textRun = (from: number, to: number, first: boolean) =>
    lane.run(
      first,
      async () => {
        const started = Date.now();
        const budgetEnd = started + Math.max(0, L.pdfMs - spent);
        let pageStarted = started;
        let last = from - 1;
        let opened = false;
        const how = launch("pdf-text", [pdf, String(from), String(to)], pdf, {
          heapMb: L.heapMb,
          cpuSeconds: cpuFor(budgetEnd - started),
        });
        const ended = await run(how, {
          frameBytes: L.frameBytes,
          totalBytes: Math.max(0, L.totalBytes - total),
          rssBytes: L.rssBytes,
          signal: o.signal,
          // A first page holds the lane at most its own short time; read later, it has a page's.
          deadline: () =>
            Math.min(
              budgetEnd,
              pageStarted + (first ? L.firstPageMs : L.pageMs) + (opened ? 0 : L.openMs),
            ),
          stop: () => !first && lane.firstWaiting,
          onFrame: (f) => {
            pageStarted = Date.now();
            if (f.k === "fail") result.failed = f.reason === "locked" ? "locked" : "unreadable";
            else if (f.k === "doc") {
              opened = true;
              result.pages = Math.max(0, Math.min(Number(f.pages) || 0, 1_000_000));
              result.title = str(f.title, 500);
              result.check = str(f.check);
              result.embedded = f.embedded === true;
              result.xfa = f.xfa === true;
              if (f.cut === true) result.tooMuch = true;
            } else if (f.k === "page") {
              opened = true;
              if (f.embedded === true) result.embedded = true;
              const n = Number(f.n);
              if (!Number.isInteger(n) || n !== last + 1) return;
              last = n;
              // A frame whose lines are not lines (a process gone wrong) reads as a page not read,
              // never as an empty page read in full.
              const given = linesFrom(f.lines);
              const lines = given ?? [];
              const check = str(f.check);
              total += check.length + lines.reduce((s, l) => s + l.text.length, 0);
              const text = lines.map((l) => l.text).join("\n");
              // Links past what is taken (200, each 2,000 letters) are never cut quietly: the page
              // is then not read, as a page with too much text is.
              const urlsOk =
                f.urls === undefined ||
                (Array.isArray(f.urls) &&
                  f.urls.length <= 200 &&
                  f.urls.every((u) => typeof u === "string" && u.length <= 2_000));
              const urls = urlsOk && Array.isArray(f.urls) ? (f.urls as string[]) : [];
              const state: PdfPage["state"] =
                f.failed === true || f.cut === true || given === null || !urlsOk
                  ? "failed"
                  : lines.length === 0 && f.painted === true
                    ? "scanned"
                    : garbled(text)
                      ? "garbled"
                      : "read";
              total += urls.reduce((s, u) => s + u.length, 0);
              pageByN.set(n, {
                n,
                lines: state === "failed" ? [] : lines,
                check,
                state,
                ...(urls.length > 0 ? { urls } : {}),
              });
              o.onPage?.(n, Math.max(n, Math.min(result.pages, L.pages)));
            }
          },
        });
        spent += Date.now() - started;
        return { ended, last };
      },
      o.signal,
    );

  // The first page, with the document's facts, in a short turn of its own.
  const one = await textRun(1, 1, true);
  if (result.failed) return result;
  // Too slow for a first page's turn: it is read with the rest, with a page's own time.
  let next = one.last >= 1 ? 2 : 1;
  if (next === 2 && o.picture !== false && !o.signal?.aborted)
    result.picture = await drawFirst(pdf, L, o.signal);
  result.read = [...pageByN.values()];
  if (next === 2) o.onFirst?.(result);

  // The rest, giving way to first pages, going on after a page that could not be read.
  const lastOf = () => Math.min(result.pages, L.pages);
  while ((next === 1 || next <= lastOf()) && !o.signal?.aborted && spent < L.pdfMs) {
    const r = await textRun(next, next === 1 ? L.pages : lastOf(), false);
    if (result.failed) return result;
    if (next === 1 && r.last < 1 && result.pages === 0) {
      result.failed = "unreadable";
      return result;
    }
    if (r.ended === "time" || r.ended === "crash" || r.ended === "memory" || r.ended === "frames") {
      // The page being read when it ended could not be read; go on after it, a few times.
      const failed = r.last + 1;
      if (failed <= lastOf())
        pageByN.set(failed, { n: failed, lines: [], check: "", state: "failed" });
      next = failed + 1;
      if (++restarts > L.restarts) break;
    } else if (r.ended === "stopped") next = r.last + 1;
    else break;
    if (next === 2 && !result.picture && o.picture !== false && !o.signal?.aborted)
      result.picture = await drawFirst(pdf, L, o.signal);
  }
  // A first page read only with the rest (too slow for its own turn) is drawn now.
  const first = pageByN.get(1);
  if (
    first &&
    first.state !== "failed" &&
    !result.picture &&
    o.picture !== false &&
    !o.signal?.aborted
  )
    result.picture = await drawFirst(pdf, L, o.signal);
  for (let n = 1; n <= result.pages; n++) if (!pageByN.has(n)) result.unreached.push(n);
  result.read = [...pageByN.values()].sort((a, b) => a.n - b.n);
  return result;
}

/** PNG's first eight bytes. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * A PNG judged by its structure only, never decoded here: its signature, its header's size within
 * the picture limit, and every chunk's length within the bytes. Its size, or null.
 */
export function pngShape(
  png: Buffer,
  mostPixels = 40_000_000,
): { width: number; height: number } | null {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG)) return null;
  if (png.readUInt32BE(8) !== 13 || png.toString("latin1", 12, 16) !== "IHDR") return null;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width < 1 || height < 1 || width * height > mostPixels) return null;
  let at = 8;
  let sawEnd = false;
  while (at + 12 <= png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || at + 12 + length > png.length) return null;
    at += 12 + length;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  return sawEnd && at === png.length ? { width, height } : null;
}

/** The first page drawn, after the text reader and never beside it; nothing if it fails. */
function drawFirst(
  pdf: string,
  L: Limits,
  signal: AbortSignal | undefined,
): Promise<PdfRead["picture"]> {
  return lane.run(true, () => draw(pdf, [pdf], L, signal), signal);
}

/** How sharply a scanned page is drawn for Pompom Read (docs/capture-step5-plan.md, A.4). */
export const SCANNED_DPI = 200;

/**
 * One page of a PDF drawn at `dpi` (within the picture limit), for Pompom Read to read a scanned
 * page: in the lane as a later page, so any capture's first page goes before it; within the
 * drawer's own 10 seconds. Nothing if it fails or is stopped.
 */
export function drawPage(
  pdf: string,
  n: number,
  o: {
    dpi?: number;
    signal?: AbortSignal;
    limits?: Partial<Limits>;
    /** Told when its turn in the lane comes and the drawing starts (review round 3). */
    onStart?: () => void;
  } = {},
): Promise<PdfRead["picture"]> {
  const L = { ...LIMITS, ...o.limits };
  if (!Number.isSafeInteger(n) || n < 1) return Promise.resolve(undefined);
  // The sandbox and Node's permissions judge the real path (/var is /private/var on macOS).
  let real: string;
  try {
    real = realpathSync(pdf);
  } catch {
    return Promise.resolve(undefined);
  }
  return lane.run(
    false,
    async () => {
      if (o.signal?.aborted) return undefined;
      o.onStart?.();
      return draw(real, [real, String(n), String(o.dpi ?? SCANNED_DPI)], L, o.signal);
    },
    o.signal,
  );
}

/** The drawer run once; its picture, checked as a PNG of the size it says, or nothing. */
async function draw(
  pdf: string,
  args: string[],
  L: Limits,
  signal: AbortSignal | undefined,
): Promise<PdfRead["picture"]> {
  const started = Date.now();
  let picture: PdfRead["picture"];
  await run(
    launch("pdf-picture", args, pdf, {
      heapMb: L.heapMb,
      cpuSeconds: cpuFor(L.pictureMs),
    }),
    {
      frameBytes: L.pictureFrameBytes,
      totalBytes: L.pictureFrameBytes,
      rssBytes: L.rssBytes,
      deadline: () => started + L.pictureMs,
      signal,
      onFrame: (f) => {
        if (f.k !== "picture" || typeof f.png !== "string") return;
        const png = Buffer.from(f.png, "base64");
        const shape = pngShape(png);
        if (shape && shape.width === f.width && shape.height === f.height)
          picture = { png, width: shape.width, height: shape.height };
      },
    },
  );
  return picture;
}
