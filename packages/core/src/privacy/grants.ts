// Grants to see Private notes, kept on this Mac only: outside the vault (so a sync or an agent
// writing files cannot widen access) and outside the disposable cache. One small file per vault,
// changed only under a lock, with a revision that only ever goes up, so a revocation can never be
// undone by a stale write. A missing or unreadable file means no grant.
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  writeSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { platform } from "../platform/platform.ts";
import { writePrivateFile } from "../platform/private.ts";
import {
  ownMachineFolders,
  refuseRealFolderInTests,
  refuseRealPathInTests,
  TestIsolationError,
  underTests,
} from "../platform/test-guard.ts";

/** Who may hold a grant. Named outside clients arrive in step 14. */
export type GrantClient = "cli";

export interface GrantState {
  granted: boolean;
  /** Goes up with every change, granted or not. */
  revision: number;
  /** When it last changed, ms. */
  at?: number;
}

interface GrantFile {
  v: 1;
  clients: Record<string, GrantState>;
}

const VAULT_ID = /^[0-9a-hjkmnp-tv-z]{16}$/;
const LOCK_STALE_MS = 30_000;

/** A script's own grants folder, set by its code (useScriptGrantsDir). */
let scriptDir: string | undefined;
/** The account's grants have been read in this process: no script folder may come after. */
let accountUsed = false;

/**
 * For a script that runs Pompom in its own process on throwaway vaults (`pnpm screens`): its
 * grants go to its own folder, never the account's. Set by code alone, never by a variable, so no
 * Pompom process can be pointed elsewhere from outside (21 October 2026: the screens set had
 * written grants for its fixture vaults into the real folder, the variable being for tests only).
 */
export function useScriptGrantsDir(dir: string | undefined): void {
  // One folder for the whole process, set once: servers sharing this core never switch stores
  // under each other (Codex review). Only the test runner puts it back.
  if (dir === undefined) {
    if (!underTests()) throw new Error("Only the test runner may put the grants folder back.");
  } else if ((scriptDir !== undefined && scriptDir !== dir) || (accountUsed && !underTests()))
    throw new Error("This process keeps its grants in another folder already.");
  scriptDir = dir;
}

/**
 * The folder grants live in: one absolute path for this account, owner-only. It follows the
 * account's home from the system's user records, not POMPOM_HOME, HOME or any other variable, so every Pompom process
 * of this user finds the same grants however it was started. Only the test runner, or a script's
 * own code (useScriptGrantsDir), may point it elsewhere, so neither touches the real grants.
 */
export function grantsDir(): string {
  const forTests = scriptDir ?? (underTests() ? process.env.POMPOM_GRANTS_DIR : undefined);
  if (forTests === undefined) {
    refuseRealFolderInTests("grants folder", "POMPOM_GRANTS_DIR");
    accountUsed = true;
  }
  // A folder given for a test is checked too: the real grants folder by another name (a link,
  // other case, a relative path) is still the real one (Codex's review, 3 December 2026).
  else refuseRealPathInTests("grants folder", "POMPOM_GRANTS_DIR", forTests, ownMachineFolders);
  const base = forTests ?? platform().machineDir(userInfo().homedir, {});
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const dir = forTests ? realpathSync(base) : join(realpathSync(base), "grants");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function fileOf(vaultId: string): string {
  if (!VAULT_ID.test(vaultId)) throw new Error("Not a vault id.");
  return join(grantsDir(), `${vaultId}.json`);
}

/** Another file of this vault's grants, such as its outside clients: same folder, same lock. */
export function grantsFile(vaultId: string, kind: "clients" | "opened" | "cancelling"): string {
  if (!VAULT_ID.test(vaultId)) throw new Error("Not a vault id.");
  return join(grantsDir(), `${vaultId}.${kind}.json`);
}

/** Write a grants file durably and atomically, owner-only. Call holding the grant lock. */
export function writeGrantsFile(target: string, value: unknown): void {
  // In full or not at all: one write may put down only part of it and say so by its count alone.
  writePrivateFile(target, `${JSON.stringify(value, null, 2)}\n`);
}

/** Whether a vault id has the right form, before it names any file. */
export const isVaultId = (id: string) => VAULT_ID.test(id);

function readFile(vaultId: string): GrantFile {
  try {
    const raw = JSON.parse(readFileSync(fileOf(vaultId), "utf8")) as GrantFile;
    if (raw?.v !== 1 || typeof raw.clients !== "object" || raw.clients === null) throw new Error();
    return raw;
  } catch (e) {
    if (e instanceof TestIsolationError) throw e;
    return { v: 1, clients: {} };
  }
}

/** Whether a client holds a grant for this vault, and at which revision. No grant if unsure. */
export function readGrant(vaultId: string | undefined, client: GrantClient): GrantState {
  if (!vaultId || !VAULT_ID.test(vaultId)) return { granted: false, revision: 0 };
  const s = readFile(vaultId).clients[client];
  if (!s || typeof s.revision !== "number" || !Number.isFinite(s.revision))
    return { granted: false, revision: 0 };
  return { granted: s.granted === true, revision: s.revision, ...(s.at ? { at: s.at } : {}) };
}

/** Run `fn` holding the vault's grant lock: a folder made exclusively, taken over when stale. */
export function withGrantLock<T>(vaultId: string, fn: () => T): T {
  const lock = `${fileOf(vaultId)}.lock`;
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmdirSync(lock);
      } catch {
        // Gone meanwhile: try again.
      }
      if (Date.now() - started > 10_000) throw new Error("The grants are busy; try again.");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // Already gone.
    }
  }
}

/** Give or take back a grant. Returns the new state; its revision is always higher than before. */
export function setGrant(
  vaultId: string,
  client: GrantClient,
  granted: boolean,
  now: number = Date.now(),
): GrantState {
  return withGrantLock(vaultId, () => {
    const file = readFile(vaultId);
    const top = Math.max(0, ...Object.values(file.clients).map((c) => c.revision ?? 0));
    const state: GrantState = { granted, revision: top + 1, at: now };
    file.clients[client] = state;
    const target = fileOf(vaultId);
    const tmp = `${target}.${process.pid}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(file, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
    return state;
  });
}

/**
 * Whether a grant still stands exactly as it was when a command began: checked under the lock at
 * the moment output is committed. A revocation, or a revocation and a new grant, in between fails.
 */
export function grantStillStands(vaultId: string, client: GrantClient, at: GrantState): boolean {
  return withGrantLock(vaultId, () => {
    const now = readGrant(vaultId, client);
    return now.granted === at.granted && now.revision === at.revision;
  });
}
