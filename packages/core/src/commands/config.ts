import { mkdirSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import {
  ownMachineFolders,
  refuseRealFolderInTests,
  refuseRealPathInTests,
  TestIsolationError,
} from "../platform/test-guard.ts";
import { CommandError } from "./registry.ts";

/** Settings that belong to this machine, not to a vault: kept in its machine folder, never in the vault. */
export interface MachineConfig {
  defaultVault?: string;
  /** This machine's own choice for each optional piece (`pompom features`, features.ts). */
  features?: Partial<Record<string, boolean>>;
  /**
   * Pompom's key for capturing the screen on this Mac (docs/capture-step5-plan.md, C.2): as people
   * read it ("Cmd-Shift-7"), `false` for none; absent, the default.
   */
  captureKey?: string | false;
}

export function machineDir(): string {
  const set = process.env.POMPOM_HOME;
  if (set !== undefined) {
    // Under the test runner a folder given is checked too: the real one by another name is still it.
    refuseRealPathInTests("machine folder", "POMPOM_HOME", set, ownMachineFolders);
    return set;
  }
  refuseRealFolderInTests("machine folder", "POMPOM_HOME");
  return platform().machineDir(homedir(), process.env);
}

/** The parsed file, if it is an object; anything else (null, a list, a number) counts as none. */
const plainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** This machine's settings, or none when the file is missing or not what Pompom writes. */
export function readMachineConfig(): MachineConfig {
  try {
    const v: unknown = JSON.parse(readFileSync(join(machineDir(), "config.json"), "utf8"));
    if (!plainObject(v)) return {};
    return plainObject(v.features) ? v : { ...v, features: {} };
  } catch (e) {
    if (e instanceof TestIsolationError) throw e;
    return {};
  }
}

/**
 * The settings, to change and write back: a file that is there but cannot be read as Pompom's
 * own stops the change, so nothing in it is lost by writing over it.
 */
export function readMachineConfigToChange(): MachineConfig {
  const file = join(machineDir(), "config.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    // Only a file that is not there starts from nothing; one that cannot be read is left alone.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new CommandError(
      "failed",
      `${file} cannot be read, so it was left as it is. Make it readable, and try again.`,
    );
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    v = undefined;
  }
  if (!plainObject(v) || (v.features !== undefined && !plainObject(v.features)))
    throw new CommandError(
      "failed",
      `${file} is not as Pompom wrote it, so it was left as it is. Put it right, or move it aside, and try again.`,
    );
  return v as MachineConfig;
}

export function writeMachineConfig(config: MachineConfig): void {
  const dir = makePrivateDir(machineDir());
  writePrivateFile(join(dir, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
}

/** A lock left longer than this belongs to a command that died: it is taken over. */
const LOCK_STALE_MS = 30_000;

/**
 * Change this machine's settings holding a lock (a folder made exclusively, taken over when
 * stale), so two changes made at once both hold: each reads what the other wrote.
 */
export function changeMachineConfig(
  change: (config: MachineConfig) => MachineConfig,
): MachineConfig {
  const dir = makePrivateDir(machineDir());
  const lock = join(dir, "config.json.lock");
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
      if (Date.now() - started > 10_000)
        throw new CommandError("failed", "This computer's settings are busy. Try again.");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const next = change(readMachineConfigToChange());
    writeMachineConfig(next);
    return next;
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // Already gone.
    }
  }
}
