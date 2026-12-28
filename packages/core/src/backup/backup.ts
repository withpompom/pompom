// Backups of what the vault mirror cannot hold: Pompom's own records (recent undo, the journal,
// later proposals and decisions), and the vault's history as a git bundle, since a mirror copying
// .git while git writes can catch it half-way. Each copy is made in a private folder in the cache,
// sealed, and only then moved whole into "Pompom Backups" beside the vault.
//
// Every copy has its own id and names the copy it builds on, so a restore follows those links, not
// the clock. One copy is made at a time per vault.
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { CommandError } from "../commands/registry.ts";
import type { VaultHistory } from "../history/history.ts";
import { writeWhole } from "../history/objects.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import type { SecretStore } from "../platform/types.ts";
import { inside } from "../vault/paths.ts";
import type { Records } from "../write/records.ts";
import { open as openSealed, recoveryKey, seal } from "./seal.ts";

export const BACKUPS = "Pompom Backups";
const SUFFIX = ".pompom-backup";

/** Where a vault's copies go: a folder beside the vault, never inside it. */
export function backupFolder(root: string, vaultId: string): string {
  const real = realpathSync(root);
  // A vault that is a drive's own folder (D:\ on Windows) has nothing beside it: the copies would
  // land inside the vault.
  if (dirname(real) === real)
    throw new CommandError(
      "refused",
      "The vault is a whole drive, so there is no folder beside it for its backups. Keep the vault in a folder on the drive instead.",
    );
  return join(dirname(real), BACKUPS, vaultId);
}

const keyAccount = (vaultId: string) => `backup.${vaultId}`;

/** One backup at a time per vault, in this process; the vault lock keeps other processes out. */
const running = new Map<string, Promise<unknown>>();
function oneAtATime<T>(vaultId: string, fn: () => Promise<T>): Promise<T> {
  const before = running.get(vaultId) ?? Promise.resolve();
  const next = before.then(fn, fn);
  running.set(
    vaultId,
    next.catch(() => {}),
  );
  return next;
}

/** Wait for any copy being made for this vault, as the server does before it stops. */
export function backupsDone(vaultId: string): Promise<unknown> {
  return running.get(vaultId) ?? Promise.resolve();
}

/**
 * The vault's backup key from the Keychain. With `create`, one is made if there is none. The
 * recovery key is never stored anywhere: it is the key itself, written out for a person.
 */
export async function backupKey(
  keychain: SecretStore,
  vaultId: string,
  create: boolean,
): Promise<Buffer | null> {
  const known = await keychain.getBytes(keyAccount(vaultId));
  if (known?.length === 32) return known;
  if (!create) return null;
  const key = randomBytes(32);
  await keychain.set(keyAccount(vaultId), key);
  return key;
}

/** Keep a key typed in from its recovery form, after it opened a copy, as on a new Mac. */
export async function rememberKey(keychain: SecretStore, vaultId: string, key: Buffer) {
  await keychain.set(keyAccount(vaultId), key);
}

/** What a copy holds, besides the records and the bundle themselves. Inside the sealed part. */
export interface Contents {
  vaultId: string;
  /** This copy's own id, also the start of its file name. */
  id: string;
  /** The copy this one builds on, for an incremental copy; null for a full one. */
  parent: string | null;
  at: number;
  kind: "full" | "incremental";
  /** Every ref the history had, and its object. */
  refs: Record<string, string>;
  /** Every file the last checkpoint holds, by path, with its git blob id. */
  notes: Record<string, string>;
  records: number;
  bundle: number;
}

export interface BackupFile {
  file: string;
  id: string;
  at: number;
  kind: "full" | "incremental";
}

/** A copy's id: when it was made, to the millisecond, and random characters. Sorts by time. */
function newId(at: number): string {
  const stamp = new Date(at)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.(\d+)Z$/, "$1Z");
  return `${stamp}-${randomBytes(4).toString("hex")}`;
}

/** The copies in a folder, oldest first by the time in their names. */
export function listBackups(folder: string): BackupFile[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  const out: BackupFile[] = [];
  for (const name of names) {
    const m = /^((\d{8})T(\d{6})(\d{3})Z-[0-9a-f]{8})-(full|incremental)\.pompom-backup$/.exec(
      name,
    );
    if (!m) continue;
    const [, id, d, t, ms, kind] = m as unknown as [
      string,
      string,
      string,
      string,
      string,
      "full" | "incremental",
    ];
    const at = Date.UTC(
      Number(d.slice(0, 4)),
      Number(d.slice(4, 6)) - 1,
      Number(d.slice(6, 8)),
      Number(t.slice(0, 2)),
      Number(t.slice(2, 4)),
      Number(t.slice(4, 6)),
      Number(ms),
    );
    out.push({ file: join(folder, name), id, at, kind });
  }
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

const dayOf = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
const weekOf = (at: number) => {
  const d = new Date(at);
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return dayOf(monday.getTime());
};

/**
 * Which copies to keep: every copy from the last 24 hours, the first full one of each day for 7
 * days, and the first full one of each week for 4 weeks; and every copy a kept one builds on, back
 * to its full copy, so each kept copy can be put back. `parents` says what each copy builds on;
 * without it, a copy is taken to build on the one before it.
 */
export function toKeep(
  all: BackupFile[],
  now: number,
  parents?: Map<string, string | null>,
): Set<string> {
  const keep = new Set<string>();
  const day = 24 * 3600 * 1000;
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const b of all) {
    const age = now - b.at;
    if (age <= day) keep.add(b.file);
    if (b.kind !== "full") continue;
    if (age <= 7 * day && !days.has(dayOf(b.at))) {
      days.add(dayOf(b.at));
      keep.add(b.file);
    }
    if (age <= 28 * day && !weeks.has(weekOf(b.at))) {
      weeks.add(weekOf(b.at));
      keep.add(b.file);
    }
  }
  // What each kept copy builds on stays too.
  const byId = new Map(all.map((b) => [b.id, b]));
  const before = (x: BackupFile): BackupFile | undefined => {
    if (parents?.has(x.id)) {
      const p = parents.get(x.id);
      return p ? byId.get(p) : undefined;
    }
    const i = all.indexOf(x);
    return i > 0 ? all[i - 1] : undefined;
  };
  for (const b of all) {
    if (!keep.has(b.file) || b.kind === "full") continue;
    let at: BackupFile | undefined = b;
    for (let guard = 0; at && at.kind !== "full" && guard < all.length; guard++) {
      at = before(at);
      if (at) keep.add(at.file);
    }
  }
  return keep;
}

interface State {
  vaultId: string;
  /** The fingerprint of the key the chain was made with. */
  key: string;
  recordsHash: string;
  /** Every ref the last copy held, so the next one holds only what is new. */
  refs: Record<string, string>;
  last: string;
  fullDay: string;
  /** What each copy builds on, for keeping chains whole. */
  parents: Record<string, string | null>;
}

export interface BackupDeps {
  root: string;
  vaultId: string;
  cacheDir: string;
  records: Records;
  history: VaultHistory;
  keychain: SecretStore;
  now?: () => number;
}

export interface BackupResult {
  /** The copy made, or null when nothing had changed or there is no key yet. */
  file: string | null;
  kind?: "full" | "incremental";
  /** Until the user has been shown it once: the key a new Mac needs. */
  recoveryKey?: string;
  reason?: string;
}

function writeFlushed(path: string, bytes: Buffer) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeWhole(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether a copy can still be put back: it and every copy it builds on, back to a full one, are
 * there. Someone may have moved or deleted one by hand.
 */
function chainThere(copies: BackupFile[], state: State): boolean {
  const byId = new Map(copies.map((b) => [b.id, b]));
  let id: string | null | undefined = state.last;
  for (let guard = 0; id && guard <= copies.length; guard++) {
    const copy = byId.get(id);
    if (!copy) return false;
    // What it builds on as recorded when it was made: a file's name can be changed by hand.
    const parent: string | null | undefined = state.parents?.[id];
    if (parent === null || (!state.parents && copy.kind === "full")) return true;
    id = parent;
  }
  return false;
}

/** Folders a sync service watches. Pompom's plain working files must never be in one. */
const SYNCED = [
  `${sep}Library${sep}Mobile Documents${sep}`,
  `${sep}Library${sep}CloudStorage${sep}`,
  `${sep}Dropbox${sep}`,
  `${sep}Google Drive${sep}`,
  `${sep}OneDrive`,
  `${sep}iCloudDrive${sep}`,
];

/**
 * A private folder in the cache for unencrypted working files: owner-only, not a link, and outside
 * the vault, the backup folder and any synced folder, so nothing unencrypted is ever mirrored.
 * Files left over from work a crash interrupted are removed.
 */
export function privateWork(cacheDir: string, root: string, name: string): string {
  // On a new Mac the cache is not there yet: made owner-only, then checked like any other.
  // Checked as private, with no folder above it others can change, before anything is written.
  makePrivateDir(cacheDir);
  // As the disk spells each name: a Mac takes Cache and cache for one folder, so paths that differ
  // only in case are the same place.
  const real = realpathSync.native;
  const cache = real(cacheDir);
  const vault = real(root);
  const named = join(dirname(vault), BACKUPS);
  // Where the backup folder really is, if it is a link to somewhere else.
  const backups = [named];
  if (existsSync(named)) {
    backups.push(real(named));
    // Each vault's own folder in it may be such a link too.
    for (const f of readdirSync(named, { withFileTypes: true }))
      if (!f.isFile() && existsSync(join(named, f.name))) backups.push(real(join(named, f.name)));
  }
  // Compared as the system compares names (Windows ignores case), a drive's own folder included.
  const within = (a: string, b: string) => inside(b, a);
  const folded = (p: string) => (sep === "\\" ? p.toLowerCase() : p);
  const unsafe = (p: string) =>
    within(p, vault) ||
    backups.some((b) => within(p, b)) ||
    SYNCED.some((s) => folded(`${p}${sep}`).includes(folded(s)));
  if (unsafe(cache))
    throw new Error(
      "Pompom's cache is in the vault, the backup folder or a synced folder: unencrypted records would be synced, so nothing is done.",
    );
  const work = join(cache, name);
  // This folder is emptied below: never when the vault or its copies are in it.
  if ([vault, ...backups].some((p) => within(p, work)))
    throw new Error(
      `The vault or its backups are in ${work}, which Pompom empties as it works, so nothing is done.`,
    );
  const st = lstatSync(work, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isDirectory()))
    throw new Error(`${work} is not a plain folder, so nothing unencrypted is written there.`);
  makePrivateDir(work);
  if (real(work) !== work || unsafe(work))
    throw new Error(`${work} is not where it seems, so nothing unencrypted is written there.`);
  // Only the files Pompom makes here, by their names: the vault or another disk may be mounted at
  // this folder, or at one in it.
  for (const f of readdirSync(work, { withFileTypes: true }))
    if (!f.isDirectory() && WORK_FILE.test(f.name)) rmSync(join(work, f.name), { force: true });
  return work;
}

/** The working files of a backup and a restore, with what SQLite and git put beside them. */
const WORK_FILE = /^(records|history|restore)-[0-9a-f]{12}\.(db|bundle)([-.][a-z]+)?$/;

/** Flush a folder, so names just made, renamed or removed in it survive a power cut. */
function flushFolder(dir: string): void {
  // Windows cannot open a folder to flush it (platform.ts, flushesFolders).
  if (!platform().flushesFolders) return;
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A short fingerprint of a key, kept with what depends on that key. Not the key. */
function fingerprint(key: Buffer): string {
  return createHash("sha256").update("pompom backup key").update(key).digest("hex").slice(0, 16);
}

const stateFileOf = (d: { cacheDir: string }) => join(d.cacheDir, "backup-state.json");
const shownFileOf = (d: { cacheDir: string }) => join(d.cacheDir, "backup-key-shown");

/** Whether the user has said they kept the recovery key for this vault's present key. */
function recoveryKept(d: { cacheDir: string; vaultId: string }, key: Buffer): boolean {
  try {
    return readFileSync(shownFileOf(d), "utf8").trim() === `${d.vaultId} ${fingerprint(key)}`;
  } catch {
    return false;
  }
}

/**
 * The user has kept the recovery key: hourly copies may start, and it is no longer shown. Tied
 * to the key, so a new key is shown, and waited for, again.
 */
export async function markRecoveryKept(d: {
  cacheDir: string;
  vaultId: string;
  keychain: SecretStore;
}): Promise<boolean> {
  const key = await backupKey(d.keychain, d.vaultId, false);
  if (!key) return false;
  makePrivateDir(d.cacheDir);
  writePrivateFile(shownFileOf(d), `${d.vaultId} ${fingerprint(key)}`);
  return true;
}

/**
 * Make a copy now, if anything changed since the last one (or always, with `force`). `create`
 * makes the key when there is none: only a person's own `pompom backup` does. Until the user
 * has been shown the recovery key, it comes back with every copy they make, and hourly copies
 * (without `create`) are not made at all.
 */
export function makeBackup(
  d: BackupDeps,
  o: { force?: boolean; create?: boolean } = {},
): Promise<BackupResult> {
  return oneAtATime(d.vaultId, async () => {
    const now = d.now?.() ?? Date.now();
    const key = await backupKey(d.keychain, d.vaultId, o.create === true);
    if (!key) return { file: null, reason: "There is no backup key yet: run pompom backup once." };
    const shown = recoveryKept(d, key);
    if (!o.create && !shown)
      return {
        file: null,
        reason: "Backups start once you have kept the recovery key: pompom backup --kept.",
      };
    const work = privateWork(d.cacheDir, d.root, "backup-work");
    const tag = randomBytes(6).toString("hex");
    const recordsCopy = join(work, `records-${tag}.db`);
    const bundleFile = join(work, `history-${tag}.bundle`);
    try {
      // A consistent copy of the records while they are in use.
      if (/'/.test(recordsCopy)) throw new Error("The cache's path cannot hold a quote.");
      d.records.db.exec(`VACUUM INTO '${recordsCopy}'`);
      const recordsBytes = readFileSync(recordsCopy);
      const recordsHash = createHash("sha256").update(recordsBytes).digest("hex");
      // Every ref, not only main: another branch or a tag changing is a change too.
      const refs: Record<string, string> = {};
      const listed = (
        await d.history.git.run(["for-each-ref", "--format=%(objectname) %(refname)"])
      ).out
        .toString("utf8")
        .split("\n")
        .filter(Boolean);
      for (const line of listed) {
        const [id, ref] = line.split(" ") as [string, string];
        refs[ref] = id;
      }
      let state: State | undefined;
      try {
        state = JSON.parse(readFileSync(stateFileOf(d), "utf8")) as State;
        // A copy made with another key cannot build on this one's chain.
        if (state.vaultId !== d.vaultId || state.key !== fingerprint(key)) state = undefined;
      } catch {
        state = undefined;
      }
      const sorted = (r: Record<string, string>) => JSON.stringify(Object.entries(r).sort());
      const sameRefs = !!state && sorted(state.refs) === sorted(refs);
      const folder = backupFolder(d.root, d.vaultId);
      const lastThere = !!state && chainThere(listBackups(folder), state);
      // Unchanged is enough only while the last copy can still be put back.
      if (!o.force && state && lastThere && state.recordsHash === recordsHash && sameRefs)
        return { file: null, reason: "Nothing changed since the last copy." };
      // The first copy of each day holds all of history; later ones only what is new since the
      // last, which must still be there to build on, with all that one builds on.
      const full = !state || !lastThere || state.fullDay !== dayOf(now);
      const known: string[] = [];
      if (!full && state)
        for (const id of new Set(Object.values(state.refs))) {
          const { code } = await d.history.git.run(["cat-file", "-e", id], { ok: [1, 128] });
          if (code === 0) known.push(id);
        }
      let bundle = Buffer.alloc(0);
      if (Object.keys(refs).length && (full || !sameRefs)) {
        try {
          await d.history.git.run([
            "bundle",
            "create",
            "--quiet",
            bundleFile,
            "--all",
            ...known.map((id) => `^${id}`),
          ]);
          bundle = readFileSync(bundleFile);
        } catch (error) {
          // Nothing new to put in it is not a failure: the copy then holds no bundle. Anything
          // else stops the copy, and the state stays as it was.
          if (!/empty bundle/i.test((error as Error).message)) throw error;
        }
      }
      const notes: Record<string, string> = {};
      for (const [path, f] of d.records.gitFiles()) notes[path] = f.blob;
      const id = newId(now);
      const contents: Contents = {
        vaultId: d.vaultId,
        id,
        parent: full ? null : (state?.last ?? null),
        at: now,
        kind: full ? "full" : "incremental",
        refs,
        notes,
        records: recordsBytes.length,
        bundle: bundle.length,
      };
      const json = Buffer.from(JSON.stringify(contents), "utf8");
      const length = Buffer.alloc(4);
      length.writeUInt32BE(json.length);
      const inner = zstdCompressSync(Buffer.concat([length, json, recordsBytes, bundle]));
      const sealed = seal(key, d.vaultId, inner);
      // Sealed in the cache, then moved whole into the folder a mirror watches.
      // A folder made for the first copy is flushed into its parents too.
      const made = mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (made)
        for (let at = folder; at.length >= made.length; at = dirname(at)) flushFolder(dirname(at));
      const partial = join(folder, `.partial-${tag}`);
      writeFlushed(partial, sealed);
      const final = join(folder, `${id}-${contents.kind}${SUFFIX}`);
      renameSync(partial, final);
      // The new copy is safely in place before any older one goes.
      flushFolder(folder);
      const parents: Record<string, string | null> = {
        ...(state?.parents ?? {}),
        [id]: contents.parent,
      };
      // Copies no longer kept go, everything a kept copy builds on staying; so do half-made ones
      // a crash left.
      const all = listBackups(folder);
      const keep = toKeep(all, now, new Map(Object.entries(parents)));
      for (const b of all)
        if (!keep.has(b.file)) {
          rmSync(b.file, { force: true });
          delete parents[b.id];
        }
      for (const name of readdirSync(folder))
        if (name.startsWith(".partial-")) rmSync(join(folder, name), { force: true });
      flushFolder(folder);
      const stateTemp = `${stateFileOf(d)}.${tag}`;
      writeFlushed(
        stateTemp,
        Buffer.from(
          JSON.stringify({
            vaultId: d.vaultId,
            key: fingerprint(key),
            recordsHash,
            refs,
            last: id,
            fullDay: full ? dayOf(now) : (state?.fullDay ?? dayOf(now)),
            parents,
          } satisfies State),
        ),
      );
      renameSync(stateTemp, stateFileOf(d));
      flushFolder(d.cacheDir);
      return {
        file: final,
        kind: contents.kind,
        ...(shown ? {} : { recoveryKey: recoveryKey(key) }),
      };
    } finally {
      for (const f of [recordsCopy, bundleFile]) rmSync(f, { force: true });
    }
  });
}

/** A copy opened: what it holds, its records file's bytes, and its bundle's. */
export function readBackup(
  key: Buffer,
  vaultId: string,
  file: string,
): { contents: Contents; records: Buffer; bundle: Buffer } {
  const inner = zstdDecompressSync(openSealed(key, vaultId, readFileSync(file)));
  const n = inner.readUInt32BE(0);
  const contents = JSON.parse(inner.subarray(4, 4 + n).toString("utf8")) as Contents;
  if (contents.vaultId !== vaultId) throw new Error("This copy belongs to another vault.");
  const records = inner.subarray(4 + n, 4 + n + contents.records);
  const bundle = inner.subarray(
    4 + n + contents.records,
    4 + n + contents.records + contents.bundle,
  );
  return { contents, records, bundle };
}

/**
 * After a forget: every copy made before it, and records a restore set aside, may still hold the
 * text. A fresh full copy is made from the cleaned history and records first, and only once it is
 * safely made do the earlier copies go, so there is never no backup. Without one (no key on this
 * Mac, or the copy failed) they are kept, and the reason returned.
 */
export async function forgetInBackups(
  d: BackupDeps,
): Promise<{ removed: number; fresh: string | null; kept: number; reason?: string }> {
  const folder = backupFolder(d.root, d.vaultId);
  const before = listBackups(folder);
  let fresh: string | null = null;
  let reason: string | undefined;
  if (before.length) {
    if (!(await backupKey(d.keychain, d.vaultId, false)))
      reason = "this Mac's Keychain has no key for them, so no fresh copy could be made first";
    else {
      // The next copy builds on nothing earlier: those are about to go.
      rmSync(stateFileOf(d), { force: true });
      try {
        fresh = (await makeBackup(d, { force: true, create: true })).file;
        if (!fresh) reason = "no fresh copy could be made first";
      } catch (error) {
        reason = `no fresh copy could be made first (${(error as Error).message})`;
      }
    }
  }
  return oneAtATime(d.vaultId, async () => {
    let removed = 0;
    if (fresh) {
      for (const b of before) {
        rmSync(b.file, { force: true });
        removed++;
      }
      flushFolder(folder);
    }
    for (const f of readdirSync(d.cacheDir))
      if (f.startsWith("records.db.before-restore-")) {
        rmSync(join(d.cacheDir, f), { force: true });
        removed++;
      }
    return { removed, fresh, kept: fresh ? 0 : before.length, ...(reason ? { reason } : {}) };
  });
}
