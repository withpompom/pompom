// Putting a backup back, with the server stopped and the vault lock held. The vault's own files are
// never touched: they come from the mirror. What comes back is Pompom's records and any history the
// repository lacks. Branches only ever move forward; a branch that went another way is kept as it
// is, and the backup's version is put beside it under a name of its own.

import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Git, ZERO } from "../history/git.ts";
import { blobId, writeWhole } from "../history/objects.ts";
import { mergePrivacyRecords, PRIVACY_REF } from "../history/privacy-records.ts";
import { snapshot } from "../history/snapshot.ts";
import { privateDatabase } from "../platform/private.ts";
import type { SecretStore } from "../platform/types.ts";
import { THREAD_SCHEMA } from "../write/ask-threads.ts";
import { swapInRecords } from "../write/records.ts";
import {
  backupFolder,
  backupKey,
  listBackups,
  privateWork,
  readBackup,
  rememberKey,
} from "./backup.ts";
import { fromRecoveryKey, WrongKey } from "./seal.ts";

export interface RestoreOptions {
  root: string;
  vaultId: string;
  cacheDir: string;
  keychain: SecretStore;
  /** A copy to put back; the newest when left out. */
  file?: string;
  /** The recovery key, for a Mac whose Keychain does not hold the key. */
  recoveryKey?: string;
  now?: () => number;
}

export interface RestoreResult {
  file: string;
  at: number;
  /** Copies opened: the full one and the incremental ones built on it. */
  copies: number;
  /** Branches and tags brought forward, made, or kept apart because they went another way. */
  refs: { moved: string[]; made: string[]; apart: string[] };
  /** Files that differ from what the copy knew, or are gone: kept as the vault has them. */
  changedSince: number;
  /** Unfinished changes from the copy, set aside for you. */
  setAside: number;
  /** Where the records that were there before went. */
  previous: string | null;
}

/** Written new, never through a link or over a file already there. */
function writeFlushed(path: string, bytes: Buffer) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeWhole(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export async function restoreBackup(o: RestoreOptions): Promise<RestoreResult> {
  const folder = backupFolder(o.root, o.vaultId);
  const all = listBackups(folder);
  if (all.length === 0) throw new Error(`There are no copies for this vault in ${folder}.`);
  const target = o.file
    ? all.find((b) => b.file === o.file || b.file.endsWith(`/${o.file}`) || b.id === o.file)
    : all.at(-1);
  if (!target) throw new Error(`No copy ${o.file} in ${folder}.`);

  // The key: the Keychain's, or the recovery key, kept once it has opened a copy.
  let key = await backupKey(o.keychain, o.vaultId, false);
  let typed = false;
  if (o.recoveryKey !== undefined) {
    key = fromRecoveryKey(o.recoveryKey);
    if (!key) throw new Error("That is not a recovery key: check it for a typing mistake.");
    typed = true;
  }
  if (!key)
    throw new Error("This Mac's Keychain has no key for these copies. Give the recovery key.");

  // The copies needed: this one, and each one it builds on, back to a full copy, by their links.
  const byId = new Map(all.map((b) => [b.id, b]));
  const opened: Array<ReturnType<typeof readBackup>> = [];
  for (let at: typeof target | undefined = target; at; ) {
    const c = readBackup(key, o.vaultId, at.file);
    opened.unshift(c);
    if (c.contents.parent === null) break;
    at = byId.get(c.contents.parent);
    if (!at)
      throw new Error(
        `A copy this one builds on (${c.contents.parent}) is missing, so it cannot be put back.`,
      );
    if (opened.length > all.length) throw new Error("The copies' links go round in a circle.");
  }
  if (typed) await rememberKey(o.keychain, o.vaultId, key);
  const last = opened.at(-1) as (typeof opened)[number];

  // Unencrypted working files only in a checked private folder, never in a synced one.
  const work = privateWork(o.cacheDir, o.root, "restore-work");
  // History: every bundle unpacked in order, then each ref brought in step.
  const git = new Git(o.root, o.cacheDir);
  if (!git.exists) await git.run(["init", "--quiet", "--template=", "--initial-branch=main"]);
  for (const [i, c] of opened.entries()) {
    if (c.bundle.length === 0) continue;
    const file = join(work, `restore-${randomBytes(6).toString("hex")}.bundle`);
    try {
      writeFileSync(file, c.bundle, { mode: 0o600, flag: "wx" });
      await git.run(["bundle", "unbundle", file]);
    } catch (error) {
      throw new Error(
        `Copy ${i + 1} of ${opened.length} could not be read into the history: ${(error as Error).message}`,
      );
    } finally {
      rmSync(file, { force: true });
    }
  }
  const stamp = new Date(o.now?.() ?? Date.now()).toISOString().replace(/[-:.]/g, "");
  const refs = { moved: [] as string[], made: [] as string[], apart: [] as string[] };
  for (const [ref, id] of Object.entries(last.contents.refs)) {
    if (!ref.startsWith("refs/") || !/^[0-9a-f]{40}$/.test(id)) continue;
    if ((await git.run(["check-ref-format", ref], { ok: [1, 128] })).code !== 0) continue;
    const now = await git.text(["rev-parse", "-q", "--verify", ref], { ok: [1, 128] });
    if (!now) {
      await git.run(["update-ref", ref, id, ZERO]);
      refs.made.push(ref);
    } else if (now === id) continue;
    else if (
      (await git.run(["merge-base", "--is-ancestor", now, id], { ok: [1, 128] })).code === 0
    ) {
      await git.run(["update-ref", ref, id, now]);
      refs.moved.push(ref);
    } else if (
      (await git.run(["merge-base", "--is-ancestor", id, now], { ok: [1, 128] })).code !== 0
    ) {
      if (ref === PRIVACY_REF) {
        // Privacy records gone two ways are joined, each file at its stricter mark: a past
        // version private on either side stays private.
        await git.run(["update-ref", ref, await mergePrivacyRecords(git, now, id), now]);
        refs.moved.push(ref);
        continue;
      }
      // Gone two ways: the repository's stays; the copy's is kept beside it, never over another.
      const apart = `refs/pompom/restored/${stamp}/${ref.replace(/^refs\//, "")}`;
      await git.run(["update-ref", apart, id, ZERO]);
      refs.apart.push(apart);
    }
  }
  const tip = await git.text(["rev-parse", "-q", "--verify", "refs/heads/main^{commit}"], {
    ok: [1, 128],
  });
  if (tip) {
    const check = await git.run(["fsck", "--connectivity-only", "--no-dangling", "--no-progress"], {
      ok: [1, 2],
    });
    if (check.code !== 0) throw new Error("The history is missing objects after the restore.");
  }

  // Records: the copy's, made ready apart first, then swapped in by a step the next start can
  // finish; the records there now are kept aside.
  const staged = join(o.cacheDir, `records.db.restoring-${stamp}`);
  writeFlushed(staged, last.records);
  let setAside = 0;
  const db = new Database(privateDatabase(staged));
  try {
    if (db.pragma("integrity_check", { simple: true }) !== "ok")
      throw new Error("The copy's records are damaged.");
    // Unfinished changes are set aside: the files may have moved on since the copy was made.
    setAside = db
      .prepare(
        "update changes set state = 'needs-you', note = 'Unfinished when the backup was made; put back by a restore.' where state not in ('done', 'reversed', 'needs-you')",
      )
      .run().changes;
    // History is read again from the repository as it now is.
    const meta = db.prepare("insert or replace into meta values (?, ?)");
    meta.run("git-head", tip || "");
    meta.run("person-tip", tip || "");
    db.prepare("delete from meta where key in ('forget-pending', 'person-lock')").run();
    db.prepare("delete from git_files").run();
    // Ask's threads are not put back: a thread forgotten or made private since the copy would
    // come back as it was. They last 7 days, and a restore starts them afresh.
    db.exec(THREAD_SCHEMA);
    db.prepare("delete from ask_threads").run();
    db.pragma("journal_mode = DELETE");
    db.close();
  } catch (error) {
    if (db.open) db.close();
    rmSync(staged, { force: true });
    throw error;
  }
  const previous = swapInRecords(o.cacheDir, staged, stamp);

  // Notes compared with what the copy knew; the vault's own files stay as they are.
  let changedSince = 0;
  for (const [path, id] of Object.entries(last.contents.notes)) {
    const s = snapshot(o.root, path, 20 * 1024 * 1024);
    if (s.kind !== "file" || blobId(s.bytes) !== id) changedSince++;
  }

  // The search index is rebuilt from the vault before anything runs, and the Graph's reading of
  // history from history as restored, its privacy records joined; the next copy is a full one.
  for (const f of [
    "index.db",
    "index.db-wal",
    "index.db-shm",
    "graph-past.sqlite",
    "graph-past.sqlite-wal",
    "graph-past.sqlite-shm",
    "graph-history.sqlite",
    "graph-history.sqlite-wal",
    "graph-history.sqlite-shm",
    "backup-state.json",
  ])
    rmSync(join(o.cacheDir, f), { force: true });
  return {
    file: target.file,
    at: target.at,
    copies: opened.length,
    refs,
    changedSince,
    setAside,
    previous,
  };
}

export { WrongKey };
