// The reader's launcher on Linux and Windows (docs/picture-reader-plan.md, section 3, step 3, "how
// it is built"). `Reader` starts its process through `start`; this is the one place that decides
// how, always inside the wall the operating system enforces (`pompom-wall`, native/reader-wall):
// - Linux: under a systemd user scope with a 2 GB memory cap when the user's systemd answers,
//   otherwise with the helper's address-space limit alone, tighter; the helper execs Node, so the
//   process
//   `Reader` holds is the reader, its processor time read from `/proc` (`processorMs`).
// - Windows: the helper stays the reader's parent and holds its Job; `Reader` sends each picture's
//   processor-time budget on the fourth descriptor (`budgetPipe`), and the helper acknowledges it.
// On both, `Reader` sends each picture's bytes over the reader's input (`walled`): the wall opens
// nothing of the user's, no job folder either.
// Without the helper (and on Linux its shim), Node, the reader's program or a model, nothing
// starts: the reader is absent and Pompom says why (`launchProblem`). The Mac has its own app.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { platform } from "../../../platform/platform.ts";
import { MODEL_FILES, MODEL_SUMS } from "./model-files.ts";

/** What the reader needs, every path absolute. */
export interface ReaderInstall {
  system: "linux" | "win32";
  /** The wall's helper, `pompom-wall` (`pompom-wall.exe`). */
  helper: string;
  /** Linux: the shim, `pompom-wall-shim.so`, preloaded into Node for the final filter. */
  shim: string | null;
  /** The Node the reader runs on. */
  node: string;
  /** The reader's program, `main.js`. */
  main: string;
  /** The folder of the models. */
  models: string;
  /** For tests: the sums to hold the models to, in place of the real ones. */
  sums?: Partial<Record<string, string>>;
  /** Folders the program loads code from: its bundle's own folder and its native packages. */
  code: string[];
}

/** The install's layout: `<dir>/reader/` beside `<dir>/lib/node_modules/`, Node the one running. */
export function readerInstall(
  dir: string,
  node = process.execPath,
  system: "linux" | "win32" = platform().system === "win32" ? "win32" : "linux",
): ReaderInstall {
  const p = system === "win32" ? win32 : posix;
  const reader = p.join(dir, "reader");
  return {
    system,
    helper: p.join(reader, system === "win32" ? "pompom-wall.exe" : "pompom-wall"),
    shim: system === "win32" ? null : p.join(reader, "pompom-wall-shim.so"),
    node,
    main: p.join(reader, "main.js"),
    models: p.join(reader, "models"),
    code: [reader, p.join(dir, "lib", "node_modules")],
  };
}

/** What was found of a model file, so its sum is worked out once while it stays the same. */
const modelsChecked = new Map<string, { same: string; whole: boolean }>();

function modelIsWhole(file: string, sum: string | undefined): boolean {
  if (sum === undefined) return false;
  // The change time too: a modification time can be put back, this one cannot (Codex).
  let same: string;
  try {
    const s = statSync(file);
    same = `${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.ino}`;
  } catch {
    return false;
  }
  const known = modelsChecked.get(file);
  if (known?.same === same) return known.whole;
  let whole = false;
  try {
    whole = createHash("sha256").update(readFileSync(file)).digest("hex") === sum;
  } catch {
    // Not to be read (locked, a folder): not whole.
  }
  modelsChecked.set(file, { same, whole });
  return whole;
}

/** Why the reader cannot start here, or null when it can. */
export function launchProblem(i: ReaderInstall, o: { home?: string } = {}): string | null {
  const putBack = (what: string) => `${what}; installing Pompom again puts it back`;
  const abs = i.system === "win32" ? win32.isAbsolute : posix.isAbsolute;
  const paths = [i.helper, i.node, i.main, i.models, ...i.code, ...(i.shim ? [i.shim] : [])];
  if (!paths.every(abs)) return "a path of the reader's is not absolute";
  if (!existsSync(i.helper))
    return putBack("the part that keeps the picture reader away from your files is missing");
  if (i.system === "linux" && !(i.shim && existsSync(i.shim)))
    return putBack("the second part that keeps the picture reader away from your files is missing");
  if (!existsSync(i.node)) return putBack("the program the picture reader runs on is missing");
  if (!existsSync(i.main)) return putBack("the picture reader's own program is missing");
  for (const m of Object.values(MODEL_FILES)) {
    const file = join(i.models, m);
    if (!existsSync(file)) return putBack(`the picture reader's language data is missing (${m})`);
    if (!modelIsWhole(file, (i.sums ?? MODEL_SUMS)[m]))
      return putBack(`the picture reader's language data is damaged (${m})`);
  }
  if (i.system === "win32") {
    const home = o.home ?? homedir();
    const real = resolvedGrants(i);
    // Junctions resolved first, so a folder that only looks like the install's is judged by what
    // it really is (Codex review).
    if ([...real.code, real.models].some((f) => windowsFolderTooWide(f, home)))
      return "Pompom is installed where the picture reader cannot safely run: install it in a folder of its own";
  }
  return null;
}

/**
 * Windows: whether a folder granted to the reader is too wide to grant: a drive's root, or the
 * home folder or above it (Claude and Codex reviews).
 */
export function windowsFolderTooWide(path: string, home: string): boolean {
  const folder = win32.resolve(path).toLowerCase();
  const h = win32.resolve(home).toLowerCase();
  return /^[a-z]:\\?$/.test(folder) || h === folder || h.startsWith(`${folder}\\`);
}

/** What the reader is granted, each path as it really is: links and junctions resolved. */
function resolvedGrants(i: ReaderInstall): Pick<ReaderInstall, "node" | "code" | "models"> {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return p;
    }
  };
  return { node: real(i.node), code: i.code.map(real), models: real(i.models) };
}

/** What every reader on Linux may read besides its own: the system's libraries and a few files. */
const SYSTEM_READS = [
  "/usr/lib",
  "/lib",
  "/etc/ld.so.cache",
  "/dev/null",
  "/dev/urandom",
  "/proc/cpuinfo",
  "/sys/devices/system/cpu/possible",
  "/sys/devices/system/cpu/present",
];
/** System paths some systems lack (no /lib64 on arm64): left out where missing. */
const SYSTEM_READS_IF = ["/lib64"];

/** The limits the helper sets (section 2, item 3). */
export const WALL_LIMITS = {
  /** Windows: the Job's memory cap, in MB (the scope's 2 GB on Linux). */
  jobMemoryMb: 2048,
  /** The process's lifetime processor time, a ceiling; `Reader` renews it well before. */
  cpuSeconds: 600,
  /**
   * Address space, a backstop to the scope's memory cap. At 4 GB ONNX Runtime's arena ran out on
   * an ordinary screenshot after the warm-up (Lima, 8 November 2026), and Node reserves far more
   * than it uses.
   */
  addressBytes: 8 * 1024 * 1024 * 1024,
  /**
   * Address space with no scope, where it is the only hard limit: as tight as reading allows,
   * since `Reader`'s own watch of 2 GB looks once a second and only during a picture (Codex). A
   * 28 megapixel picture read in tiles peaked at 6.4 GB and failed at 6 (Lima, 8 November 2026).
   */
  addressBytesNoScope: 7 * 1024 * 1024 * 1024,
  /** The scope's memory cap: a 28 megapixel picture read in tiles did not fit in 1 GB. */
  memory: "2G",
};

/** The helper's arguments: the read set, the limits, then Node with the reader's own. */
export function wallArgs(i: ReaderInstall, scope: boolean): string[] {
  if (!i.shim) throw new Error("The Linux wall needs its shim.");
  // Nothing of the user's is read: each picture comes over the reader's input, and only then
  // (Codex review).
  const reads = [
    ...SYSTEM_READS,
    // Node's program alone, never its folder: a Node in ~/.local/bin would otherwise open
    // ~/.local to the reader (Claude review). Node needs nothing beside it but the system's
    // libraries.
    i.node,
    ...i.code,
    i.models,
    i.shim,
  ];
  return [
    "--shim",
    i.shim,
    "--cpu",
    String(WALL_LIMITS.cpuSeconds),
    "--as",
    String(scope ? WALL_LIMITS.addressBytes : WALL_LIMITS.addressBytesNoScope),
    ...reads.flatMap((r) => ["--ro", r]),
    ...SYSTEM_READS_IF.flatMap((r) => ["--ro-if", r]),
    "--",
    i.node,
    // WebAssembly's guard pages reserve 10 GB, past the address-space limit (Codex review).
    "--disable-wasm-trap-handler",
    i.main,
    "--models",
    i.models,
  ];
}

/** The environment `systemd-run --user` needs to reach the user's manager; nothing else. */
function scopeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"])
    if (env[k]) out[k] = env[k] as string;
  return out;
}

/**
 * Whether a systemd user scope can be made here: asked by making one around `true`, within two
 * seconds, without holding up anything else (asked once, when reading is set up). Not there (a
 * container, WSL without systemd, a session without a user manager): the address-space limit is
 * the cap.
 */
export function scopeWorks(
  env: NodeJS.ProcessEnv = process.env,
  run: (file: string, args: string[], env: Record<string, string>) => Promise<void> = (
    file,
    args,
    e,
  ) =>
    new Promise((resolve, reject) =>
      execFile(file, args, { env: e, timeout: 2_000 }, (err) => (err ? reject(err) : resolve())),
    ),
): Promise<boolean> {
  return run("systemd-run", ["--user", "--scope", "-q", "--", "true"], scopeEnv(env)).then(
    () => true,
    () => false,
  );
}

/** The command that starts the walled reader: the helper, inside a scope when there is one. */
export function launchCommand(i: ReaderInstall, scope: boolean): { file: string; args: string[] } {
  const wall = wallArgs(i, scope);
  if (!scope) return { file: i.helper, args: wall };
  // systemd-run and the helper both exec, so the process `Reader` holds is the reader itself.
  return {
    file: "systemd-run",
    args: [
      "--user",
      "--scope",
      "-q",
      "-p",
      `MemoryMax=${WALL_LIMITS.memory}`,
      "-p",
      "MemorySwapMax=0",
      "--",
      i.helper,
      ...wall,
    ],
  };
}

/**
 * `Reader`'s `start` on Linux, given whether a scope works (`scopeWorks`, asked once). It refuses,
 * by throwing (which `Reader` takes as no reader), when the install lacks a part. The helper gives
 * the reader its own environment; this one passes on only what reaching systemd needs.
 */
export function linuxStart(
  i: ReaderInstall,
  o: { scope: boolean; env?: NodeJS.ProcessEnv },
): (program: string, args: string[]) => ChildProcess {
  return () => {
    const problem = launchProblem(i);
    if (problem) throw new Error(problem);
    const { file, args: a } = launchCommand(i, o.scope);
    return spawn(file, a, {
      stdio: ["pipe", "pipe", "ignore"],
      env: scopeEnv(o.env ?? process.env),
    });
  };
}

/**
 * Windows: the helper's grants, for the installer (`--grant`) and the uninstaller (`--remove`):
 * read and execute on Node's program alone and the reader's code, read on the models, each as it
 * really is. Nothing of the user's: each picture comes over the reader's input.
 */
export function grantArgs(i: ReaderInstall): string[] {
  const r = resolvedGrants(i);
  return [...[r.node, ...r.code].flatMap((p) => ["--rx", p]), "--ro", r.models];
}

/**
 * Windows: the helper's arguments to run the reader. Node runs with symbolic links preserved, since
 * resolving the program's real path reads the drive's root, which an AppContainer may not.
 */
export function windowsArgs(i: ReaderInstall): string[] {
  return [
    "--mem",
    String(WALL_LIMITS.jobMemoryMb),
    ...grantArgs(i),
    "--",
    i.node,
    "--preserve-symlinks",
    "--preserve-symlinks-main",
    i.main,
    "--models",
    i.models,
  ];
}

/** Windows: what the helper itself needs of the environment (it gives the reader only these). */
const WINDOWS_ENV = ["SystemRoot", "SystemDrive", "LOCALAPPDATA", "TEMP", "TMP", "USERPROFILE"];

export function windowsEnv(from: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of WINDOWS_ENV) if (from[k]) env[k] = from[k] as string;
  return env;
}

/** `Reader`'s `start` on Windows: the helper, with the control pipe as its fourth descriptor. */
export function windowsStart(
  i: ReaderInstall,
  o: { env?: NodeJS.ProcessEnv } = {},
): (program: string, args: string[]) => ChildProcess {
  return () => {
    const problem = launchProblem(i);
    if (problem) throw new Error(problem);
    return spawn(i.helper, windowsArgs(i), {
      stdio: ["pipe", "pipe", "ignore", "pipe"],
      env: windowsEnv(o.env ?? process.env),
      windowsHide: true,
    });
  };
}

/** USER_HZ, the unit of `/proc/<pid>/stat`'s times: 100 on every Linux the reader runs on. */
const TICKS_PER_SECOND = 100;

/** The processor time (user and system) in a `/proc/<pid>/stat` line, in milliseconds. */
export function statMs(stat: string): number | null {
  // The name in brackets may hold spaces and brackets: the fields start after the last ")".
  const close = stat.lastIndexOf(")");
  if (close < 0) return null;
  const f = stat.slice(close + 2).split(" ");
  // utime and stime are fields 14 and 15, so 11 and 12 counted from the state (field 3).
  const ticks = Number(f[11]) + Number(f[12]);
  return Number.isFinite(ticks) && f.length > 12 ? (ticks * 1000) / TICKS_PER_SECOND : null;
}

/** A process's processor time in milliseconds, read from outside; null if it is gone. */
export function processorMs(pid: number): Promise<number | null> {
  try {
    return Promise.resolve(statMs(readFileSync(`/proc/${pid}/stat`, "utf8")));
  } catch {
    return Promise.resolve(null);
  }
}
