// How this computer reads pictures (docs/picture-reader-plan.md, step 5): the one place that knows.
// Two questions kept apart. Whether this is a machine Pompom reads pictures on, which decides
// whether a private picture holds the quotation check at all; and whether the reader is well now,
// which never releases a hold, and only changes what Ask's line can say about it.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { machineDir } from "../../commands/config.ts";
import { platform } from "../../platform/platform.ts";
import {
  launchProblem,
  linuxStart,
  processorMs,
  type ReaderInstall,
  readerInstall,
  scopeWorks,
  WALL_LIMITS,
  windowsStart,
} from "./paddle/launch.ts";
import type { PictureReading } from "./picture-capture.ts";
import {
  dropJob,
  jobsDir,
  Reader,
  type ReaderOptions,
  type ReadLimits,
  readProgram,
  stageJob,
  sweepJobs,
} from "./reader.ts";

export type ReaderPlace =
  | { kind: "mac"; program: string }
  | { kind: "walled"; install: ReaderInstall };

export interface PictureReaderFacts {
  /** This is a machine Pompom reads pictures on. */
  supported: boolean;
  /** Whether the reader was well when last asked; null until one has been. */
  well: boolean | null;
  reader: "vision" | "paddle" | null;
  /** Why pictures are not being read, in plain words; null when nothing is wrong. */
  why: string | null;
}

/** For tests: where the reader is, how it starts, whether a scope can be made. */
export const readerSeam: {
  place?: (() => ReaderPlace | null) | undefined;
  options?: Partial<ReaderOptions> | undefined;
  scope?: boolean | undefined;
} = {};

let health: "unknown" | "well" | "unwell" = "unknown";
/** Why the wall was refused here, this run. */
let noWall: string | null = null;
let readHereKnown = false;
/** While unwell: reading from the job's own queue rests until then, then one picture tries it. */
let restUntil = 0;
let restMs = 0;
let restTimer: NodeJS.Timeout | undefined;
let scope: Promise<boolean> | undefined;
const readers = new Map<string, Promise<Reader>>();
const listeners = new Set<() => void>();

const READ_HERE_FILE = "picture-reader.json";
const FIRST_REST_MS = 60_000;
const LONGEST_REST_MS = 30 * 60_000;

/** The install folder, from the bundle's own `lib/`; none while developing. */
function installDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  return basename(here) === "lib" ? dirname(here) : null;
}

/** Where this computer's reader is, or null where its package holds none. */
export function readerPlace(): ReaderPlace | null {
  if (readerSeam.place) return readerSeam.place();
  const { system } = platform();
  if (system === "darwin") {
    const program = readProgram();
    return program ? { kind: "mac", program } : null;
  }
  if (process.env.VITEST) return null;
  const dir = installDir();
  return dir && existsSync(join(dir, "reader"))
    ? { kind: "walled", install: readerInstall(dir) }
    : null;
}

/** Whether a walled reader has answered on this machine, at any time. */
function hasReadHere(): boolean {
  if (readHereKnown) return true;
  try {
    readFileSync(join(machineDir(), READ_HERE_FILE));
    readHereKnown = true;
  } catch {
    // Not read here yet, or not to be known: the wall's own answer decides.
  }
  return readHereKnown;
}

function keepReadHere(): void {
  if (hasReadHere()) return;
  readHereKnown = true;
  try {
    const dir = machineDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, READ_HERE_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ read: true })}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // Known for this run; asked of the wall again next time.
  }
}

/**
 * Whether this machine reads pictures, so a private picture holds until it is read. Yes until the
 * wall is known to be refused, and yes after that once it has ever worked here: a kernel change or
 * a restart makes a reader unwell, never a machine unsupported.
 */
export function readsPicturesHere(): boolean {
  const place = readerPlace();
  if (!place) return false;
  return place.kind === "mac" || noWall === null || hasReadHere();
}

/** Whether the reader last found itself unable to read. A hold is never released for this. */
export function pictureReaderUnwell(): boolean {
  return health === "unwell";
}

/**
 * Whether the background job should leave the reader alone for now: a reader that cannot read is
 * tried with one picture at growing intervals, never with every picture in turn.
 */
export function pictureReaderResting(): boolean {
  return health === "unwell" && Date.now() < restUntil;
}

/** Told when either answer above may have changed, and when a rest ends. */
export function onPictureReaderChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const changed = () => {
  for (const f of listeners) f();
};

function clearRest(): void {
  restUntil = 0;
  restMs = 0;
  if (restTimer) clearTimeout(restTimer);
  restTimer = undefined;
}

function rest(): void {
  if (Date.now() < restUntil) return;
  restMs = Math.min(restMs === 0 ? FIRST_REST_MS : restMs * 2, LONGEST_REST_MS);
  restUntil = Date.now() + restMs;
  if (restTimer) clearTimeout(restTimer);
  restTimer = setTimeout(changed, restMs);
  restTimer.unref?.();
}

function noted(reader: Reader, place: ReaderPlace, well: boolean): void {
  // Only Linux's exit 125 says this machine has no wall (Landlock too old): a step of the wall that
  // failed (126), or Windows' AppContainer not made just now, is a reader unwell, so every hold
  // stays and Try again is offered (Claude review).
  const wallNews =
    place.kind === "walled" &&
    place.install.system === "linux" &&
    reader.noWallHere &&
    noWall === null;
  if (wallNews) noWall = reader.refused;
  const next = well ? "well" : "unwell";
  const healthNews = next !== health;
  health = next;
  if (well) clearRest();
  else rest();
  if (wallNews || healthNews) changed();
}

/**
 * `ps`'s processor time (`cputime`, user and system) in milliseconds: "126:08.68" (minutes and
 * seconds, as macOS gives it) or "1:02:03.45" with hours; null when it is not one.
 */
export function cputimeMs(text: string): number | null {
  const t = text.trim();
  if (!/^\d+(:\d+){1,2}(\.\d+)?$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  const seconds = parts.reduce((sum, n) => sum * 60 + n, 0);
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
}

/**
 * The Mac reader's processor time, read from outside once a second while a picture is in hand
 * (docs/capture-fixes-plan.md, D); null when `ps` fails or the process is gone, which the reader
 * takes as no watch.
 */
export function macProcessorMs(pid: number): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-o", "cputime=", "-p", String(pid)],
      { timeout: 2_000, encoding: "utf8" },
      (e, out) => resolve(e ? null : cputimeMs(out)),
    );
  });
}

/** The Mac reader: its processor watched once a second, so a starved picture is not a hard one. */
export const MAC_READER: Partial<ReaderOptions> = {
  cpu: macProcessorMs,
  limits: { cpuWatchMs: 1_000 },
};

function makeReader(root: string, place: ReaderPlace, more: Partial<ReaderOptions>): Reader {
  const reader: Reader = new Reader({
    program: place.kind === "mac" ? place.program : place.install.helper,
    root,
    ...more,
    ...readerSeam.options,
    onHealth: (well) => noted(reader, place, well),
    onAnswered: () => {
      if (place.kind === "walled") keepReadHere();
    },
  });
  return reader;
}

/**
 * A first start on Windows is slow: an antivirus reads Node and ONNX Runtime the first time they
 * load (36 s on the Windows 11 test machine, 8 November 2026, against 0.2 s after). A reader is not unwell for it.
 */
export function walledLimits(system: "linux" | "win32"): Partial<ReadLimits> {
  const rssBytes = WALL_LIMITS.jobMemoryMb * 1024 * 1024;
  return system === "win32" ? { rssBytes, statusMs: 90_000, warmMs: 90_000 } : { rssBytes };
}

async function walledReader(
  root: string,
  place: Extract<ReaderPlace, { kind: "walled" }>,
): Promise<Reader> {
  const i = place.install;
  if (i.system === "win32")
    return makeReader(root, place, {
      walled: true,
      start: windowsStart(i),
      budgetPipe: true,
      limits: walledLimits("win32"),
    });
  // Asked once, and never holding up anything but reading.
  scope ??= readerSeam.scope !== undefined ? Promise.resolve(readerSeam.scope) : scopeWorks();
  return makeReader(root, place, {
    walled: true,
    start: linuxStart(i, { scope: await scope }),
    cpu: processorMs,
    limits: walledLimits("linux"),
  });
}

function startReader(root: string, place: ReaderPlace): Promise<Reader> {
  const reader =
    place.kind === "mac"
      ? Promise.resolve(makeReader(root, place, MAC_READER))
      : walledReader(root, place);
  readers.set(root, reader);
  return reader;
}

async function readerFor(root: string, place: ReaderPlace): Promise<Reader> {
  const held = readers.get(root);
  if (!held) {
    // The Mac's reader refuses a root that is not there.
    mkdirSync(jobsDir(root), { recursive: true, mode: 0o700 });
    sweepJobs(root);
    return startReader(root, place);
  }
  const reader = await held;
  // A Reader refused its wall stays refused, so when the rest is over a new one tries (Codex). No
  // sweep: job files are in use by now. Only one caller replaces it; the others take the new one.
  if (reader.refused === null || pictureReaderResting()) return reader;
  if (readers.get(root) !== held) return readerFor(root, place);
  void reader.close();
  return startReader(root, place);
}

/**
 * How this process reads pictures under a queue root, or null where it does not. The first use
 * sweeps job files a crash left. `program` is a test's own Mac reader.
 */
export function pictureReading(root: string, program?: string): PictureReading | null {
  let place: ReaderPlace | null;
  if (program !== undefined) {
    if (platform().system !== "darwin" || !existsSync(program)) return null;
    place = { kind: "mac", program };
  } else {
    if (!readsPicturesHere()) return null;
    place = readerPlace();
  }
  if (!place) return null;
  const at = place;
  const reader = () => readerFor(root, at);
  return {
    read: (name, o) => reader().then((r) => r.read(name, o)),
    // Reader.read says when each picture's turn comes (onStart).
    admits: true,
    stage: (path) => stageJob(root, { path }, "img"),
    stageBytes: (png) => stageJob(root, { bytes: png }, "png"),
    drop: (name) => dropJob(root, name),
    warm: () => {
      void reader().then((r) => r.warm());
    },
    resting: pictureReaderResting,
  };
}

/** Every reader closed and what they found forgotten: the next one starts from nothing. */
export function forgetPictureReaders(): void {
  for (const r of readers.values()) void r.then((x) => x.close());
  readers.clear();
  noWall = null;
  const news = health !== "unknown";
  health = "unknown";
  clearRest();
  if (news) changed();
}

/** For tests: everything as a new process has it. */
export function resetPictureReaderForTests(): void {
  forgetPictureReaders();
  readHereKnown = false;
  scope = undefined;
  listeners.clear();
  delete readerSeam.place;
  delete readerSeam.options;
  delete readerSeam.scope;
}

/** Why no reader is here, in each system's own words (checked per system by Whiskers K2). */
export function noReaderWords(system: NodeJS.Platform): string {
  return system === "darwin"
    ? "the part of Pompom that reads them is not set up yet (install Pompom's notifier in Settings, under Notifications)"
    : `reading them is not ready on ${system === "win32" ? "Windows" : "Linux"} yet`;
}

function whyNot(place: ReaderPlace | null): string | null {
  if (!place) return noReaderWords(platform().system);
  if (noWall !== null && !hasReadHere())
    return "this computer's Linux cannot keep the picture reader away from your files (it needs Linux 6.2 or later, with its Landlock security setting on)";
  if (health !== "unwell") return null;
  const missing = place.kind === "walled" ? launchProblem(place.install) : null;
  return missing ?? "the reader is not working just now";
}

/** A reader's plain words for why pictures are not read here; null when they are. */
export function pictureReaderWhy(): string | null {
  return whyNot(readerPlace());
}

/**
 * The reader's standing. `check` asks a reader now; `again` first forgets everything found, for
 * Try again. Without either nothing is started.
 */
export async function pictureReaderFacts(
  root: string,
  o: { check?: boolean; again?: boolean } = {},
): Promise<PictureReaderFacts> {
  if (o.again) forgetPictureReaders();
  const place = readerPlace();
  if (place && (o.check || o.again) && readsPicturesHere()) {
    // The reader's process never keeps a terminal command waiting, so this does, while it answers.
    const keep = setInterval(() => {}, 1_000);
    try {
      await (await readerFor(root, place)).status(true);
    } finally {
      clearInterval(keep);
    }
  }
  return {
    supported: readsPicturesHere(),
    well: health === "unknown" ? null : health === "well",
    reader: place ? (place.kind === "mac" ? "vision" : "paddle") : null,
    why: whyNot(place),
  };
}
