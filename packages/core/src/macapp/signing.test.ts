import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SecretStore } from "../platform/types.ts";
import {
  designatedRequirement,
  type Identity,
  passwordAccount,
  removeSigningIdentity,
  signCode,
  signingIdentity,
} from "./signing.ts";

/** A secret store in memory: the keychain's password in a test is not a secret. */
function memoryStore(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: async (a) => map.get(a) ?? null,
    getBytes: async (a) => (map.has(a) ? Buffer.from(map.get(a) as string) : null),
    set: async (a, s) => {
      map.set(a, Buffer.from(s).toString());
    },
    delete: async (a) => map.delete(a),
  };
}

const onMac = process.platform === "darwin";
/** The user's own search list, read only, to show it is never changed. */
const ownList = () =>
  execFileSync("/usr/bin/security", ["list-keychains", "-d", "user"]).toString();

/** A small program, different each time it is built from different text. */
function program(dir: string, name: string, body: string): string {
  const c = join(dir, `${name}.c`);
  writeFileSync(c, `int main(void){return ${body};}\n`);
  const out = join(dir, name);
  execFileSync("/usr/bin/cc", ["-o", out, c]);
  return out;
}

/** What codesign says of a signature (it writes it on its error output). */
const details = (path: string) =>
  execFileSync("/bin/sh", ["-c", '/usr/bin/codesign -dv "$1" 2>&1', "sh", path]).toString();

const requirementOf = (path: string) =>
  execFileSync("/usr/bin/codesign", ["-d", "-r-", path], { stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .replace(/^designated => /m, "")
    .trim();

describe.skipIf(!onMac)("signing with an identity made on this Mac", () => {
  let root: string;
  let dir: string;
  let before: string;
  beforeEach(() => {
    // A space in the path, as in Application Support.
    root = mkdtempSync(join(tmpdir(), "pompom sign-"));
    dir = join(root, "signing");
    before = ownList();
  });
  afterEach(() => {
    expect(ownList()).toBe(before);
    rmSync(root, { recursive: true, force: true });
  });

  it("makes the identity once, reuses it, and two builds meet one requirement", async () => {
    const secrets = memoryStore();
    const first = await signingIdentity({ dir, secrets });
    expect(first.kind).toBe("certificate");
    const again = await signingIdentity({ dir, secrets });
    expect(again).toEqual(first);
    // Owner-only, and the password only in the secret store.
    expect(statSync(dir).mode & 0o077).toBe(0);
    expect(secrets.map.get(passwordAccount(dir))).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(readFileSync(join(dir, "signing.json"), "utf8")).not.toContain(
      secrets.map.get(passwordAccount(dir)) as string,
    );

    const a = program(root, "a", "0");
    const b = program(root, "b", "1");
    const o = { dir, secrets, identifier: "local.pompom.test", runtime: true };
    await signCode(a, first, o);
    // Locked in between, as after a restart: signing unlocks it again with no window.
    execFileSync("/usr/bin/security", ["lock-keychain", (first as { keychain: string }).keychain]);
    await signCode(b, first, o);
    const wanted = designatedRequirement("local.pompom.test", first);
    expect(requirementOf(a)).toBe(wanted);
    expect(requirementOf(b)).toBe(wanted);
    // b meets a's requirement, so macOS keeps a permission across the rebuild.
    execFileSync("/usr/bin/codesign", ["--verify", `-R=${requirementOf(a)}`, b]);
    expect(details(b)).toMatch(/flags=0x10000\(runtime\)/);
  }, 60_000);

  it("makes a new identity when the keychain or its password is lost", async () => {
    const secrets = memoryStore();
    const first = (await signingIdentity({ dir, secrets })) as Extract<
      Identity,
      { kind: "certificate" }
    >;
    secrets.map.delete(passwordAccount(dir));
    const second = await signingIdentity({ dir, secrets });
    expect(second.kind).toBe("certificate");
    expect((second as typeof first).sha1).not.toBe(first.sha1);
    rmSync(second.kind === "certificate" ? second.keychain : "", { force: true });
    const third = await signingIdentity({ dir, secrets });
    expect(third.kind).toBe("certificate");
    expect((third as typeof first).sha1).not.toBe((second as typeof first).sha1);
  }, 60_000);

  it("signs ad hoc, with the reason, when the identity cannot be made", async () => {
    const secrets = memoryStore();
    const id = await signingIdentity({ dir, secrets, security: "/usr/bin/false" });
    expect(id.kind).toBe("adhoc");
    expect(() => designatedRequirement("local.pompom.test", id)).toThrow();
    const a = program(root, "a", "0");
    await signCode(a, id, { dir, secrets, identifier: "local.pompom.test" });
    expect(details(a)).toContain("Signature=adhoc");
  }, 60_000);

  it("a refusing secret store gives ad hoc, never a keychain without its password", async () => {
    const secrets = memoryStore();
    secrets.set = async () => {
      throw new Error("The Keychain is locked.");
    };
    const id = await signingIdentity({ dir, secrets });
    expect(id).toEqual({ kind: "adhoc", reason: "The Keychain is locked." });
    expect(() =>
      statSync(join(dir, "home", "Library", "Keychains", "pompom-signing.keychain-db")),
    ).toThrow();
  });

  it("a passing failure removes nothing: the same identity once the store or keychain answers", async () => {
    const secrets = memoryStore();
    const first = await signingIdentity({ dir, secrets });
    expect(first.kind).toBe("certificate");
    const record = readFileSync(join(dir, "signing.json"), "utf8");
    // The secret store not answering (locked, over SSH).
    const get = secrets.get;
    secrets.get = async () => {
      throw new Error("The Keychain is locked.");
    };
    expect(await signingIdentity({ dir, secrets })).toMatchObject({
      kind: "adhoc",
      unavailable: true,
    });
    secrets.get = get;
    // `security` failing to unlock, or to answer find-identity.
    const failing = join(root, "security-fails.sh");
    writeFileSync(failing, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(await signingIdentity({ dir, secrets, security: failing })).toMatchObject({
      kind: "adhoc",
      unavailable: true,
    });
    // The record there but unreadable just now: not taken as gone.
    chmodSync(join(dir, "signing.json"), 0o000);
    expect(await signingIdentity({ dir, secrets })).toMatchObject({
      kind: "adhoc",
      unavailable: true,
    });
    chmodSync(join(dir, "signing.json"), 0o600);
    expect(readFileSync(join(dir, "signing.json"), "utf8")).toBe(record);
    expect(await signingIdentity({ dir, secrets })).toEqual(first);
  }, 60_000);

  it("keeps one password per machine folder, so another POMPOM_HOME never writes over this one", async () => {
    const secrets = memoryStore();
    const other = join(root, "other", "signing");
    expect(passwordAccount(other)).not.toBe(passwordAccount(dir));
    const a = await signingIdentity({ dir, secrets });
    await signingIdentity({ dir: other, secrets });
    // This folder's identity is still usable: its password was not replaced.
    expect(await signingIdentity({ dir, secrets })).toEqual(a);
    expect(passwordAccount(dir)).toMatch(/^signing-keychain-[0-9a-f]{12}$/);
  }, 60_000);

  it("sweeps a key folder left by a make cut short", async () => {
    const secrets = memoryStore();
    mkdirSync(join(dir, ".key-left"), { recursive: true });
    writeFileSync(join(dir, ".key-left", "key.pem"), "a key");
    await signingIdentity({ dir, secrets });
    expect(existsSync(join(dir, ".key-left"))).toBe(false);
  }, 60_000);

  it("removal takes the keychain, the record and the password", async () => {
    const secrets = memoryStore();
    await signingIdentity({ dir, secrets });
    await removeSigningIdentity({ dir, secrets });
    expect(secrets.map.has(passwordAccount(dir))).toBe(false);
    expect(() => statSync(join(dir, "home"))).toThrow();
    expect(() => statSync(join(dir, "signing.json"))).toThrow();
  }, 60_000);
});
