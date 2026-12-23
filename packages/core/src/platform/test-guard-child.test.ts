import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { Keychain, NoTestKeychain } from "../secrets/keychain.ts";
import * as launchd from "../service/launchd.ts";
import * as systemd from "../service/systemd.ts";
import { macTrust } from "./trust.ts";

// No real program runs from this file, whatever the guards say: a guard that lets a call through
// meets this stand-in and the test fails, instead of the real Keychain, trust or launchd answering.
vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  const refuse = () => {
    throw new Error("a real program was started");
  };
  return { ...real, default: real, spawn: refuse, execFile: refuse, execFileSync: refuse };
});

// A test's child that clears VITEST to act as a real one keeps POMPOM_TEST_GUARD=1 (test/setup.ts).
// Until 4 December 2026 the folder guards held for it but the Keychain, the trust store and launchd
// were guarded by VITEST alone (fresh-eyes review of d-test-real-folders, finding 2).
const vitest = process.env.VITEST;
beforeEach(() => {
  expect(process.env.POMPOM_TEST_GUARD).toBe("1");
  process.env.VITEST = "";
});
afterEach(() => {
  process.env.VITEST = vitest;
});

it("a child with VITEST cleared still never reaches the real Keychain", async () => {
  await expect(new Keychain().get("anthropic")).rejects.toBeInstanceOf(NoTestKeychain);
});

it("nor the real trust store", async () => {
  await expect(macTrust.add({ file: "/nowhere.pem", fingerprint: "00" }, {})).rejects.toThrow(
    /Tests must give a stand-in/,
  );
});

it("nor the real launchd or systemd", async () => {
  await expect(launchd.serviceStatus({ vault: "/v" })).rejects.toThrow(
    /Tests must give their own launchctl/,
  );
  await expect(systemd.serviceStatus({ vault: "/v" })).rejects.toThrow(
    /Tests must give their own systemctl/,
  );
});

it("launchd's agents folder is refused before anything is made there, not only at launchctl", async () => {
  process.env.VITEST = vitest;
  // A machine folder that cannot be made: an install that got past the agents folder stops here,
  // before any file is written into the real ~/Library/LaunchAgents (pre-existing finding 5).
  const file = join(mkdtempSync(join(tmpdir(), "pompom-guard-")), "file");
  writeFileSync(file, "");
  vi.stubEnv("POMPOM_HOME", join(file, "machine"));
  try {
    await expect(
      launchd.installService({ vault: "/v", launchctl: "/nowhere/launchctl", program: ["x"] }),
    ).rejects.toThrow(/Tests must give their own launchctl and agents folder/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("init with no folder never falls back to the real ~/Pompom (pre-existing finding 5)", async () => {
  process.env.VITEST = vitest;
  // HOME is this account's own here, as in any test that does not move it. The question is the
  // last step before the fallback folder would be looked at; reaching it means nothing refused.
  const ctx = new Context({
    cacheDir: mkdtempSync(join(tmpdir(), "pompom-guard-cache-")),
    shell: {
      startServer: () => Promise.reject(new Error("never")),
      selfCommand: () => ["/usr/local/bin/node", "/opt/pompom/main.js"],
      untilStopped: () => Promise.resolve(),
      ask: async () => {
        throw new Error("asked, with the real ~/Pompom as the answer given");
      },
    },
  });
  try {
    await expect(init.run(ctx, init.input.parse({ service: false, open: false }))).rejects.toThrow(
      /real home/,
    );
  } finally {
    ctx.close();
  }
});
