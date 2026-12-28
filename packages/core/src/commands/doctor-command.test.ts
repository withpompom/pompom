import {
  chmodSync,
  cpSync,
  existsSync,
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
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyNames, makeKeys, writeHttpsFile } from "../https/state.ts";
import type { TrustStore } from "../platform/trust.ts";
import { NotOnThisSystem } from "../platform/types.ts";
import { setGrant } from "../privacy/grants.ts";
import { KeyringError, LOCKED, NoSecretsStore, SecretService } from "../secrets/secret-service.ts";
import { writeMyPort } from "../service/port.ts";
import { Vault } from "../vault/vault.ts";
import { VaultLock } from "../write/lock.ts";
import { SERVER_PURPOSE, VaultWriter } from "../write/writer.ts";
import { Context } from "./context.ts";
import { doctor, publicFacts } from "./doctor-command.ts";
import { saidWait, waitingForKey } from "./open-command.ts";

const SAMPLE = join(import.meta.dirname, "../../../../fixtures/sample-vault");
const SECRET = ["sk-ant", "api03-hunter2password"].join("-");

let dir: string;
let vault: string;
let home: string;
let saved: { home?: string; cache?: string };

// Fixtures must not inherit group-write access from the runner.
const savedUmask = process.umask(0o022);
afterAll(() => {
  process.umask(savedUmask);
});

beforeEach(() => {
  // A home and a vault whose names hold spaces, Chinese and words that look like secrets.
  dir = mkdtempSync(join(tmpdir(), "pompom-doctor-"));
  home = join(dir, `Me Li 记 ${SECRET}`);
  vault = join(dir, `My notes 我的笔记 password=${SECRET}`);
  mkdirSync(home);
  cpSync(SAMPLE, vault, { recursive: true });
  writeFileSync(join(vault, "CON.md"), "x\n");
  mkdirSync(join(vault, "Secret 秘密 token"));
  writeFileSync(join(vault, "Secret 秘密 token", `${SECRET}:2.md`), "x\n");
  saved = { home: process.env.POMPOM_HOME, cache: process.env.POMPOM_CACHE };
  process.env.POMPOM_HOME = home;
  process.env.POMPOM_CACHE = join(home, "caches 缓存");
});
afterEach(() => {
  process.env.POMPOM_HOME = saved.home;
  process.env.POMPOM_CACHE = saved.cache;
  rmSync(dir, { recursive: true, force: true });
});

const noSecrets = {
  get: async () => null,
  getBytes: async () => null,
  set: async () => {},
  delete: async () => false,
};

/** Every check made to fail where a test can: secrets, the service, the cache's files. */
function failing(): Context {
  const ctx = new Context({
    vault,
    keychain: {
      get: () => Promise.reject(new Error(`Keychain at ${home} refused ${SECRET}`)),
      getBytes: () => Promise.reject(new Error(SECRET)),
      set: () => Promise.reject(new Error(SECRET)),
      delete: () => Promise.reject(new Error(SECRET)),
    },
    service: {
      launchctl: join(dir, "no launchctl here"),
      agentsDir: join(dir, "agents"),
      systemctl: join(dir, "no systemctl here"),
      unitsDir: join(dir, "units"),
    },
  });
  const cache = ctx.cacheDir();
  writeFileSync(join(cache, `open ${SECRET}.log`), "x");
  chmodSync(join(cache, `open ${SECRET}.log`), 0o644);
  symlinkSync(vault, join(cache, `link 链接 ${SECRET}`));
  return ctx;
}

describe("doctor", () => {
  it("names what it found, for you", async () => {
    const ctx = failing();
    const o = await doctor.run(ctx, { public: false });
    ctx.close();
    const by = Object.fromEntries(o.checks.map((c) => [c.id, c]));
    expect(by.secrets?.state).toBe("fail");
    expect(by.cache?.state).toBe("fail");
    expect(by.cache?.said).toContain("link 链接");
    // Windows cannot make the names the other systems' check finds (CI 41857365581: 1, not 2).
    if (process.platform !== "win32") expect(by.names?.facts).toMatchObject({ problems: 2 });
    // Changing nothing: the open file is still open (a mode Windows does not have: there every
    // folder's list is its owner's alone under the test runner, test/setup.ts).
    if (process.platform === "win32") expect(by.cache?.facts).toMatchObject({ foreign: 1 });
    else {
      // The home folder is open; the log is open by its own mode but inside the cache, a folder
      // only you can open, so no one else can reach it: said apart (security review, area 5).
      expect(by.cache?.facts).toMatchObject({ open: 1, closedIn: 1, foreign: 1 });
      expect(by.cache?.said).toContain(
        "1 is marked open to others but sits in folders only you can open",
      );
      expect(by.cache?.said).not.toContain(`open ${SECRET}.log`);
    }
  });

  it("with --public says nothing personal, even when every check it can fail fails", async () => {
    const ctx = failing();
    const o = await doctor.run(ctx, { public: true });
    ctx.close();
    const text = JSON.stringify(o) + doctor.format(o);
    for (const bad of [
      SECRET,
      "hunter2",
      "password",
      "记",
      "我的",
      "秘密",
      "链接",
      "缓存",
      "Me Li",
      "CON",
      dir,
      "/",
    ])
      expect(text, bad).not.toContain(bad);
    expect(o.checks.map((c) => c.id)).toEqual([
      "version",
      "update",
      "vault",
      "git",
      "service",
      "server",
      "cache",
      "databases",
      "index",
      "watch",
      "pictures",
      "notifier",
      // The Dock app's check, on a Mac with its piece on (6.3).
      ...(process.platform === "darwin" ? ["dock"] : []),
      "opened",
      // No "drop": the phone's drop folder is after 0.1, its switch off (features.ts).
      "secrets",
      "https",
      "localname",
      "names",
    ]);
    for (const c of o.checks) expect(Object.keys(c).sort()).toEqual(["facts", "id", "state"]);
    expect(o.checks.find((c) => c.id === "secrets")).toMatchObject({
      state: "fail",
      facts: { reachable: false, kind: "error" },
    });
  });

  it("says the phone's drop folder only with its switch on, and never its path", async () => {
    const ctx = new Context({
      vault,
      keychain: noSecrets,
      features: { capture: true, "drop-folder": true } as never,
    });
    const o = await doctor.run(ctx, { public: true });
    ctx.close();
    expect(o.checks.find((c) => c.id === "drop")).toMatchObject({
      state: "skip",
      facts: { state: "off" },
    });
  });

  it("counts what is opened from outside the vault and says yes or no for Finder, never a path or an app (step 3)", async () => {
    const { makeGrant } = await import("../opened/grants.ts");
    // The sample vault's own id.
    const id = "s4mp1e5a7rt2z0k2";
    const outside = join(dir, `Diary 日记 ${SECRET}.md`);
    writeFileSync(outside, "# Diary\n");
    const grantsBefore = process.env.POMPOM_GRANTS_DIR;
    process.env.POMPOM_GRANTS_DIR = join(home, "grants");
    try {
      makeGrant(id, { kind: "file", path: outside, by: "cli" });
      const ctx = new Context({
        vault,
        keychain: noSecrets,
        defaultApps: {
          status: async (exts) =>
            exts.map((ext) => ({ ext, type: `t.${ext}`, app: { bundle: "x.y", name: SECRET } })),
          set: async () => [],
          restore: async () => false,
        },
      });
      const o = await doctor.run(ctx, { public: true });
      ctx.close();
      const opened = o.checks.find((c) => c.id === "opened");
      expect(opened?.facts).toEqual(
        process.platform === "darwin"
          ? { grants: 1, pompomDefault: false }
          : // Linux and Windows have a default app too (step 4, parts 3 and 4), asked of the stand-in.
            { grants: 1, pompomDefault: false },
      );
      const text = JSON.stringify(o) + doctor.format(o);
      for (const bad of [SECRET, "日记", "Diary", "x.y"]) expect(text, bad).not.toContain(bad);
    } finally {
      // Put back what test/setup.ts set: deleting it sent every later grant in this worker to the
      // account's real grants folder (3 December 2026).
      if (grantsBefore === undefined) delete process.env.POMPOM_GRANTS_DIR;
      else process.env.POMPOM_GRANTS_DIR = grantsBefore;
    }
    expect(publicFacts("opened", { grants: 2, asked: "yes", app: "Typora" })).toEqual({
      grants: 2,
    });
  });

  it("says a server that waits to start waits, for what, and what to run (D's upgrade pass)", async () => {
    const held = new VaultWriter(new Vault(vault), join(home, "server-cache"), {
      hold: true,
      purpose: SERVER_PURPOSE,
    });
    try {
      held.noteWaiting("secrets-store");
      const ctx = new Context({ vault, keychain: noSecrets });
      const o = await doctor.run(ctx, { public: false });
      const pub = await doctor.run(ctx, { public: true });
      ctx.close();
      const server = o.checks.find((c) => c.id === "server");
      expect(server?.state).toBe("warn");
      expect(server?.said).toMatch(
        /^The Pompom server \(process \d+\) is running but waits to start: no keyring runs here, so the system's secrets store cannot be asked\. Run pompom doctor --fix/,
      );
      // Public: the kind of wait, never the process.
      expect(pub.checks.find((c) => c.id === "server")?.facts).toEqual({
        running: false,
        waiting: "secrets-store",
      });
      held.noteWaiting();
      const ctx2 = new Context({ vault, keychain: noSecrets });
      const after = await doctor.run(ctx2, { public: false });
      ctx2.close();
      expect(after.checks.find((c) => c.id === "server")?.said).not.toMatch(/waits to start/);
    } finally {
      held.close();
    }
  });

  it("lets through only the facts each check may show, of the kind it may show", () => {
    expect(
      publicFacts("version", {
        pompom: "0.1.0",
        node: "24.21.0",
        system: "darwin",
        processor: "arm64",
        systemRelease: 25,
        host: "Own-MacBook-Pro",
      }),
    ).toEqual({
      pompom: "0.1.0",
      node: "24.21.0",
      system: "darwin",
      processor: "arm64",
      systemRelease: 25,
    });
    expect(
      publicFacts("git", {
        version: "2.50.1 (Apple Git-155)",
        kind: "Own-MacBook-Pro",
        path: "/Users/person",
      }),
    ).toEqual({});
    expect(
      publicFacts("cache", { open: Number.POSITIVE_INFINITY, exposed: "yes", synced: false }),
    ).toEqual({
      synced: false,
    });
  });

  it("says plainly when no keyring is running, and whether this run has a model key (D16)", async () => {
    const none = (fromEnv: boolean) => ({
      ...noSecrets,
      state: async () => ({
        running: false,
        canKeep: false,
        locked: false,
        providerKeyFromEnvironment: fromEnv,
      }),
    });
    for (const fromEnv of [false, true]) {
      const ctx = new Context({ vault, keychain: none(fromEnv) });
      const o = await doctor.run(ctx, { public: false });
      const pub = await doctor.run(ctx, { public: true });
      ctx.close();
      const c = o.checks.find((x) => x.id === "secrets");
      expect(c).toMatchObject({ state: "warn", facts: { reachable: false, kind: "missing" } });
      expect(c?.said).toMatch(/^No keyring is running on this computer/);
      expect(c?.said).toContain(
        fromEnv
          ? "This command was given a model key in POMPOM_ANTHROPIC_API_KEY, for itself only"
          : "Pompom started at login has none",
      );
      expect(pub.checks.find((x) => x.id === "secrets")?.facts).toEqual({
        reachable: false,
        kind: "missing",
        keyFromEnvironment: fromEnv,
      });
    }
  });

  it("tells a locked keyring and one with nothing set up apart from no keyring at all", async () => {
    for (const [state, kind, words] of [
      [{ locked: true, canKeep: false }, "locked", /^The keyring is locked/],
      [{ locked: false, canKeep: false }, "notSetUp", /^A keyring answers but has none set up/],
    ] as const) {
      const ctx = new Context({
        vault,
        keychain: {
          ...noSecrets,
          state: async () => ({ running: true, ...state, providerKeyFromEnvironment: false }),
        },
      });
      const o = await doctor.run(ctx, { public: false });
      ctx.close();
      const c = o.checks.find((x) => x.id === "secrets");
      expect(c).toMatchObject({ state: "warn", facts: { reachable: true, kind } });
      expect(c?.said).toMatch(words);
    }
  });

  it("changes nothing: on a machine Pompom has not run on, it makes no folder or file", async () => {
    const before = readdirSync(home, { recursive: true });
    const ctx = new Context({ vault, keychain: noSecrets });
    const o = await doctor.run(ctx, { public: false });
    ctx.close();
    expect(readdirSync(home, { recursive: true })).toEqual(before);
    expect(o.checks.find((c) => c.id === "index")?.facts).toMatchObject({ built: false });
    // Without the index nothing is known to be public, so no name is given.
    expect(o.checks.find((c) => c.id === "names")?.names).toBeUndefined();
  });

  it("goes on with the other checks when one cannot run", async () => {
    const ctx = new Context({ vault, keychain: noSecrets });
    const cache = ctx.cacheDir();
    ctx.close();
    writeFileSync(join(cache, "index.db"), "not a database");
    const c2 = new Context({ vault, keychain: noSecrets });
    const o = await doctor.run(c2, { public: true });
    c2.close();
    expect(o.checks.map((c) => c.id)).toContain("secrets");
    expect(o.checks.find((c) => c.id === "index")).toMatchObject({
      state: "fail",
      facts: { kind: "error" },
    });
  });

  // `scan:1.png` cannot be made on Windows (a colon names an alternate stream there).
  it.skipIf(process.platform === "win32")(
    "names a file other systems cannot take only when it is known to be public",
    async () => {
      mkdirSync(join(vault, "Private"), { recursive: true });
      mkdirSync(join(vault, "Pictures"), { recursive: true });
      writeFileSync(join(vault, "Pictures", "scan:1.png"), "x");
      writeFileSync(join(vault, "Pictures", "map:1.png"), "x");
      writeFileSync(join(vault, "Private", "Health.md"), "![[scan:1.png]]\n");
      writeFileSync(join(vault, "Trips.md"), "![[map:1.png]]\n");
      const ctx = new Context({ vault, keychain: noSecrets });
      ctx.index(); // built, as the server keeps it
      // Left by an older version, whose idea of public is not this one's: nothing is named.
      const schema = (v: string) =>
        ctx.index().db.prepare("update meta set v = ? where k = 'schema'").run(v);
      const { v: now } = ctx.index().db.prepare("select v from meta where k = 'schema'").get() as {
        v: string;
      };
      schema("31");
      const c1 = new Context({ vault, keychain: noSecrets });
      const old = await doctor.run(c1, { public: false });
      c1.close();
      expect(old.checks.find((c) => c.id === "names")?.names).toBeUndefined();
      schema(now);
      ctx.close();
      const c2 = new Context({ vault, keychain: noSecrets });
      const o = await doctor.run(c2, { public: false });
      c2.close();
      const names = o.checks.find((c) => c.id === "names")?.names ?? [];
      expect(names.some((n) => n.startsWith("CON.md"))).toBe(true); // a public note
      // A file's privacy follows the notes using it, which only the index knows: not named.
      expect(names.join("\n")).not.toMatch(/scan|map/);
      // A note made private since the index last saw it is not named either (Codex).
      writeFileSync(join(vault, "CON.md"), "#secret\n");
      const settings = join(vault, "pompom.yaml");
      writeFileSync(
        settings,
        readFileSync(settings, "utf8").replace("private_tags: []", "private_tags: [secret]"),
      );
      const c3 = new Context({ vault, keychain: noSecrets });
      const later = await doctor.run(c3, { public: false });
      c3.close();
      expect((later.checks.find((c) => c.id === "names")?.names ?? []).join("\n")).not.toContain(
        "CON.md",
      );
      // The terminal holding the grant may see everything: then everything is named.
      const id = /^id: (\S+)$/m.exec(readFileSync(settings, "utf8"))?.[1] as string;
      setGrant(id, "cli", true);
      const c4 = new Context({ vault, keychain: noSecrets });
      const granted = await doctor.run(c4, { public: false });
      c4.close();
      setGrant(id, "cli", false);
      const all = (granted.checks.find((c) => c.id === "names")?.names ?? []).join("\n");
      for (const n of ["CON.md", "scan:1.png", "map:1.png"]) expect(all).toContain(n);
    },
  );
});

describe("doctor's HTTPS check", () => {
  // These checks concern the secrets store on a desktop, not whether a screen is attached.
  beforeEach(() => {
    vi.stubEnv("DISPLAY", ":0");
    for (const name of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "WSL_DISTRO_NAME"])
      vi.stubEnv(name, undefined);
  });
  afterEach(() => vi.unstubAllEnvs());
  const HOST = "pompom-test.localhost";
  function memory() {
    const map = new Map<string, string>();
    return {
      map,
      get: async (a: string) => map.get(a) ?? null,
      getBytes: async () => null,
      set: async (a: string, v: string | Uint8Array) => {
        map.set(a, Buffer.from(v).toString());
      },
      delete: async (a: string) => map.delete(a),
    };
  }
  function trustAll(held: Set<string>): TrustStore {
    return {
      stores: () => ["keychain:/test"],
      add: async (a) => {
        held.add(a.fingerprint);
        return { reached: ["keychain:/test"], failed: [] };
      },
      trusts: async (s) => held.has(s.authority.fingerprint),
      remove: async (_a, stores) => ({ removed: stores, left: [] }),
    };
  }
  const httpsOf = (o: Awaited<ReturnType<typeof doctor.run>>) =>
    o.checks.find((c) => c.id === "https");

  it("says plain HTTP can be posed as, and how to move", async () => {
    const ctx = new Context({ vault, keychain: noSecrets });
    const c = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
    ctx.close();
    // On Windows too since the Windows HTTPS plan's step 3, no longer "comes later".
    // The words with the state, so a run elsewhere (Windows CI 41857365581: fail) says why.
    expect(c?.state, c?.said).toBe("warn");
    if (process.platform === "darwin") expect(c?.said).toMatch(/pompom open .* moves it to HTTPS/);
    if (process.platform === "win32") expect(c?.said).toMatch(/Windows asks you to confirm once/);
  });

  it.skipIf(process.platform !== "darwin")(
    "is ok once moved and trusted, and fails when the key is lost or the trust is gone",
    async () => {
      const secrets = memory();
      const held = new Set<string>();
      const file = await makeKeys({ machine: home, secrets, host: HOST });
      const listed = file.authorities.map((a) => ({ ...a, stores: ["keychain:/test"] }));
      writeHttpsFile(home, { ...file, state: "moved", movedAt: 1, authorities: listed });
      held.add(file.authorities[0]?.fingerprint as string);
      // This person's port is part of the address said (19 December 2026).
      writeMyPort(4748, home);
      const https = { trust: trustAll(held), host: HOST };
      const ctx = new Context({ vault, keychain: secrets, https });
      const ok = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
      expect(ok).toMatchObject({
        state: "ok",
        facts: { state: "moved", trusted: true, key: true },
      });
      expect(ok?.said).toContain(`Pompom serves HTTPS at https://${HOST}:4748. `);
      expect(ok?.said).toMatch(/do not go past it/);
      // A running server's port comes before the kept one.
      const record = join(ctx.cacheDir(), "server.json");
      mkdirSync(ctx.cacheDir(), { recursive: true });
      writeFileSync(
        record,
        JSON.stringify({ pid: process.pid, port: 4749, instance: "i", vault, socket: "s" }),
      );
      const running = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
      expect(running?.said).toContain(`https://${HOST}:4749. `);
      rmSync(record);
      // With neither, the first port.
      rmSync(join(home, "port.json"));
      const bare = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
      expect(bare?.said).toContain(`https://${HOST}:4747. `);
      held.clear();
      const untrusted = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
      expect(untrusted).toMatchObject({ state: "fail", facts: { trusted: false } });
      held.add(file.authorities[0]?.fingerprint as string);
      // A key out of step with its certificate (a crash part way through making them).
      const names = keyNames(home);
      const serverKey = secrets.map.get(names.server) as string;
      secrets.map.set(names.server, secrets.map.get(names.authority) as string);
      const mismatched = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
      expect(mismatched).toMatchObject({ state: "fail", facts: { keysMatch: false } });
      expect(mismatched?.said).toMatch(/does not match its certificate; pompom doctor --fix/);
      secrets.map.set(names.server, serverKey);
      expect(httpsOf(await doctor.run(ctx, { public: false, fix: false }))?.facts).toMatchObject({
        keysMatch: true,
      });
      // A keyring locked, or none running: never said as a lost key, nor a new one offered
      // (Fedora, 19 December 2026).
      for (const [error, kind, words] of [
        [new KeyringError(LOCKED), "locked", /cannot be read now \(the keyring is locked\)/],
        [new NoSecretsStore(), "missing", /cannot be read now \(no keyring is running\)/],
      ] as const) {
        const fail = () => Promise.reject(error);
        // Linux's own store over a keyring that fails: with none running, its get says null.
        const store = new SecretService({ backend: { get: fail, set: fail, delete: fail } });
        const c = new Context({ vault, keychain: store, https });
        const unread = httpsOf(await doctor.run(c, { public: false, fix: false }));
        // No server says it waits: nothing waits, whatever this terminal's keyring says, so start
        // is still offered, and one still starting is still given its time.
        expect(await waitingForKey(c)).toBeUndefined();
        // One that says it waits is repeated: pompom start and open say to unlock it.
        const held = VaultLock.tryAcquire(vault, "the Pompom server");
        if (!(held instanceof VaultLock)) throw new Error("the lock is held");
        held.note("secrets-locked");
        expect(await waitingForKey(c)).toBe("unanswered");
        held.note();
        expect(await waitingForKey(c)).toBeUndefined();
        held.release();
        c.close();
        expect(unread).toMatchObject({ state: "warn", facts: { state: "moved", kind } });
        expect(unread?.facts).not.toHaveProperty("key");
        expect(unread?.said).toMatch(words);
        expect(unread?.said).not.toMatch(/doctor --fix/);
      }
      expect(saidWait("secrets-locked", false)).toBe("unanswered");
      expect(saidWait("secrets-store", true)).toBe("unanswered");
      expect(saidWait("secrets-store", false)).toBe("key");
      expect(saidWait("https-move", false)).toBeUndefined();
      // Locked between the two looks at the keys: never said as keys that match.
      let reads = 0;
      const locksSoon = new Context({
        vault,
        keychain: {
          ...secrets,
          get: async (a: string) => {
            if ((a === names.server || a === names.authority) && ++reads > 2)
              throw new KeyringError(LOCKED);
            return secrets.get(a);
          },
        },
        https,
      });
      const soon = httpsOf(await doctor.run(locksSoon, { public: false, fix: false }));
      locksSoon.close();
      expect(soon).toMatchObject({ state: "warn", facts: { kind: "locked" } });
      expect(soon?.facts).not.toHaveProperty("keysMatch");
      // Not moved yet, so nothing waits for the key: the move finishes once it can be read.
      writeHttpsFile(home, { ...file, state: "keyed", authorities: listed });
      const refuse = () => Promise.reject(new KeyringError(LOCKED));
      const early = new Context({
        vault,
        keychain: { get: refuse, lookup: refuse, getBytes: refuse, set: refuse, delete: refuse },
        https,
      });
      const keyed = httpsOf(await doctor.run(early, { public: false, fix: false }));
      early.close();
      expect(keyed?.said).toMatch(/once it can, pompom doctor --fix finishes the move/);
      expect(keyed?.said).not.toMatch(/starting waits for it/);
      writeHttpsFile(home, { ...file, state: "moved", movedAt: 1, authorities: listed });
      secrets.map.clear();
      const lost = httpsOf(await doctor.run(ctx, { public: true, fix: false }));
      // Only the allowed facts, and no words.
      expect(lost).toEqual({
        id: "https",
        state: "fail",
        facts: expect.objectContaining({ state: "moved", key: false }),
      });
      ctx.close();
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "says keys made but not trusted once, without a browser warning a plain server cannot give",
    async () => {
      const secrets = memory();
      const file = await makeKeys({ machine: home, secrets, host: HOST });
      const listed = file.authorities.map((a) => ({ ...a, stores: ["keychain:/test"] }));
      writeHttpsFile(home, { ...file, state: "keyed", authorities: listed });
      const ctx = new Context({
        vault,
        keychain: secrets,
        https: { trust: trustAll(new Set()), host: HOST },
      });
      const c = httpsOf(await doctor.run(ctx, { public: false, fix: false }));
      ctx.close();
      expect(c).toMatchObject({ state: "warn", facts: { state: "keyed", trusted: false } });
      expect(c?.said).toMatch(/made but not trusted yet/);
      expect(c?.said).not.toMatch(/browsers warn/);
    },
  );

  it.skipIf(process.platform === "win32")(
    "says HTTPS waits where the system has no secrets store or no keyring, and unknown when it does not answer",
    async () => {
      const none = {
        ...memory(),
        get: () => Promise.reject(new NotOnThisSystem("Keeping secrets", "linux")),
      };
      const c1 = new Context({ vault, keychain: none });
      const waits = httpsOf(await doctor.run(c1, { public: false, fix: false }));
      c1.close();
      expect(waits).toMatchObject({ state: "skip", facts: { kind: "notYet" } });
      expect(waits?.said).toMatch(/waits for a secrets store/);
      // Linux's keyring missing, or locked (D16): plain HTTP, saying why and what to do.
      const keyring = (st: { running: boolean; canKeep: boolean; locked: boolean }) => ({
        ...memory(),
        state: async () => ({ ...st, providerKeyFromEnvironment: false }),
      });
      const c3 = new Context({
        vault,
        keychain: keyring({ running: false, canKeep: false, locked: false }),
      });
      const noKeyring = httpsOf(await doctor.run(c3, { public: false, fix: false }));
      c3.close();
      expect(noKeyring).toMatchObject({
        state: "warn",
        facts: { state: "plain", kind: "missing" },
      });
      expect(noKeyring?.said).toMatch(/must be kept in a keyring/);
      const c4 = new Context({
        vault,
        keychain: keyring({ running: true, canKeep: false, locked: true }),
      });
      const lockedKeyring = httpsOf(await doctor.run(c4, { public: false, fix: false }));
      c4.close();
      expect(lockedKeyring).toMatchObject({ state: "warn", facts: { kind: "locked" } });
      expect(lockedKeyring?.said).toMatch(/until the keyring is unlocked/);
      const locked = { ...memory(), get: () => Promise.reject(new Error("locked")) };
      const c2 = new Context({ vault, keychain: locked });
      const unknown = httpsOf(await doctor.run(c2, { public: false, fix: false }));
      c2.close();
      expect(unknown).toMatchObject({ state: "warn", facts: { state: "unknown" } });
    },
  );

  it.skipIf(process.platform === "win32")(
    "where no keyring runs, says the server waits, and with --fix records plain only with nothing of HTTPS there",
    async () => {
      const none = () => Promise.reject(new NoSecretsStore());
      const keychain = new SecretService({ backend: { get: none, set: none, delete: none } });
      const said: string[] = [];
      const ctxFor = () =>
        new Context({
          vault,
          keychain,
          https: { trust: trustAll(new Set()), host: HOST },
          progress: (m) => said.push(m),
          shell: {
            startServer: () => Promise.reject(new Error("not here")),
            selfCommand: () => [],
            untilStopped: () => Promise.resolve(),
            ask: async () => null,
          },
        });
      const c1 = ctxFor();
      const waits = httpsOf(await doctor.run(c1, { public: false, fix: false }));
      c1.close();
      expect(waits).toMatchObject({ state: "warn", facts: { state: "unknown", kind: "missing" } });
      expect(waits?.said).toMatch(/waits before serving.*doctor --fix records that/);
      expect(existsSync(join(home, "https.json"))).toBe(false);
      // Certificates in Pompom's folder: it may have moved, so nothing is recorded.
      mkdirSync(join(home, "https"), { recursive: true });
      const c2 = ctxFor();
      await doctor.run(c2, { public: false, fix: true });
      c2.close();
      expect(said.join("\n")).toMatch(/may have moved to HTTPS here before/);
      expect(existsSync(join(home, "https.json"))).toBe(false);
      rmSync(join(home, "https"), { recursive: true });
      said.length = 0;
      const c3 = ctxFor();
      const after = httpsOf(await doctor.run(c3, { public: false, fix: true }));
      c3.close();
      expect(said.join("\n")).toMatch(/recorded that it never moved/);
      expect(JSON.parse(readFileSync(join(home, "https.json"), "utf8")).state).toBe("plain");
      expect(after).toMatchObject({ state: "warn", facts: { state: "plain", kind: "missing" } });
      rmSync(join(home, "https.json"));
    },
  );

  it("refuses to fix anything except in the terminal's own process", async () => {
    const ctx = new Context({ vault, keychain: noSecrets, client: "browser" });
    await expect(doctor.run(ctx, { public: false, fix: true })).rejects.toThrow(/in Terminal/);
    expect(doctor.localWhen?.({ fix: true })).toBe(true);
    expect(doctor.localWhen?.({ fix: false })).toBe(false);
    ctx.close();
  });

  it.skipIf(process.platform !== "darwin")(
    "with --fix moves this user to HTTPS from the terminal",
    async () => {
      const secrets = memory();
      const held = new Set<string>();
      const said: string[] = [];
      const ctx = new Context({
        vault,
        keychain: secrets,
        https: { trust: trustAll(held), host: HOST },
        service: { launchctl: join(dir, "no launchctl here"), agentsDir: join(dir, "agents") },
        progress: (m) => said.push(m),
        shell: {
          startServer: () => Promise.reject(new Error("not here")),
          selfCommand: () => [],
          untilStopped: () => Promise.resolve(),
          ask: async () => null,
        },
      });
      const c = httpsOf(await doctor.run(ctx, { public: false, fix: true }));
      ctx.close();
      expect(c).toMatchObject({ state: "ok", facts: { state: "moved" } });
      expect(said.join("\n")).toMatch(/macOS will now ask for your password/);
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "says Login Items shows pompom-launcher while the login service names the old link, until pompom start",
    async () => {
      const macos = join(home, "Pompom.app", "Contents", "MacOS");
      mkdirSync(macos, { recursive: true });
      writeFileSync(join(macos, "Pompom"), "");
      const inApp = join(
        home,
        "Pompom.app",
        "Contents",
        "Helpers",
        "Pompom Service.app",
        "Contents",
        "MacOS",
        "pompom-launcher",
      );
      mkdirSync(join(inApp, ".."), { recursive: true });
      writeFileSync(inApp, "");
      mkdirSync(join(home, "bin"));
      const linked = join(home, "bin", "pompom-launcher");
      symlinkSync(inApp, linked);
      const agents = join(dir, "agents");
      mkdirSync(agents);
      const { serviceLabel } = await import("../service/launchd.ts");
      const agent = (first: string) =>
        writeFileSync(
          join(agents, `${serviceLabel(vault)}.plist`),
          `<plist><dict><key>ProgramArguments</key><array><string>${first}</string><string>keeper</string></array></dict></plist>`,
        );
      const check = async () => {
        const ctx = new Context({
          vault,
          keychain: noSecrets,
          service: { launchctl: join(dir, "no launchctl here"), agentsDir: agents },
        });
        const o = await doctor.run(ctx, { public: false });
        ctx.close();
        return o.checks.find((c) => c.id === "notifier");
      };
      // No login service installed: nothing said about it, and no fact a report could read as a fault.
      const none = await check();
      expect(none?.said).not.toMatch(/login service/i);
      expect(none?.facts).not.toHaveProperty("agentInApp");
      agent(linked);
      let c = await check();
      expect(c?.facts.agentInApp).toBe(false);
      expect(c?.said).toMatch(
        /Login Items shows Pompom's login service as pompom-launcher until it is installed again: pompom start/,
      );
      agent(inApp);
      c = await check();
      expect(c?.facts.agentInApp).toBe(true);
      expect(c?.said).not.toMatch(/login service/i);
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "says Finder's files count as the terminal's while the app is signed ad hoc beside a certificate",
    async () => {
      // The certificate did not answer at the build: an ad hoc app, with signing.json still there.
      const open = join(home, "Pompom.app", "Contents", "MacOS");
      mkdirSync(open, { recursive: true });
      writeFileSync(join(open, "Pompom"), "");
      writeFileSync(
        join(home, "app.json"),
        JSON.stringify({
          version: 1,
          sources: "x",
          signedWith: "adhoc",
          openCdhash: "a".repeat(40),
        }),
      );
      const check = async () => {
        const ctx = new Context({ vault, keychain: noSecrets });
        const o = await doctor.run(ctx, { public: false });
        ctx.close();
        return o.checks.find((c) => c.id === "notifier");
      };
      expect((await check())?.said).not.toMatch(/treated as opened from the terminal/);
      mkdirSync(join(home, "signing"));
      writeFileSync(join(home, "signing", "signing.json"), "{}");
      const c = await check();
      expect(c?.state).toBe("warn");
      expect(c?.said).toMatch(/treated as opened from the terminal: pompom doctor --fix/);
    },
  );
});

// The Dock app's check (dock-steps4-6-plan 6.3): the copy as the server sees it, in plain words with
// what to do, and Pompom's entry in ~/Applications; one word each with --public.
describe.skipIf(process.platform !== "darwin")("doctor's Dock app check", () => {
  const dockOf = async (
    o: {
      dockApp?: () => import("./context.ts").DockAppState;
      dockEntry?: () => "missing" | "current" | "stale" | "foreign";
      on?: boolean;
    },
    pub = false,
  ) => {
    const ctx = new Context({
      vault,
      keychain: noSecrets,
      features: { "dock-app": o.on ?? true } as never,
      dockEntry: o.dockEntry ?? (() => "current"),
      ...(o.dockApp ? { dockApp: o.dockApp } : {}),
    });
    const out = await doctor.run(ctx, { public: pub });
    ctx.close();
    return out.checks.find((c) => c.id === "dock");
  };

  it("says each state of the copy in plain words, with what to do", async () => {
    const cases = [
      ["running", "ok", "is running"],
      ["starting", "ok", "is starting"],
      ["quit", "ok", "until you next log in or open Pompom"],
      ["stopped", "ok", "starts again when Pompom next starts"],
      ["retiring", "ok", "old window stays until you close it"],
      ["gaveUp", "warn", "pompom stop, then pompom start"],
      [
        "off",
        "skip",
        "uses a browser tab, or its own window once installed as an app from Chrome or Edge",
      ],
    ] as const;
    for (const [copy, state, words] of cases) {
      const c = await dockOf({ dockApp: () => ({ copy, menuPending: false }) });
      expect(c, copy).toMatchObject({ state, facts: { running: true, copy, menuPending: false } });
      expect(c?.said, copy).toContain(words);
    }
  });

  it("says a privacy change to the menu still pending, and the Applications entry", async () => {
    const pending = await dockOf({ dockApp: () => ({ copy: "running", menuPending: true }) });
    expect(pending).toMatchObject({ state: "warn", facts: { menuPending: true } });
    expect(pending?.said).toContain("privacy change to its Dock menu");
    for (const [entry, words] of [
      ["missing", "pompom doctor --fix puts it back"],
      ["stale", "out of date"],
      // Someone else's entry: said once, by the notifier's check, so only the fact here.
      ["foreign", ""],
    ] as const) {
      const c = await dockOf({
        dockApp: () => ({ copy: "running", menuPending: false }),
        dockEntry: () => entry,
      });
      expect(c, entry).toMatchObject({ state: "warn", facts: { entry } });
      expect(c?.said, entry).toContain(words);
    }
  });

  it("with no server answering, says Pompom is not running", async () => {
    const c = await dockOf({});
    expect(c).toMatchObject({ state: "warn", facts: { running: false, entry: "current" } });
    expect(c?.said).toContain("Pompom is not running");
  });

  it("is not there with the Dock app's piece off", async () => {
    expect(await dockOf({ on: false })).toBeUndefined();
  });

  it("with --public shows the listed facts only, and no words", async () => {
    const c = await dockOf(
      { dockApp: () => ({ copy: "quit", menuPending: true }), dockEntry: () => "stale" },
      true,
    );
    expect(c).toEqual({
      id: "dock",
      state: "warn",
      facts: { running: true, copy: "quit", menuPending: true, entry: "stale" },
    });
    expect(publicFacts("dock", { copy: "/Users/someone", entry: "elsewhere", extra: 1 })).toEqual(
      {},
    );
  });
});
