import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { Context } from "../commands/context.ts";
import { moveOptionsFor, trustOptionsFor } from "./terminal.ts";

const control = vi.hoisted(() => ({
  system: "linux" as string,
  ask: vi.fn(),
  record: { pid: 123, socket: "test.sock", vault: "/test", instance: "test", port: 4750 },
}));
vi.mock("../commands/server-file.ts", () => ({
  askServer: control.ask,
  recordedServer: () => control.record,
  socketPathFor: () => "test.sock",
  runningServers: async () => [],
}));
vi.mock("../platform/platform.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../platform/platform.ts")>();
  // The real machine folder's name, so the test guard can tell the real folder from the test's own.
  return {
    platform: () => ({
      system: control.system,
      hasDesktop: () => true,
      machineDir: real.platform().machineDir,
    }),
  };
});
afterEach(() => {
  control.system = "linux";
  vi.useRealTimers();
  control.ask.mockReset();
});

it("renews the server's hold through a long trust prompt and releases it on the same socket", async () => {
  vi.useFakeTimers();
  control.ask.mockResolvedValue({ status: 200, json: { token: "lease" } });
  const options = moveOptionsFor({
    options: {},
    vault: () => ({ root: "/test" }),
    cacheDir: () => "/cache",
    keychain: () => ({}),
    progress: () => {},
  } as unknown as Context);
  // The address said after the move names the running server's port.
  expect(options.port?.()).toBe(4750);
  expect(await options.holdRestart()).toBe(true);
  await vi.advanceTimersByTimeAsync(70_000);
  expect(control.ask).toHaveBeenCalledTimes(8);
  expect(control.ask).toHaveBeenLastCalledWith(
    "test.sock",
    "POST",
    "/control/https/hold",
    { token: "lease" },
    3000,
  );
  await options.releaseRestart();
  expect(control.ask).toHaveBeenLastCalledWith(
    "test.sock",
    "POST",
    "/control/https/release",
    { token: "lease" },
    3000,
  );
  const calls = control.ask.mock.calls.length;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(control.ask).toHaveBeenCalledTimes(calls);
});

it("on Windows records Windows' window in the machine folder, keeping a test's own options", () => {
  const was = process.env.POMPOM_HOME;
  process.env.POMPOM_HOME = "/machine";
  try {
    expect(trustOptionsFor("win32", undefined)).toEqual({
      trustOptions: { windowRecord: join("/machine", "https-window.json") },
    });
    expect(trustOptionsFor("win32", { powershell: "ps" })).toEqual({
      trustOptions: { windowRecord: join("/machine", "https-window.json"), powershell: "ps" },
    });
    expect(trustOptionsFor("darwin", undefined)).toEqual({});
    expect(trustOptionsFor("linux", { powershell: "ps" })).toEqual({
      trustOptions: { powershell: "ps" },
    });
  } finally {
    if (was === undefined) delete process.env.POMPOM_HOME;
    else process.env.POMPOM_HOME = was;
  }
});

it("on Windows tells the Firefox check which browser this open names (the Windows 11 test machine: --in firefox, Firefox running)", async () => {
  control.system = "win32";
  const named: (string | undefined)[] = [];
  const ctx = {
    options: {
      https: {
        firefoxOpen: async (b?: string) => {
          named.push(b);
          return false;
        },
      },
    },
    vault: () => ({ root: "/test" }),
    cacheDir: () => "/cache",
    keychain: () => ({}),
    progress: () => {},
  } as unknown as Context;
  await moveOptionsFor(ctx, { browser: "firefox" }).firefoxOpen?.();
  await moveOptionsFor(ctx).firefoxOpen?.();
  expect(named).toEqual(["firefox", undefined]);
});
