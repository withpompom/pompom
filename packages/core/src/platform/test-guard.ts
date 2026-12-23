import { existsSync, realpathSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { hostMachineDir } from "./machine-dir.ts";

// The account's own data folders as the test process found them, before any test moved them
// (Linux's XDG_DATA_HOME, Windows's LOCALAPPDATA and APPDATA): a test that
// changes HOME but leaves these would otherwise still reach the real folder. test/setup.ts imports
// this file first, so the values are the runner's, not those of a test that moved one and then
// imported core (Codex's review, 3 December 2026). Kept on the process, not in this module, so a
// test that resets the modules and imports core again cannot note its own moved values instead
// (Codex's recheck, 4 December 2026).
const KEPT = Symbol.for("pompom.test-guard.start-env");
const kept = globalThis as { [KEPT]?: NodeJS.ProcessEnv };
kept[KEPT] ??= Object.freeze({
  XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  APPDATA: process.env.APPDATA,
  // The system's temporary folder as the runner found it: on Windows it is under the home. A guarded
  // child (a CLI a test runs) takes the runner's, not its own TMPDIR (Codex's recheck, 10 December).
  POMPOM_START_TMP: process.env.POMPOM_TEST_START_TMP || tmpdir(),
});
if (underTests()) process.env.POMPOM_TEST_START_TMP = kept[KEPT].POMPOM_START_TMP;
const startEnv: NodeJS.ProcessEnv = kept[KEPT];

/**
 * Whether this process runs under the test runner: Vitest sets VITEST to "true"; test/setup.ts
 * also sets POMPOM_TEST_GUARD=1, which a test's child process keeps when it clears VITEST to act
 * as a real one. "0", "false" or empty in VITEST alone is not a test run.
 */
export function underTests(): boolean {
  const v = process.env.VITEST;
  return (
    (v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false") ||
    process.env.POMPOM_TEST_GUARD === "1"
  );
}

/** The error a test gets on reaching a real folder: tolerant readers pass it on, never swallow it. */
export class TestIsolationError extends Error {
  override name = "TestIsolationError";
}

/** The folders as given, before the test runner's first test moved anything. */
export function startingEnv(): NodeJS.ProcessEnv {
  return startEnv;
}

/**
 * One spelling for a folder: symlinks followed (through its nearest existing parent, for a folder
 * not made yet), and case folded where the disk ignores it (the Mac and Windows).
 */
export function sameFolderKey(path: string): string {
  let head = resolve(path);
  const rest: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) {
    rest.unshift(basename(head));
    head = dirname(head);
  }
  let real = head;
  try {
    real = realpathSync.native(head);
  } catch {}
  const full = join(real, ...rest);
  return process.platform === "darwin" || process.platform === "win32" ? full.toLowerCase() : full;
}

// The real folders' own spellings, worked out once: they are asked for on every machine-folder read.
const realKeys = new Map<string, string>();

/**
 * Under the test runner, refuse a folder that is one of the account's own, or inside one: compared
 * after symlinks and case, so another spelling of the real folder, or a relative path, does not pass.
 * The account's folders come as a function, asked only under tests: every machine-folder read passes
 * here, in an installed copy too, and asking the system for the account is slow on Windows (Stream
 * C's timing, 12 December 2026: about 200 ms more a page).
 */
export function refuseRealPathInTests(
  what: string,
  variables: string,
  target: string,
  real: () => string[],
): void {
  if (!underTests()) return;
  const key = sameFolderKey(target);
  const inside = (r: string) => {
    const k = realKeys.get(r) ?? sameFolderKey(r);
    realKeys.set(r, k);
    return key === k || key.startsWith(k.endsWith(sep) ? k : k + sep);
  };
  if (real().some(inside))
    throw new TestIsolationError(
      `A test reached this account's real ${what}: give the test its own ${variables} first. test/setup.ts cannot do it for this folder.`,
    );
}

/**
 * Under the test runner, refuse a home a test gives that is the account's real home or inside it,
 * compared after symlinks and case, unless it is inside the system's temporary folder as the runner
 * found it. On Windows that folder is under the home (AppData\Local\Temp), so refusing everything
 * inside the home refused every Windows test's own stand-in (Stream C's D9 Windows run, 10 December
 * 2026); a home set to a real folder such as ~/.config or ~/Pompom is still refused (Codex's review
 * of the fix). A relative home is refused too: walking up from it never reaches a root.
 */
export function refuseRealHomeInTests(what: string, home: string, realHome: string): void {
  if (!underTests()) return;
  if (!isAbsolute(home))
    throw new TestIsolationError(
      `A test gave a relative home (${home}): give the test its own absolute HOME (USERPROFILE on Windows) first.`,
    );
  if (insideRealHome(home, realHome))
    throw new TestIsolationError(
      `A test reached this account's real ${what}: give the test its own HOME (USERPROFILE on Windows) first. test/setup.ts cannot do it for this folder.`,
    );
}

/**
 * Whether a folder a test gives is the real home or inside it, and not inside the runner's
 * temporary folder (when that is itself strictly inside the real home, as on Windows).
 */
export function insideRealHome(path: string, realHome: string): boolean {
  const k = realKeys.get(realHome) ?? sameFolderKey(realHome);
  realKeys.set(realHome, k);
  const key = sameFolderKey(path);
  const within = (a: string, b: string) => a.startsWith(b.endsWith(sep) ? b : b + sep);
  if (key !== k && !within(key, k)) return false;
  const tmp = startEnv.POMPOM_START_TMP;
  if (!tmp) return true;
  const t = sameFolderKey(tmp);
  return !(within(t, k) && within(key, t));
}

/**
 * Under the test runner, Pompom never reaches this account's own folders (the machine folder, the
 * vaults' caches, the grants): test/setup.ts points each at a throwaway folder, and a test that
 * moves one must put it back. A test that deleted its variable used to fall through to the real
 * folders: on 3 December 2026 the sample vault's grant in this Mac's real grants folder had been
 * rewritten 710 times by the doctor's test. Now it stops, loudly, instead.
 */
export function refuseRealFolderInTests(what: string, variable: string): void {
  if (underTests())
    throw new TestIsolationError(
      `A test reached this account's real ${what}: ${variable} is not set. test/setup.ts sets it for every test file; a test that changes it must put back the value it found, never delete it.`,
    );
}

/**
 * This account's own Pompom machine folders, by its home in the system's user records: as the system
 * this process really runs on names it with no variables, and with the data variables the runner
 * started with. Worked out from the host's own rule (machine-dir.ts), never from platform(), which
 * a test may stand in for with another system's side or with none (Codex's recheck, 4 December 2026).
 */
export function accountMachineFolders(realHome: string): string[] {
  return [hostMachineDir(realHome, {}), hostMachineDir(realHome, startEnv)];
}

let ownFolders: string[] | undefined;

/**
 * This account's own Pompom machine folders, for the guard: looked up once for the process, since
 * neither the account nor the runner's starting variables change while it runs. Pass the function
 * itself to refuseRealPathInTests, never its answer, so an installed copy never asks.
 */
export function ownMachineFolders(): string[] {
  ownFolders ??= accountMachineFolders(userInfo().homedir);
  return ownFolders;
}
