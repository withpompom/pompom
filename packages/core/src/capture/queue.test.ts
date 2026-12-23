// The capture queue's store (docs/capture-step2-plan.md part A): publishing whole or not at all,
// claims, recovery after a stop at every step, a lost or damaged queue.db rebuilt from the folders
// and settled by the journal, the queue bound to its vault, and the 2 GB reservation.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, test, vi } from "vitest";
import {
  type CaptureFacts,
  CaptureQueue,
  CHOSEN_FILE,
  ID,
  manifestHolds,
  QueueFull,
  QueueMoved,
  type QueueOptions,
  writeWithManifest,
} from "./queue.ts";
import { type JournalView, keyOf } from "./settle.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-queue-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A pid no process has. */
const GONE = 2 ** 22 - 3;

function options(over: Partial<QueueOptions> = {}): QueueOptions {
  const dir = mkdtempSync(join(work, "q-"));
  return {
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: join(dir, "vault"),
    vaultIdAt: () => undefined,
    ...over,
  };
}

const text = (t: string) => new Map([["original.txt", Buffer.from(t)]]);

interface Change {
  key: string;
  state: string;
  id: number;
  at?: number;
}

/** A journal holding these changes, records "r1", trusted for any Keep that began with it. */
function fakeJournal(changes: Change[] = [], over: Partial<JournalView> = {}): JournalView {
  return {
    keyed: (key) => {
      const c = changes.filter((x) => x.key === key).at(-1);
      return c ? { id: c.id, state: c.state } : null;
    },
    prefix: (p) =>
      changes
        .filter((c) => c.key.startsWith(p))
        .map((c) => ({ id: c.id, state: c.state, key: c.key, at: c.at ?? Date.now() })),
    notePath: () => "Inbox/Kept.md",
    recordsId: "r1",
    high: 100,
    prunedThrough: 0,
    ...over,
  };
}

/** Make a row's claim lapse, as a process that stopped would leave it. */
function lapse(q: CaptureQueue, id: string, pid = GONE) {
  q.db
    .prepare("update captures set claim_pid = ?, claim_until = ? where id = ?")
    .run(pid, Date.now() - 1, id);
}

describe("publishing a capture", () => {
  test("whole: the row checking, the folder with its facts and manifest, the receipt published", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({
      kind: "text",
      route: "program",
      files: text("hello"),
      submitter: "prog",
      submitId: "my-1",
      submitHash: "h",
    });
    expect(id).toMatch(ID);
    const row = q.get(id);
    expect(row?.state).toBe("checking");
    expect(row?.claim_pid).toBeNull();
    const dir = join(o.root, id);
    expect(manifestHolds(dir)).toBe(true);
    const facts = JSON.parse(readFileSync(join(dir, "capture.json"), "utf8")) as CaptureFacts;
    expect(facts).toMatchObject({ id, kind: "text", route: "program", vaultId: o.vaultId });
    expect(row?.bytes).toBeGreaterThan(5);
    expect(q.db.prepare("select state from receipts where submit_id = 'my-1'").get()).toEqual({
      state: "published",
    });
    expect(existsSync(`${dir}.partial`)).toBe(false);
    q.close();
  });

  test("two submissions with one id from one program cannot both pass", () => {
    const q = CaptureQueue.open(options());
    q.stage({ kind: "text", route: "program", files: text("a"), submitter: "p", submitId: "x" });
    expect(() =>
      q.stage({ kind: "text", route: "program", files: text("b"), submitter: "p", submitId: "x" }),
    ).toThrow();
    expect(q.db.prepare("select count(*) as n from captures").get()).toEqual({ n: 1 });
    q.close();
  });

  test("a right revoked at publishing leaves nothing published, and frees the id", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    expect(() =>
      q.stage(
        { kind: "text", route: "program", files: text("a"), submitter: "p", submitId: "y" },
        () => false,
      ),
    ).toThrow(/no longer send/);
    expect(q.db.prepare("select count(*) as n from captures").get()).toEqual({ n: 0 });
    expect(q.db.prepare("select count(*) as n from receipts").get()).toEqual({ n: 0 });
    expect(readdirSync(o.root).filter((n) => ID.test(n.slice(0, 16)))).toEqual([]);
    // The program may send that id again.
    q.stage({ kind: "text", route: "program", files: text("a"), submitter: "p", submitId: "y" });
    q.close();
  });

  test("content over 25 MB is refused; the queue's limit is reserved at staging", () => {
    const q = CaptureQueue.open(options({ queueLimit: 2000 }));
    expect(() =>
      q.stage({
        kind: "file",
        route: "terminal",
        files: new Map([["a", Buffer.alloc(25 * 2 ** 20 + 1)]]),
      }),
    ).toThrow(/25 MB/);
    q.stage({ kind: "file", route: "terminal", files: new Map([["a", Buffer.alloc(1200)]]) });
    expect(() =>
      q.stage({ kind: "file", route: "terminal", files: new Map([["a", Buffer.alloc(1200)]]) }),
    ).toThrow(QueueFull);
    // The records beside the content count too: what fits by its bytes alone is refused.
    expect(q.used()).toBeLessThanOrEqual(2000);
    q.close();
  });

  test("the records' room is reserved with the content while staged, not only checked (Codex round 3)", () => {
    const q = CaptureQueue.open(options());
    let staged = 0;
    q.stage(
      { kind: "file", route: "terminal", files: new Map([["a", Buffer.alloc(1200)]]) },
      (publish) => {
        staged = q.db.prepare("select bytes from captures where state = 'staged'").get()
          ?.bytes as number;
        publish();
        return true;
      },
    );
    expect(staged).toBeGreaterThan(1200);
    q.close();
  });
});

describe("recovery after a stop", () => {
  test("a staged row with no folder (stopped before the rename) is removed", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.prepare("update captures set state = 'staged' where id = ?").run(id);
    rmSync(join(o.root, id), { recursive: true });
    lapse(q, id);
    q.recover();
    expect(q.get(id)).toBeUndefined();
    q.close();
  });

  test("a staged row with its folder whole (stopped after the rename) becomes checking", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.prepare("update captures set state = 'staged' where id = ?").run(id);
    lapse(q, id);
    expect(q.recover()).toEqual([id]);
    expect(q.get(id)?.state).toBe("checking");
    q.close();
  });

  test("the same for a program whose right was revoked meanwhile is purged", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({
      kind: "text",
      route: "program",
      files: text("a"),
      submitter: "p",
      submitId: "z",
    });
    q.db.prepare("update captures set state = 'staged' where id = ?").run(id);
    q.db.prepare("update receipts set state = 'pending'").run();
    lapse(q, id);
    q.recover({ guarded: () => false });
    expect(q.get(id)).toBeUndefined();
    expect(existsSync(join(o.root, id))).toBe(false);
    expect(q.db.prepare("select count(*) as n from receipts").get()).toEqual({ n: 0 });
    q.close();
  });

  test("a staged row whose folder fails its manifest is purged", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.prepare("update captures set state = 'staged' where id = ?").run(id);
    writeFileSync(join(o.root, id, "original.txt"), "changed");
    lapse(q, id);
    q.recover();
    expect(q.get(id)).toBeUndefined();
    q.close();
  });

  test("a .partial folder is removed only when its claim has lapsed", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db
      .prepare("update captures set state = 'staged', claim_pid = ?, claim_until = ? where id = ?")
      .run(process.pid, Date.now() + 60_000, id);
    renameSync(join(o.root, id), join(o.root, `${id}.partial`));
    q.recover();
    expect(existsSync(join(o.root, `${id}.partial`))).toBe(true);
    lapse(q, id);
    q.recover();
    expect(existsSync(join(o.root, `${id}.partial`))).toBe(false);
    expect(q.get(id)).toBeUndefined();
    q.close();
  });

  test("a purge cut short is finished; a folder with a purging marker never comes back", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const a = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.prepare("update captures set state = 'purging' where id = ?").run(a);
    q.recover();
    expect(q.get(a)).toBeUndefined();
    expect(existsSync(join(o.root, a))).toBe(false);
    const b = q.stage({ kind: "text", route: "terminal", files: text("b") });
    writeFileSync(join(o.root, b, "purging"), "");
    q.db.prepare("delete from captures where id = ?").run(b);
    q.recover({ scan: true });
    expect(q.get(b)).toBeUndefined();
    expect(existsSync(join(o.root, b))).toBe(false);
    q.close();
  });

  test("a folder whose row was lost comes back to be checked, the journal not asked", () => {
    let asked = 0;
    const o = options({
      journal: () => {
        asked++;
        return fakeJournal();
      },
    });
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const other = q.stage({ kind: "text", route: "terminal", files: text("b") });
    q.db.prepare("delete from captures where id in (?, ?)").run(id, other);
    q.recover({ scan: true });
    expect(asked).toBe(0);
    expect(q.get(other)?.state).toBe("checking");
    expect(q.get(id)?.state).toBe("checking");
    expect(JSON.parse(q.get(id)?.reasons ?? "[]")).toEqual(["found-again"]);
    q.close();
  });

  test("needsRecovery is false for a settled queue and true with a lapsed staged row", () => {
    const q = CaptureQueue.open(options());
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.prepare("update captures set claim_until = ? where id = ?").run(Date.now() + 60_000, id);
    expect(q.needsRecovery()).toBe(false);
    q.db.prepare("update captures set state = 'staged' where id = ?").run(id);
    expect(q.needsRecovery()).toBe(true);
    q.close();
  });
});

describe("claims", () => {
  test("a live holder keeps it; a gone one or a pid that is not one is taken over", () => {
    const q = CaptureQueue.open(options());
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const first = q.claim(id, ["checking"]);
    expect(first).not.toBeNull();
    expect(q.claim(id, ["checking"])).toBeNull();
    // A process that has gone, its claim not yet past its time.
    q.db
      .prepare("update captures set claim_pid = ?, claim_until = ? where id = ?")
      .run(GONE, Date.now() + 60_000, id);
    const second = q.claim(id, ["checking"]);
    expect(second?.claim_gen).toBe((first?.claim_gen ?? 0) + 1);
    q.db
      .prepare("update captures set claim_pid = 0, claim_until = ? where id = ?")
      .run(Date.now() + 60_000, id);
    expect(q.claim(id, ["checking"])).not.toBeNull();
    q.close();
  });

  test("a holder that lost its claim changes nothing", () => {
    const q = CaptureQueue.open(options());
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const mine = q.claim(id, ["checking"]) as NonNullable<ReturnType<CaptureQueue["claim"]>>;
    lapse(q, id);
    q.claim(id, ["checking"]);
    expect(q.holding(id, mine.claim_gen, mine.revision, () => true)).toBe(false);
    expect(q.renew(id, mine.claim_gen)).toBe(false);
    q.close();
  });
});

describe("a lost or damaged queue.db", () => {
  test("rebuilt from the folders: every capture comes back to be checked, none removed, the journal not asked", () => {
    let asked = 0;
    const changes: Change[] = [];
    const o = options({
      journal: () => {
        asked++;
        return fakeJournal(changes);
      },
    });
    const q = CaptureQueue.open(o);
    const ready = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const kept = q.stage({ kind: "text", route: "terminal", files: text("b") });
    const chosen = q.stage({ kind: "text", route: "terminal", files: text("c") });
    const purging = q.stage({ kind: "text", route: "terminal", files: text("e") });
    renameSync(join(o.root, kept), join(o.root, "kept", kept));
    writeFileSync(join(o.root, chosen, CHOSEN_FILE), "");
    writeFileSync(join(o.root, purging, "purging"), "");
    // The journal says it was kept: a rebuild does not ask, and does not believe it.
    changes.push({ key: keyOf(kept, 1, 1), state: "done", id: 7, at: 1 });
    q.close();
    writeFileSync(join(o.root, "queue.db"), "not a database");
    writeFileSync(join(o.root, "queue.db-wal"), "old log");
    const r = CaptureQueue.open(o);
    expect(asked).toBe(0);
    for (const id of [ready, kept, chosen]) {
      expect(r.get(id)).toMatchObject({ state: "checking", privacy: "checking", attempt: 0 });
      expect(existsSync(join(o.root, id))).toBe(true);
      // A revision no earlier Keep used, so a new Keep's key is never one the journal holds.
      expect(r.get(id)?.revision).toBeGreaterThanOrEqual(2 ** 40);
    }
    // Never the clock's, and each its own (Codex, round 4: a clock set back reused one).
    expect(new Set([ready, kept, chosen].map((id) => r.get(id)?.revision)).size).toBe(3);
    expect(existsSync(join(o.root, "kept", kept))).toBe(false);
    expect(JSON.parse(r.get(kept)?.reasons ?? "")).toEqual(["found-again"]);
    expect(JSON.parse(r.get(chosen)?.reasons ?? "")).toEqual(["found-again", "chosen"]);
    // Only a purge already decided is finished.
    expect(r.get(purging)).toBeUndefined();
    expect(existsSync(join(o.root, purging))).toBe(false);
    expect(readdirSync(o.root).some((n) => /^queue\.db\.damaged-\d+$/.test(n))).toBe(true);
    expect(readdirSync(o.root).some((n) => /^queue\.db\.damaged-\d+-wal$/.test(n))).toBe(true);
    r.close();
  });

  test("a folder without its facts, or taken for another vault, is set aside, not brought back", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.close();
    const other = "abcdefghjkmnpqrs";
    writeWithManifest(
      join(o.root, other),
      new Map([
        [
          "capture.json",
          Buffer.from(
            JSON.stringify({
              id: other,
              kind: "text",
              route: "x",
              received: 1,
              vaultId: "another",
            }),
          ),
        ],
      ]),
    );
    rmSync(join(o.root, id, "capture.json"));
    rmSync(join(o.root, "queue.db"));
    const r = CaptureQueue.open(o);
    expect(r.get(id)).toBeUndefined();
    expect(r.get(other)).toBeUndefined();
    expect(readdirSync(join(o.root, "unclaimed")).length).toBe(2);
    r.close();
  });

  // Windows forbids renaming an open database; this Unix stale-inode race cannot occur there.
  test.skipIf(process.platform === "win32")(
    "a handle on the old queue cannot change anything after a rebuild",
    () => {
      const o = options();
      const old = CaptureQueue.open(o);
      const id = old.stage({ kind: "text", route: "terminal", files: text("a") });
      const claimed = old.claim(id, ["checking"]) as NonNullable<ReturnType<CaptureQueue["claim"]>>;
      // Another process finds it damaged and rebuilds.
      renameSync(join(o.root, "queue.db"), join(o.root, "moved.db"));
      const fresh = CaptureQueue.open(o);
      expect(() => old.holding(id, claimed.claim_gen, 1, () => true)).toThrow(QueueMoved);
      expect(() => old.stage({ kind: "text", route: "terminal", files: text("b") })).toThrow(
        QueueMoved,
      );
      old.close();
      fresh.close();
    },
  );

  // Windows forbids renaming an open database; this Unix stale-inode race cannot occur there.
  test.skipIf(process.platform === "win32")(
    "an old checker that committed before a rebuild sweeps away nothing after it",
    () => {
      const o = options();
      const old = CaptureQueue.open(o);
      const id = old.stage({ kind: "text", route: "terminal", files: text("a") });
      const claimed = old.claim(id, ["checking"]) as NonNullable<ReturnType<CaptureQueue["claim"]>>;
      const made = old.scratch(id, claimed.revision, claimed.claim_gen);
      mkdirSync(made, { recursive: true });
      let fresh: CaptureQueue | undefined;
      const holding = old.holding.bind(old);
      // Its commit lands; then, before its sweep, another process rebuilds and a new checker
      // publishes its own result.
      old.holding = (...args: Parameters<CaptureQueue["holding"]>) => {
        const out = holding(...args);
        renameSync(join(o.root, "queue.db"), join(o.root, "moved.db"));
        fresh = CaptureQueue.open(o);
        mkdirSync(join(o.root, id, "result-1-1-newcheck"));
        return out;
      };
      old.publishResult(id, claimed.claim_gen, claimed.revision, made, {
        privacy: "clear",
        reasons: [],
      });
      expect(existsSync(join(o.root, id, "result-1-1-newcheck"))).toBe(true);
      expect(() => old.fenced(() => true)).toThrow(QueueMoved);
      old.close();
      fresh?.close();
    },
  );

  test("a queue checked at start (quick_check) opens as it is when sound", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const epoch = q.epoch;
    q.close();
    const again = CaptureQueue.open({ ...o, check: true });
    expect(again.epoch).toBe(epoch);
    expect(again.get(id)?.state).toBe("checking");
    again.close();
  });
});

describe("the rebuild's own edges (Claude review)", () => {
  test("a queue that opens but fails its quick check is rebuilt, not handed back", () => {
    const o = options({ journal: () => fakeJournal() });
    const q = CaptureQueue.open(o);
    for (let i = 0; i < 40; i++) q.stage({ kind: "text", route: "terminal", files: text(`n${i}`) });
    const epoch = q.epoch;
    q.db.pragma("wal_checkpoint(TRUNCATE)");
    q.close();
    // Scribble over pages past the first, which holds the schema.
    const file = join(o.root, "queue.db");
    const bytes = readFileSync(file);
    for (let at = 4096 + 100; at < bytes.length; at += 997) bytes[at] = 0xff;
    writeFileSync(file, bytes);
    const r = CaptureQueue.open({ ...o, check: true });
    expect(r.epoch).not.toBe(epoch);
    expect(readdirSync(o.root).some((n) => /^queue\.db\.damaged-\d+$/.test(n))).toBe(true);
    expect(r.db.pragma("quick_check", { simple: true })).toBe("ok");
    r.close();
  });

  test("two rebuilds at the same clock give a capture two revisions, so no Keep key comes back (Codex round 4)", () => {
    const o = options({ now: () => 1_700_000_000_000 });
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.close();
    const revisions: number[] = [];
    for (let i = 0; i < 2; i++) {
      rmSync(join(o.root, "queue.db"));
      const r = CaptureQueue.open(o);
      revisions.push(r.get(id)?.revision ?? 0);
      r.close();
    }
    expect(revisions[0]).not.toBe(revisions[1]);
  });

  test("a rebuild needs no journal: a reader without one finishes it", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.close();
    rmSync(join(o.root, "queue.db"));
    const r = CaptureQueue.open(o);
    expect(r.get(id)?.state).toBe("checking");
    expect(r.db.prepare("select value from meta where key = 'finished'").get()).toEqual({
      value: "1",
    });
    r.close();
  });

  test("a binding that cannot be written closes the connection, on a fresh queue and on one already there", () => {
    const close = vi.spyOn(Database.prototype, "close");
    // The queue's lock is a database too: only queue.db's own connection counts.
    const closedQueues = () =>
      close.mock.contexts.filter((db) => (db as { name: string }).name.endsWith("queue.db")).length;
    try {
      // Rebuilding: no queue.db yet, and the binding file's place is taken by a folder.
      const o = options();
      mkdirSync(join(o.root, "vault-path"), { recursive: true });
      expect(() => CaptureQueue.open(o)).toThrow();
      expect(closedQueues()).toBe(1);
      close.mockClear();

      // Opening: a sound queue that has lost its binding, so opening writes it again.
      const again = options();
      CaptureQueue.open(again).close();
      const raw = new Database(join(again.root, "queue.db"));
      raw.prepare("delete from meta where key = 'vault_path'").run();
      raw.close();
      rmSync(join(again.root, "vault-path"));
      mkdirSync(join(again.root, "vault-path"));
      close.mockClear();
      expect(() => CaptureQueue.open(again)).toThrow();
      expect(closedQueues()).toBe(1);
    } finally {
      close.mockRestore();
    }
  });

  test("a queue held for a moment is not damage: open waits on the queue's lock and opens it, nothing moved aside", () => {
    const o = options({ journal: () => fakeJournal() });
    CaptureQueue.open(o).close();
    const before = readdirSync(o.root).sort();
    const held = vi.spyOn(Database.prototype, "pragma").mockImplementationOnce(() => {
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    });
    try {
      CaptureQueue.open(o).close();
    } finally {
      held.mockRestore();
    }
    expect(readdirSync(o.root).sort()).toEqual(before);
  });

  test("a queue.db whose tables are not the queue's is damage: rebuilt from the folders (Codex review of queue-busy)", () => {
    const o = options({ journal: () => fakeJournal() });
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.exec("alter table meta rename column value to valud");
    q.close();
    const r = CaptureQueue.open(o);
    expect(readdirSync(o.root).some((n) => /^queue\.db\.damaged-\d+$/.test(n))).toBe(true);
    expect(r.get(id)?.state).toBe("checking");
    r.close();
  });

  test.each([
    ["SQLITE_BUSY", "database is locked", /busy; try again/],
    ["SQLITE_FULL", "no room", /no room/],
    ["SQLITE_ERROR", "duplicate column name: said", /duplicate column/],
  ])(
    "a rebuild that meets %s (%s) moves nothing aside (reviews of queue-busy)",
    (code, message, says) => {
      const o = options({ journal: () => fakeJournal() });
      CaptureQueue.open(o).close();
      // Not finished, so open goes to a rebuild, whose own connection meets the error.
      rmSync(join(o.root, "epoch"));
      const real = Database.prototype.pragma;
      let wal = 0;
      const held = vi.spyOn(Database.prototype, "pragma").mockImplementation(function (
        this: Database.Database,
        ...args: Parameters<typeof real>
      ) {
        if (args[0] === "journal_mode = WAL" && ++wal === 2)
          throw Object.assign(new Error(message), { code });
        return real.apply(this, args);
      });
      try {
        expect(() => CaptureQueue.open(o)).toThrow(says);
      } finally {
        held.mockRestore();
      }
      expect(readdirSync(o.root).some((n) => n.includes("damaged"))).toBe(false);
      CaptureQueue.open(o).close();
    },
  );

  test("a rebuild stopped before its epoch file was written is finished at the next open", () => {
    const o = options({ journal: () => fakeJournal() });
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.db.prepare("update meta set value = '0' where key = 'finished'").run();
    q.db.prepare("delete from captures where id = ?").run(id);
    const epoch = q.epoch;
    q.close();
    rmSync(join(o.root, "epoch"));
    const r = CaptureQueue.open(o);
    expect(r.epoch).toBe(epoch);
    expect(r.get(id)?.state).toBe("checking");
    // Usable: its transactions see the epoch file again.
    expect(r.claim(id, ["checking"])).not.toBeNull();
    r.close();
  });

  // Windows forbids renaming an open database; this Unix stale-inode race cannot occur there.
  test.skipIf(process.platform === "win32")(
    "a handle on the old queue cannot purge a capture the new one holds",
    () => {
      const o = options({ journal: () => fakeJournal() });
      const old = CaptureQueue.open(o);
      const id = old.stage({ kind: "text", route: "terminal", files: text("a") });
      renameSync(join(o.root, "queue.db"), join(o.root, "moved.db"));
      const fresh = CaptureQueue.open(o);
      expect(() => old.purge(id)).toThrow(QueueMoved);
      expect(existsSync(join(o.root, id))).toBe(true);
      expect(fresh.get(id)?.state).toBe("checking");
      old.close();
      fresh.close();
    },
  );

  test("a purge that expects a state or claim no longer there removes nothing", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    // A recoverer saw it staged at generation 1; another process published it since.
    expect(q.purge(id, { state: "staged", gen: 1 })).toBe(false);
    expect(existsSync(join(o.root, id))).toBe(true);
    expect(q.get(id)?.state).toBe("checking");
    q.close();
  });

  test("a stray .partial beside a published capture removes only itself", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    mkdirSync(join(o.root, `${id}.partial`));
    q.recover();
    expect(existsSync(join(o.root, `${id}.partial`))).toBe(false);
    expect(existsSync(join(o.root, id))).toBe(true);
    expect(q.get(id)?.state).toBe("checking");
    q.close();
  });

  test("a copy opening first after the queue was lost cannot take the captures", () => {
    const o = options({ journal: () => fakeJournal() });
    const q = CaptureQueue.open(o);
    q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.close();
    rmSync(join(o.root, "queue.db"));
    expect(() =>
      CaptureQueue.open({
        ...o,
        vaultPath: "/a/copy",
        vaultIdAt: (p) => (p === o.vaultPath ? o.vaultId : undefined),
      }),
    ).toThrow(/copied vault cannot take captures/);
    // The vault itself still opens them.
    const again = CaptureQueue.open(o);
    expect(again.db.prepare("select count(*) as n from captures").get()).toEqual({ n: 1 });
    again.close();
  });

  test.skipIf(process.platform === "win32")("everything is owner-only", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const mode = (p: string) => statSync(p).mode & 0o777;
    expect(mode(o.root)).toBe(0o700);
    expect(mode(join(o.root, id))).toBe(0o700);
    expect(mode(join(o.root, id, "original.txt"))).toBe(0o600);
    expect(mode(join(o.root, id, "manifest.json"))).toBe(0o600);
    expect(mode(join(o.root, "queue.db"))).toBe(0o600);
    expect(mode(join(o.root, "epoch"))).toBe(0o600);
    q.close();
  });
});

describe("the vault the queue belongs to", () => {
  test("a moved vault takes its captures with it; a copy is refused", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.close();
    // Moved: nothing with this id is left at the old path.
    const moved = CaptureQueue.open({ ...o, vaultPath: "/elsewhere/vault" });
    expect(moved.get(id)?.state).toBe("checking");
    moved.close();
    // A copy: the old path still holds a vault with this id.
    expect(() =>
      CaptureQueue.open({
        ...o,
        vaultPath: "/a/copy",
        vaultIdAt: (p) => (p === "/elsewhere/vault" ? o.vaultId : undefined),
      }),
    ).toThrow(/copied vault cannot take captures/);
  });
});

test("purge removes the row, every folder and a pending receipt", () => {
  const o = options();
  const q = CaptureQueue.open(o);
  const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
  mkdirSync(join(o.root, "kept", id));
  q.purge(id);
  expect(q.get(id)).toBeUndefined();
  expect(existsSync(join(o.root, id))).toBe(false);
  expect(existsSync(join(o.root, "kept", id))).toBe(false);
  q.close();
});

describe("settling a Keep or an Undo a stop cut short (part D)", () => {
  /** A capture left in a state by a keeper that stopped, its claim lapsed. */
  function left(
    q: CaptureQueue,
    root: string,
    state: "keeping" | "unkeeping" | "partly-kept",
    o: { attempt?: number; inKept?: boolean; changeId?: number } = {},
  ) {
    const id = q.stage({ kind: "text", route: "terminal", files: text("a") });
    const attempt = o.attempt ?? 2;
    q.db
      .prepare(
        // Checked and clear, as any capture a Keep began on (one whose check never finished goes
        // back to checking when it waits again).
        "update captures set state = ?, privacy = 'clear', attempt = ?, records_id = 'r1', journal_high = 50, change_id = ? where id = ?",
      )
      .run(state, attempt, o.changeId ?? null, id);
    lapse(q, id);
    if (o.inKept) renameSync(join(root, id), join(root, "kept", id));
    return id;
  }

  test("a Keep the journal finished is kept: its folder moved to kept/", () => {
    const changes: Change[] = [];
    const o = options({ journal: () => fakeJournal(changes) });
    const q = CaptureQueue.open(o);
    const id = left(q, o.root, "keeping");
    changes.push({ key: keyOf(id, 1, 2), state: "done", id: 11 });
    q.recover();
    expect(q.get(id)).toMatchObject({
      state: "kept",
      change_id: 11,
      note_path: "Inbox/Kept.md",
      claim_pid: null,
    });
    expect(q.get(id)?.decided).not.toBeNull();
    expect(existsSync(join(o.root, "kept", id))).toBe(true);
    expect(existsSync(join(o.root, id))).toBe(false);
    expect(q.needsRecovery()).toBe(false);
    q.close();
  });

  test("a Keep that made no change is ready again, plainly when the journal can be trusted", () => {
    const o = options({ journal: () => fakeJournal() });
    const q = CaptureQueue.open(o);
    const id = left(q, o.root, "keeping", { inKept: true });
    q.recover();
    expect(q.get(id)).toMatchObject({ state: "ready", change_id: null, records_id: null });
    expect(JSON.parse(q.get(id)?.reasons ?? "")).toEqual([]);
    expect(existsSync(join(o.root, id))).toBe(true);
    q.close();
  });

  test("a records file deleted or restored under an intact queue makes it unsure", () => {
    for (const over of [{ recordsId: "r2" }, { high: 10 }, { prunedThrough: 60 }]) {
      const o = options({ journal: () => fakeJournal([], over) });
      const q = CaptureQueue.open(o);
      const id = left(q, o.root, "keeping");
      q.recover();
      expect(q.get(id)?.state).toBe("ready");
      expect(JSON.parse(q.get(id)?.reasons ?? "")).toEqual(["found-again-unsure"]);
      q.close();
    }
  });

  test("only the exact current attempt counts: an older attempt's finished change does not", () => {
    const changes: Change[] = [];
    const o = options({ journal: () => fakeJournal(changes) });
    const q = CaptureQueue.open(o);
    const id = left(q, o.root, "keeping", { attempt: 3 });
    changes.push({ key: keyOf(id, 1, 2), state: "done", id: 4 });
    q.recover();
    expect(q.get(id)?.state).toBe("ready");
    q.close();
  });

  test("an Undo: reversed is ready, refused stays kept, set aside is partly kept; folders follow", () => {
    for (const [state, want, home] of [
      ["reversed", "ready", ""],
      ["done", "kept", "kept"],
      ["needs-you", "partly-kept", ""],
    ] as const) {
      const changes: Change[] = [];
      const o = options({ journal: () => fakeJournal(changes) });
      const q = CaptureQueue.open(o);
      // Its folder in either place: the Undo may have stopped before or after bringing it back.
      for (const inKept of [true, false]) {
        const id = left(q, o.root, "unkeeping", { inKept, changeId: 21 });
        changes.push({ key: keyOf(id, 1, 2), state, id: 21 });
        q.recover();
        expect(q.get(id)?.state).toBe(want);
        expect(existsSync(join(o.root, home, id))).toBe(true);
      }
      q.close();
    }
  });

  test("a partly kept capture follows its change once it is finished or put back", () => {
    const changes: Change[] = [];
    const o = options({ journal: () => fakeJournal(changes) });
    const q = CaptureQueue.open(o);
    const id = left(q, o.root, "partly-kept", { changeId: 31 });
    changes.push({ key: keyOf(id, 1, 2), state: "needs-you", id: 31 });
    q.recover();
    expect(q.get(id)?.state).toBe("partly-kept");
    changes[0] = { key: keyOf(id, 1, 2), state: "done", id: 31 };
    q.recover();
    expect(q.get(id)?.state).toBe("kept");
    q.close();
  });

  test("a change not yet finished, or a journal that cannot be asked, settles nothing", () => {
    for (const journal of [
      (id: string) => fakeJournal([{ key: keyOf(id, 1, 2), state: "open", id: 5 }]),
      () => "later" as const,
    ]) {
      let id = "";
      const o = options({ journal: () => journal(id) });
      const q = CaptureQueue.open(o);
      id = left(q, o.root, "keeping");
      q.recover();
      expect(q.get(id)?.state).toBe("keeping");
      // Asked again next time; the claim given back.
      expect(q.get(id)?.claim_pid).toBeNull();
      expect(q.needsRecovery()).toBe(true);
      q.close();
    }
  });

  test("a live keeper is left alone, and the journal is not asked for it", () => {
    let asked = 0;
    const o = options({
      journal: () => {
        asked++;
        return fakeJournal();
      },
    });
    const q = CaptureQueue.open(o);
    const id = left(q, o.root, "keeping");
    q.db
      .prepare("update captures set claim_pid = ?, claim_until = ? where id = ?")
      .run(process.pid, Date.now() + 60_000, id);
    q.recover();
    expect(q.get(id)?.state).toBe("keeping");
    expect(asked).toBe(0);
    q.close();
  });

  test("the claim is taken before the journal is asked, so a keeper that lost it is fenced", () => {
    let q: CaptureQueue | undefined;
    let id = "";
    let genWhenAsked = -1;
    const o = options({
      journal: () => {
        genWhenAsked = q?.get(id)?.claim_gen ?? -1;
        return fakeJournal();
      },
    });
    q = CaptureQueue.open(o);
    id = left(q, o.root, "keeping");
    const before = q.get(id)?.claim_gen ?? 0;
    q.recover();
    // The keeper's precondition compares its generation, which is stale from here on.
    expect(genWhenAsked).toBe(before + 1);
    q.close();
  });

  test("without a journal nothing is settled", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    const id = left(q, o.root, "keeping");
    q.recover();
    expect(q.get(id)?.state).toBe("keeping");
    q.close();
  });
});

describe("Codex's review of merge 1", () => {
  test("a moved vault's binding survives a lost queue.db: a copy of it is still refused", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    q.stage({ kind: "text", route: "terminal", files: text("a") });
    q.close();
    // Moved: the old place holds no vault now.
    const moved = { ...o, vaultPath: `${o.vaultPath}-moved` };
    CaptureQueue.open(moved).close();
    rmSync(join(o.root, "queue.db"));
    // A copy opens first after the loss; the moved vault is still there with the same id.
    const copy = {
      ...o,
      vaultPath: `${o.vaultPath}-copy`,
      vaultIdAt: (p: string) => (p === moved.vaultPath ? o.vaultId : undefined),
    };
    expect(() => CaptureQueue.open(copy)).toThrow(/belong to the vault at .*-moved/);
  });

  test("a program's capture without its marker is set aside by a rebuild, never deleted; no receipt is made again", () => {
    const o = options({ journal: () => fakeJournal() });
    const q = CaptureQueue.open(o);
    const sent = q.stage({
      kind: "text",
      route: "program",
      files: text("sent"),
      submitter: "c1",
      submitId: "s1",
      submitHash: "h1",
    });
    const cut = q.stage({
      kind: "text",
      route: "program",
      files: text("cut"),
      submitter: "c1",
      submitId: "s2",
      submitHash: "h2",
    });
    rmSync(join(o.root, cut, "published"));
    q.close();
    rmSync(join(o.root, "queue.db"));
    const r = CaptureQueue.open(o);
    expect(r.get(sent)?.state).toBe("checking");
    expect(r.get(cut)).toBeUndefined();
    expect(existsSync(join(o.root, cut))).toBe(false);
    expect(readdirSync(join(o.root, "unclaimed")).some((n) => n.startsWith(`${cut}-`))).toBe(true);
    // A repeat after a rebuild may make a second capture, which the user sees.
    expect(r.receipt("c1", "s1")).toBeUndefined();
    r.close();
  });

  test("a capture stopped between its rename and its commit has its marker, so a rebuild brings it back", () => {
    const o = options();
    const q = CaptureQueue.open(o);
    // The stop: the commit never runs, and nothing after it (a process gone).
    q.holding = () => {
      throw new Error("stopped");
    };
    q.purge = () => true;
    expect(() =>
      q.stage({
        kind: "text",
        route: "program",
        files: text("a"),
        submitter: "c1",
        submitId: "s9",
      }),
    ).toThrow("stopped");
    const id = readdirSync(o.root).find((n) => ID.test(n) && n.length === 16) ?? "";
    expect(existsSync(join(o.root, id, "published"))).toBe(true);
    q.close();
    rmSync(join(o.root, "queue.db"));
    const r = CaptureQueue.open(o);
    expect(r.get(id)?.state).toBe("checking");
    r.close();
  });
});
