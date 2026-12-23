import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { PlainError } from "../commands/registry.ts";
import { PAST_FILE, PastGraph } from "../graph/past.ts";
import { NotPrivate } from "../platform/private.ts";
import { Vault } from "../vault/vault.ts";
import { cacheDirFor, checkCacheOutsideVault, claimCache, lookForCache } from "./cache.ts";
import { SearchIndex } from "./store.ts";

const posix = typeof process.getuid === "function";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-claim-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a cache and its vault", () => {
  it("is marked with the vault's id, and kept while the id matches", () => {
    const cache = join(dir, "cache");
    expect(claimCache(cache, "aaaa")).toBeNull();
    writeFileSync(join(cache, "records.db"), "x");
    expect(claimCache(cache, "aaaa")).toBeNull();
    expect(existsSync(join(cache, "records.db"))).toBe(true);
  });

  it("is moved aside whole, never deleted, when another vault turns up at the path", () => {
    const cache = join(dir, "cache");
    claimCache(cache, "aaaa");
    writeFileSync(join(cache, "records.db"), "old");
    const aside = claimCache(cache, "bbbb", Date.UTC(2026, 9, 7, 14, 40));
    expect(aside).toMatch(/cache\.other-vault-20261007T144000000Z$/);
    expect(existsSync(join(aside as string, "records.db"))).toBe(true);
    expect(readdirSync(cache)).toEqual(["vault.json"]);
  });

  it("is never moved from under a server holding the vault", () => {
    const cache = join(dir, "cache");
    claimCache(cache, "aaaa");
    expect(() => claimCache(cache, "bbbb", Date.now(), () => null)).toThrow(
      /Stop that server first/,
    );
    expect(readdirSync(dir)).toEqual(["cache"]);
  });

  it("takes a cache from before the mark as it is", () => {
    const cache = join(dir, "cache");
    mkdirSync(cache);
    writeFileSync(join(cache, "records.db"), "x");
    expect(claimCache(cache, "aaaa")).toBeNull();
    expect(existsSync(join(cache, "records.db"))).toBe(true);
  });

  it("is checked when a command opens a vault made again at the same path", async () => {
    const { COMMANDS } = await import("../commands/all.ts");
    const init = COMMANDS.find((c) => c.name === "init");
    const vault = join(dir, "vault");
    const cacheDir = join(dir, "c");
    const make = async () => {
      const ctx = new Context({ cacheDir: join(dir, "init") });
      await init?.run(ctx, { path: vault });
      ctx.close();
    };
    await make();
    const first = new Context({ vault, cacheDir });
    first.writer();
    first.close();
    rmSync(vault, { recursive: true, force: true });
    rmSync(join(dir, "init"), { recursive: true, force: true });
    await make();
    const said: string[] = [];
    const again = new Context({ vault, cacheDir, progress: (m: string) => said.push(m) });
    again.cacheDir();
    again.close();
    expect(said.join("\n")).toMatch(/belonged to another vault/);
    expect(readdirSync(dir).some((f) => f.startsWith("c.other-vault-"))).toBe(true);
  });

  it.skipIf(!posix)(
    "writes nothing in a cache inside a folder others can change, and never through a link",
    () => {
      const shared = join(dir, "shared");
      const cache = join(shared, "cache");
      mkdirSync(cache, { recursive: true });
      const yours = join(dir, "yours.txt");
      writeFileSync(yours, "your words");
      // Put there by another user who can change the folder above: the mark is a link to your file.
      symlinkSync(yours, join(cache, "vault.json"));
      chmodSync(shared, 0o777);
      expect(() => claimCache(cache, "aaaa")).toThrow(NotPrivate);
      expect(readFileSync(yours, "utf8")).toBe("your words");
      // Closed: the link is replaced by the mark, never written through.
      chmodSync(shared, 0o755);
      expect(claimCache(cache, "aaaa")).toBeNull();
      expect(readFileSync(yours, "utf8")).toBe("your words");
      expect(lstatSync(join(cache, "vault.json")).isSymbolicLink()).toBe(false);
      expect(JSON.parse(readFileSync(join(cache, "vault.json"), "utf8"))).toEqual({
        vaultId: "aaaa",
      });
    },
  );

  it.skipIf(!posix)(
    "opens no database to read inside a folder others can change, doctor's included",
    () => {
      const vaultDir = join(dir, "vault");
      mkdirSync(vaultDir);
      writeFileSync(join(vaultDir, "a.md"), "A.");
      const shared = join(dir, "shared-read");
      const cache = join(shared, "cache");
      const index = new SearchIndex(new Vault(vaultDir), cache);
      index.sync();
      index.close();
      writeFileSync(join(cache, PAST_FILE), "");
      chmodSync(shared, 0o777);
      expect(() => new SearchIndex(new Vault(vaultDir), cache, { lookOnly: true })).toThrow(
        `is inside ${shared}, which other users can change`,
      );
      expect(() => new PastGraph(cache, { readOnly: true })).toThrow(NotPrivate);
      chmodSync(shared, 0o755);
      const look = new SearchIndex(new Vault(vaultDir), cache, { lookOnly: true });
      expect(look.noteCount()).toBe(1);
      look.close();
    },
  );
});

// Desk's audit of raw writes (3 December 2026): the cache's clean-ups remove and move its folders
// whole, so a cache at the vault root let `pompom forget` delete a top-level pictures folder.
describe("the cache is never at, inside or around the vault", () => {
  const ignoresCase = process.platform === "darwin" || process.platform === "win32";
  let vault: string;
  beforeEach(() => {
    vault = join(dir, "vault");
    mkdirSync(join(vault, "pictures"), { recursive: true });
    writeFileSync(join(vault, "pictures", "cat.png"), "png");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refuses --cache-dir at the vault, inside it, or holding it, and the vault's pictures stay", () => {
    for (const cacheDir of [
      vault,
      join(vault, "pictures"),
      join(vault, "..cache"),
      join(vault, "notes", ".pompom"),
      join(vault, "a", "b"),
      dir,
      join(vault, ".."),
    ])
      expect(() => cacheDirFor(vault, { cacheDir }), cacheDir).toThrow(/cache cannot/);
    const ctx = new Context({ vault, cacheDir: vault });
    try {
      expect(() => ctx.cacheDir()).toThrow(/inside the vault/);
      // Said as it is (a plain refusal), not "Something went wrong".
      expect(() => ctx.cacheDir()).toThrow(PlainError);
    } finally {
      ctx.close();
    }
    expect(readFileSync(join(vault, "pictures", "cat.png"), "utf8")).toBe("png");
  });

  it("refuses POMPOM_CACHE inside the vault too", () => {
    vi.stubEnv("POMPOM_CACHE", join(vault, "cache"));
    expect(() => cacheDirFor(vault)).toThrow(/inside the vault/);
  });

  it("sees through a link and, where the disk ignores case, through case", () => {
    const link = join(dir, "link-to-vault");
    symlinkSync(vault, link, "junction");
    expect(() => checkCacheOutsideVault(join(link, "cache"), vault)).toThrow(/inside the vault/);
    if (ignoresCase)
      expect(() => checkCacheOutsideVault(join(dir, "VAULT", "cache"), vault)).toThrow(
        /inside the vault/,
      );
  });

  it("takes a folder beside the vault, even one whose name starts with the vault's, and .pompom/ at its root", () => {
    for (const cacheDir of [
      join(dir, "cache"),
      join(dir, "vault2"),
      join(dir, "vault-cache"),
      join(vault, ".pompom"),
      join(vault, ".pompom", "deeper"),
    ])
      expect(cacheDirFor(vault, { cacheDir })).toBe(cacheDir);
    vi.stubEnv("POMPOM_CACHE", join(dir, "caches"));
    expect(cacheDirFor(vault).startsWith(join(dir, "caches"))).toBe(true);
  });

  it.skipIf(process.platform !== "darwin")(
    "sees a vault name typed in the other Unicode form as the vault (a Mac's disk keeps them one)",
    () => {
      const cafe = join(dir, "Caf\u00e9");
      mkdirSync(cafe);
      const typed = join(dir, "Cafe\u0301", "cache");
      expect(() => checkCacheOutsideVault(typed, cafe)).toThrow(/inside the vault/);
    },
  );

  it.skipIf(!posix)(
    "uses the path it checked: through a link and back up, the disk would land in the vault, so nothing there moves",
    () => {
      // safe/link points into the vault: the disk reads safe/link/../target as vault/target, while
      // the path written out reads safe/target. The cache must be the one checked.
      const safe = join(dir, "safe");
      mkdirSync(safe);
      mkdirSync(join(vault, "sub"));
      symlinkSync(join(vault, "sub"), join(safe, "link"));
      const target = join(vault, "target");
      mkdirSync(target);
      writeFileSync(join(target, "vault.json"), JSON.stringify({ vaultId: "someone-else" }));
      writeFileSync(join(target, "note.md"), "my words");
      const typed = `${join(safe, "link")}/../target`;
      const cache = cacheDirFor(vault, { cacheDir: typed });
      expect(cache).toBe(join(safe, "target"));
      claimCache(cache, "this-vault");
      expect(readFileSync(join(target, "note.md"), "utf8")).toBe("my words");
      expect(existsSync(join(safe, "target", "vault.json"))).toBe(true);
    },
  );

  it("drops a trailing separator, so a cache set aside goes beside it, not into itself", () => {
    const typed = `${join(dir, "cache")}/`;
    expect(cacheDirFor(vault, { cacheDir: typed })).toBe(join(dir, "cache"));
  });

  it("lets doctor and pompom stop find a refused cache with its reason, instead of stopping at the refusal", () => {
    const found = lookForCache(vault, { cacheDir: join(vault, "cache") });
    expect(found.cache).toBe(join(vault, "cache"));
    expect(found.refused).toMatch(/inside the vault/);
    expect(existsSync(join(vault, "cache"))).toBe(false);
    expect(lookForCache(vault, { cacheDir: join(dir, "cache") })).toEqual({
      cache: join(dir, "cache"),
    });
  });
});
