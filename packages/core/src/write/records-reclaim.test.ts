// What pruning frees goes back to the disk (records reached 456 MB, 21 November 2026): the
// file, and so every backup that copies it, is the size of what recent undo still keeps.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "./writer.ts";

let dir: string;
let writer: VaultWriter;
const DAY = 86_400_000;
const T = Date.UTC(2026, 10, 1, 9);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-reclaim-"));
  mkdirSync(join(dir, "vault"));
  writer = new VaultWriter(new Vault(join(dir, "vault")), join(dir, "cache"), { now: () => T });
});
afterEach(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

const fileSize = () => {
  const db = join(dir, "cache", "records.db");
  return statSync(db).size + (statSync(`${db}-wal`, { throwIfNoEntry: false })?.size ?? 0);
};

/** Four 1 MB versions that do not compress, as pictures and PDFs are, held and past their 7 days. */
function fourOldScans() {
  const r = writer.records;
  const paths = [0, 1, 2, 3].map((i) => `Scan ${i}.pdf`);
  for (const p of paths)
    r.saveVersion(p, randomBytes(1024 * 1024), { author: "you", reason: "Edited", at: T });
  r.markCheckpointed(paths, r.marks());
  r.clearDue(paths, r.seqNow());
}

/** The records file as one made before it gave pages back as it went. */
function asOlderFile() {
  writer.records.db.pragma("auto_vacuum = NONE");
  writer.records.db.exec("VACUUM");
  expect(writer.records.db.pragma("auto_vacuum", { simple: true })).toBe(0);
}

it("a new records file gives what pruning frees back to the disk as it goes", () => {
  const r = writer.records;
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(2);
  fourOldScans();
  expect(fileSize()).toBeGreaterThan(4 * 1024 * 1024);
  expect(r.prune(T + 8 * DAY)).toBe(4);
  expect(r.db.pragma("freelist_count", { simple: true })).toBe(0);
  expect(fileSize()).toBeLessThan(1024 * 1024);
});

it("gives pages back a bounded step at a time, so one prune never stalls a save", () => {
  const r = writer.records;
  // 24 MB freed at once is more than one step (16 MB): the rest goes at the next prune.
  const paths = Array.from({ length: 24 }, (_, i) => `Scan ${i}.pdf`);
  for (const p of paths)
    r.saveVersion(p, randomBytes(1024 * 1024), { author: "you", reason: "Edited", at: T });
  r.markCheckpointed(paths, r.marks());
  r.clearDue(paths, r.seqNow());
  expect(r.prune(T + 8 * DAY)).toBe(24);
  const size = Number(r.db.pragma("page_size", { simple: true }));
  const left = Number(r.db.pragma("freelist_count", { simple: true })) * size;
  expect(left).toBeGreaterThan(4 * 1024 * 1024);
  expect(left).toBeLessThan(12 * 1024 * 1024);
  r.prune(T + 8 * DAY);
  expect(r.db.pragma("freelist_count", { simple: true })).toBe(0);
});

it("pruning never rewrites an older file: the one rewrite is compact's, asked for when idle", () => {
  const r = writer.records;
  asOlderFile();
  fourOldScans();
  expect(r.prune(T + 8 * DAY)).toBe(4);
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(0);
  expect(fileSize()).toBeGreaterThan(4 * 1024 * 1024);
  expect(r.compact({ minFree: 1024 * 1024 })).toBe("done");
  expect(fileSize()).toBeLessThan(1024 * 1024);
  // The sizes before and after, measured without waiting, for the log.
  expect(r.compactSizes?.before).toBeGreaterThan(4 * 1024 * 1024);
  expect(r.compactSizes?.after).toBeLessThan(1024 * 1024);
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(2);
  // From then on it gives pages back as it goes.
  r.saveVersion("Scan 9.pdf", randomBytes(1024 * 1024), { author: "you", reason: "Edited", at: T });
  r.markCheckpointed(["Scan 9.pdf"], r.marks());
  r.clearDue(["Scan 9.pdf"], r.seqNow());
  expect(r.prune(T + 8 * DAY)).toBe(1);
  expect(r.db.pragma("freelist_count", { simple: true })).toBe(0);
  expect(r.compact({ minFree: 1024 * 1024 })).toBe("not-needed");
});

it("a size after the rewrite that cannot be read is left unknown, and the rewrite still stands", () => {
  const r = writer.records;
  asOlderFile();
  fourOldScans();
  r.prune(T + 8 * DAY);
  // Only the second page_count (the measurement after the rewrite) fails (Codex recheck).
  const pragma = r.db.pragma.bind(r.db);
  let counts = 0;
  const spy = vi.spyOn(r.db, "pragma").mockImplementation(((
    src: string,
    opts?: { simple?: boolean },
  ) => {
    if (src === "page_count" && ++counts === 2) throw new Error("disk I/O error");
    return pragma(src, opts);
  }) as typeof r.db.pragma);
  try {
    expect(r.compact({ minFree: 1024 * 1024 })).toBe("done");
  } finally {
    spy.mockRestore();
  }
  expect(counts).toBe(2);
  expect(r.compactSizes?.before).toBeGreaterThan(4 * 1024 * 1024);
  expect(r.compactSizes?.after).toBeNull();
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(2);
  expect(r.db.pragma("busy_timeout", { simple: true })).toBe(5000);
});

it("compacts only when half the file is free, and only with room on the disk for the copy", () => {
  const r = writer.records;
  asOlderFile();
  fourOldScans();
  // Four more kept: freeing four leaves under half the file free.
  for (let i = 0; i < 5; i++)
    r.saveVersion(`Kept ${i}.pdf`, randomBytes(1024 * 1024), {
      author: "you",
      reason: "Edited",
      at: T,
    });
  r.prune(T + 8 * DAY);
  expect(r.compact({ minFree: 1024 * 1024 })).toBe("not-needed");
  r.db.prepare("delete from versions where path like 'Kept %'").run();
  r.db
    .prepare(
      "delete from blobs where hash not in (select hash from versions where hash is not null)",
    )
    .run();
  expect(r.compact({ minFree: 1024 * 1024, diskFree: 10 * 1024 * 1024 })).toBe("failed");
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(0);
  expect(r.compact({ minFree: 1024 * 1024 })).toBe("done");
});

it("never waits on another writer (a headless pompom): busy, the file stands, a later try finishes", () => {
  const r = writer.records;
  asOlderFile();
  fourOldScans();
  r.prune(T + 8 * DAY);
  const before = fileSize();
  const other = new Database(join(dir, "cache", "records.db"));
  try {
    other.exec("begin immediate");
    const started = Date.now();
    expect(r.compact({ minFree: 1024 * 1024 })).toBe("failed");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(0);
    expect(r.db.pragma("busy_timeout", { simple: true })).toBe(5000);
    expect(r.db.prepare("select count(*) as n from versions").get()).toEqual({ n: 0 });
    expect(fileSize()).toBeGreaterThanOrEqual(before - 1024 * 1024);
    other.exec("commit");
  } finally {
    other.close();
  }
  expect(r.compact({ minFree: 1024 * 1024 })).toBe("done");
  expect(fileSize()).toBeLessThan(1024 * 1024);
});

it("leaves an older file with little to give back as it is: not worth a rewrite", () => {
  const r = writer.records;
  asOlderFile();
  r.saveVersion("Note.md", Buffer.from("# Note\n"), { author: "you", reason: "Edited", at: T });
  r.markCheckpointed(["Note.md"], r.marks());
  expect(r.prune(T + 8 * DAY)).toBe(1);
  expect(r.compact()).toBe("not-needed");
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(0);
});

it("a prune's give-back never waits on another connection's read: a save behind it would wait too", () => {
  const r = writer.records;
  fourOldScans();
  const other = new Database(join(dir, "cache", "records.db"));
  try {
    // A reader's snapshot (a backup's copy, a headless pompom) keeps the WAL from being truncated.
    other.exec("begin");
    other.prepare("select count(*) from versions").get();
    const started = Date.now();
    expect(r.prune(T + 8 * DAY)).toBe(4);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.db.pragma("busy_timeout", { simple: true })).toBe(5000);
    other.exec("commit");
  } finally {
    other.close();
  }
  expect(r.db.pragma("freelist_count", { simple: true })).toBe(0);
});

it("leaves an older file whose kept part is large: the rewrite cannot be stopped once begun", () => {
  const r = writer.records;
  asOlderFile();
  fourOldScans();
  r.saveVersion("Kept.pdf", randomBytes(1024 * 1024), { author: "you", reason: "Edited", at: T });
  r.prune(T + 8 * DAY);
  expect(r.compact({ minFree: 1024 * 1024, maxKept: 512 * 1024 })).toBe("too-large");
  expect(r.db.pragma("auto_vacuum", { simple: true })).toBe(0);
  expect(r.compact({ minFree: 1024 * 1024 })).toBe("done");
});
