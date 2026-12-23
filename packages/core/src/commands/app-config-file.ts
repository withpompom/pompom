// This is an explicit way outside the vault: only the three platform-named app settings.
// It carries command paths and a client id, never note text or a token. It starts no program.
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import Database from "better-sqlite3";
import { hostDefaultSettingsDir } from "../platform/machine-dir.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, privateDatabase } from "../platform/private.ts";
import {
  insideRealHome,
  ownMachineFolders,
  refuseRealHomeInTests,
  refuseRealPathInTests,
  startingEnv,
  TestIsolationError,
  underTests,
} from "../platform/test-guard.ts";
import type { ConnectedApp } from "../platform/types.ts";
import {
  type Entry,
  editJson,
  editToml,
  jsonEntry,
  plainEntry,
  tomlEntry,
} from "./app-config-format.ts";
import { PlainError } from "./registry.ts";

const hash = (bytes: Buffer | null) =>
  bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
function notLinked(path: string): void {
  // Never follow a symlink into another project's settings or vault.
  // Walked from the absolute path: from a relative one (a relative HOME) dirname stops at "." and
  // never reaches a root (Codex's review, 10 December 2026).
  for (let p = resolve(path); p !== parse(p).root && p !== dirname(p); p = dirname(p)) {
    try {
      if (lstatSync(p).isSymbolicLink())
        throw new PlainError(
          "refused",
          "The app's settings path contains a symbolic link. Nothing was changed.",
        );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
}
function bytesOf(path: string): Buffer | null {
  notLinked(path);
  try {
    if (!lstatSync(path).isFile())
      throw new PlainError("refused", "The app's settings are not a regular file.");
    return readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
function durable(path: string, bytes: Buffer, mode: number): void {
  const fd = openSync(path, "wx", mode);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function settingsPath(app: ConnectedApp): string {
  const path = platform().appSettings(app, homedir(), process.env);
  if (!path) throw new PlainError("refused", "Claude Desktop is not available on this system.");
  return path;
}

/** The app keeps its settings folder once it has run. Pompom never creates another app's folder. */
export function appPresent(app: ConnectedApp): boolean {
  const path = platform().appSettings(app, homedir(), process.env);
  if (!path) return false;
  notLinked(path);
  try {
    return lstatSync(dirname(path)).isDirectory();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/**
 * Under the test runner, refuse APPDATA left as the runner had it, or inside it: Claude Desktop's
 * settings follow it on Windows (platform/app-paths.ts), so a test that moved the home but kept it
 * would still reach the real settings. Unset when the runner started, the real settings are in the
 * system's default place under the real home, and a test that sets APPDATA to that place reaches
 * them too (Codex's recheck, 4 December 2026). No connected app's settings follow XDG_CONFIG_HOME,
 * so it is not checked: a runner that exports it (GitHub's Ubuntu runners, many Linux desktops)
 * had every connect test refused (fresh-eyes review, 4 December 2026). LOCALAPPDATA, which the
 * packaged app's copy follows, is checked on Windows with the locks folder, which is under it.
 */
export function refuseRealAppSettingsInTests(
  env: NodeJS.ProcessEnv,
  start: NodeJS.ProcessEnv,
  realHome: string,
): void {
  if (env.APPDATA !== undefined)
    refuseRealPathInTests("app settings folder", "APPDATA", env.APPDATA, () => [
      start.APPDATA ?? hostDefaultSettingsDir(realHome),
    ]);
  // Claude Desktop's settings also follow these two on Windows (the packaged app's copy is under
  // LOCALAPPDATA\Packages): set inside the real home, outside the runner's temporary folder, they
  // could name a real app's folder (Codex's review of the Windows fix, 10 December 2026).
  if (!underTests()) return;
  for (const name of ["APPDATA", "LOCALAPPDATA"] as const) {
    const v = env[name];
    if (v && isAbsolute(v) && insideRealHome(v, realHome))
      throw new TestIsolationError(
        `A test reached this account's real app settings folder: ${name} is inside the real home. Give the test its own ${name}, inside its own HOME, first.`,
      );
  }
}

/**
 * Hold across the secret-store await too, so headless connect/disconnect cannot cross. The lock is
 * an exclusive SQLite lock in Pompom's own folder for this machine, as for HTTPS: the system lets
 * it go the moment the process ends, however it ends, so no lock is ever left behind or taken over.
 */
export function lockAppConfig(app: ConnectedApp): () => void {
  // One lock for the machine, in the account's own folder; a test gives its own home and data
  // folder first, so it neither reads the real app's settings nor leaves a lock in the real folder.
  // Checked on the folder the lock goes to, after symlinks and case (3 December 2026).
  const machine = platform().machineDir(homedir(), process.env);
  const realHome = userInfo().homedir;
  refuseRealPathInTests(
    "locks folder",
    "HOME (USERPROFILE on Windows), XDG_DATA_HOME and LOCALAPPDATA",
    machine,
    ownMachineFolders,
  );
  refuseRealHomeInTests("home, with the real app's settings", homedir(), realHome);
  refuseRealAppSettingsInTests(process.env, startingEnv(), realHome);
  const path = settingsPath(app);
  bytesOf(path); // read first, including the symlink and regular-file checks
  if (!appPresent(app))
    throw new PlainError(
      "refused",
      "This app was not found on this computer. Install it and open it once, then connect it here.",
    );
  const locks = makePrivateDir(join(machine, "locks"));
  const db = new Database(privateDatabase(join(locks, `app-${app}.db`)), { timeout: 0 });
  try {
    db.pragma("locking_mode = EXCLUSIVE");
    db.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    db.close();
    if ((e as { code?: string }).code === "SQLITE_BUSY")
      throw new PlainError("conflict", "Another connection is changing these settings. Try again.");
    throw e;
  }
  return () => {
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  };
}

function isProgram(command: string[]): boolean {
  try {
    for (const part of command) if (!lstatSync(part).isFile()) return false;
    if (platform().executableBits) accessSync(command[0] as string, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * With no package installed, a process started from a development copy's CLI connects apps
 * through that copy's own launcher, so they work on the Mac Pompom is built on. Only the main
 * checkout counts, never a worktree (its `.git` is a file), so trying a branch never points
 * another app at code that is not merged or may be removed.
 */
export function devCopyCommand(argv = process.argv): string[] | undefined {
  const entry = argv[1];
  if (!entry || !platform().executableBits) return undefined;
  const repo = resolve(dirname(entry), "../../..");
  if (resolve(entry) !== join(repo, "apps", "cli", "src", "main.ts")) return undefined;
  try {
    if (!lstatSync(join(repo, ".git")).isDirectory()) return undefined;
    if (!lstatSync(join(repo, "node_modules", "tsx", "dist", "cli.mjs")).isFile()) return undefined;
  } catch {
    return undefined;
  }
  const launcher = [join(repo, "scripts", "pompom")];
  return isProgram(launcher) ? launcher : undefined;
}

export function appConfig(app: ConnectedApp, locked = false) {
  const system = platform();
  const home = homedir();
  const path = settingsPath(app);
  const before = bytesOf(path);
  // An empty JSON file counts as one with nothing in it: Antigravity leaves its MCP settings file
  // at 0 bytes until a server is added (seen on the development Mac, 24 November 2026).
  const blank = app !== "codex" && before !== null && before.length === 0;
  const text = blank ? "{}\n" : (before?.toString("utf8") ?? (app === "codex" ? "" : "{}\n"));
  if (before && !blank && !Buffer.from(text).equals(before))
    throw new PlainError(
      "refused",
      "Pompom cannot read these settings as UTF-8. Nothing was changed.",
    );
  const entry = app === "codex" ? tomlEntry(text) : jsonEntry(text);
  return {
    path,
    entry,
    /** Pompom's entry holds only its command and arguments (app-config-format.ts, plainEntry). */
    plain: entry !== undefined && plainEntry(text, app === "codex"),
    command: () => system.installedMcpCommand(home, process.env),
    installed(): string[] {
      const packaged = system.installedMcpCommand(home, process.env);
      if (isProgram(packaged)) return packaged;
      const dev = devCopyCommand();
      if (dev) return dev;
      throw new PlainError("refused", "Install Pompom first, then connect the app from Settings.");
    },
    write(next?: Entry): void {
      const after = Buffer.from(app === "codex" ? editToml(text, next) : editJson(text, next));
      if (before?.equals(after) || ((before === null || blank) && next === undefined)) return;
      notLinked(path);
      const release = locked ? undefined : lockAppConfig(app);
      const temp = join(dirname(path), `.pompom-${randomBytes(8).toString("hex")}`);
      const backupTemp = `${temp}-backup`;
      try {
        if (hash(bytesOf(path)) !== hash(before))
          throw new PlainError(
            "conflict",
            "The app's settings changed. Read them again before connecting.",
          );
        const mode = before === null ? 0o600 : lstatSync(path).mode & 0o777;
        if (before !== null) {
          durable(backupTemp, before, mode);
          renameSync(backupTemp, `${path}.pompom-backup`);
        }
        durable(temp, after, mode);
        if (hash(bytesOf(path)) !== hash(before))
          throw new PlainError(
            "conflict",
            "The app's settings changed. Read them again before connecting.",
          );
        renameSync(temp, path);
        if (system.flushesFolders) {
          const dir = openSync(dirname(path), "r");
          try {
            fsyncSync(dir);
          } finally {
            closeSync(dir);
          }
        }
      } finally {
        release?.();
        for (const p of [temp, backupTemp]) {
          try {
            unlinkSync(p);
          } catch {
            /* Already renamed or removed. */
          }
        }
      }
    },
  };
}
