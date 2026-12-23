import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Keychain } from "./keychain.ts";

// A keychain file of the tests' own, never the user's login keychain.
const dir = mkdtempSync(join(tmpdir(), "pompom-keychain-"));
const file = join(dir, "test.keychain-db");
const mac = process.platform === "darwin";

beforeAll(() => {
  if (!mac) return;
  spawnSync("/usr/bin/security", ["create-keychain", "-p", "test", file]);
  spawnSync("/usr/bin/security", ["unlock-keychain", "-p", "test", file]);
  // No lock after five idle minutes or on sleep: a locked test keychain asks for its password in a dialog.
  spawnSync("/usr/bin/security", ["set-keychain-settings", file]);
});
afterAll(() => {
  if (mac) spawnSync("/usr/bin/security", ["delete-keychain", file]);
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!mac)("the Keychain", () => {
  const keychain = () => new Keychain({ keychain: file, service: "PompomTest" });

  it("stores, reads, replaces and removes a secret", async () => {
    const k = keychain();
    expect(await k.get("model-key")).toBeNull();
    await k.set("model-key", "sk-ant-first");
    expect(await k.get("model-key")).toBe("sk-ant-first");
    await k.set("model-key", "sk-ant-second");
    expect(await k.get("model-key")).toBe("sk-ant-second");
    expect(await k.delete("model-key")).toBe(true);
    expect(await k.get("model-key")).toBeNull();
    expect(await k.delete("model-key")).toBe(false);
  });

  it("keeps any characters and bytes exactly", async () => {
    const k = keychain();
    const odd = 'spaces, "quotes", \\back\\slashes, a\nnewline, 中文 and -w -U';
    await k.set("odd", odd);
    expect(await k.get("odd")).toBe(odd);
    const bytes = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37) % 256));
    await k.set("bytes", bytes);
    expect((await k.getBytes("bytes"))?.equals(bytes)).toBe(true);
  });

  it("never puts the secret in a process's arguments", async () => {
    // The tool is started with its input as the only way in: a stand-in records its arguments.
    const seen = join(dir, "args");
    const fake = join(dir, "fake-security.sh");
    const { writeFileSync, readFileSync, chmodSync } = await import("node:fs");
    writeFileSync(fake, `#!/bin/sh\necho "$@" > "${seen}"\ncat > /dev/null\n`);
    chmodSync(fake, 0o755);
    await new Keychain({ keychain: file, program: fake }).set("model-key", "sk-ant-secret");
    expect(readFileSync(seen, "utf8").trim()).toBe("-i");
  });

  it("refuses names that could break the command they are part of", async () => {
    const k = keychain();
    await expect(k.set("two words", "x")).rejects.toThrow(/account name/);
    expect(() => new Keychain({ keychain: "/tmp/has space.keychain-db" })).toThrow(/spaces/);
  });
});
