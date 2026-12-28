// HTTPS per user on this machine: `https.json` and its states, the keys in a stand-in secrets
// store, renewal 30 days before the end, the lock against two terminals, and every authority ever
// trusted taken out again when replaced.
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { platform } from "../platform/platform.ts";
import type { TrustStore } from "../platform/trust.ts";
import { NotOnThisSystem, type SecretStore } from "../platform/types.ts";
import { KeyringError, LOCKED, NoSecretsStore, SecretService } from "../secrets/secret-service.ts";
import { describe as describeCert, RENEW_DAYS, SERVER_DAYS } from "./certs.ts";
import {
  authorityFile,
  checkKeys,
  type HttpsNow,
  httpsFile,
  keyNames,
  makeKeys,
  NoServerKey,
  readHttps,
  readHttpsFile,
  recordNoKeyring,
  removeHttps,
  removeOldAuthorities,
  serverFile,
  serverTls,
  withHttpsLock,
  writeHttpsFile,
} from "./state.ts";

const HOST = "pompom-test.localhost";
const DAY = 86_400_000;

export function memorySecrets(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: async (a) => map.get(a) ?? null,
    getBytes: async (a) => (map.has(a) ? Buffer.from(map.get(a) as string) : null),
    set: async (a, v) => {
      map.set(a, Buffer.from(v).toString());
    },
    delete: async (a) => map.delete(a),
  };
}

/** A trust store that remembers what it holds, and can be told a store is out of reach. */
function fakeTrust(): TrustStore & { held: Map<string, Set<string>>; unreachable: Set<string> } {
  const held = new Map<string, Set<string>>();
  const unreachable = new Set<string>();
  return {
    held,
    unreachable,
    stores: () => ["keychain:/test"],
    async add(a) {
      held.set(a.fingerprint, new Set(["keychain:/test"]));
      return { reached: ["keychain:/test"], failed: [] };
    },
    async trusts(s) {
      return held.has(s.authority.fingerprint);
    },
    async remove(a, stores) {
      // The certificate file is there while it is being removed.
      expect(readFileSync(a.file, "utf8")).toMatch(/BEGIN CERTIFICATE/);
      const removed = stores.filter((s) => !unreachable.has(s));
      for (const s of removed) held.get(a.fingerprint)?.delete(s);
      return { removed, left: stores.filter((s) => unreachable.has(s)) };
    },
  };
}

let machine: string;
beforeEach(() => {
  machine = mkdtempSync(join(tmpdir(), "pompom-https-"));
});
afterEach(() => rmSync(machine, { recursive: true, force: true }));

describe("the state", () => {
  it("is plain with no file and no key, and as the file says otherwise", async () => {
    const secrets = memorySecrets();
    expect((await readHttps(machine, secrets)).state).toBe("plain");
    const file = await makeKeys({ machine, secrets, host: HOST });
    writeHttpsFile(machine, file);
    expect((await readHttps(machine, secrets)).state).toBe("keyed");
    writeHttpsFile(machine, { ...file, state: "moved", movedAt: 5 });
    expect(await readHttps(machine, secrets)).toMatchObject({
      state: "moved",
      file: { movedAt: 5 },
    });
  });

  it("is blocked as the file says, with its reason, and a blockedWhy on any other state dropped", async () => {
    const secrets = memorySecrets();
    const file = await makeKeys({ machine, secrets, host: HOST });
    writeHttpsFile(machine, { ...file, state: "blocked", blockedWhy: "Windows did not keep it" });
    // The file's own state rules where there is one (Windows HTTPS plan, after Codex's recheck).
    expect(await readHttps(machine, secrets)).toMatchObject({
      state: "blocked",
      file: { blockedWhy: "Windows did not keep it" },
    });
    writeHttpsFile(machine, { ...file, state: "keyed", blockedWhy: "stale" });
    expect(readHttpsFile(machine)).not.toHaveProperty("blockedWhy");
  });

  it("is moved when the key is kept but the file is missing or cannot be read", async () => {
    const secrets = memorySecrets();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST }));
    rmSync(httpsFile(machine));
    expect(await readHttps(machine, secrets)).toMatchObject({
      state: "moved",
      why: expect.stringMatching(/key is kept/),
    });
    writeFileSync(httpsFile(machine), "{not json");
    expect((await readHttps(machine, memorySecrets())).state).toBe("moved");
    writeFileSync(httpsFile(machine), JSON.stringify({ v: 1, state: "sideways" }));
    expect(readHttpsFile(machine)).toBe("unreadable");
  });

  it("is unknown, never moved, when the secrets store does not answer; plain where a system has none", async () => {
    const broken = { ...memorySecrets(), get: () => Promise.reject(new Error("locked")) };
    expect(await readHttps(machine, broken)).toMatchObject({
      state: "unknown",
      why: expect.stringMatching(/did not answer/),
    });
    const none = {
      ...memorySecrets(),
      get: () => Promise.reject(new NotOnThisSystem("Keeping secrets", "linux")),
    };
    expect(await readHttps(machine, none)).toEqual({ state: "plain", noStore: true });
    // A file says what it says, whatever the store does.
    writeHttpsFile(machine, { v: 1, state: "moved", host: HOST, movedAt: 1, authorities: [] });
    expect((await readHttps(machine, broken)).state).toBe("moved");
  });

  it("is unknown, never plain, when no keyring runs or it is locked, though get says none (Codex)", async () => {
    // Linux's store fills in "none" for a keyring that is not there; HTTPS must not take it so.
    for (const [error, unavailable] of [
      [new NoSecretsStore(), "none"],
      [new KeyringError(LOCKED), "locked"],
    ] as const) {
      const secrets = new SecretService({
        backend: {
          get: () => Promise.reject(error),
          set: () => Promise.reject(error),
          delete: () => Promise.reject(error),
        },
      });
      if (unavailable === "none") expect(await secrets.get(keyNames(machine).authority)).toBeNull();
      expect(await readHttps(machine, secrets, { record: true })).toMatchObject({
        state: "unknown",
        unavailable,
      });
      expect(readHttpsFile(machine)).toBe("none");
    }
  });

  it("records plain once the store answered and holds no key, so a locked store later still knows", async () => {
    // Only a caller that records (a server starting, the move) writes it; doctor only reads.
    expect((await readHttps(machine, memorySecrets())).state).toBe("plain");
    expect(readHttpsFile(machine)).toBe("none");
    expect((await readHttps(machine, memorySecrets(), { record: true })).state).toBe("plain");
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain", authorities: [] });
    // A mode Windows does not have (its lists are checked by the private-file tests).
    if (process.platform !== "win32") expect(statSync(httpsFile(machine)).mode & 0o777).toBe(0o600);
    const locked = { ...memorySecrets(), get: () => Promise.reject(new Error("locked")) };
    expect((await readHttps(machine, locked)).state).toBe("plain");
  });

  it("never writes plain over a file a terminal wrote meanwhile, nor while the lock is held", async () => {
    const secrets = memorySecrets();
    const moving = {
      ...secrets,
      // A terminal's move writes its file just after this start looked for one.
      get: async (a: string) => {
        writeHttpsFile(machine, { v: 1, state: "keyed", host: HOST, authorities: [] });
        return secrets.get(a);
      },
    };
    // What is on disk is given back: the terminal's file, never plain.
    expect((await readHttps(machine, moving, { record: true })).state).toBe("keyed");
    expect(readHttpsFile(machine)).toMatchObject({ state: "keyed" });
    rmSync(httpsFile(machine));
    // Another holds the lock (a terminal moving, perhaps at its trust prompt): nothing is recorded
    // and nothing guessed; the start waits and asks again, and a later start records it (Codex).
    await withHttpsLock(machine, async () => {
      expect(await readHttps(machine, secrets, { record: true })).toMatchObject({
        state: "unknown",
        unavailable: "silent",
      });
      expect(readHttpsFile(machine)).toBe("none");
    });
    expect((await readHttps(machine, secrets, { record: true })).state).toBe("plain");
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain" });
  }, 20_000);

  it("records plain where no keyring runs only when asked, and only with nothing of HTTPS there", async () => {
    mkdirSync(join(machine, "https"));
    expect(await recordNoKeyring(machine)).toBe(false);
    expect(readHttpsFile(machine)).toBe("none");
    rmSync(join(machine, "https"), { recursive: true });
    expect(await recordNoKeyring(machine)).toBe(true);
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain" });
  });

  it("never records or trusts plain while the certificates are here or the key is kept (Codex)", async () => {
    // A moved install whose https.json was lost, under an empty or replaced keyring.
    const secrets = memorySecrets();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST }));
    rmSync(httpsFile(machine));
    expect(await readHttps(machine, memorySecrets(), { record: true })).toMatchObject({
      state: "unknown",
      unavailable: "traces",
    });
    expect(readHttpsFile(machine)).toBe("none");
    // The original keyring comes back: moved, as with no file.
    expect((await readHttps(machine, secrets, { record: true })).state).toBe("moved");
    // A plain file never outweighs a kept key, nor the certificates' folder.
    writeHttpsFile(machine, { v: 1, state: "plain", host: HOST, authorities: [] });
    expect(await readHttps(machine, secrets)).toMatchObject({
      state: "moved",
      why: expect.stringMatching(/says plain/),
    });
    expect((await readHttps(machine, memorySecrets())).unavailable).toBe("traces");
    // A store that cannot be asked leaves the plain file standing: that is what it is kept for.
    const locked = { ...memorySecrets(), get: () => Promise.reject(new Error("locked")) };
    expect((await readHttps(machine, locked)).state).toBe("plain");
  });

  it("gives back the move a terminal finished while this start waited for the lock (Codex)", async () => {
    const secrets = memorySecrets();
    let read: Promise<HttpsNow> | undefined;
    await withHttpsLock(machine, async () => {
      // This start finds no file and no key, then waits for the lock the move holds.
      read = readHttps(machine, secrets, { record: true });
      await new Promise((r) => setTimeout(r, 300));
      writeHttpsFile(machine, { v: 1, state: "moved", host: HOST, movedAt: 7, authorities: [] });
    });
    expect(await read).toMatchObject({ state: "moved", file: { movedAt: 7 } });
    expect(readHttpsFile(machine)).toMatchObject({ state: "moved" });
  });

  it("is written owner-only and whole, never half", async () => {
    const secrets = memorySecrets();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST }));
    // A mode Windows does not have (its lists are checked by the private-file tests).
    if (process.platform !== "win32") expect(statSync(httpsFile(machine)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(httpsFile(machine), "utf8")).state).toBe("keyed");
  });
});

describe("the keys and certificates", () => {
  it("keeps both keys in the secrets store and only the certificates as files", async () => {
    const secrets = memorySecrets();
    const file = await makeKeys({ machine, secrets, host: HOST });
    expect(secrets.map.get(keyNames(machine).authority)).toMatch(/BEGIN PRIVATE KEY/);
    expect(secrets.map.get(keyNames(machine).server)).toMatch(/BEGIN PRIVATE KEY/);
    expect(readFileSync(authorityFile(machine), "utf8")).not.toMatch(/PRIVATE/);
    expect(readFileSync(serverFile(machine), "utf8")).not.toMatch(/PRIVATE/);
    expect(JSON.stringify(file)).not.toMatch(/PRIVATE/);
    expect(file.authorities).toHaveLength(1);
    expect(file.authorities[0]).toMatchObject({ current: true, stores: [] });
    expect((await describeCert(readFileSync(serverFile(machine), "utf8"))).names).toEqual([HOST]);
  });

  it("serves the certificate as it is, and renews it 30 days before its end", async () => {
    const secrets = memorySecrets();
    const now = Date.now();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST, now }));
    const first = await serverTls({ machine, secrets, host: HOST, now });
    expect(first.renewed).toBe(false);
    const late = now + (SERVER_DAYS - RENEW_DAYS + 1) * DAY;
    const second = await serverTls({ machine, secrets, host: HOST, now: late });
    expect(second.renewed).toBe(true);
    expect(second.notAfter).toBeGreaterThan(first.notAfter);
    expect(second.key).not.toBe(first.key);
    expect(secrets.map.get(keyNames(machine).server)).toBe(second.key);
    expect(readFileSync(serverFile(machine), "utf8")).toBe(second.cert);
  });

  it("says plainly when the key cannot be read, so the server waits rather than crashing", async () => {
    const secrets = memorySecrets();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST }));
    secrets.map.delete(keyNames(machine).server);
    secrets.map.delete(keyNames(machine).authority);
    await expect(serverTls({ machine, secrets, host: HOST })).rejects.toThrow(NoServerKey);
    await expect(serverTls({ machine, secrets, host: HOST })).rejects.toThrow(/doctor --fix/);
    // A locked keyring is waited for: doctor --fix makes no new key while it is locked.
    const locked = async () => {
      throw new KeyringError(LOCKED);
    };
    const asked = serverTls({
      machine,
      secrets: { get: locked, lookup: locked, getBytes: locked, set: locked, delete: locked },
      host: HOST,
    });
    await expect(asked).rejects.toMatchObject({ unanswered: true });
    await expect(asked).rejects.not.toThrow(/doctor --fix/);
    await makeKeys({ machine, secrets, host: HOST });
    await expect(serverTls({ machine, secrets, host: "other.localhost" })).rejects.toThrow(
      /not for other.localhost/,
    );
  });
});

describe("keys that belong together", () => {
  it("names the keys of a machine folder other than this user's own apart, so dev never reads the real ones", () => {
    expect(keyNames(platform().machineDir(homedir(), process.env))).toEqual({
      authority: "https-authority",
      server: "https-server",
    });
    const other = keyNames(machine);
    expect(other.authority).toMatch(/^https-authority-[0-9a-f]{12}$/);
    expect(other.server).toMatch(/^https-server-[0-9a-f]{12}$/);
    expect(keyNames(mkdtempSync(join(tmpdir(), "pompom-https-other-")))).not.toEqual(other);
  });

  it("finds a crash part way through making new keys, which a rerun puts right", async () => {
    const secrets = memorySecrets();
    const first = await makeKeys({ machine, secrets, host: HOST });
    expect(await checkKeys(machine, first, secrets)).toEqual({});
    // Stopped after https.json listed a new authority, before its keys were kept.
    const stopped = { ...secrets, set: () => Promise.reject(new Error("crashed")) };
    await expect(makeKeys({ machine, secrets: stopped, file: first })).rejects.toThrow("crashed");
    const listed = readHttpsFile(machine);
    if (typeof listed === "string") throw new Error(listed);
    expect(listed.authorities.map((a) => a.current)).toEqual([false, true]);
    expect((await checkKeys(machine, listed, secrets)).authority).toMatch(/not the one listed/);
    // Stopped after the authority's key was kept, before the server's.
    let n = 0;
    const half = {
      ...secrets,
      set: async (a: string, v: string | Uint8Array) => {
        if (n++) throw new Error("crashed");
        return secrets.set(a, v);
      },
    };
    await expect(makeKeys({ machine, secrets: half, file: listed })).rejects.toThrow("crashed");
    const again = readHttpsFile(machine);
    if (typeof again === "string") throw new Error(again);
    expect((await checkKeys(machine, again, secrets)).authority).toMatch(/not the one listed/);
    const fixed = await makeKeys({ machine, secrets, file: again });
    expect(await checkKeys(machine, fixed, secrets)).toEqual({});
  });

  it("renews a server certificate whose key does not match it, with no new authority", async () => {
    const secrets = memorySecrets();
    const file = await makeKeys({ machine, secrets, host: HOST });
    // A renewal stopped between its key and its certificate: another key in the server's place.
    secrets.map.set(
      keyNames(machine).server,
      secrets.map.get(keyNames(machine).authority) as string,
    );
    expect((await checkKeys(machine, file, secrets)).server).toMatch(/does not match/);
    const t = await serverTls({ machine, secrets, host: HOST });
    expect(t.renewed).toBe(true);
    expect(await checkKeys(machine, file, secrets)).toEqual({});
  });

  it("says a store that refuses the renewed key in Pompom's words, never the store's own, which reach the log", async () => {
    const secrets = memorySecrets();
    await makeKeys({ machine, secrets, host: HOST });
    const cert = new X509Certificate(readFileSync(serverFile(machine), "utf8"));
    const refusing = {
      ...secrets,
      set: async () => {
        throw new Error("SENTINEL from the store");
      },
    };
    const now = new Date(cert.validTo).getTime() - 10 * 86_400_000;
    const t = await serverTls({ machine, secrets: refusing, host: HOST, now });
    expect(t.renewed).toBe(false);
    expect(t.renewFailed).toMatch(/secrets store did not answer/);
    expect(t.renewFailed).not.toContain("SENTINEL");
  });

  it("serves the current certificate while another holds the lock, and renews another time", async () => {
    const secrets = memorySecrets();
    const now = Date.now();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST, now }));
    const late = now + (SERVER_DAYS - RENEW_DAYS + 1) * DAY;
    const t = await withHttpsLock(machine, () =>
      serverTls({ machine, secrets, host: HOST, now: late }),
    );
    expect(t.renewed).toBe(false);
    expect(t.renewFailed).toMatch(/Another terminal/);
    expect((await serverTls({ machine, secrets, host: HOST, now: late })).renewed).toBe(true);
  });

  it("lists an authority file a lost list did not know, with the stores it may be in", async () => {
    const secrets = memorySecrets();
    const first = await makeKeys({ machine, secrets, host: HOST });
    rmSync(httpsFile(machine));
    const file = await makeKeys({ machine, secrets, host: HOST, stores: ["keychain:/test"] });
    expect(file.authorities).toHaveLength(2);
    expect(file.authorities[0]).toMatchObject({
      fingerprint: first.authorities[0]?.fingerprint,
      current: false,
      maybe: ["keychain:/test"],
    });
    const trust = fakeTrust();
    const r = await removeOldAuthorities({ machine, file, trust });
    expect(r.file.authorities).toHaveLength(1);
  });
});

describe("authorities ever trusted", () => {
  it("takes an old authority out of every store when the key is replaced", async () => {
    const secrets = memorySecrets();
    const trust = fakeTrust();
    let file = await makeKeys({ machine, secrets, host: HOST });
    const first = file.authorities[0];
    await trust.add({ file: authorityFile(machine), fingerprint: first?.fingerprint as string });
    file.authorities[0] = {
      ...(first as (typeof file.authorities)[0]),
      stores: ["keychain:/test"],
    };
    // Replaced: the old one is listed as old until it is out.
    file = await makeKeys({ machine, secrets, host: HOST, file });
    expect(file.authorities.map((a) => a.current)).toEqual([false, true]);
    const r = await removeOldAuthorities({ machine, file, trust });
    expect(r.left).toEqual([]);
    expect(r.file.authorities).toHaveLength(1);
    expect(r.file.authorities[0]?.current).toBe(true);
    expect(trust.held.get(first?.fingerprint as string)?.size).toBe(0);
  });

  it("keeps one it cannot reach now listed, with the stores still holding it", async () => {
    const secrets = memorySecrets();
    const trust = fakeTrust();
    let file = await makeKeys({ machine, secrets, host: HOST });
    file.authorities[0] = {
      ...(file.authorities[0] as (typeof file.authorities)[0]),
      stores: ["keychain:/test", "nss:/removed-disk"],
    };
    file = await makeKeys({ machine, secrets, host: HOST, file });
    trust.unreachable.add("nss:/removed-disk");
    const r = await removeOldAuthorities({ machine, file, trust });
    expect(r.left).toEqual(["nss:/removed-disk"]);
    expect(r.file.authorities.find((a) => !a.current)?.stores).toEqual(["nss:/removed-disk"]);
  });

  it("removes everything on removal: every authority, both keys, the files", async () => {
    const secrets = memorySecrets();
    const trust = fakeTrust();
    const file = await makeKeys({ machine, secrets, host: HOST });
    file.authorities[0] = {
      ...(file.authorities[0] as (typeof file.authorities)[0]),
      stores: ["keychain:/test"],
    };
    writeHttpsFile(machine, file);
    expect(await removeHttps({ machine, secrets, trust })).toEqual({ left: [] });
    expect(secrets.map.size).toBe(0);
    expect(readHttpsFile(machine)).toBe("none");
    expect((await readHttps(machine, secrets)).state).toBe("plain");
  });
});

describe("removal's keys (Windows HTTPS plan, section 8)", () => {
  it("deletes both keys even when an authority could not be taken out, and keeps the list", async () => {
    const secrets = memorySecrets();
    const trust = fakeTrust();
    const file = await makeKeys({ machine, secrets, host: HOST });
    file.authorities[0] = {
      ...(file.authorities[0] as (typeof file.authorities)[0]),
      stores: ["keychain:/test"],
    };
    writeHttpsFile(machine, { ...file, state: "moved", movedAt: 1 });
    trust.remove = async () => ({ removed: [], left: ["keychain:/test"] });
    const r = await removeHttps({ machine, secrets, trust });
    expect(r.left).toEqual(["keychain:/test"]);
    expect(secrets.map.size).toBe(0);
    // Installed again, it is not left waiting for a key that is gone: plain, so it moves afresh,
    // with the authority still listed so that move takes it out (13 December 2026).
    expect((await readHttps(machine, secrets, { record: true })).state).toBe("plain");
    const after = readHttpsFile(machine);
    expect(after === "none" || after === "unreadable" ? after : after.authorities).toEqual([
      expect.objectContaining({ current: false, stores: ["keychain:/test"] }),
    ]);
  });

  it("says the keyring is locked when that is why a key stays", async () => {
    const locked = async () => {
      throw new KeyringError(LOCKED);
    };
    const secrets = { get: locked, lookup: locked, getBytes: locked, set: locked, delete: locked };
    const { left } = await removeHttps({ machine, secrets, trust: fakeTrust() });
    expect(left).toHaveLength(2);
    for (const l of left) expect(l).toMatch(/could not be removed .*: the keyring is locked$/);
  });

  it("never says the keys are gone when no keyring runs to be asked, unless this user never moved", async () => {
    const none = () => Promise.reject(new NoSecretsStore());
    const secrets = new SecretService({ backend: { get: none, set: none, delete: none } });
    // Nothing recorded: the records may have been deleted, and the keys still be there.
    expect((await removeHttps({ machine, secrets, trust: fakeTrust() })).left).toHaveLength(2);
    // Recorded as never moved: nothing is in it, so nothing is left.
    writeHttpsFile(machine, { v: 1, state: "plain", host: HOST, authorities: [] });
    expect(await removeHttps({ machine, secrets, trust: fakeTrust() })).toEqual({ left: [] });
    writeHttpsFile(machine, await makeKeys({ machine, secrets: memorySecrets(), host: HOST }));
    const { left } = await removeHttps({ machine, secrets, trust: fakeTrust() });
    expect(
      left.filter((l) => /could not be removed .*: no keyring is running$/.test(l)),
    ).toHaveLength(2);
    expect(existsSync(httpsFile(machine))).toBe(true);
  });

  it("deletes the keys when the list cannot be read, and says a key it could not remove", async () => {
    const secrets = memorySecrets();
    writeHttpsFile(machine, await makeKeys({ machine, secrets, host: HOST }));
    writeFileSync(httpsFile(machine), "{not json");
    const r = await removeHttps({ machine, secrets, trust: fakeTrust() });
    expect(r.left).toEqual([expect.stringMatching(/list of its authorities cannot be read/)]);
    expect(secrets.map.size).toBe(0);
    const stuck = memorySecrets();
    await stuck.set(keyNames(machine).authority, "k");
    stuck.delete = async () => false;
    rmSync(join(machine, "https"), { recursive: true, force: true });
    rmSync(httpsFile(machine), { force: true });
    expect((await removeHttps({ machine, secrets: stuck, trust: fakeTrust() })).left).toEqual([
      `Pompom's HTTPS key could not be removed from the system's secrets store (${keyNames(machine).authority})`,
    ]);
  });
});

describe("the lock", () => {
  it("keeps a second terminal out while the first holds it, in another process", async () => {
    const script = join(machine, "hold.mts");
    writeFileSync(
      script,
      `import { withHttpsLock } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "state.ts")).href)};
await withHttpsLock(${JSON.stringify(machine)}, async () => { console.log("held"); await new Promise((r) => setTimeout(r, 1500)); });
`,
    );
    const child = spawn(process.execPath, ["--import", "tsx", "--conditions=source", script], {
      cwd: join(import.meta.dirname, "../../../.."),
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env },
    });
    const exited = new Promise((r) => child.once("exit", r));
    await new Promise<void>((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("exit", (code) => reject(new Error(`The holding process ended (${code}).`)));
    });
    const started = Date.now();
    let ran = 0;
    await withHttpsLock(machine, async () => {
      ran = Date.now();
    });
    // Waited for the other process to let go.
    expect(ran - started).toBeGreaterThan(500);
    await exited;
  }, 60_000);
});
