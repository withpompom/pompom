// Six faults claimed in a review of captures (19 December 2026): words lost, taken out or shown by a
// process that stopped for a moment, a rebuild cut short, or an answer given to a discarded capture.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { type ChangeRequest, VaultWriter } from "../write/writer.ts";
import { checkCapture } from "./check.ts";
import {
  cancelKeep,
  carryOut,
  keepCapture,
  keepWhenChecked,
  settleCaptureChange,
  unkeepCapture,
  withoutAdded,
} from "./keep.ts";
import { housekeep, letGo, listCaptures, markSeen, recheckCapture, SEEN_MS } from "./lifecycle.ts";
import { CaptureQueue, withQueueLock } from "./queue.ts";
import { journalOf, keyOf } from "./settle.ts";
import { type SubmitInput, submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-capture-races-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function setup() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, join(dir, "cache"));
  const options = {
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: (): string | undefined => undefined,
    journal: () => journalOf(writer),
  };
  const q = CaptureQueue.open(options);
  const staged = (input: SubmitInput) => submitCapture(q, input, { route: "terminal" }).id;
  const done = () => {
    q.close();
    writer.close();
  };
  return { vault, writer, q, options, staged, done };
}

test("a Keep that stopped before moving the folder leaves a capture undone meanwhile in its place", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  const row = q.get(id);
  if (!row) throw new Error("no row");
  const key = keyOf(id, row.revision, row.attempt + 1);
  const other = CaptureQueue.open(options);
  const fence = q.fenced.bind(q);
  let stopped = false;
  // Stopped once the note is written, just before its own folder moves: another process settles
  // the Keep, and the user undoes it there.
  const pause = vi.spyOn(q, "fenced").mockImplementation((fn) => {
    if (!stopped && writer.changeKeyed(key)?.state === "done") {
      stopped = true;
      q.db.prepare("update captures set claim_until = 0 where id = ?").run(id);
      other.recover();
      expect(other.get(id)?.state).toBe("kept");
      expect(unkeepCapture(other, writer, id, { author: "Me" }).state).toBe("ready");
    }
    return fence(fn);
  });
  try {
    expect(() => keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" })).toThrow(
      /undone since/,
    );
  } finally {
    pause.mockRestore();
  }
  expect(stopped).toBe(true);
  expect(q.get(id)?.state).toBe("ready");
  expect(existsSync(join(q.root, id))).toBe(true);
  expect(existsSync(join(q.root, "kept", id))).toBe(false);
  other.close();
  done();
});

test("Undo never takes the start of another capture's words for the block it added", () => {
  const before = "Plan\n";
  const first = "\n09:42 · Lunch\n\nbread\n";
  const edited = "\n09:42 · Lunch\n\nbread and cheese\n";
  const second = "\n09:42 · Lunch\n\nbread\nmilk\n";
  const undo = (now: string) =>
    withoutAdded(Buffer.from(now), Buffer.from(before), Buffer.from(before + first))?.toString();
  expect(undo(before + edited + second)).toBeUndefined();
  // Also when the other's own words have a heading next.
  expect(undo(`${before}${edited}\n09:42 · Lunch\n\nbread\n## Drinks\nmilk\n`)).toBeUndefined();
  // A longer name that begins alike is another name: Undo goes ahead.
  const box = "\n09:42 · Lunchbox\n\nrice\n";
  expect(undo(`${before}${box}${first}My own words\n`)).toBe(`${before}${box}My own words\n`);
  // With a heading, as a capture added to the day's note by name is, in CRLF and Chinese.
  const crlf = (t: string) => Buffer.from(t.replaceAll("\n", "\r\n"));
  const named = "\n## 午饭\n\n面包\n";
  expect(
    withoutAdded(
      crlf(`${before}\n## 午饭\n\n面包和奶酪\n\n## 午饭\n\n面包\n牛奶\n`),
      crlf(before),
      crlf(before + named),
    ),
  ).toBeNull();
  // The block as it was, with another capture of the same minute and name below it, still goes.
  const tea = "\n09:42 · Lunch\n\ntea\n";
  expect(undo(before + first + tea)).toBe(before + tea);
  // And the user's own words right under a block that is the only one.
  expect(undo(`${before}${first}milk\n`)).toBe(`${before}milk\n`);
});

test("an unread capture kept privately stays private after Undo and a clear check", async () => {
  const { vault, writer, q, staged, done } = setup();
  const id = staged({ kind: "link", url: "https://example.com/place" });
  await checkCapture(q, id, { read: async () => ({ ok: false, message: "stopped" }) });
  expect(q.get(id)?.privacy).toBe("unread");
  keepCapture(q, vault, writer, id, {
    to: { to: "private" },
    author: "Me",
    seesPrivate: true,
  });
  expect(unkeepCapture(q, writer, id, { author: "Me" }).state).toBe("ready");
  recheckCapture(q, id);
  await checkCapture(q, id);
  expect(q.get(id)?.state).toBe("ready");
  expect(q.get(id)?.privacy).toBe("private");
  expect(listCaptures(q, { scoped: true }).captures).toEqual([]);
  done();
});

test("an unread capture saved the ordinary way is not taken for private by choice", async () => {
  const { vault, writer, q, staged, done } = setup();
  const save = [{ to: "inbox" }, { to: "today", privateToInbox: true }] as const;
  for (const [i, to] of save.entries()) {
    const id = staged({ kind: "link", url: `https://example.com/ordinary-${i}` });
    await checkCapture(q, id, { read: async () => ({ ok: false, message: "stopped" }) });
    expect(keepCapture(q, vault, writer, id, { to, author: "Me" }).private).toBe(true);
    unkeepCapture(q, writer, id, { author: "Me" });
    recheckCapture(q, id);
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("clear");
  }
  done();
});

test("a copied vault is refused after a rebuild that stopped before the queue was bound", () => {
  const { q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "a" });
  done();
  // As a stop between the rebuild's first rows leaves it: not finished, no captures, no vault.
  const cut = CaptureQueue.open(options);
  cut.db.exec(
    "delete from captures; delete from meta where key = 'vault_path'; update meta set value = '0' where key = 'finished'",
  );
  cut.close();
  const copy = {
    ...options,
    vaultPath: "/a/copy",
    vaultIdAt: (p: string) => (p === options.vaultPath ? options.vaultId : undefined),
  };
  expect(() => CaptureQueue.open(copy).close()).toThrow(/copied vault cannot take captures/);
  const back = CaptureQueue.open(options);
  expect(back.get(id)?.state).toBe("checking");
  back.close();
  expect(q.root).toBe(options.root);
});

test("a Keep recorded while housekeeping holds an expired capture saves it from going", () => {
  const { q, staged, done } = setup();
  const id = staged({ kind: "text", text: "Wanted after all" });
  const now = Date.now();
  markSeen(q, [id], now - SEEN_MS - 1);
  const purge = q.purge.bind(q);
  const pause = vi.spyOn(q, "purge").mockImplementationOnce((...a) => {
    expect(keepWhenChecked(q, id, { to: { to: "inbox" } }, now)).toBe("pending");
    return purge(...a);
  });
  expect(housekeep(q, now).expired).toBe(0);
  expect(pause).toHaveBeenCalled();
  pause.mockRestore();
  expect(q.get(id)?.state).toBe("checking");
  expect(q.get(id)?.pending_answer).not.toBeNull();
  expect(existsSync(join(q.root, id))).toBe(true);
  done();
});

test("a Keep of a discarded capture still being checked is refused, not promised", () => {
  const { q, staged, done } = setup();
  const id = staged({ kind: "text", text: "Let go too soon" });
  letGo(q, id);
  expect(() => keepWhenChecked(q, id, { to: { to: "inbox" } })).toThrow(/discarded/);
  expect(q.get(id)?.pending_answer).toBeNull();
  // Nor one being removed, whose row goes next.
  const going = staged({ kind: "text", text: "On its way out" });
  q.db.prepare("update captures set state = 'purging' where id = ?").run(going);
  expect(() => keepWhenChecked(q, going, { to: { to: "inbox" } })).toThrow(/No such capture/);
  done();
});

/**
 * `q` stopped just before the first folder move where `at` holds, its claim lapsed by the time it
 * goes on: `during` is what another process does meanwhile.
 */
function stoppedBeforeMove(q: CaptureQueue, id: string, at: () => boolean, during: () => void) {
  const fence = q.fenced.bind(q);
  const stop = { reached: false, restore: () => spy.mockRestore() };
  const spy = vi.spyOn(q, "fenced").mockImplementation((fn) => {
    if (!stop.reached && at()) {
      stop.reached = true;
      q.db.prepare("update captures set claim_until = 0 where id = ?").run(id);
      during();
    }
    return fence(fn);
  });
  return stop;
}

/** Where a capture's folder is: in the place it waits in, or in kept/. */
const places = (q: CaptureQueue, id: string) =>
  [join(q.root, id), join(q.root, "kept", id)].map((p) => existsSync(p));
const WAITING = [true, false];
const KEPT = [false, true];

test("a recovery that stopped before moving the folder leaves a capture undone meanwhile in its place", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  const other = CaptureQueue.open(options);
  // A Keep cut short once its note is written, its folder not moved yet.
  const row = q.get(id);
  if (!row) throw new Error("no row");
  const key = keyOf(id, row.revision, row.attempt + 1);
  const fence = q.fenced.bind(q);
  const cut = vi.spyOn(q, "fenced").mockImplementation((fn) => {
    if (writer.changeKeyed(key)?.state === "done") throw new Error("cut short");
    return fence(fn);
  });
  expect(() => keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" })).toThrow();
  cut.mockRestore();
  expect(q.get(id)?.state).toBe("keeping");
  expect(places(q, id)).toEqual(WAITING);
  const stop = stoppedBeforeMove(
    q,
    id,
    () => q.get(id)?.claim_pid != null,
    () => {
      other.recover();
      expect(other.get(id)?.state).toBe("kept");
      expect(unkeepCapture(other, writer, id, { author: "Me" }).state).toBe("ready");
    },
  );
  q.recover();
  stop.restore();
  expect(stop.reached).toBe(true);
  expect(q.get(id)?.state).toBe("ready");
  expect(places(q, id)).toEqual(WAITING);
  other.close();
  done();
});

test("an Undo that stopped before moving the folder leaves a capture kept again meanwhile in kept/", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" });
  const other = CaptureQueue.open(options);
  const stop = stoppedBeforeMove(
    q,
    id,
    () => q.get(id)?.state === "unkeeping",
    () => {
      other.recover();
      expect(other.get(id)?.state).toBe("kept");
    },
  );
  expect(() => unkeepCapture(q, writer, id, { author: "Me" })).toThrow(/no longer yours/);
  stop.restore();
  expect(stop.reached).toBe(true);
  expect(q.get(id)?.state).toBe("kept");
  expect(places(q, id)).toEqual(KEPT);
  // And it can still be undone.
  expect(unkeepCapture(q, writer, id, { author: "Me" }).state).toBe("ready");
  expect(places(q, id)).toEqual(WAITING);
  other.close();
  done();
});

test("a refused Undo that stopped before putting the folder back leaves a capture undone meanwhile in its place", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  const { path } = keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" });
  if (!path) throw new Error("no path");
  const file = join(vault.root, path);
  const asKept = readFileSync(file);
  // Edited since: the Undo is refused.
  writeFileSync(file, `${asKept.toString().replace("Bread", "Toast")}`);
  const other = CaptureQueue.open(options);
  const stop = stoppedBeforeMove(
    q,
    id,
    () => q.get(id)?.state === "unkeeping" && existsSync(join(q.root, id)),
    () => {
      other.recover();
      expect(other.get(id)?.state).toBe("kept");
      // The user puts their edit back, and undoes it there.
      writeFileSync(file, asKept);
      expect(unkeepCapture(other, writer, id, { author: "Me" }).state).toBe("ready");
    },
  );
  expect(() => unkeepCapture(q, writer, id, { author: "Me" })).toThrow();
  stop.restore();
  expect(stop.reached).toBe(true);
  expect(q.get(id)?.state).toBe("ready");
  expect(places(q, id)).toEqual(WAITING);
  other.close();
  done();
});

test("a finish from History that stopped before moving the folder leaves a capture undone meanwhile in its place", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  const { changeId } = keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" });
  if (!changeId) throw new Error("no change");
  // As recovery leaves a Keep set aside for the user.
  writer.records.db.prepare("update changes set state = 'needs-you' where id = ?").run(changeId);
  q.db.prepare("update captures set state = 'partly-kept' where id = ?").run(id);
  renameSync(join(q.root, "kept", id), join(q.root, id));
  const other = CaptureQueue.open(options);
  const stop = stoppedBeforeMove(
    q,
    id,
    () => q.get(id)?.claim_pid != null,
    () => {
      other.recover();
      expect(other.get(id)?.state).toBe("kept");
      expect(unkeepCapture(other, writer, id, { author: "Me" }).state).toBe("ready");
    },
  );
  settleCaptureChange(q, writer, id, changeId, "finish", { author: "Me" });
  stop.restore();
  expect(stop.reached).toBe(true);
  expect(q.get(id)?.state).toBe("ready");
  expect(places(q, id)).toEqual(WAITING);
  other.close();
  done();
});

test("a Keep once checked that is cancelled before its retry writes nothing", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const file = join(vault.root, "Ideas.md");
  writeFileSync(file, "Ideas\n");
  const id = staged({ kind: "text", text: "Bread and milk" });
  keepWhenChecked(q, id, { to: { to: "note", path: "Ideas.md" } });
  await checkCapture(q, id);
  const other = CaptureQueue.open(options);
  // The note changes just before the first attempt writes, so that attempt makes nothing.
  const change = writer.change.bind(writer);
  let missed = false;
  writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
    if (!missed) {
      missed = true;
      writeFileSync(file, "Ideas\nMy own words\n");
    }
    return change(req);
  };
  // And the user cancels the Keep from another process just before the retry begins.
  let cancelled = false;
  const records = writer.records.recordsId.bind(writer.records);
  const pause = vi.spyOn(writer.records, "recordsId").mockImplementation(() => {
    if (missed && !cancelled) cancelled = cancelKeep(other, id);
    return records();
  });
  expect(carryOut(q, vault, writer, id, { author: "Me" })).toBeNull();
  pause.mockRestore();
  expect(cancelled).toBe(true);
  expect(readFileSync(file, "utf8")).toBe("Ideas\nMy own words\n");
  expect(q.get(id)).toMatchObject({ state: "ready", pending_answer: null });
  expect(places(q, id)).toEqual(WAITING);
  other.close();
  done();
});

test("a copied vault is refused after a move that stopped before the queue's row named the new place", () => {
  const { options, staged, done } = setup();
  const id = staged({ kind: "text", text: "a" });
  done();
  const moved = { ...options, vaultPath: "/a/moved" };
  // The file beside the queue names the new place, the row still the old one, where nothing is now.
  writeFileSync(join(options.root, "vault-path"), moved.vaultPath);
  const copy = {
    ...options,
    vaultPath: "/a/copy",
    vaultIdAt: (p: string) => (p === moved.vaultPath ? options.vaultId : undefined),
  };
  expect(() => CaptureQueue.open(copy).close()).toThrow(/copied vault cannot take captures/);
  // The moved vault has its captures, and its row says so from then on.
  const back = CaptureQueue.open(moved);
  expect(back.get(id)?.state).toBe("checking");
  expect(back.db.prepare("select value from meta where key = 'vault_path'").pluck().get()).toBe(
    moved.vaultPath,
  );
  back.close();
});

test("a scan that stopped before bringing a folder back leaves a capture kept again meanwhile in kept/", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" });
  const other = CaptureQueue.open(options);
  q.db.prepare("delete from captures where id = ?").run(id);
  // Found with no row by both: the other brings it back, and it is kept again, before this one goes on.
  const tx = q.tx.bind(q);
  let stopped = false;
  const pause = vi.spyOn(q, "tx").mockImplementation((fn) => {
    const out = tx(fn);
    if (!stopped && out === undefined && existsSync(join(q.root, "kept", id))) {
      stopped = true;
      other.recover({ scan: true });
      other.db.prepare("update captures set state = 'kept' where id = ?").run(id);
      renameSync(join(q.root, id), join(q.root, "kept", id));
    }
    return out;
  });
  q.recover({ scan: true });
  pause.mockRestore();
  expect(stopped).toBe(true);
  expect(q.get(id)?.state).toBe("kept");
  expect(places(q, id)).toEqual(KEPT);
  other.close();
  done();
});

test("an old vault-path file never gives a copied vault the captures of the vault that has them", () => {
  const { options, staged, done } = setup();
  const id = staged({ kind: "text", text: "a" });
  done();
  // The vault moved, and both records name its new place.
  const live = { ...options, vaultPath: "/a/moved" };
  CaptureQueue.open(live).close();
  // A backup put back since: the vault at its old place, and the file beside the queue naming it.
  writeFileSync(join(options.root, "vault-path"), options.vaultPath);
  const both = (p: string) =>
    p === live.vaultPath || p === options.vaultPath ? options.vaultId : undefined;
  expect(() => CaptureQueue.open({ ...options, vaultIdAt: both }).close()).toThrow(
    /copied vault cannot take captures/,
  );
  const q = CaptureQueue.open({ ...live, vaultIdAt: both });
  expect(q.get(id)?.state).toBe("checking");
  q.close();
  // And its file is put right, for a rebuild.
  expect(readFileSync(join(options.root, "vault-path"), "utf8")).toBe(live.vaultPath);
});

test("a copy put back at the old place is refused after a move that stopped between its two records", () => {
  const { options, staged, done } = setup();
  const id = staged({ kind: "text", text: "a" });
  done();
  const both = (p: string) =>
    p === "/a/moved" || p === options.vaultPath ? options.vaultId : undefined;
  // The moved vault's open stops at the file, whose place cannot be written.
  const file = join(options.root, "vault-path");
  rmSync(file);
  mkdirSync(file);
  const moved = { ...options, vaultPath: "/a/moved" };
  expect(() => CaptureQueue.open(moved).close()).toThrow();
  rmSync(file, { recursive: true });
  writeFileSync(file, options.vaultPath);
  expect(() => CaptureQueue.open({ ...options, vaultIdAt: both }).close()).toThrow(
    /copied vault cannot take captures/,
  );
  const q = CaptureQueue.open({ ...moved, vaultIdAt: both });
  expect(q.get(id)?.state).toBe("checking");
  q.close();
});

test("of a moved vault and a copy opened at the same moment only one has the captures", () => {
  const { options, staged, done } = setup();
  staged({ kind: "text", text: "a" });
  done();
  const opened: CaptureQueue[] = [];
  const moved = { ...options, vaultPath: "/a/moved" };
  let asked = 0;
  const copy = {
    ...options,
    vaultPath: "/a/copy",
    // The copy finds the old place empty and stops there for a moment: the moved vault opens then,
    // if nothing holds it off.
    vaultIdAt: (p: string) => {
      if (p === options.vaultPath && asked++ === 0) {
        let free = true;
        try {
          withQueueLock(options.root, () => {}, 0);
        } catch {
          free = false;
        }
        if (free) opened.push(CaptureQueue.open(moved));
      }
      return undefined;
    },
  };
  opened.push(CaptureQueue.open(copy));
  expect(asked).toBeGreaterThan(0);
  // Held off, the moved vault opens after, and finds the queue taken.
  if (opened.length === 1)
    expect(() =>
      CaptureQueue.open({
        ...moved,
        vaultIdAt: (p: string) => (p === copy.vaultPath ? options.vaultId : undefined),
      }).close(),
    ).toThrow(/copied vault cannot take captures/);
  for (const q of opened) q.close();
  expect(opened).toHaveLength(1);
});

test("no other process takes a capture's claim between the question and the move of its folder", async () => {
  const { q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "a" });
  await checkCapture(q, id);
  const row = q.claim(id, ["ready"]);
  if (!row) throw new Error("not claimed");
  q.db.prepare("update captures set claim_until = 0 where id = ?").run(id);
  const other = CaptureQueue.open(options);
  other.db.pragma("busy_timeout = 0");
  let taken: unknown;
  const moved = q.moving(row, () => {
    try {
      taken = other.claim(id, ["ready"]);
    } catch (e) {
      taken = (e as { code?: string }).code;
    }
  });
  expect(moved).toBe(true);
  expect(taken).toBe("SQLITE_BUSY");
  // Free again after it.
  expect(other.claim(id, ["ready"])?.claim_gen).toBe(row.claim_gen + 1);
  other.close();
  done();
});
