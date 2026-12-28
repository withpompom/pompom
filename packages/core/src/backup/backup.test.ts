import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { Keychain } from "../secrets/keychain.ts";
import { Records, sha256 } from "../write/records.ts";
import { BACKUPS, type BackupFile, privateWork, toKeep } from "./backup.ts";
import { fromRecoveryKey, open, recoveryKey, seal, WrongKey } from "./seal.ts";

describe("sealing", () => {
  const key = randomBytes(32);
  it("opens only with its key, for its vault, untouched", () => {
    const sealed = seal(key, "vault0000000001", Buffer.from("records"));
    expect(open(key, "vault0000000001", sealed).toString()).toBe("records");
    expect(() => open(randomBytes(32), "vault0000000001", sealed)).toThrow(WrongKey);
    expect(() => open(key, "vault0000000002", sealed)).toThrow(WrongKey);
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 20] ^= 1;
    expect(() => open(key, "vault0000000001", tampered)).toThrow(WrongKey);
    // A fresh nonce each time: the same records never seal the same way twice.
    expect(seal(key, "vault0000000001", Buffer.from("records")).equals(sealed)).toBe(false);
  });

  it("gives a recovery key that forgives case and look-alikes, and catches a changed character", () => {
    const k = recoveryKey(key);
    expect(k).toMatch(/^PPK1(-[0-9A-HJKMNP-TV-Z]{1,4}){14}$/);
    expect(fromRecoveryKey(k)?.equals(key)).toBe(true);
    expect(fromRecoveryKey(k.toLowerCase().replace(/-/g, " "))?.equals(key)).toBe(true);
    expect(fromRecoveryKey(k.replace(/0/g, "O"))?.equals(key)).toBe(true);
    const i = k.length - 8;
    const wrong = k.slice(0, i) + (k[i] === "A" ? "B" : "A") + k.slice(i + 1);
    expect(fromRecoveryKey(wrong)).toBeNull();
  });
});

describe("what is kept", () => {
  it("keeps everything a kept copy builds on, back to its full copy", () => {
    const hour = 3600 * 1000;
    const now = new Date(2026, 9, 28, 12).getTime();
    // Yesterday: a full copy at 1:00, then incremental ones every two hours, each on the last.
    const all: BackupFile[] = [];
    const parents = new Map<string, string | null>();
    let last: string | null = null;
    for (let h = 35; h >= 0; h -= 2) {
      const at = now - h * hour;
      const id = `c${h}`;
      const full = h === 35;
      all.push({ file: id, id, at, kind: full ? "full" : "incremental" });
      parents.set(id, full ? null : last);
      last = id;
    }
    const keep = toKeep(all, now, parents);
    // The newest copy needs the whole chain back to the full one, older than a day.
    expect(all.every((b) => keep.has(b.file))).toBe(true);
  });

  it("keeps a day of copies, a full one a day for a week, and one a week for four weeks", () => {
    const hour = 3600 * 1000;
    const now = new Date(2026, 9, 28, 12).getTime();
    const all: BackupFile[] = [];
    for (let h = 40 * 24; h >= 0; h -= 3) {
      const at = now - h * hour;
      const d = new Date(at);
      all.push({ file: `f${h}`, id: `i${h}`, at, kind: d.getHours() < 3 ? "full" : "incremental" });
    }
    const keep = toKeep(all, now);
    const kept = all.filter((b) => keep.has(b.file));
    expect(kept.filter((b) => now - b.at <= 24 * hour)).toHaveLength(9);
    const older = kept.filter((b) => now - b.at > 24 * hour);
    expect(older.every((b) => now - b.at <= 28 * 24 * hour)).toBe(true);
    const olderFull = older.filter((b) => b.kind === "full");
    expect(olderFull.length).toBeGreaterThanOrEqual(6 + 3);
    expect(olderFull.length).toBeLessThanOrEqual(6 + 4);
    // An older incremental copy stays only because a copy of the last day builds on it.
    const firstOfDay = kept.find((b) => now - b.at <= 24 * hour);
    const lastFullBefore = [...all]
      .reverse()
      .find((b) => b.kind === "full" && b.at <= (firstOfDay?.at ?? 0));
    expect(
      older.filter((b) => b.kind === "incremental").every((b) => b.at > (lastFullBefore?.at ?? 0)),
    ).toBe(true);
  });
});

describe("the folder for unencrypted working files", () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-backup-work-")));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is emptied of leftovers, but never when the vault or its backups are in it", () => {
    const cache = join(dir, "cache");
    const apart = join(dir, "Notes");
    mkdirSync(apart);
    const work = privateWork(cache, apart, "backup-work");
    for (const f of [".db", ".db-wal", ".db-shm"])
      writeFileSync(join(work, `records-0123456789ab${f}`), "x");
    writeFileSync(join(work, "history-0123456789ab.bundle.lock"), "x");
    writeFileSync(join(work, "restore-0123456789ab.bundle"), "x");
    privateWork(cache, apart, "backup-work");
    expect(readdirSync(work)).toEqual([]);

    const within = join(work, "Notes");
    mkdirSync(within);
    writeFileSync(join(within, "Plan.md"), "# Plan\n");
    expect(() => privateWork(cache, within, "backup-work")).toThrow(/nothing is done/);
    expect(readFileSync(join(within, "Plan.md"), "utf8")).toBe("# Plan\n");

    // The same folder spelt in another case, where the disk takes the two for one.
    const spelt = join(dir, "CACHE", "backup-work", "Notes");
    if (existsSync(spelt)) {
      expect(() => privateWork(cache, spelt, "backup-work")).toThrow(/nothing is done/);
      expect(existsSync(join(within, "Plan.md"))).toBe(true);
    }

    // The vault elsewhere, its backup folder a link into the work folder.
    const copies = join(work, "copies");
    mkdirSync(copies);
    writeFileSync(join(copies, "a copy"), "x");
    symlinkSync(copies, join(dir, BACKUPS), "junction");
    expect(() => privateWork(cache, apart, "backup-work")).toThrow(/nothing is done/);
    expect(existsSync(join(copies, "a copy"))).toBe(true);
  });

  it("is left alone when one vault's own backup folder is a link to it", () => {
    const cache = join(dir, "cache");
    const apart = join(dir, "Notes");
    mkdirSync(apart);
    const work = privateWork(cache, apart, "backup-work");
    writeFileSync(join(work, "a copy"), "x");
    mkdirSync(join(dir, BACKUPS));
    symlinkSync(work, join(dir, BACKUPS, "some-vault"), "junction");
    expect(() => privateWork(cache, apart, "backup-work")).toThrow(/nothing is done/);
    expect(existsSync(join(work, "a copy"))).toBe(true);
  });

  it("is never emptied through a folder in it, where another disk or the vault may be mounted", () => {
    const cache = join(dir, "cache");
    const apart = join(dir, "Notes");
    mkdirSync(apart);
    const work = privateWork(cache, apart, "backup-work");
    mkdirSync(join(work, "Notes"));
    writeFileSync(join(work, "Notes", "Plan.md"), "# Plan\n");
    // Or at the folder itself: a note there is not one of Pompom's working files.
    writeFileSync(join(work, "history-notes.md"), "# Fern\n");
    writeFileSync(join(work, "records-0123456789ab.db"), "x");
    privateWork(cache, apart, "backup-work");
    expect(readdirSync(work).sort()).toEqual(["Notes", "history-notes.md"]);
    expect(readFileSync(join(work, "Notes", "Plan.md"), "utf8")).toBe("# Plan\n");
  });
});

// A keychain file of the tests' own, never the user's login keychain.
const mac = process.platform === "darwin";
const kdir = mkdtempSync(join(tmpdir(), "pompom-backup-keychain-"));
const kfile = join(kdir, "test.keychain-db");
beforeAll(() => {
  if (!mac) return;
  spawnSync("/usr/bin/security", ["create-keychain", "-p", "test", kfile]);
  spawnSync("/usr/bin/security", ["unlock-keychain", "-p", "test", kfile]);
  // No lock after five idle minutes or on sleep: a locked test keychain asks for its password in a dialog.
  spawnSync("/usr/bin/security", ["set-keychain-settings", kfile]);
});
afterAll(() => {
  if (mac) spawnSync("/usr/bin/security", ["delete-keychain", kfile]);
  rmSync(kdir, { recursive: true, force: true });
});

describe.skipIf(!mac)("backups", { timeout: 60000 }, () => {
  let dir: string;
  let vault: string;
  const NOW = Date.UTC(2026, 9, 7, 9);
  let service: string;

  /** Run a command as the CLI does without a server, with the tests' own keychain. */
  async function run(
    name: string,
    input: Record<string, unknown>,
    o: { vault?: string; cache?: string; service?: string; now?: number } = {},
  ) {
    const ctx = new Context({
      vault: o.vault ?? vault,
      cacheDir: o.cache ?? join(dir, "cache"),
      now: o.now ?? NOW,
      keychain: new Keychain({ keychain: kfile, service: o.service ?? service }),
    });
    try {
      const command = COMMANDS.find((c) => c.name === name);
      if (!command) throw new Error(`no command ${name}`);
      const out = (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
      await ctx.finish();
      return out;
    } finally {
      ctx.close();
    }
  }
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  };
  const h = (s: string) => sha256(Buffer.from(s));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pompom-backups-"));
    vault = join(dir, "vault");
    service = `PompomTest${randomBytes(4).toString("hex")}`;
    expect((await run("init", { path: vault })).vault).toBeDefined();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("makes a copy beside the vault, shows the recovery key once, and copies only on change", async () => {
    const first = (await run("backup", {})) as { file: string; recoveryKey?: string; kind: string };
    expect(first.recoveryKey).toMatch(/^PPK1-/);
    expect(first.kind).toBe("full");
    expect(first.file.startsWith(join(realpathSync(dir), "Pompom Backups"))).toBe(true);
    expect(readdirSync(vault)).not.toContain("Pompom Backups");
    // Encrypted: none of the vault's words or names are readable in it.
    expect(readFileSync(first.file).includes("Guidelines")).toBe(false);
    // Shown with every copy until the user says they kept it.
    const second = (await run("backup", {})) as { recoveryKey?: string };
    expect(second.recoveryKey).toBe(first.recoveryKey);
    expect((await run("backup", { kept: true })).kept).toBe(true);
    const third = (await run("backup", {})) as { recoveryKey?: string };
    expect(third.recoveryKey).toBeUndefined();
    const list = (await run("backup list", {})) as { copies: unknown[] };
    expect(list.copies.length).toBe(3);
  });

  it("after a forget, keeps a fresh copy without the text and removes every earlier one", async () => {
    const secret = ["pasted-by-mistake", "7731"].join("-");
    put("Notes.md", `Keep this. ${secret}\n`);
    await run("history checkpoint", {});
    await run("backup", {});
    await run("backup", { kept: true });
    put("Notes.md", "Keep this.\n");
    await run("history checkpoint", {});
    await run("backup", {});
    const before = (await run("backup list", {})) as { copies: Array<{ file: string }> };
    expect(before.copies.length).toBe(2);

    const f = (await run("forget", { text: secret })) as { backups: number; left: number };
    expect(f.left).toBe(0);
    expect(f.backups).toBe(2);
    const after = (await run("backup list", {})) as {
      copies: Array<{ file: string; kind: string }>;
    };
    expect(after.copies).toHaveLength(1);
    expect(after.copies[0]?.kind).toBe("full");
    expect(before.copies.some((c) => c.file === after.copies[0]?.file)).toBe(false);

    // The fresh copy's history, unpacked on its own, holds no trace of the text.
    const { backupKey, readBackup } = await import("./backup.ts");
    const id = (readFileSync(join(vault, "pompom.yaml"), "utf8").match(/^id: (\w+)$/m) ??
      [])[1] as string;
    const key = await backupKey(new Keychain({ keychain: kfile, service }), id, false);
    const copy = readBackup(key as Buffer, id, after.copies[0]?.file as string);
    const bare = join(dir, "check.git");
    spawnSync("git", ["init", "--bare", "--quiet", bare]);
    const bundle = join(dir, "check.bundle");
    writeFileSync(bundle, copy.bundle);
    expect(spawnSync("git", ["bundle", "unbundle", bundle], { cwd: bare }).status).toBe(0);
    const objects = spawnSync("git", ["cat-file", "--batch-all-objects", "--batch"], { cwd: bare });
    expect(objects.stdout.includes(secret)).toBe(false);
    expect(copy.records.includes(secret)).toBe(false);
  });

  it("after a forget without the key on this Mac, keeps the copies and says why", async () => {
    const secret = ["pasted-by-mistake", "9912"].join("-");
    put("Notes.md", `Keep this. ${secret}\n`);
    await run("history checkpoint", {});
    await run("backup", {});
    const id = (readFileSync(join(vault, "pompom.yaml"), "utf8").match(/^id: (\w+)$/m) ?? [])[1];
    await new Keychain({ keychain: kfile, service }).delete(`backup.${id}`);
    put("Notes.md", "Keep this.\n");
    await run("history checkpoint", {});
    const f = (await run("forget", { text: secret })) as { backups: number; cannotReach: string[] };
    expect(f.backups).toBe(0);
    expect(f.cannotReach.join("\n")).toMatch(/1 backup copy beside the vault, kept because/);
    expect(((await run("backup list", {})) as { copies: unknown[] }).copies).toHaveLength(1);
  });

  it("puts history and records back on a new Mac with only the recovery key", async () => {
    put("Gripper.md", "First draft.\n");
    await run("history checkpoint", {});
    await run("note write", {
      note: "Gripper",
      text: "Second draft.\n",
      expected: h("First draft.\n"),
    });
    // An Ask thread in the records: a restore does not put it back.
    const asked = new Records(join(dir, "cache"));
    asked.threads.create({ vault, client: "browser" }, NOW);
    asked.db.close();
    const made = (await run("backup", {})) as { recoveryKey: string };
    // The mirror caught .git as it was here.
    const mirrorGit = join(dir, "mirror.git");
    cpSync(join(vault, ".git"), mirrorGit, { recursive: true });
    await run(
      "note write",
      { note: "Gripper", text: "Third draft.\n", expected: h("Second draft.\n") },
      { now: NOW + 3600 * 1000 },
    );
    await run("backup", {}, { now: NOW + 3600 * 1000 });
    const tip = spawnSync("git", ["rev-parse", "main"], {
      cwd: vault,
      encoding: "utf8",
    }).stdout.trim();

    // The new Mac: the vault from the mirror, with its older .git, the backups beside it, an empty
    // cache and a Keychain that has never heard of this vault.
    const other = join(dir, "new-mac");
    cpSync(vault, join(other, "vault"), { recursive: true });
    rmSync(join(other, "vault", ".git"), { recursive: true });
    cpSync(mirrorGit, join(other, "vault", ".git"), { recursive: true });
    cpSync(join(dir, "Pompom Backups"), join(other, "Pompom Backups"), { recursive: true });
    const there = {
      vault: join(other, "vault"),
      cache: join(other, "cache"),
      service: `${service}new`,
    };
    await expect(run("restore", {}, there)).rejects.toThrow(/recovery key/);
    const r = (await run("restore", { recoveryKey: made.recoveryKey }, there)) as {
      copies: number;
      refs: { moved: string[] };
    };
    expect(r.copies).toBe(2);
    expect(r.refs.moved).toContain("refs/heads/main");
    const restored = new Records(there.cache);
    expect(restored.db.prepare("select count(*) n from ask_threads").get()).toEqual({ n: 0 });
    restored.db.close();
    // The same history, the same recent saves, the same search.
    expect(
      spawnSync("git", ["rev-parse", "main"], { cwd: there.vault, encoding: "utf8" }).stdout.trim(),
    ).toBe(tip);
    const list = (await run("history list", { note: "Gripper" }, there)) as {
      versions: unknown[];
      checkpoints: unknown[];
    };
    expect(list.versions.length).toBeGreaterThan(0);
    expect(list.checkpoints.length).toBeGreaterThan(1);
    const found = (await run("search", { query: "third draft" }, there)) as {
      results: Array<{ path: string }>;
    };
    expect(found.results[0]?.path).toBe("Gripper.md");
    // The key is now in this Mac's Keychain: the next restore needs no recovery key.
    await run("restore", {}, there);
    expect(existsSync(join(there.cache, "records.db"))).toBe(true);
  });

  it("makes one key when two first copies start at once, and copies only on change of any ref", async () => {
    const { makeBackup } = await import("./backup.ts");
    const { readSettings } = await import("../vault/settings.ts");
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      keychain: new Keychain({ keychain: kfile, service }),
    });
    try {
      const history = await ctx.historyReady();
      const deps = {
        root: ctx.vault().root,
        vaultId: readSettings(ctx.vault()).settings.id as string,
        cacheDir: join(dir, "cache"),
        records: ctx.writer().records,
        history,
        keychain: ctx.keychain(),
      };
      // Two at once, in one server: one key, two copies, both made with it.
      const [a, b] = await Promise.all([
        makeBackup(deps, { create: true, force: true }),
        makeBackup(deps, { create: true, force: true }),
      ]);
      expect(a.file).not.toBe(b.file);
      expect(a.recoveryKey).toBe(b.recoveryKey);
      const { markRecoveryKept } = await import("./backup.ts");
      await markRecoveryKept(deps);
      // A new tag alone is a change for the hourly copy; then nothing has changed.
      spawnSync("git", ["tag", "a-tag"], { cwd: vault });
      expect((await makeBackup(deps)).file).not.toBeNull();
      expect((await makeBackup(deps)).file).toBeNull();
    } finally {
      ctx.close();
    }
  });

  it("starts a new full chain, and shows the key again, when the key is made anew", async () => {
    await run("backup", {});
    await run("backup", { kept: true });
    await run("backup", {});
    await new Keychain({ keychain: kfile, service }).delete(
      `backup.${(await run("backup list", {})).folder?.toString().split("/").at(-1)}`,
    );
    const again = (await run("backup", {})) as { kind: string; recoveryKey?: string };
    expect(again.kind).toBe("full");
    expect(again.recoveryKey).toMatch(/^PPK1-/);
  });

  it("starts again with a full copy when one the last builds on is gone, even with nothing changed", async () => {
    const { makeBackup } = await import("./backup.ts");
    const { readSettings } = await import("../vault/settings.ts");
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      keychain: new Keychain({ keychain: kfile, service }),
    });
    try {
      const history = await ctx.historyReady();
      const deps = {
        root: ctx.vault().root,
        vaultId: readSettings(ctx.vault()).settings.id as string,
        cacheDir: join(dir, "cache"),
        records: ctx.writer().records,
        history,
        keychain: ctx.keychain(),
      };
      const first = await makeBackup(deps, { create: true, force: true });
      const { markRecoveryKept } = await import("./backup.ts");
      await markRecoveryKept(deps);
      const second = await makeBackup(deps, { force: true });
      const third = await makeBackup(deps, { force: true });
      expect([first.kind, second.kind, third.kind]).toEqual(["full", "incremental", "incremental"]);
      expect((await makeBackup(deps)).file).toBeNull();
      renameSync(first.file as string, join(dir, "moved away"));
      const fresh = await makeBackup(deps);
      expect(fresh.file).not.toBeNull();
      expect(fresh.kind).toBe("full");
      // That one is whole again: the next builds on it, and unchanged makes none.
      expect((await makeBackup(deps)).file).toBeNull();
      const last = await makeBackup(deps, { force: true });
      expect(last.kind).toBe("incremental");
      // Its full copy moved away and itself renamed as a full one: it still builds on what is gone.
      renameSync(fresh.file as string, join(dir, "moved away too"));
      renameSync(last.file as string, (last.file as string).replace("-incremental.", "-full."));
      const again = await makeBackup(deps);
      expect(again.file).not.toBeNull();
      expect(again.kind).toBe("full");
    } finally {
      ctx.close();
    }
  });

  it("writes nothing unencrypted into a work folder that is a link", async () => {
    mkdirSync(join(dir, "cache"), { recursive: true });
    symlinkSync(vault, join(dir, "cache", "backup-work"));
    await expect(run("backup", {})).rejects.toThrow(/not a plain folder/);
  });

  it("makes no copy when the cache is inside the vault", async () => {
    await expect(run("backup", {}, { cache: join(vault, "cache") })).rejects.toThrow(
      /synced|vault/,
    );
  });

  it("refuses a wrong recovery key, and leaves everything as it was", async () => {
    await run("backup", {});
    const wrong = recoveryKey(randomBytes(32));
    await expect(
      run("restore", { recoveryKey: wrong }, { service: `${service}x` }),
    ).rejects.toThrow(/cannot be opened/);
    expect(existsSync(join(dir, "cache", "records.db"))).toBe(true);
    expect(readdirSync(join(dir, "cache")).some((f) => f.includes("before-restore"))).toBe(false);
  });
});

describe("an interrupted restore", () => {
  it("stops rather than make fresh records when its note cannot be read", async () => {
    const { Records } = await import("../write/records.ts");
    const cache = mkdtempSync(join(tmpdir(), "pompom-swap-bad-"));
    try {
      writeFileSync(join(cache, "restore-pending.json"), "{ not json");
      expect(() => new Records(cache)).toThrow(/cannot be read/);
      expect(existsSync(join(cache, "records.db"))).toBe(false);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  /** Records saying "mine", and restored ones made ready beside them. */
  async function readyToRestore(prefix: string) {
    const { Records } = await import("../write/records.ts");
    const cache = mkdtempSync(join(tmpdir(), prefix));
    const r = new Records(cache);
    r.setMeta("which", "mine");
    r.db.pragma("journal_mode = DELETE");
    r.close();
    const staged = join(cache, "records.db.restoring-x");
    cpSync(join(cache, "records.db"), staged);
    return { Records, cache, staged, note: join(cache, "restore-pending.json") };
  }

  it("opens the records when the note was never written: empty, or zeros after a power cut", async () => {
    for (const bytes of [Buffer.alloc(0), Buffer.alloc(40)]) {
      const { Records, cache, staged, note } = await readyToRestore("pompom-swap-empty-");
      try {
        writeFileSync(note, bytes);
        const opened = new Records(cache);
        expect(opened.meta("which")).toBe("mine");
        opened.close();
        expect(existsSync(note)).toBe(false);
        expect(existsSync(staged)).toBe(false);
      } finally {
        rmSync(cache, { recursive: true, force: true });
      }
    }
  });

  it("stops at an empty note when the records are gone and earlier ones are set aside", async () => {
    const { Records, cache, note } = await readyToRestore("pompom-swap-gone-");
    try {
      renameSync(join(cache, "records.db"), join(cache, "records.db.before-restore-1"));
      writeFileSync(note, "");
      expect(() => new Records(cache)).toThrow(/rename the newest to records\.db/);
      expect(existsSync(join(cache, "records.db"))).toBe(false);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  it("stops at an empty note when restored records wait and there are none in place, and leaves other files", async () => {
    const { Records, cache, staged, note } = await readyToRestore("pompom-swap-first-");
    try {
      const kept = `${note}.saved`;
      writeFileSync(kept, "mine");
      new Records(cache).close();
      expect(readFileSync(kept, "utf8")).toBe("mine");
      renameSync(join(cache, "records.db"), staged);
      writeFileSync(note, "");
      expect(() => new Records(cache)).toThrow(/restore the backup again/);
      expect(existsSync(staged)).toBe(true);
      expect(existsSync(join(cache, "records.db"))).toBe(false);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  it("never leaves a note half written: a full disk as it is written stops nothing later", async () => {
    const { Records, cache, staged, note } = await readyToRestore("pompom-swap-full-");
    const { swapInRecords } = await import("../write/records.ts");
    // The disk fills part way through the note: some of it written, then the error.
    const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
    const write = fs.writeSync;
    let filled = 0;
    fs.writeSync = ((fd: number, data: string | Uint8Array) => {
      const bytes = Buffer.from(data as Uint8Array);
      if (!bytes.includes('"staged"')) return write(fd, bytes);
      filled++;
      write(fd, bytes.subarray(0, 10));
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    }) as typeof fs.writeSync;
    syncBuiltinESMExports();
    try {
      expect(() => swapInRecords(cache, staged, "1")).toThrow(/ENOSPC/);
    } finally {
      fs.writeSync = write;
      syncBuiltinESMExports();
    }
    try {
      expect(filled).toBe(1);
      expect(existsSync(note)).toBe(false);
      expect(readdirSync(cache).filter((f) => f.endsWith(".tmp"))).toEqual([]);
      const opened = new Records(cache);
      expect(opened.meta("which")).toBe("mine");
      opened.close();
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  it("is finished the next time the records are opened", async () => {
    const { Records, swapInRecords } = await import("../write/records.ts");
    const cache = mkdtempSync(join(tmpdir(), "pompom-swap-"));
    try {
      const old = new Records(cache);
      old.setMeta("which", "old");
      old.close();
      const restored = mkdtempSync(join(tmpdir(), "pompom-swap-new-"));
      const r = new Records(restored);
      r.setMeta("which", "restored");
      r.db.pragma("journal_mode = DELETE");
      r.close();
      const staged = join(cache, "records.db.restoring-x");
      cpSync(join(restored, "records.db"), staged);
      // The note is written, then the process stops before the renames.
      writeFileSync(
        join(cache, "restore-pending.json"),
        JSON.stringify({ staged, aside: join(cache, "records.db.before-restore-x") }),
      );
      const reopened = new Records(cache);
      expect(reopened.meta("which")).toBe("restored");
      reopened.close();
      expect(existsSync(join(cache, "records.db.before-restore-x"))).toBe(true);
      expect(existsSync(join(cache, "restore-pending.json"))).toBe(false);
      void swapInRecords;
      rmSync(restored, { recursive: true, force: true });
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });
});
