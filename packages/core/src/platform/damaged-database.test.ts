// A damaged database of Pompom's own (records, index, Related's vectors, the vault lock, the HTTPS
// lock) stopped v0.1.0's start with "Something went wrong". Each is now named in one plain
// sentence that says the notes are kept as their own files, and nothing is moved
// (docs/records-damaged-plan.md, "Split between 0.1.1 and 0.1.2").
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { doctor } from "../commands/doctor-command.ts";
import { notRunning } from "../commands/open-command.ts";
import { PlainError } from "../commands/registry.ts";
import { withHttpsLock } from "../https/state.ts";
import { VectorStore } from "../related/store.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { lockPathFor } from "../write/lock.ts";
import { Records } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  clearDamagedStart,
  DamagedDatabase,
  damagedWords,
  isDamage,
  lastDamagedStart,
  recordDamagedStart,
  schemaWords,
  TELL_US,
} from "./damaged-database.ts";

let dir: string;
let root: string;
let cache: string;
let machine: string;
let home: string | undefined;
let cacheEnv: string | undefined;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-damaged-db-")));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  machine = join(dir, "machine");
  mkdirSync(root);
  mkdirSync(machine);
  writeFileSync(join(root, "Plan.md"), "# Plan\n\nWords.\n");
  home = process.env.POMPOM_HOME;
  process.env.POMPOM_HOME = machine;
  cacheEnv = process.env.POMPOM_CACHE;
  process.env.POMPOM_CACHE = join(dir, "caches");
});

afterEach(() => {
  if (home === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = home;
  if (cacheEnv === undefined) delete process.env.POMPOM_CACHE;
  else process.env.POMPOM_CACHE = cacheEnv;
  rmSync(dir, { recursive: true, force: true });
});

/** 8 KiB of random bytes over the file, its -wal and -shm gone: what the db probe did. */
function garble(file: string) {
  for (const side of ["-wal", "-shm"]) rmSync(`${file}${side}`, { force: true });
  writeFileSync(file, randomBytes(8192));
}

/** The opening fails with Pompom's plain words, naming the file, and nothing beside it moved. */
function expectNamed(open: () => unknown, file: string, place: "cache" | "lock") {
  const before = readdirSync(join(file, ".."));
  const bytes = readFileSync(file);
  let thrown: unknown;
  try {
    open();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DamagedDatabase);
  expect(thrown).toBeInstanceOf(PlainError);
  const d = thrown as DamagedDatabase;
  expect(d.file).toBe(file);
  expect(d.place).toBe(place);
  expect(d.message).toBe(damagedWords(file, place));
  expect(d.message).toContain("your notes are kept as their own files in your notebook folder");
  expect(d.message).not.toContain("not in it");
  // Never a path: only the file's own name (a --public report and every terminal may show it).
  expect(d.message).not.toContain(dir);
  expect(d.message).not.toContain("/");
  expect(d.message).not.toMatch(/something went wrong/i);
  // Nothing is set aside or replaced by Pompom in 0.1.1: the folder and the file are as they were.
  expect(readdirSync(join(file, "..")).sort()).toEqual(before.sort());
  expect(readFileSync(file).equals(bytes)).toBe(true);
}

/** The pages of the records' journal table and its indexes written over: the records' own opening reads none of them. */
function spoilJournal(file: string) {
  const r = new Records(join(file, ".."));
  const size = Number(r.db.pragma("page_size", { simple: true }));
  const pages = (
    r.db
      .prepare(
        "select pageno from dbstat where name in (select name from sqlite_master where tbl_name = 'changes')",
      )
      .all() as { pageno: number }[]
  ).map((p) => p.pageno);
  r.db.pragma("wal_checkpoint(TRUNCATE)");
  r.close();
  expect(pages.length).toBeGreaterThan(0);
  for (const side of ["-wal", "-shm"]) rmSync(`${file}${side}`, { force: true });
  const fd = openSync(file, "r+");
  for (const p of pages) writeSync(fd, randomBytes(size), 0, size, (p - 1) * size);
  closeSync(fd);
}

describe("a damaged database is named in plain words", () => {
  it("records.db, opened by the vault's writer", () => {
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
    const file = join(cache, "records.db");
    garble(file);
    expectNamed(() => new VaultWriter(new Vault(root), cache, { hold: true }), file, "cache");
    // The vault lock was given back: once the file is mended, the vault opens again.
    rmSync(file);
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
  });

  it("records.db damaged where only journal recovery reads it", () => {
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
    const file = join(cache, "records.db");
    spoilJournal(file);
    // The opening alone still works: the damage is past it.
    new Records(cache).close();
    for (const side of ["-wal", "-shm"]) rmSync(`${file}${side}`, { force: true });
    expectNamed(() => new VaultWriter(new Vault(root), cache, { hold: true }), file, "cache");
    // The vault lock was given back here too.
    rmSync(file);
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
  });

  it("a headless writer meets the damage at its first write: named, and the lock given back", () => {
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
    const file = join(cache, "records.db");
    spoilJournal(file);
    const w = new VaultWriter(new Vault(root), cache);
    try {
      expect(() =>
        w.write({ path: "New.md", content: "x\n", expected: null, author: "you", reason: "" }),
      ).toThrow(DamagedDatabase);
    } finally {
      w.close();
    }
    expect(existsSync(join(root, "New.md"))).toBe(false);
    rmSync(file);
    for (const side of ["-wal", "-shm"]) rmSync(`${file}${side}`, { force: true });
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
  });

  it("index.db", () => {
    new SearchIndex(new Vault(root), cache).close();
    const file = join(cache, "index.db");
    garble(file);
    expectNamed(() => new SearchIndex(new Vault(root), cache), file, "cache");
  });

  it("vectors.db, written and read", () => {
    new VectorStore(cache).close();
    const file = join(cache, "vectors.db");
    garble(file);
    expectNamed(() => new VectorStore(cache), file, "cache");
    expectNamed(() => new VectorStore(cache, { readonly: true }), file, "cache");
  });

  it("the vault lock, in the machine folder", () => {
    new VaultWriter(new Vault(root), cache, { hold: true }).close();
    const file = lockPathFor(realpathSync(root));
    expect(existsSync(file)).toBe(true);
    garble(file);
    expectNamed(() => new VaultWriter(new Vault(root), cache, { hold: true }), file, "lock");
  });

  it("the HTTPS lock, in the machine folder", async () => {
    await withHttpsLock(machine, async () => undefined);
    const file = join(machine, "locks", "https.db");
    garble(file);
    const bytes = readFileSync(file);
    await expect(withHttpsLock(machine, async () => undefined)).rejects.toThrow(
      damagedWords(file, "lock"),
    );
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  it("only damage counts: busy, full and unreadable are not", () => {
    expect(isDamage({ code: "SQLITE_NOTADB" })).toBe(true);
    expect(isDamage({ code: "SQLITE_CORRUPT" })).toBe(true);
    expect(isDamage({ code: "SQLITE_CORRUPT_INDEX" })).toBe(true);
    // SQLite says it of real damage too: counted, and the words only say "may be damaged".
    expect(isDamage({ code: "SQLITE_CORRUPT", message: "malformed database schema (x)" })).toBe(
      true,
    );
    for (const code of ["SQLITE_BUSY", "SQLITE_FULL", "SQLITE_IOERR_READ", "SQLITE_CANTOPEN"])
      expect(isDamage({ code })).toBe(false);
    expect(isDamage(new Error("x"))).toBe(false);
    expect(isDamage(undefined)).toBe(false);
  });
});

const noSecrets = {
  get: async () => null,
  getBytes: async () => null,
  set: async () => {},
  delete: async () => false,
};

describe("pompom doctor says what the last start met, and to tell us", () => {
  const databases = async (ctx: Context, pub = false) => {
    const o = await doctor.run(ctx, { public: pub });
    return o.checks.find((c) => c.id === "databases");
  };

  it("whole databases and no failed start: ok", async () => {
    const ctx = new Context({ vault: root, keychain: noSecrets });
    new VaultWriter(new Vault(root), ctx.cacheDir(), { hold: true }).close();
    expect((await databases(ctx))?.state).toBe("ok");
    ctx.close();
  });

  it("a start stopped by damaged records: doctor still runs, names it, tells to tell us", async () => {
    const ctx = new Context({ vault: root, keychain: noSecrets });
    const c = ctx.cacheDir();
    new VaultWriter(new Vault(root), c, { hold: true }).close();
    const file = join(c, "records.db");
    garble(file);
    const bytes = readFileSync(file);
    try {
      new VaultWriter(new Vault(root), c, { hold: true });
    } catch (error) {
      recordDamagedStart(c, error as DamagedDatabase, Date.UTC(2026, 11, 22));
    }
    const d = await databases(ctx);
    expect(d?.state).toBe("fail");
    expect(d?.said).toContain("records.db in this notebook's cache may be damaged");
    expect(d?.said).toContain("2026-12-22T00:00:00.000Z");
    expect(d?.said).toContain(`Not a database: ${file}.`);
    expect(d?.said).toContain(TELL_US);
    // No step by hand for any file (a fresh records file lets a held-back note out).
    expect(d?.said).not.toMatch(/set-aside|rename|delete \//i);
    // Read only: the damaged file is as it was, and nothing was made beside it.
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(existsSync(`${file}-wal`)).toBe(false);
    // With --public, numbers and yes or no only.
    const pub = await databases(ctx, true);
    expect(pub?.said).toBeUndefined();
    expect(pub?.facts).toEqual({ damaged: 1, lastStart: true });
    ctx.close();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a file that cannot be read is never called whole",
    async () => {
      const ctx = new Context({ vault: root, keychain: noSecrets });
      new VaultWriter(new Vault(root), ctx.cacheDir(), { hold: true }).close();
      const file = join(ctx.cacheDir(), "records.db");
      chmodSync(file, 0o000);
      try {
        const d = await databases(ctx);
        expect(d?.state).toBe("fail");
        expect(d?.said).toContain(`Could not be read to check: ${file}.`);
        expect(d?.said).not.toContain("Not a database");
      } finally {
        chmodSync(file, 0o600);
        ctx.close();
      }
    },
  );

  it("a lock that is not a database is found without opening it, even before any start", async () => {
    const ctx = new Context({ vault: root, keychain: noSecrets });
    new VaultWriter(new Vault(root), ctx.cacheDir(), { hold: true }).close();
    const file = lockPathFor(realpathSync(root));
    garble(file);
    const d = await databases(ctx);
    expect(d?.state).toBe("fail");
    expect(d?.facts).toEqual({ damaged: 1, lastStart: false });
    expect(d?.said).toContain(file);
    ctx.close();
  });

  it("a lock held by a running writer is not damage", async () => {
    const ctx = new Context({ vault: root, keychain: noSecrets });
    const w = new VaultWriter(new Vault(root), ctx.cacheDir(), { hold: true });
    try {
      expect((await databases(ctx))?.facts.damaged).toBe(0);
    } finally {
      w.close();
      ctx.close();
    }
  });

  it("a start that succeeds clears what the failed one kept", () => {
    const c = join(dir, "c");
    mkdirSync(c);
    recordDamagedStart(c, new DamagedDatabase(join(c, "index.db"), "cache"));
    expect(lastDamagedStart(c)?.name).toBe("index.db");
    clearDamagedStart(c);
    expect(lastDamagedStart(c)).toBeUndefined();
  });

  it("clearing leaves alone a file of that name it did not write, and a folder", () => {
    const c = mkdtempSync(join(dir, "cache-"));
    writeFileSync(join(c, "damaged-at-start.json"), "someone else's\n");
    clearDamagedStart(c);
    expect(readFileSync(join(c, "damaged-at-start.json"), "utf8")).toBe("someone else's\n");
    const d = mkdtempSync(join(dir, "cache-"));
    mkdirSync(join(d, "damaged-at-start.json"));
    expect(() => clearDamagedStart(d)).not.toThrow();
    expect(lstatSync(join(d, "damaged-at-start.json")).isDirectory()).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "a pipe of that name is not read, so nothing waits",
    () => {
      const c = mkdtempSync(join(dir, "cache-"));
      execFileSync("mkfifo", [join(c, "damaged-at-start.json")]);
      expect(lastDamagedStart(c)).toBeUndefined();
    },
  );

  it("a schema SQLite calls malformed still counts towards going back", () => {
    const schema = new DamagedDatabase("/x/records.db", "cache", {
      cause: Object.assign(new Error('malformed database schema (t) - near "STRICT"'), {
        code: "SQLITE_CORRUPT",
      }),
    });
    const damage = new DamagedDatabase("/x/records.db", "cache", {
      cause: Object.assign(new Error("database disk image is malformed"), {
        code: "SQLITE_CORRUPT",
      }),
    });
    expect(schemaWords(schema)).toBe(true);
    expect(schemaWords(damage)).toBe(false);
  });
});

describe("opened with no terminal, Pompom says which file stopped the last start", () => {
  const ctxOf = () =>
    new Context({
      vault: root,
      keychain: noSecrets,
      service: {
        launchctl: join(dir, "no launchctl here"),
        agentsDir: join(dir, "agents"),
        systemctl: join(dir, "no systemctl here"),
        unitsDir: join(dir, "units"),
      },
    });

  it("the sentence once a start stopped on it; a leftover file no start opened is not blamed", async () => {
    const ctx = ctxOf();
    const c = ctx.cacheDir();
    new VaultWriter(new Vault(root), c, { hold: true }).close();
    // A damaged leftover vectors.db (Related off): no start met it, so "not running" stands.
    garble(join(c, "vectors.db"));
    expect(await notRunning(ctx)).not.toContain("damaged");
    recordDamagedStart(c, new DamagedDatabase(join(c, "records.db"), "cache"));
    expect(await notRunning(ctx)).toBe(damagedWords(join(c, "records.db"), "cache"));
    ctx.close();
  });
});
