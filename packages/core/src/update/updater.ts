// One update check, start to finish (docs/auto-update-plan.md): the setting, the key file, the
// release file, the package and staging; and, apart from it, moving `current` to what was staged
// (activateStaged), which the server does only after its records' copy and a last look for
// writing. Every step holds the install script's own lock, so a check, an install, a move and a
// going back never overlap. The record (`update-state.json`, beside the versions) keeps the serials
// accepted for each key generation, the key generation, the last result in plain words, what is
// staged, and the version moved from and to; it is written before `current` moves, and a failure
// to write it stops the move.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { basename, join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { platform } from "../platform/platform.ts";
import { pompomVersion } from "../platform/shipped.ts";
import { BUILT_IN_TRUST } from "./keys.ts";
import { proxyFor } from "./proxy.ts";
import {
  type Channel,
  compareVersions,
  readKeyFile,
  readRelease,
  type Trust,
  trustAfter,
  UpdateRefused,
} from "./release.ts";
import {
  askVersion,
  checkPackage,
  currentName,
  FetchFailed,
  fetchLimited,
  HOSTS,
  type Install,
  isStagingFolder,
  moveCurrent,
  type OutboundLog,
  removeVersion,
  stageVersion,
  tidyVersions,
  versionIsWhole,
} from "./stage.ts";
import {
  clearWentBack,
  endTrial,
  readTrial,
  trialProven,
  wentBackFrom,
  writeTrial,
} from "./trial.ts";

/** Where the public releases will be (the release workflow's), once 0.1 ships. */
export const PUBLIC_BASE = "https://github.com/withpompom/pompom/releases/latest/download";

/**
 * The second address for public updates: the same signed files, copied byte for byte, asked only
 * after GitHub has failed for seven days in a row, with no redirects (2.6, decision 2).
 */
export const SECOND_PUBLIC_BASE = "https://withpompom.com/public";

/** How long GitHub fails, in a row, before the second address is also asked (2.6). */
export const SECOND_ADDRESS_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const SECOND_SAID = "Asked withpompom.com, since GitHub has not answered for a week.";

/** The install script's record: whether updates are on, and where this computer looks. */
export interface UpdateConfig {
  enabled: boolean;
  channel: Channel;
  base: string;
}

export interface UpdateState {
  /** Serials accepted, by channel and key generation: a new generation starts afresh (Codex). */
  serials: Record<string, number>;
  /** The bytes of the last accepted release file, by the same key, base64, for equal serials. */
  accepted: Record<string, string>;
  /** The key file's trust held; its dates (ms) only when the key file carried them. */
  trust?: {
    generation: number;
    signing: Record<string, string>;
    issued?: number;
    expires?: number;
  };
  lastCheck?: number;
  /** The last check that finished, found something or was refused: the day's check is done. */
  lastDone?: number;
  /**
   * After a check the network did not reach, the check stays due: when to ask again, and how many such
   * checks in a row, each wait twice the last (30 minutes, then 1, 2, 4 and 8 hours), so a network
   * that stays away costs about six checks in a day at most (27 October 2026).
   */
  retryAt?: number | undefined;
  retries?: number | undefined;
  /** The last check's result, in plain words for Settings and doctor. */
  said?: string;
  /**
   * The version `said` speaks of (one found newer, staged, or failed), so words about a version
   * this computer has since reached, by the daily move or an install by hand, are not shown as
   * news (on the 2019 Air, 23 November 2026: "alpha.29 is out" while running alpha.29).
   */
  saidAbout?: string | undefined;
  /** `said` is something holding updates back (docs/update-resilience-plan.md, 1.8). */
  stuck?: boolean | undefined;
  /** Where the last check asked, to rebuild `update.json` if it is damaged. */
  address?: { channel: Channel; base: string } | undefined;
  staged?: string | undefined;
  /** The key that signed the release file the staged version came from. */
  stagedKey?: string | undefined;
  /** The last move: from and to, written before `current` moves. */
  moved?: { from: string; to: string } | undefined;
  /** Versions gone back from: never installed again. */
  rejected: string[];
  /**
   * A new version first seen, and when this computer stages it: a random 0 to 48 hours later, so
   * a bad release can be withdrawn before most computers have it (2.7). Nothing is sent for it.
   */
  spread?: { version: string; at: number } | undefined;
  /** A version that failed staging, and when: tried again only a week later (2.4). */
  stageFailed?: { version: string; at: number } | undefined;
  /** Since when the records' copy before a move has failed, every time (2.5). */
  recordsFailingSince?: number | undefined;
  /** The last of those failures: a gap longer than FAILING_GAP_MS starts the run again. */
  recordsFailingLast?: number | undefined;
  /** Since when every public check has failed to reach GitHub, or refused its answer (2.6). */
  publicFailingSince?: number | undefined;
  /** The last of those failures, as for the records'. */
  publicFailingLast?: number | undefined;
}

/**
 * Failures "in a row" are failures with no gap between them longer than this: three days, longer
 * than a daily check's 28 hours and a weekend with the computer off. A failure after a longer gap (a computer off, a staged version that went,
 * a clear the lock refused) starts the run afresh, so one old failure never cuts the seven days
 * short (ultrareview).
 */
export const FAILING_GAP_MS = 3 * 24 * 60 * 60 * 1000;

/** A run of failures, kept as its first and last times, with this failure at `now` added. */
function failingRun(
  since: number | undefined,
  last: number | undefined,
  now: number,
): { since: number; last: number } {
  const goesOn = since !== undefined && last !== undefined && now - last <= FAILING_GAP_MS;
  return { since: goesOn ? since : now, last: now };
}

/** After this long of failed records' copies, the move goes ahead without one (2.5, decision 3). */
export const RECORDS_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a version that failed staging waits before it is tried again (2.4). */
export const STAGE_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

/** A spread's wait shorter than this is not waited (2.7). */
export const SPREAD_SKIP_MS = 10 * 60 * 1000;

/** The longest a computer waits before staging a version it has just seen (2.7, decision 6). */
export const SPREAD_MS = 48 * 60 * 60 * 1000;

/** The first wait after a check the network did not reach; each one after is twice the last. */
const RETRY_MS = 30 * 60 * 1000;
const RETRY_MAX_MS = 8 * 60 * 60 * 1000;

/**
 * When the daily check is next due: when a check the network did not reach said to ask again, else
 * 20 to 28 hours after the last check that finished (a random hour, so not every install at once).
 */
export function checkDueAt(s: UpdateState, random = Math.random(), now = Date.now()): number {
  // A clock once set far ahead, and since put right, leaves these in the future; without this the
  // check would wait for that date. An ordinary wait after a failed check is never that long.
  // Due long ago, not "now": the caller reads the clock before this, a moment earlier (Codex).
  if (s.retryAt !== undefined) return s.retryAt > now + RETRY_MAX_MS ? 0 : s.retryAt;
  const last = s.lastDone ?? s.lastCheck ?? 0;
  // A version waiting its spread (2.7) is fetched at the first daily check after its wait ends,
  // never by a check of its own: the check stays once a day (rule 7; ultrareview).
  return last > now ? 0 : last + (20 + random * 8) * 60 * 60 * 1000;
}

/**
 * Times kept while the clock was set ahead, and since put right, brought back to now: otherwise a
 * week's wait, or the second address's seven days, would last until that date (Codex). Ordinary
 * times are never changed, so the seven days still need seven days of failures.
 */
export function settleClock(s: UpdateState, now: number): void {
  if (s.publicFailingSince !== undefined && s.publicFailingSince > now) s.publicFailingSince = now;
  if (s.publicFailingLast !== undefined && s.publicFailingLast > now) s.publicFailingLast = now;
  if (s.recordsFailingSince !== undefined && s.recordsFailingSince > now)
    s.recordsFailingSince = now;
  if (s.recordsFailingLast !== undefined && s.recordsFailingLast > now) s.recordsFailingLast = now;
  if (s.stageFailed && s.stageFailed.at > now) s.stageFailed = { ...s.stageFailed, at: now };
  // A spread's wait is never longer than 48 hours; one further off is picked again.
  if (s.spread && s.spread.at > now + SPREAD_MS) s.spread = undefined;
}

/** A wait of days, said as Settings says it. */
const inDays = (ms: number) => {
  const days = Math.ceil(ms / (24 * 60 * 60 * 1000));
  return days <= 1 ? "tomorrow" : `in ${days} days`;
};

/** A wait's end, said as the time after which something happens. */
const fromNow = (ms: number) =>
  ms <= 60 * 60 * 1000
    ? "after the next hour"
    : `after about ${Math.round(ms / (60 * 60 * 1000))} hours from now`;

/** The wait, said as Settings says it. */
const inAbout = (ms: number) =>
  ms <= 60 * 60 * 1000 ? "within the hour" : `in about ${Math.round(ms / (60 * 60 * 1000))} hours`;

/**
 * Whether this computer looks online: a network connection other than its own loopback, with an
 * address beyond the link-local ones. Read from the system, with no network call (rule 7).
 */
export function looksOnline(
  nets: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): boolean {
  for (const list of Object.values(nets))
    for (const a of list ?? [])
      if (!a.internal && !/^(169\.254\.|fe[89ab][0-9a-f]:)/i.test(a.address)) return true;
  return false;
}

const CONFIG = "update.json";
const STATE = "update-state.json";

/** The address part of the record, as a check reads it. */
function isAddress(c: unknown): c is Pick<UpdateConfig, "channel" | "base"> {
  const a = c as Partial<UpdateConfig> | null;
  return (
    typeof a === "object" &&
    a !== null &&
    (a.channel === "friends" || a.channel === "public") &&
    typeof a.base === "string" &&
    a.base.startsWith("https://")
  );
}

export function readConfig(install: Install): UpdateConfig | undefined {
  try {
    const c = JSON.parse(readFileSync(join(install.data, CONFIG), "utf8"));
    if (typeof c.enabled === "boolean" && isAddress(c)) return c as UpdateConfig;
  } catch {
    // Unreadable: treated as off, and said.
  }
  return undefined;
}

/** Said in Settings and at the terminal when the record of the setting cannot be read. */
export const SETTING_DAMAGED =
  "Pompom's update setting could not be read, so it is not checking for new versions. Switching updates on repairs it, or says what to do if it cannot.";

/**
 * Written atomically and flushed to disk: a crash or a power cut leaves the old record or the new,
 * never half of one.
 */
function writeJson(path: string, value: unknown) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flush: true });
  renameSync(tmp, path);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The entries of `v` of one type; anything else about it is dropped. */
function entriesOf<T>(v: unknown, ok: (x: unknown) => x is T): Record<string, T> {
  return isRecord(v)
    ? (Object.fromEntries(Object.entries(v).filter(([, x]) => ok(x))) as Record<string, T>)
    : {};
}

const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isString = (x: unknown): x is string => typeof x === "string";

/** What was read, each field checked, so one damaged field cannot fail every check. */
function stateOf(s: Record<string, unknown>): UpdateState {
  const {
    staged,
    stagedKey,
    moved,
    trust,
    address,
    lastCheck,
    lastDone,
    retryAt,
    retries,
    said,
    spread,
    stageFailed,
    recordsFailingSince,
    publicFailingSince,
  } = s;
  const state: UpdateState = {
    ...(s as object),
    serials: entriesOf(s.serials, isNumber),
    accepted: entriesOf(s.accepted, isString),
    rejected: Array.isArray(s.rejected) ? s.rejected.filter(isString) : [],
    staged: isString(staged) ? staged : undefined,
    stagedKey: isString(stagedKey) ? stagedKey : undefined,
    moved:
      isRecord(moved) && isString(moved.from) && isString(moved.to)
        ? { from: moved.from, to: moved.to }
        : undefined,
    retryAt: isNumber(retryAt) ? retryAt : undefined,
    retries: isNumber(retries) ? retries : undefined,
    address: isAddress(address) ? { channel: address.channel, base: address.base } : undefined,
    spread:
      isRecord(spread) && isString(spread.version) && isNumber(spread.at)
        ? { version: spread.version, at: spread.at }
        : undefined,
    stageFailed:
      isRecord(stageFailed) && isString(stageFailed.version) && isNumber(stageFailed.at)
        ? { version: stageFailed.version, at: stageFailed.at }
        : undefined,
    recordsFailingSince: isNumber(recordsFailingSince) ? recordsFailingSince : undefined,
    publicFailingSince: isNumber(publicFailingSince) ? publicFailingSince : undefined,
  };
  for (const [k, v] of Object.entries({ lastCheck, lastDone }))
    if (!isNumber(v)) delete state[k as "lastCheck" | "lastDone"];
  if (!isString(said)) delete state.said;
  if (!isString(s.saidAbout)) delete state.saidAbout;
  if (s.stuck !== true) delete state.stuck;
  if (isRecord(trust) && isNumber(trust.generation) && isRecord(trust.signing)) {
    state.trust = { generation: trust.generation, signing: entriesOf(trust.signing, isString) };
    // The key file's dates kept only as a pair, as the key file carries them (Claude review).
    if (isNumber(trust.issued) && isNumber(trust.expires)) {
      state.trust.issued = trust.issued;
      state.trust.expires = trust.expires;
    }
  } else delete state.trust;
  return state;
}

export function readState(install: Install): UpdateState {
  try {
    const s = JSON.parse(readFileSync(join(install.data, STATE), "utf8"));
    const state = stateOf(isRecord(s) ? s : {});
    // Serials kept by channel alone (before key generations) count as generation 1's (Codex).
    for (const c of ["friends", "public"])
      if (typeof state.serials[c] === "number" && state.serials[`${c}:1`] === undefined) {
        state.serials[`${c}:1`] = state.serials[c] as number;
        if (state.accepted[c]) state.accepted[`${c}:1`] = state.accepted[c] as string;
      }
    return state;
  } catch {
    return { serials: {}, accepted: {}, rejected: [] };
  }
}

const writeState = (install: Install, s: UpdateState) => writeJson(join(install.data, STATE), s);

export class UpdateBusy extends Error {}

const LOCK_MAX_AGE_MS = 30 * 60 * 1000;
/** Longer than any install or update takes, however slow the computer. */
const LOCK_STUCK_MS = 24 * 60 * 60 * 1000;

export const LOCK_STUCK =
  "An install or update of Pompom has been under way for more than a day, so Pompom cannot update. If none is running, restarting this computer clears it.";
export const RECORDS_STUCK =
  "Pompom could not copy its own records, which it does before moving to a new version, so it stays on this version and tries again. Your notes are not affected.";

/** What a lock's owner file says, or undefined when there is none to read. */
function lockOwnerText(lock: string): string | undefined {
  try {
    return readFileSync(join(lock, "pid"), "utf8").trim();
  } catch {
    return undefined;
  }
}

/**
 * Whether a lock was left by a process that has gone. Only a positive whole number names an owner
 * (0 would ask about this process's own group, and so look alive for ever); a lock naming none goes
 * by its age, as no install takes half an hour.
 */
function lockIsDead(lock: string): boolean {
  // A lock made before this computer last started is dead whatever number it names: that process
  // is gone, and the number may since belong to another (2.8 b). Told by the start's own identity,
  // which every lock-taker writes beside its number, never by clocks, which can be put right while
  // a lock is held (Claude review). A lock with none (an older Pompom's) goes by the rules below.
  const made = lockBoot(lock);
  const now = lockClock.bootId();
  if (made !== undefined && now !== undefined && made !== now) return true;
  const text = lockOwnerText(lock);
  // At most nine digits, as install.ps1 reads it: any more is no process number.
  if (text !== undefined && /^[1-9]\d{0,8}$/.test(text)) {
    try {
      process.kill(Number(text), 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  try {
    return Date.now() - statSync(lock).mtimeMs > LOCK_MAX_AGE_MS;
  } catch {
    return true;
  }
}

/** What names one start of this computer: the same text the install scripts read. */
const BOOT_ID = /^[0-9A-Za-z-]{1,64}$/;

let bootIdRead: string | null | undefined;
/**
 * This start of the computer, read once: Linux's boot_id, macOS's boot session, Windows' BootId (a
 * number counted up at each start). Undefined when it cannot be read.
 */
function readBootId(): string | undefined {
  if (bootIdRead === undefined) {
    let id: string | undefined;
    try {
      const system = platform().system;
      if (system === "linux") id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      else if (system === "darwin")
        id = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
          encoding: "utf8",
          timeout: 5000,
        }).trim();
      else if (system === "win32") {
        const reg = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\reg.exe`;
        const out = execFileSync(
          reg,
          [
            "query",
            "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters",
            "/v",
            "BootId",
          ],
          { encoding: "utf8", timeout: 5000, windowsHide: true },
        );
        const hex = /BootId\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out)?.[1];
        id = hex ? String(Number.parseInt(hex, 16)) : undefined;
      }
    } catch {
      // Not readable here: locks go by their number and age alone.
    }
    bootIdRead = id && BOOT_ID.test(id) ? id : null;
  }
  return bootIdRead ?? undefined;
}

/** This computer's start; tests give their own. */
export const lockClock = { bootId: readBootId };

/** The start a lock was made in, if its taker wrote it. */
function lockBoot(lock: string): string | undefined {
  try {
    const text = readFileSync(join(lock, "boot"), "utf8").trim();
    return BOOT_ID.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

const lockAge = (lock: string) => {
  try {
    return Date.now() - statSync(lock).mtimeMs;
  } catch {
    return 0;
  }
};

/** Taking a dead lock away takes a moment, so a guard this old, naming no one, was left by a crash. */
const GUARD_MAX_AGE_MS = 2 * 60 * 1000;
/** The guard names its taker in a file of its own name, `owner-<pid>`, as the install scripts do. */
const GUARD_OWNER = /^owner-([1-9]\d{0,8})$/;

/**
 * Clear a guard left by a taker that has gone (10 November 2026, option b). One naming a live
 * taker is never touched. One naming a dead taker loses that one file, then the folder only while it
 * is empty: a guard made again in its place holds its own taker's file, so neither step reaches it.
 * One naming no one (a crash between making it and naming the taker) goes by its age.
 */
export function clearDeadGuard(guard: string): void {
  let names: string[];
  try {
    names = readdirSync(guard);
  } catch {
    return;
  }
  const owners = names.map((n) => GUARD_OWNER.exec(n)?.[1]).filter((n) => n !== undefined);
  if (owners.length === 0) {
    if (names.length === 0 && lockAge(guard) > GUARD_MAX_AGE_MS) rmdirQuietly(guard);
    return;
  }
  if (owners.length > 1 || owners.length !== names.length) return;
  if (!processGone(Number(owners[0]))) return;
  try {
    unlinkSync(join(guard, `owner-${owners[0]}`));
  } catch {
    return;
  }
  rmdirQuietly(guard);
}

/** Whether clearDeadGuard would clear this guard now, worked out without touching it. */
function guardWouldClear(guard: string): boolean {
  let names: string[];
  try {
    names = readdirSync(guard);
  } catch {
    return true;
  }
  const owners = names.map((n) => GUARD_OWNER.exec(n)?.[1]).filter((n) => n !== undefined);
  if (owners.length === 0) return names.length === 0 && lockAge(guard) > GUARD_MAX_AGE_MS;
  if (owners.length > 1 || owners.length !== names.length) return false;
  return processGone(Number(owners[0]));
}

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function rmdirQuietly(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    // Not empty (a taker's own guard) or gone already.
  }
}

/**
 * Take a dead lock away, one at a time (a folder beside the lock, as the install scripts make it,
 * naming its taker), checking under that guard that it is still the dead lock that was seen, so that
 * a live lock made in its place is never touched (Codex). True when it is gone.
 */
export function takeAwayDeadLock(lock: string, seen: string | undefined): boolean {
  const guard = `${lock}-taking`;
  const mine = join(guard, `owner-${process.pid}`);
  clearDeadGuard(guard);
  try {
    mkdirSync(guard);
  } catch {
    return false;
  }
  try {
    writeFileSync(mine, "", { flag: "wx" });
    // Another taker in the same guard (on Windows the script's folder may be made over this one):
    // neither goes on, and the next try finds it as it is (2.8 a).
    if (readdirSync(guard).length !== 1) return false;
    if (lockOwnerText(lock) !== seen || !lockIsDead(lock)) return false;
    rmSync(lock, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  } finally {
    try {
      unlinkSync(mine);
    } catch {
      // Never written.
    }
    rmdirQuietly(guard);
  }
}

/** Make the lock and name this process as its owner; a lock that cannot name one is not left. */
export function makeInstallLock(
  lock: string,
  writeOwner: (path: string, text: string) => void = (path, text) =>
    writeFileSync(path, text, { flag: "wx" }),
): void {
  mkdirSync(lock);
  try {
    // Made new, never written over (2.8 a): on Windows the install script's folder may be made
    // over this one, and then its owner file is the one claim that cannot be made twice.
    writeOwner(join(lock, "pid"), String(process.pid));
  } catch (error) {
    // Another's owner file: the lock is theirs, and busy; never taken away here.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
    rmSync(lock, { recursive: true, force: true });
    throw error;
  }
  // Which start of the computer made it (2.8 b); without it the lock goes by number and age.
  const boot = lockClock.bootId();
  if (boot !== undefined)
    try {
      writeFileSync(join(lock, "boot"), boot, { flag: "wx" });
    } catch {
      // As said.
    }
}

/**
 * Hold the install script's own lock (a folder, `.install-lock`) while `work` runs. A lock left by
 * a process that has gone is taken over.
 */
export async function withInstallLock<T>(install: Install, work: () => Promise<T> | T): Promise<T> {
  const lock = join(install.data, ".install-lock");
  const owner = join(lock, "pid");
  const busy = () => new UpdateBusy("An install or another update of Pompom is under way.");
  try {
    makeInstallLock(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const seen = lockOwnerText(lock);
    if (!lockIsDead(lock) || !takeAwayDeadLock(lock, seen)) throw busy();
    try {
      makeInstallLock(lock);
    } catch (again) {
      if ((again as NodeJS.ErrnoException).code === "EEXIST") throw busy();
      throw again;
    }
  }
  try {
    return await work();
  } finally {
    // Let go only of its own lock.
    try {
      if (readFileSync(owner, "utf8") === String(process.pid))
        rmSync(lock, { recursive: true, force: true });
    } catch {
      // Gone already.
    }
  }
}

/**
 * A damaged `update.json` rebuilt: from where the last check asked; with none remembered, a public
 * version has the public address, and a friends' version (a pre-release, whose link only the install
 * line knows) has none, since the public address has no releases before 0.1.
 */
function rebuiltConfig(install: Install, version: string): UpdateConfig | undefined {
  const { address } = readState(install);
  if (address) return { enabled: false, ...address };
  return version.includes("-")
    ? undefined
    : { enabled: false, channel: "public", base: PUBLIC_BASE };
}

/**
 * Switch updates on or off; switched off, anything staged is removed. The setting is written at
 * once, so work under way stops at its next look; what was staged goes under the install lock, so
 * an activation in another process never moves `current` to a folder being removed (Codex). While
 * the lock is held, its holder finds updates off and removes it itself.
 */
export async function setUpdates(
  install: Install,
  on: boolean,
  version = pompomVersion(),
): Promise<void> {
  const config = readConfig(install) ?? rebuiltConfig(install, version);
  if (!config)
    throw new UpdateRefused(
      "This install's update setting cannot be read; paste the install line again.",
    );
  writeJson(join(install.data, CONFIG), { ...config, enabled: on });
  if (on) return;
  try {
    await withInstallLock(install, () => {
      // Read again under the lock: switched on again meanwhile, what is staged stays.
      if (!readConfig(install)?.enabled) dropStaged(install, readState(install));
    });
  } catch (error) {
    if (!(error instanceof UpdateBusy)) throw error;
  }
}

/** What is staged, removed with its record; never the version running or the one `current` names. */
function dropStaged(install: Install, state: UpdateState): void {
  if (
    state.staged &&
    state.staged !== basename(install.running) &&
    state.staged !== currentVersion(install)
  )
    removeVersion(install, state.staged);
  clearStaged(state);
  writeState(install, state);
}

const currentVersion = (install: Install) => currentName(install);

export interface CheckOptions {
  install: Install;
  now?: number;
  /** The keys built in; tests give their own, never the real ones. */
  trust?: Trust;
  /** This computer's system and processor, as packages name them. */
  system?: string;
  /** Fetch a file; tests give a stand-in. */
  fetch?: (
    url: string,
    maxBytes: number,
    config: UpdateConfig,
    kind?: OutboundLog["kind"],
    signal?: AbortSignal,
  ) => Promise<Buffer>;
  /** Only say whether a newer release exists. */
  checkOnly?: boolean;
  /** The version this process is; tests give theirs. */
  runningVersion?: string;
  /** Asked for by hand (`pompom update`): a new version is staged now, without the spread's wait. */
  byHand?: boolean;
  /** A number from 0 to 1 for the spread's wait; tests give theirs. */
  random?: () => number;
}

export interface CheckResult {
  state: "off" | "current" | "newer" | "staged" | "moved" | "failed";
  said: string;
  version?: string;
  /** The network was not there (a lookup or a connection failed): worth asking again within the hour. */
  retrySoon?: boolean;
  /** The version the words speak of, when it is not `version` (kept as `saidAbout`). */
  about?: string;
}

/** The friends' channel and the second address: their own folder only, no redirects; the public one: GitHub's hosts. */
const defaultFetch = (
  url: string,
  maxBytes: number,
  config: UpdateConfig,
  kind: OutboundLog["kind"] = "update-check",
  signal?: AbortSignal,
) =>
  fetchLimited(url, {
    // The second address is on withpompom.com, like the friends' folder, never GitHub's hosts.
    hosts: config.base === SECOND_PUBLIC_BASE ? HOSTS.friends : HOSTS[config.channel],
    maxBytes,
    ...(signal ? { signal } : {}),
    // This account's log of updates and downloads, in the Call log (docs/outbound-log-plan.md).
    log: { dir: machineDir(), kind },
    // Through the proxy this computer is set to use, if any (decision 4).
    proxyFor: (host: string) => proxyFor(host),
    ...(config.channel === "friends" || config.base === SECOND_PUBLIC_BASE
      ? { prefix: `${config.base}/`, redirects: false }
      : {}),
  });

/** Ask for a file and its signature beside it; a missing key file is no key change. */
async function pair(
  fetch: NonNullable<CheckOptions["fetch"]>,
  config: UpdateConfig,
  name: string,
  optional = false,
): Promise<[Buffer, Buffer] | undefined> {
  try {
    const body = await fetch(`${config.base}/${name}`, 16 * 1024, config);
    const sig = await fetch(`${config.base}/${name}.sig`, 1024, config);
    return [body, sig];
  } catch (error) {
    if (optional && error instanceof FetchFailed && /answered 404/.test(error.message))
      return undefined;
    throw error;
  }
}

/** The version a check compares with: what `current` leads to, never older than what runs. */
const activeVersion = (install: Install) => {
  const c = currentVersion(install);
  const running = pompomVersion();
  return c && compareVersions(c, running) > 0 ? c : running;
};

/**
 * One check, under the install lock: never throws; what happened is recorded and returned in plain
 * words. It stages a newer version; it never moves `current` (activateStaged does, when it is safe).
 */
export async function checkForUpdate(o: CheckOptions): Promise<CheckResult> {
  const now = o.now ?? Date.now();
  try {
    return await withInstallLock(o.install, async () => {
      // Switching updates off ends what is under way, not only what comes after it (2.3).
      const off = new AbortController();
      const watch = setInterval(() => {
        if (!readConfig(o.install)?.enabled) off.abort();
      }, 2000);
      watch.unref();
      try {
        return await check(o, now, off.signal);
      } finally {
        clearInterval(watch);
      }
    });
  } catch (error) {
    if (error instanceof UpdateBusy)
      return {
        state: "failed",
        said: lockStuckSaid(o.install) ?? `${error.message} Pompom tries again later.`,
      };
    throw error;
  }
}

/**
 * At the start of a check, under the lock (2.4): staging folders left by a check cut off more than a
 * day ago go, and versions nothing will use: not running, not current, not staged, not the way back
 * of the last move or of a version on trial. Never fails the check.
 */
async function houseKeeping(install: Install, now: number): Promise<void> {
  try {
    for (const name of readdirSync(install.data)) {
      if (!name.startsWith(".update-")) continue;
      const path = join(install.data, name);
      try {
        if (now - statSync(path).mtimeMs > 24 * 60 * 60 * 1000 && isStagingFolder(path))
          rmSync(path, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // This one stays; the others are still looked at.
      }
    }
  } catch {
    // Tried again at the next check.
  }
  try {
    const state = readState(install);
    const keep = [state.staged, state.moved?.from, readTrial(install)?.from].filter(
      (v): v is string => v !== undefined,
    );
    await tidyVersions(install, keep);
  } catch {
    // As above.
  }
}

const clearStaged = (state: UpdateState) => {
  state.staged = undefined;
  state.stagedKey = undefined;
};

/**
 * What is recorded as staged is true: its folder is whole, it was not gone back from, it is not
 * newer than what the release file now names (a version withdrawn by signing again is never moved
 * to), and the key that signed it has not been revoked since.
 */
function stagedStillHolds(
  install: Install,
  state: UpdateState,
  release: { version: string },
  trust: Trust,
): boolean {
  const staged = state.staged as string;
  return (
    versionIsWhole(join(install.data, "versions", staged)) &&
    !state.rejected.includes(staged) &&
    compareVersions(release.version, staged) >= 0 &&
    (state.stagedKey === undefined || state.stagedKey in trust.signing)
  );
}

async function check(o: CheckOptions, now: number, signal: AbortSignal): Promise<CheckResult> {
  const state = readState(o.install);
  settleClock(state, now);
  let askedSecond = false;
  let githubAnswered = false;
  // GitHub answered, and what failed after is this computer's own (the week's wait after a
  // staging that failed, or staging itself): GitHub's run of failures ends too (ultrareview).
  let ownFailure = false;
  // While a fetched version is staged, a failure is this computer's, not the address's (2.6).
  let staging = false;
  const done = (answer: CheckResult): CheckResult => {
    if (githubAnswered && !askedSecond && (answer.state !== "failed" || ownFailure || staging)) {
      state.publicFailingSince = undefined;
      state.publicFailingLast = undefined;
    }
    const r = askedSecond ? { ...answer, said: `${answer.said} (${SECOND_SAID})` } : answer;
    // Timed from when the check ended, so a long download never shortens the day or the wait (Codex).
    const ended = o.now ?? Date.now();
    state.lastCheck = ended;
    state.said = r.said;
    state.saidAbout = r.about ?? r.version;
    state.stuck = undefined;
    // Anything but a network away ends the day's check: done, or refused for the day.
    if (!r.retrySoon) {
      state.retryAt = undefined;
      state.retries = undefined;
      state.lastDone = ended;
    }
    try {
      writeState(o.install, state);
    } catch {
      return { ...r, said: `${r.said} (Pompom could not keep a record of this check.)` };
    }
    return r;
  };
  const config = readConfig(o.install);
  if (!config) return { state: "off", said: SETTING_DAMAGED };
  if (!config.enabled) return { state: "off", said: "Updates are switched off on this computer." };
  // Only for a check that goes ahead: with updates off, or the setting damaged, the server's tick
  // still asks every ten minutes, and nothing is tidied then (ultrareview).
  await houseKeeping(o.install, now);
  state.address = { channel: config.channel, base: config.base };
  const built = o.trust ?? BUILT_IN_TRUST;
  if (!built)
    return done({
      state: "failed",
      said: "This build carries no update keys, so it does not update itself.",
    });
  const fetchAny = o.fetch ?? defaultFetch;
  const fetch: typeof fetchAny = (url, maxBytes, c, kind) =>
    fetchAny(url, maxBytes, c, kind, signal);
  const active = activeVersion(o.install);
  const fromBase = async (config: UpdateConfig): Promise<CheckResult> => {
    let trust: Trust =
      state.trust && state.trust.generation >= built.generation
        ? { recovery: built.recovery, ...state.trust }
        : built;
    const keys = await pair(fetch, config, "keys.json", true);
    if (keys) {
      trust = trustAfter(trust, readKeyFile(keys[0], keys[1], trust, now));
      state.trust = { generation: trust.generation, signing: trust.signing };
      if (trust.expires !== undefined) state.trust.expires = trust.expires;
      if (trust.issued !== undefined) state.trust.issued = trust.issued;
      // At once, not after the release file: one that cannot be fetched must not leave a version
      // signed by a revoked key waiting to be moved to.
      if (state.stagedKey !== undefined && !(state.stagedKey in trust.signing)) clearStaged(state);
    }
    const got = (await pair(fetch, config, "release.json")) as [Buffer, Buffer];
    const slot = `${config.channel}:${trust.generation}`;
    const accepted = state.accepted[slot];
    const release = readRelease(got[0], got[1], {
      trust,
      channel: config.channel,
      acceptedSerial: state.serials[slot] ?? 0,
      ...(accepted ? { acceptedBytes: Buffer.from(accepted, "base64") } : {}),
      now,
    });
    state.serials[slot] = release.serial;
    state.accepted[slot] = got[0].toString("base64");
    // GitHub answered with a release file Pompom accepts; its week of failures ends only if the
    // whole check then goes well, so a package GitHub cannot serve still counts (Claude review).
    if (config.base === PUBLIC_BASE) githubAnswered = true;
    if (state.staged && !stagedStillHolds(o.install, state, release, trust)) clearStaged(state);
    // The friends' last file names the public channel: crossed once its version is active.
    // Crossed only by a process that runs that version (a `current` link moved ahead of the
    // running process does not count), and keeping the setting as it is now, in case the user
    // switched updates off while the request was out (Codex).
    if (
      release.next === "public" &&
      compareVersions(o.runningVersion ?? pompomVersion(), release.version) >= 0
    ) {
      writeJson(join(o.install.data, CONFIG), {
        ...(readConfig(o.install) ?? config),
        channel: "public",
        base: PUBLIC_BASE,
      });
      state.address = { channel: "public", base: PUBLIC_BASE };
      return done({
        state: "current",
        said: `Up to date: ${active}. From now on Pompom follows its public releases.`,
      });
    }
    if (compareVersions(release.version, active) <= 0)
      return done({ state: "current", said: `Up to date: ${active}.`, version: active });
    if (state.rejected.includes(release.version))
      return done({
        state: "current",
        said: `${release.version} was gone back from, so Pompom stays on ${active}.`,
      });
    // This computer's package first, so a check says what an update would (an Intel Mac and a
    // public release without Intel's build; 7 December 2026).
    const pkg = release.packages[o.system ?? `${platform().system}-${process.arch}`];
    if (!pkg)
      return done({
        state: "current",
        said: `${release.version} has no package for this computer yet.`,
        about: release.version,
      });
    // Already downloaded and waiting for its move: the check says so, never "ready to install" as if
    // nothing had come (found on Windows on Day 0, 23 December 2026). Only a running server moves
    // it, so the words say so (Claude review). The state stays "newer", so
    // `pompom update --check` never moves anything.
    if (o.checkOnly)
      return done({
        state: "newer",
        said:
          state.staged === release.version
            ? `${release.version} is ready; Pompom moves to it once it is running and nobody has written for half an hour.`
            : `${release.version} is ready to install.`,
        version: release.version,
      });
    if (state.staged !== release.version) {
      // The spread's wait (2.7): the first time this computer sees the version it picks when to
      // stage it, kept in the record so a restart keeps it; by hand there is no wait.
      if (state.spread?.version !== release.version) {
        const wait = Math.floor((o.random ?? Math.random)() * SPREAD_MS);
        // A newer version seen while an earlier one still waited keeps that earlier end, never a
        // later one, so frequent releases cannot put staging off for ever (ultrareview).
        // Only a version still pending: newer than the active one, not gone back from, not staged
        // (a spread kept from the last move is over, and a new version waits afresh; Claude review).
        const waiting =
          state.spread !== undefined &&
          state.staged !== state.spread.version &&
          compareVersions(state.spread.version, active) > 0 &&
          !state.rejected.includes(state.spread.version);
        const at = waiting ? Math.min(state.spread?.at ?? now + wait, now + wait) : now + wait;
        state.spread = { version: release.version, at };
      }
      // A version that failed staging is tried again a week later, not each day (2.4).
      const failed = state.stageFailed;
      if (!o.byHand && failed?.version === release.version && now - failed.at < STAGE_RETRY_MS) {
        ownFailure = true;
        return done({
          state: "failed",
          said: `${release.version} could not be made ready on this computer; Pompom tries it again ${inDays(failed.at + STAGE_RETRY_MS - now)}.`,
          about: release.version,
        });
      }
      // A wait of minutes is not waited: the check itself may end after it, and the next one
      // would then be a day away (Claude review). A longer one ends at the first daily check after it.
      if (!o.byHand && state.spread.at - now > SPREAD_SKIP_MS)
        return done({
          state: "newer",
          said: `${release.version} is out; Pompom installs it at its first daily check ${fromNow(state.spread.at - now)}.`,
          version: release.version,
        });
      const archive = await fetch(
        `${config.base}/${pkg.name}`,
        pkg.size,
        config,
        "update-download",
      );
      // Switched off while it downloaded: nothing staged.
      if (!readConfig(o.install)?.enabled)
        return { state: "off", said: "Updates were switched off; nothing was installed." };
      // Bytes not the ones signed for are the address's failure, so they count towards the second
      // address; only what follows is this computer's (Codex).
      checkPackage(pkg, archive);
      staging = true;
      try {
        await stageVersion(o.install, release.version, pkg, archive);
      } catch (error) {
        // The package came, but this computer could not stage it: not asked for again each day.
        if (error instanceof FetchFailed && !error.network)
          state.stageFailed = { version: release.version, at: now };
        throw error;
      }
      staging = false;
      state.stageFailed = undefined;
      // Switched off while it was staged: what was staged goes (Codex).
      if (!readConfig(o.install)?.enabled) {
        removeVersion(o.install, release.version);
        return { state: "off", said: "Updates were switched off; nothing was installed." };
      }
      state.staged = release.version;
      state.stagedKey = release.key;
    }
    return done({
      state: "staged",
      said: `${release.version} is ready; Pompom moves to it once nobody has written for half an hour.`,
      version: release.version,
    });
  };
  const failed = (error: unknown): CheckResult => {
    if (error instanceof UpdateRefused && error.clock)
      return done({
        state: "failed",
        said: "This computer's clock looks wrong, so Pompom is not updating; check the date and time in System Settings.",
      });
    if (error instanceof UpdateRefused && error.stale)
      return done({ state: "failed", said: error.message });
    const why =
      error instanceof UpdateRefused || error instanceof FetchFailed
        ? error.message
        : "Something went wrong.";
    // A network that was not there (a Mac just woken, offline for a while): the check stays due and
    // is asked again once the computer looks online, each wait twice the last, kept in the state
    // so a restart keeps it (27 October 2026; Codex).
    if (error instanceof FetchFailed && error.network) {
      state.retries = (state.retries ?? 0) + 1;
      const wait = Math.min(RETRY_MS * 2 ** (state.retries - 1), RETRY_MAX_MS);
      state.retryAt = (o.now ?? Date.now()) + wait;
      return done({
        state: "failed",
        said: `The last check did not finish: ${why} Pompom tries again ${inAbout(wait)}, once this computer is online.`,
        retrySoon: true,
      });
    }
    return done({
      state: "failed",
      said: `The last check did not finish: ${why} Pompom tries again tomorrow.`,
    });
  };
  // Public installs only: after seven days in a row of GitHub not reached or its answer refused, the
  // check also asks the second address for the same signed files, which is never recorded as this
  // computer's address; the first check GitHub answers ends it (2.6, decision 2).
  const fromGitHub = config.channel === "public" && config.base === PUBLIC_BASE;
  // Switched off while it ran: nothing is recorded, since the record read at the start would put
  // back what switching off just cleared (Claude review), and it is no failure of the address.
  const switchedOff: CheckResult = {
    state: "off",
    said: "Updates were switched off; nothing was installed.",
  };
  try {
    return await fromBase(config);
  } catch (error) {
    if (signal.aborted) return switchedOff;
    const githubFailed =
      error instanceof FetchFailed || (error instanceof UpdateRefused && !error.clock);
    if (!fromGitHub || staging || !githubFailed) return failed(error);
    const run = failingRun(state.publicFailingSince, state.publicFailingLast, now);
    state.publicFailingSince = run.since;
    state.publicFailingLast = run.last;
    if (now - run.since < SECOND_ADDRESS_AFTER_MS || signal.aborted) return failed(error);
    askedSecond = true;
    try {
      return await fromBase({ ...config, base: SECOND_PUBLIC_BASE });
    } catch (second) {
      if (signal.aborted) return switchedOff;
      // GitHub's failure is the one said, since GitHub is the address this computer follows,
      // unless the second address answered and this computer could not stage what it sent.
      return failed(staging ? second : error);
    }
  }
}

/**
 * Something holding updates back, kept as the last result so that Settings, `update status` and
 * doctor stop saying all is well; the next check that finishes, or a move, replaces it.
 */
export async function sayUpdateStuck(install: Install, said: string): Promise<void> {
  try {
    await withInstallLock(install, () => {
      const state = readState(install);
      state.said = said;
      state.saidAbout = undefined;
      state.stuck = true;
      writeState(install, state);
    });
  } catch {
    // Busy, or nowhere to keep it: the next failure says it again.
  }
}

/**
 * A lock held for more than a day, said; undefined for an ordinary wait. Worked out from the lock
 * each time and never written: the record belongs to whoever holds the lock (Codex), and this way it
 * ends by itself when the lock does.
 */
export function lockStuckSaid(install: Install): string | undefined {
  const lock = join(install.data, ".install-lock");
  if (lockAge(lock) > LOCK_STUCK_MS && !lockIsDead(lock)) return LOCK_STUCK;
  // A dead lock is not stuck: the next update takes it over, unless a guard nothing clears stands
  // in the way (2.8 b). A guard is held for a moment, so one more than a day old is left over.
  const guard = `${lock}-taking`;
  if (
    existsSync(lock) &&
    lockIsDead(lock) &&
    lockAge(guard) > LOCK_STUCK_MS &&
    !guardWouldClear(guard)
  )
    return guardStuck(guard);
  return undefined;
}

/** Said by doctor and the update's status when a left-over guard keeps a dead lock in place. */
export const guardStuck = (guard: string) =>
  `An install or update of Pompom stopped part way and left a folder Pompom cannot clear by itself, so Pompom cannot update. Remove the folder ${guard}, then Pompom updates again.`;

/** The checked copy of the records before a move; one that fails is said, and still stops the move. */
export async function copyRecordsOrSay(
  install: Install | undefined,
  copy: () => Promise<unknown>,
  now = Date.now(),
): Promise<void> {
  try {
    await copy();
  } catch (error) {
    if (!install) throw error;
    // One count covers both copies, before current moves and before the server restarts (2.5).
    // After seven days of failures the move goes ahead without it: the update does not change those
    // records, going back leaves them as they are, and notes are never touched (decision 3).
    let since: number | undefined;
    try {
      since = await withInstallLock(install, () => {
        const state = readState(install);
        settleClock(state, now);
        const run = failingRun(state.recordsFailingSince, state.recordsFailingLast, now);
        state.recordsFailingSince = run.since;
        state.recordsFailingLast = run.last;
        writeState(install, state);
        return run.since;
      });
    } catch {
      // Busy, or nowhere to keep it: counted at the next failure.
    }
    if (since !== undefined && now - since >= RECORDS_GIVE_UP_MS) return;
    await sayUpdateStuck(install, RECORDS_STUCK);
    throw error;
  }
  if (install && readState(install).recordsFailingSince !== undefined)
    await withInstallLock(install, () => {
      const state = readState(install);
      state.recordsFailingSince = undefined;
      state.recordsFailingLast = undefined;
      writeState(install, state);
    }).catch(() => {
      // Cleared at the next copy that works.
    });
}

/**
 * The version `pompom update --back` would go back to: only once `current` really leads to the
 * version moved to (a move that failed after its record leaves nothing to go back from, and going
 * back then would refuse the new version for good; Fable review), and only while it is still kept.
 */
function wayBack(install: Install, state: UpdateState): string | undefined {
  const m = state.moved;
  if (!m || currentName(install) !== m.to) return undefined;
  return versionIsWhole(join(install.data, "versions", m.from)) ? m.from : undefined;
}

/** The longest wait between two daily checks (checkDueAt): 28 hours. */
const CHECK_GAP_MAX_MS = 28 * 60 * 60 * 1000;

/** Words kept before `saidAbout` was: the version they lead with, if they speak of one. */
const SAID_VERSION =
  /^(\d+\.\d+\.\d+\S*) (?:is out;|is ready|could not be made ready|has no package)|^Up to date: (\d+\.\d+\.\d+(?:-[\w-]+(?:\.\d+)*)?)\./;

/**
 * The last check's words as they read now, one line for Settings, `update status` and doctor.
 * Words about a version this computer has reached since (moved to by itself, or installed by
 * hand) say it is up to date instead; a version waiting its spread says how long, from now rather
 * than from when it was checked (23 November 2026: "make it more clear and intuitive").
 */
export function updateLine(s: UpdateState, running: string, now = Date.now()): string | undefined {
  if (s.said === undefined || s.stuck) return s.said;
  const old = SAID_VERSION.exec(s.said);
  const about = s.saidAbout ?? old?.[1] ?? old?.[2];
  if (about === undefined) return s.said;
  const vs = compareVersions(about, running);
  if (s.said.startsWith("Up to date")) {
    // Up to date then, and newer since: the same words for the version running, the rest kept
    // (such as following the public releases from now on).
    if (vs >= 0) return s.said;
    const then = `Up to date: ${about}.`;
    return s.said.startsWith(then)
      ? `Up to date: ${running}.${s.said.slice(then.length)}`
      : `Up to date: ${running}.`;
  }
  if (vs <= 0) return `Up to date: ${running}.`;
  if (s.spread?.version === about && s.staged !== about && s.said.includes(" is out;")) {
    // Installed at the first daily check after the wait ends: at most a check's gap after it.
    const wait = s.spread.at - now;
    if (wait <= 0) return `${about} is out; Pompom installs it at its next daily check.`;
    const days = Math.ceil((wait + CHECK_GAP_MAX_MS) / (24 * 60 * 60 * 1000));
    return `${about} is out; Pompom installs it by itself within ${days} days.`;
  }
  return s.said;
}

/** What `pompom doctor` says of updates: the last result, and the way back when there is one. */
export function updateReport(install: Install): {
  state: "ok" | "warn";
  facts: Record<string, boolean>;
  said: string;
} {
  const config = readConfig(install);
  const state = readState(install);
  const back = wayBack(install, state);
  const held = lockStuckSaid(install);
  const stuck = config?.enabled === true && (state.stuck === true || held !== undefined);
  const last = !config
    ? SETTING_DAMAGED
    : !config.enabled
      ? "Updates are switched off on this computer."
      : (held ?? updateLine(state, pompomVersion()) ?? "No check has finished yet.");
  return {
    state: !config || stuck ? "warn" : "ok",
    facts: {
      updates: config?.enabled === true,
      damaged: !config,
      stuck,
      waiting: state.staged !== undefined,
      canGoBack: back !== undefined,
    },
    said: back ? `${last} pompom update --back goes back to ${back}.` : last,
  };
}

/**
 * Move `current` to the staged version, under the install lock, after the record of the move is
 * written. The caller has made the records' copy and found nobody writing; the setting is read
 * again here, so switching off just before still stops it.
 */
export async function activateStaged(
  install: Install,
  o: {
    /** Asks the staged version's own program `version --check`; tests give a stand-in. */
    ask?: (folder: string, version: string) => Promise<void>;
  } = {},
): Promise<CheckResult> {
  try {
    return await withInstallLock(install, async () => {
      const state = readState(install);
      if (!state.staged) return { state: "current", said: "Nothing is waiting to be installed." };
      if (!readConfig(install)?.enabled) {
        // Switched off while this held the lock: what was staged goes here (setUpdates).
        dropStaged(install, state);
        return { state: "off", said: "Updates are switched off on this computer." };
      }
      if (!versionIsWhole(join(install.data, "versions", state.staged))) {
        clearStaged(state);
        writeState(install, state);
        return {
          state: "failed",
          said: "The version staged has gone; it is fetched again at the next check.",
        };
      }
      const to = state.staged;
      if (state.rejected.includes(to)) {
        clearStaged(state);
        writeState(install, state);
        return { state: "current", said: `${to} was gone back from, so it is not installed.` };
      }
      const from = currentVersion(install) || basename(install.running);
      // Never back: something newer may have been installed since this was staged (Codex).
      if (compareVersions(to, from) <= 0) {
        clearStaged(state);
        writeState(install, state);
        return { state: "current", said: `Up to date: ${from}.` };
      }
      // Asked once more, just before: a power cut since staging can leave a record truer than the
      // files (2.8 c). One that no longer starts goes, and is fetched again at the next check.
      try {
        await (o.ask ?? askVersion)(join(install.data, "versions", to), to);
      } catch (error) {
        if (!(error instanceof FetchFailed)) throw error;
        removeVersion(install, to);
        clearStaged(state);
        // Tried again a week later, as a version that failed staging is (2.4), not fetched daily.
        state.stageFailed = { version: to, at: Date.now() };
        writeState(install, state);
        return {
          state: "failed",
          said: `${to} no longer starts on this computer, so Pompom stays on ${from} and tries ${to} again in a week.`,
        };
      }
      // Read again after the ask: updates switched off meanwhile stop the move, and what was staged
      // goes here, since switching off leaves it to the lock's holder (Codex).
      const after = readState(install);
      if (!readConfig(install)?.enabled) {
        dropStaged(install, after);
        return { state: "off", said: "Updates are switched off on this computer." };
      }
      if (after.staged !== to || !versionIsWhole(join(install.data, "versions", to)))
        return {
          state: "failed",
          said: "The version staged has gone; it is fetched again at the next check.",
        };
      // The record first; staged kept until the link has moved, so a crash in between is finished
      // at the next try, moving to the same staged version again.
      after.moved = { from, to };
      writeState(install, after); // throws, and nothing moves, if the record cannot be written
      // Then the trial the keeper counts starts by (2.1); likewise nothing moves without it.
      writeTrial(install, from, to);
      moveCurrent(install, to);
      clearStaged(after);
      after.said = `Updated to ${to}.`;
      after.saidAbout = undefined;
      after.stuck = undefined;
      writeState(install, after);
      await tidyVersions(install, [from]);
      return { state: "moved", said: `Moving to ${to}.`, version: to };
    });
  } catch (error) {
    if (error instanceof UpdateBusy)
      return { state: "staged", said: lockStuckSaid(install) ?? error.message };
    const said = "Moving to the new version failed, so Pompom stays on this one and tries again.";
    await sayUpdateStuck(install, said);
    return { state: "failed", said };
  }
}

/**
 * Go back to the version moved from, as the record says (never judged by which program asks, so
 * the earlier version can run it). Pompom's own records stay as the newer version left them;
 * notes are untouched. The version gone back from is never installed again.
 */
export async function goBack(install: Install): Promise<CheckResult> {
  try {
    return await withInstallLock(install, () => {
      const state = readState(install);
      const m = state.moved;
      if (!m || !wayBack(install, state))
        return { state: "failed", said: "There is no earlier version kept to go back to." };
      state.rejected = [...new Set([...state.rejected, m.to])];
      clearStaged(state);
      writeState(install, state);
      moveCurrent(install, m.from);
      // Cleared only once the link has moved, so a failed going back can be tried again (Codex).
      state.moved = undefined;
      const said = `Going back to ${m.from}; ${m.to} will not be installed again. Pompom's own records stay as ${m.to} left them, and your notes are untouched.`;
      state.said = said;
      state.saidAbout = undefined;
      state.stuck = undefined;
      writeState(install, state);
      return { state: "moved", said, version: m.from };
    });
  } catch (error) {
    if (error instanceof UpdateBusy) return { state: "failed", said: error.message };
    throw error;
  }
}

/**
 * The going back a keeper began (docs/update-resilience-plan.md, 2.1): it started the version
 * before the one on trial, which did not start four times, and left a marker. Run by that earlier
 * version's server before it watches for new versions, and at each tick until it succeeds. Uses the
 * trial's own from and to, never `state.moved`, which may be damaged; under the lock, only while
 * `current` still leads to exactly that `to`, so a newer version installed meanwhile is never
 * overwritten. `rejected` is recorded first; the marker goes only once `current` leads to `from`.
 * Returns what it said, or undefined when there was nothing to finish.
 */
export async function finishGoingBack(install: Install): Promise<string | undefined> {
  const trial = wentBackFrom(install);
  if (!trial) return undefined;
  try {
    return await withInstallLock(install, () => {
      const t = wentBackFrom(install);
      if (!t || t.id !== trial.id) return undefined;
      const now = currentName(install);
      if (now !== t.to) {
        // Already on `from` (a going back finished before), or something newer installed: done.
        if (now !== "") endTrial(install);
        return undefined;
      }
      // Proven meanwhile by another notebook's server: it starts, so it stays (Claude review).
      if (trialProven(install, t)) {
        clearWentBack(install, t);
        return undefined;
      }
      // Never to a version that is not whole: `current` would lead nowhere (Claude review).
      if (!versionIsWhole(join(install.data, "versions", t.from))) {
        clearWentBack(install, t);
        const state = readState(install);
        state.said = `${t.to} did not start, and the version before it is no longer here to go back to. Paste the install line again to put Pompom right.`;
        state.saidAbout = undefined;
        state.stuck = true;
        writeState(install, state);
        return state.said;
      }
      const state = readState(install);
      state.rejected = [...new Set([...state.rejected, t.to])];
      if (state.staged === t.to) clearStaged(state);
      writeState(install, state);
      moveCurrent(install, t.from);
      state.moved = undefined;
      const said = `${t.to} did not start, so Pompom went back to ${t.from}.`;
      state.said = said;
      state.saidAbout = undefined;
      state.stuck = undefined;
      writeState(install, state);
      endTrial(install);
      return said;
    });
  } catch (error) {
    // Tried again at the next tick; the keeper goes on starting the earlier version meanwhile.
    if (error instanceof UpdateBusy) return undefined;
    throw error;
  }
}
