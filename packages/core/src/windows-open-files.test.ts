// Windows will not remove or rename a file that is still open (EBUSY, EPERM), where macOS and Linux
// let it go. Here every remove and rename is refused, on any system, while a database opened on
// that file (or inside that folder) is still open, so a store that forgets to close first fails
// as it would for a Windows user (the Windows 11 test machine run of 8 November 2026,
// private run notes, causes 1, 4 and 7).
import type * as Fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { moveOldClips } from "./capture/clip-legacy.ts";
import { PDF_STORE_FILE, PdfStore } from "./capture/pdf/pdf-store.ts";
import { CaptureQueue } from "./capture/queue.ts";
import { COMMANDS } from "./commands/all.ts";
import { Context } from "./commands/context.ts";
import { Vault } from "./vault/vault.ts";
import { VaultWriter } from "./write/writer.ts";

const opened = new Set<Database.Database>();
const copyRefused = vi.hoisted(() => ({ value: false }));

/** Whether a database still open lives at this path, or inside it. */
function held(path: string): boolean {
  const p = resolve(path);
  for (const db of opened) {
    if (!db.open) continue;
    const f = resolve(db.name);
    if (f === p || p.startsWith(`${f}-`) || f.startsWith(`${p}${sep}`)) return true;
  }
  return false;
}

function refuse(path: Fs.PathLike, call: string): void {
  if (!held(String(path))) return;
  const e = new Error(`EBUSY: resource busy or locked, ${call} '${String(path)}'`);
  Object.assign(e, { code: "EBUSY", syscall: call, path: String(path) });
  throw e;
}

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  const rmSync: typeof real.rmSync = (path, o) => {
    refuse(path, "rm");
    real.rmSync(path, o);
  };
  const unlinkSync: typeof real.unlinkSync = (path) => {
    refuse(path, "unlink");
    real.unlinkSync(path);
  };
  const renameSync: typeof real.renameSync = (from, to) => {
    refuse(from, "rename");
    real.renameSync(from, to);
  };
  const copyFileSync: typeof real.copyFileSync = (from, to, mode) => {
    if (copyRefused.value) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    real.copyFileSync(from, to, mode);
  };
  const fs = { ...real, rmSync, unlinkSync, renameSync, copyFileSync };
  return { ...fs, default: fs };
});

const work = mkdtempSync(join(tmpdir(), "pompom-win-open-"));
afterAll(() => {
  for (const db of opened) if (db.open) db.close();
});

let spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  for (const db of opened) if (db.open) db.close();
  opened.clear();
  copyRefused.value = false;
  // Every database a store sets up passes through pragma or prepare: each one is remembered.
  const pragma = Database.prototype.pragma;
  const prepare = Database.prototype.prepare;
  spies = [
    vi.spyOn(Database.prototype, "pragma").mockImplementation(function (
      this: Database.Database,
      ...a: Parameters<typeof pragma>
    ) {
      opened.add(this);
      return pragma.apply(this, a);
    }),
    vi.spyOn(Database.prototype, "prepare").mockImplementation(function (
      this: Database.Database,
      ...a: Parameters<typeof prepare>
    ) {
      opened.add(this);
      return prepare.apply(this, a);
    }) as { mockRestore(): void },
  ];
});
afterEach(() => {
  for (const s of spies) s.mockRestore();
});

const stillOpen = () => [...opened].filter((db) => db.open).length;
let n = 0;
const fresh = () => {
  const dir = join(work, String(n++));
  mkdirSync(dir, { recursive: true });
  return dir;
};

describe("a store closes a file before removing or moving it, as Windows needs", () => {
  test("the emptied old clips table goes once it is closed", () => {
    const dir = fresh();
    const cache = join(dir, "cache");
    const root = join(dir, "vault");
    mkdirSync(cache, { recursive: true });
    mkdirSync(root, { recursive: true });
    const old = new Database(join(cache, "clips.db"));
    // The old table as Clip this page left it, emptied.
    old.exec(`create table clips (id text primary key, revision integer not null,
      url text not null, final_url text not null, title text not null, markdown text not null,
      pictures text not null, private_default integer not null, reasons text not null,
      read text not null, words integer not null, created integer not null, state text not null,
      claim_pid integer, claim_until integer, claim_gen integer not null default 0, note_path text,
      attempt_at integer)`);
    old.close();
    mkdirSync(join(cache, "clips"), { recursive: true });
    const q = CaptureQueue.open({
      root: join(dir, "captures", "vaultid0000000000"),
      vaultId: "vaultid0000000000",
      vaultPath: root,
      vaultIdAt: () => undefined,
    });
    const writer = new VaultWriter(new Vault(root), cache);
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
    expect(existsSync(join(cache, "clips"))).toBe(false);
    q.close();
  });

  test("a damaged PDF text store is closed before it is made again", () => {
    const dir = fresh();
    writeFileSync(join(dir, PDF_STORE_FILE), "not a database at all");
    const store = PdfStore.open(dir);
    store.close();
    expect(stillOpen()).toBe(0);
    expect(PdfStore.openExisting(dir)).toBeDefined();
  });

  test("a damaged capture queue is closed before it is moved aside and rebuilt", () => {
    const dir = fresh();
    const o = {
      root: join(dir, "captures", "vaultid0000000000"),
      vaultId: "vaultid0000000000",
      vaultPath: join(dir, "vault"),
      vaultIdAt: () => undefined,
    };
    CaptureQueue.open(o).close();
    writeFileSync(join(o.root, "queue.db"), "not a database");
    const q = CaptureQueue.open(o);
    q.close();
    expect(stillOpen()).toBe(0);
  });

  test("a damaged PDF text store only looked at is closed again", () => {
    const dir = fresh();
    writeFileSync(join(dir, PDF_STORE_FILE), "not a database at all");
    expect(PdfStore.openExisting(dir)).toBeUndefined();
    expect(opened.size).toBe(1);
    expect(stillOpen()).toBe(0);
  });

  test("the old clips table another process still holds is left for the next pass", () => {
    const dir = fresh();
    const cache = join(dir, "cache");
    const root = join(dir, "vault");
    mkdirSync(cache, { recursive: true });
    mkdirSync(root, { recursive: true });
    const held = new Database(join(cache, "clips.db"));
    held.pragma("journal_mode = WAL");
    held.exec(`create table clips (id text primary key, revision integer not null,
      url text not null, final_url text not null, title text not null, markdown text not null,
      pictures text not null, private_default integer not null, reasons text not null,
      read text not null, words integer not null, created integer not null, state text not null,
      claim_pid integer, claim_until integer, claim_gen integer not null default 0, note_path text,
      attempt_at integer)`);
    const q = CaptureQueue.open({
      root: join(dir, "captures", "vaultid0000000000"),
      vaultId: "vaultid0000000000",
      vaultPath: root,
      vaultIdAt: () => undefined,
    });
    const writer = new VaultWriter(new Vault(root), cache);
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(existsSync(join(cache, "clips.db"))).toBe(true);
    held.close();
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
    q.close();
  });

  test.each([false, true])(
    "a damaged queue with a log is closed and rebuilt, the log's copy kept if it can be (copy refused: %s)",
    (refused) => {
      const dir = fresh();
      const o = {
        root: join(dir, "captures", "vaultid0000000000"),
        vaultId: "vaultid0000000000",
        vaultPath: join(dir, "vault"),
        vaultIdAt: () => undefined,
      };
      CaptureQueue.open(o).close();
      writeFileSync(join(o.root, "queue.db"), "not a database");
      writeFileSync(join(o.root, "queue.db-wal"), "old log");
      copyRefused.value = refused;
      const q = CaptureQueue.open(o);
      q.close();
      expect(stillOpen()).toBe(0);
      expect(readdirSync(o.root).some((f) => /^queue\.db\.damaged-\d+-wal$/.test(f))).toBe(
        !refused,
      );
    },
  );

  test("pompom forget closes the search index before its files go", async () => {
    const dir = fresh();
    const vault = join(dir, "vault");
    const cache = join(dir, "cache");
    mkdirSync(vault, { recursive: true });
    writeFileSync(join(vault, "Hands.md"), "# Hands\n");
    const run = async (name: string, input: Record<string, unknown>) => {
      const ctx = new Context({ vault, cacheDir: cache, client: "cli" });
      try {
        ctx.index().sync();
        const c = COMMANDS.find((x) => x.name === name);
        if (!c) throw new Error(`no command ${name}`);
        const out = await c.run(ctx, c.input.parse(input));
        await ctx.finish();
        return out;
      } finally {
        ctx.close();
      }
    };
    await run("note trash", { note: "Hands.md" });
    await run("forget", { path: "Hands.md" });
    expect(existsSync(join(cache, "index.db"))).toBe(false);
  });
});
