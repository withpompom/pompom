import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { machineDir } from "../commands/config.ts";
import { cacheDirFor } from "../search/cache.ts";
import { hostMachineDir } from "./machine-dir.ts";
import { startingEnv, TestIsolationError } from "./test-guard.ts";

// A stand-in for the platform that is another system's side, with no machine folder of its own (as
// https/terminal.test.ts once was, and as tests that try Linux on a Mac are): the guard still knows
// this computer's real machine folder, from the host's own rule, and refuses it by any name
// (Codex's recheck, 4 December 2026: the guard had followed the stand-in, so a Linux side on a Mac
// protected Linux's folders and let the Mac's real one through).
vi.mock("./platform.ts", () => ({
  platform: () => ({ system: process.platform === "linux" ? "win32" : "linux" }),
}));

const saved = process.env.POMPOM_HOME;
afterEach(() => {
  process.env.POMPOM_HOME = saved;
});

const real = hostMachineDir(userInfo().homedir, {});

it("refuses this computer's real machine folder whatever system the test's stand-in says it is", () => {
  process.env.POMPOM_HOME = real;
  expect(() => machineDir()).toThrow(TestIsolationError);
  process.env.POMPOM_HOME = join(real, "inside");
  expect(() => machineDir()).toThrow(TestIsolationError);
});

it("refuses it as a vault's own cache folder too", () => {
  expect(() => cacheDirFor("/some/vault", { cacheDir: join(real, "vaults", "x") })).toThrow(
    TestIsolationError,
  );
});

it("keeps the runner's starting values when a test resets the modules after moving one", async () => {
  const before = startingEnv();
  const xdg = process.env.XDG_DATA_HOME;
  try {
    process.env.XDG_DATA_HOME = "/moved-by-a-test";
    vi.resetModules();
    const again = await import("./test-guard.ts");
    expect(again.startingEnv()).toBe(before);
    expect(again.startingEnv().XDG_DATA_HOME).not.toBe("/moved-by-a-test");
  } finally {
    if (xdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = xdg;
  }
});
