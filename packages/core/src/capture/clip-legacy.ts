// Clips staged before the capture queue (docs/capture-step2-plan.md part F): Clip this page once
// kept its own small table, `clips.db`, in the cache, with a folder of pictures per clip. Each
// undecided clip there is moved into the queue one at a time, resumably: claimed in the old table,
// staged in the queue under a receipt named by its old id (so a stop part way never stages it
// twice), and only then removed from the old table. A Keep that stopped part way under the old
// table is settled by its old `clip:` key as before, and moves once it is waiting again; one that
// waits for you in History stays until you settle it there. `clips.db` and `clips/` go when they
// hold no clip. A clip kept before is a note, and nothing here touches it.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { VaultWriter } from "../write/writer.ts";
import { type ClipFacts, clipFiles, type StagedPicture } from "./clip.ts";
import { type CaptureQueue, CONTENT_LIMIT, QueueFull } from "./queue.ts";

/** The receipts' name for clips moved from the old table: never a program's id. */
export const MOVED_FROM = "pompom:clips";
/** A claim in the old table lasts this long unless its holder ends it. */
const CLAIM_MS = 60_000;
/** An undecided clip in the old table goes after this long, as it did there. */
const KEPT_DAYS = 7;

interface OldRow {
  id: string;
  revision: number;
  url: string;
  final_url: string;
  title: string;
  markdown: string;
  pictures: string;
  private_default: number;
  reasons: string;
  read: string;
  words: number;
  created: number;
  state: string;
  claim_gen: number;
  note_path: string | null;
  attempt_at: number | null;
}

/** The old table's Keep key, as its changes in the journal are named. */
export const oldClipKey = (row: Pick<OldRow, "id" | "revision">, at: number) =>
  `clip:${row.id}:${row.revision}:${at}`;

/** This one is in the queue already: its old row can go. */
class AlreadyMoved extends Error {}
/**
 * Another pass is staging this one (its receipt is pending): left for the next pass. A pass
 * stopped part way leaves its row staged, and recovery purges it with its receipt, since its
 * submitter is no program (`stillMaySend` refuses it), so the next pass stages it again.
 */
class BeingMoved extends Error {}
/** The old row's claim was taken over while this mover was paused: nothing is staged. */
class NotOurs extends Error {}

/** The article's words as near as Markdown gives them: links' addresses left out. */
function wordsOf(title: string, markdown: string): string {
  const text = markdown
    .replace(/!\[[^\]\n]*\]\(<[^>\n]*>\)/g, "")
    .replace(/\]\(<[^>\n]*>\)/g, "]")
    .replace(/\]\([^)\n]*\)/g, "]")
    .replace(/\\([\\`*_{}[\]()#+\-.!<>|~])/g, "$1");
  return `${title}\n${text}`;
}

/**
 * Moves the old table's clips into the queue; the ids staged, for the caller to check. Nothing
 * when there is no old table. A clip held by a live process, or one the queue has no room for
 * now, is left for the next pass.
 */
export function moveOldClips(
  cacheDir: string,
  q: CaptureQueue,
  writer: VaultWriter,
  now = Date.now(),
): string[] {
  const file = join(cacheDir, "clips.db");
  const dir = join(cacheDir, "clips");
  if (!existsSync(file)) {
    if (existsSync(dir) && readdirSync(dir).length === 0)
      rmSync(dir, { recursive: true, force: true });
    return [];
  }
  const db = new Database(file);
  const moved: string[] = [];
  let empty = false;
  try {
    db.pragma("journal_mode = WAL");
    const hasTable = db
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'clips'")
      .get();
    if (hasTable) {
      const claim = (id: string, state: string): OldRow | null => {
        const r = db
          .prepare(
            `update clips set claim_pid = ?, claim_until = ?, claim_gen = claim_gen + 1
             where id = ? and state = ? and (claim_until is null or claim_until < ?)`,
          )
          .run(process.pid, now + CLAIM_MS, id, state, now);
        return r.changes === 1
          ? (db.prepare("select * from clips where id = ?").get(id) as OldRow)
          : null;
      };
      const release = (id: string, gen: number) =>
        db
          .prepare(
            "update clips set claim_pid = null, claim_until = null where id = ? and claim_gen = ?",
          )
          .run(id, gen);
      /** The old row and its pictures gone, only while this claim is still the one taken. */
      const forget = (id: string, gen?: number) => {
        const gone =
          gen === undefined
            ? db.prepare("delete from clips where id = ?").run(id)
            : db.prepare("delete from clips where id = ? and claim_gen = ?").run(id, gen);
        if (gone.changes === 1) rmSync(join(dir, id), { recursive: true, force: true });
      };
      /** Whether this claim is still ours and the clip still waits (a holder paused past its time). */
      const stillOurs = (id: string, gen: number) =>
        db
          .prepare("select 1 from clips where id = ? and claim_gen = ? and state = 'ready'")
          .get(id, gen) !== undefined;
      settleOld(db, writer, claim, release, forget, now);
      // Undecided past its seven days: it goes, as the old table let it go.
      const old = db
        .prepare("select id from clips where state = 'ready' and created < ?")
        .all(now - KEPT_DAYS * 86_400_000) as { id: string }[];
      for (const { id } of old) {
        const row = claim(id, "ready");
        if (row) forget(id, row.claim_gen);
      }
      const ready = db
        .prepare("select id from clips where state = 'ready' order by created")
        .all() as { id: string }[];
      for (const { id } of ready) {
        const row = claim(id, "ready");
        if (!row) continue;
        try {
          const staged = moveOne(q, row, dir, () => {
            if (!stillOurs(id, row.claim_gen)) throw new NotOurs();
          });
          if (staged) {
            // Its seven days run from when it was clipped, as they did in the old table.
            q.tx(() =>
              q.db
                .prepare("update captures set first_seen = ? where id = ? and first_seen is null")
                .run(row.created, staged),
            );
            moved.push(staged);
          }
          forget(id, row.claim_gen);
        } catch (e) {
          if (e instanceof AlreadyMoved) {
            forget(id, row.claim_gen);
            continue;
          }
          release(id, row.claim_gen);
          // The queue is full: the rest wait for the next pass, in the old table.
          if (e instanceof QueueFull) break;
          // Anything else (one too large for one capture, a picture that cannot be read now, a
          // claim lost) leaves it in the old table, whole, until it moves or its days end: a
          // move never loses what was clipped. The command that opened the queue goes ahead.
        }
      }
    }
    // Removed only when it holds no clip, judged under the database's own exclusive lock. Only
    // Pompom versions from before the queue ever added to the old table, so once it is empty
    // nothing fills it again; its files go after it is closed, as Windows will not remove a file
    // that is open.
    db.exec("begin exclusive");
    try {
      empty =
        !hasTable || (db.prepare("select count(*) as n from clips").get() as { n: number }).n === 0;
    } finally {
      db.exec("rollback");
    }
  } finally {
    db.close();
  }
  if (empty) removeOld(cacheDir, dir);
  return moved;
}

/**
 * The emptied old table's files and folder. Another process still holding them open (Windows
 * refuses then) leaves them for the next pass, which finds the table empty and removes them.
 */
function removeOld(cacheDir: string, dir: string): void {
  try {
    for (const f of ["clips.db-wal", "clips.db-shm", "clips.db"])
      rmSync(join(cacheDir, f), { force: true });
    // Its pictures only once the table has gone: one Windows would not let go keeps them too.
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES") throw e;
  }
}

/** One old clip staged in the queue; its new id. */
function moveOne(q: CaptureQueue, row: OldRow, dir: string, ours: () => void): string | null {
  let list: { mark: string; list: StagedPicture[] };
  try {
    list = JSON.parse(row.pictures) as { mark: string; list: StagedPicture[] };
    if (typeof list.mark !== "string" || !Array.isArray(list.list)) throw new Error();
  } catch {
    // Staged before the pictures carried a mark of their own: it could not be kept before either.
    return null;
  }
  const pictures = new Map<string, Uint8Array>();
  const kept: StagedPicture[] = [];
  // Every picture it fetched, or it waits: a picture already clipped may be gone from the web.
  // One that cannot be read now throws, and the clip stays in the old table whole.
  for (const p of list.list) {
    if (p.file) {
      if (!/^picture-\d+\.[a-z]{2,5}$/.test(p.file)) throw new Error("Not a picture's name");
      pictures.set(p.file, readFileSync(join(dir, row.id, p.file)));
    }
    kept.push(p);
  }
  let reasons: string[] = [];
  try {
    reasons = JSON.parse(row.reasons) as string[];
  } catch {
    reasons = [];
  }
  const facts: ClipFacts = {
    url: row.url,
    finalUrl: row.final_url,
    mark: list.mark,
    pictures: kept,
    read: row.read === "part" ? "part" : "full",
    words: row.words,
    ...(row.private_default === 1 ? { oldReasons: reasons } : {}),
  };
  const { files, contentBytes } = clipFiles({
    facts,
    markdown: row.markdown,
    words: wordsOf(row.title, row.markdown),
    // Its hidden fields were read when it was clipped and are not kept: what they found is in
    // its old reasons, carried as `clipped-private`.
    fields: "",
    addresses: [row.url, row.final_url],
    pictures,
    ...(row.private_default === 1 ? { known: ["clipped-private"] } : {}),
  });
  return q.stage({
    kind: "clip",
    route: "clip",
    title: row.title,
    files,
    contentBytes,
    received: row.created,
    submitter: MOVED_FROM,
    submitId: row.id,
    admit: () => {
      // Under the queue's transaction: only while the old row is still this mover's (Codex).
      ours();
      const receipt = q.receipt(MOVED_FROM, row.id);
      if (receipt?.state === "published") throw new AlreadyMoved();
      if (receipt) throw new BeingMoved();
    },
  });
}

/**
 * The old table's Keeps a stop cut short, their holders gone, judged by the journal by their old
 * key, as the old table did: done, the clip goes (it is a note); put back or never begun, ready
 * again; waiting for you in History, it waits.
 */
function settleOld(
  db: Database.Database,
  writer: VaultWriter,
  claim: (id: string, state: string) => OldRow | null,
  release: (id: string, gen: number) => void,
  forget: (id: string) => void,
  now: number,
) {
  const left = db
    .prepare(
      "select id, state from clips where state in ('keeping', 'waiting') and (claim_until is null or claim_until < ?)",
    )
    .all(now) as { id: string; state: string }[];
  if (!left.length) return;
  try {
    writer.finishLeftovers();
  } catch {
    // Another program is writing the vault: judged next time, never guessed.
    return;
  }
  for (const { id, state: before } of left) {
    const row = claim(id, before);
    if (!row) continue;
    const change =
      row.note_path && row.attempt_at ? writer.changeKeyed(oldClipKey(row, row.attempt_at)) : null;
    const state = !change
      ? "ready"
      : change.state === "done"
        ? "kept"
        : change.state === "needs-you"
          ? "waiting"
          : change.state === "reversed"
            ? "ready"
            : row.state;
    if (state === "kept") forget(id);
    else {
      db.prepare("update clips set state = ? where id = ? and claim_gen = ?").run(
        state,
        id,
        row.claim_gen,
      );
      release(id, row.claim_gen);
    }
  }
}
