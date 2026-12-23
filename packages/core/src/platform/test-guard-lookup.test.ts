import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { machineDir } from "../commands/config.ts";
import { grantsDir } from "../privacy/grants.ts";
import { cacheDirFor } from "../search/cache.ts";

// Every read of the machine folder, a cache or a grant passes the guard, and asking the system for
// the account is slow on Windows: pages there took about 200 ms more, and a clean-up met a git
// still running (Stream C's Windows runs, 12 December 2026).
const asked = vi.hoisted(() => ({ times: 0 }));
vi.mock("node:os", async (actual) => {
  const os = await actual<typeof import("node:os")>();
  return {
    ...os,
    userInfo: ((...a: Parameters<typeof os.userInfo>) => {
      asked.times++;
      return os.userInfo(...a);
    }) as typeof os.userInfo,
  };
});

beforeEach(() => {
  asked.times = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it("an installed copy never asks for the account to check a folder it was given", () => {
  const given = process.env.POMPOM_HOME as string;
  vi.stubEnv("VITEST", "false");
  vi.stubEnv("POMPOM_TEST_GUARD", "0");
  expect(machineDir()).toBe(given);
  expect(cacheDirFor("/some/vault", { cacheDir: join(given, "c") })).toBe(join(given, "c"));
  cacheDirFor("/some/vault");
  expect(asked.times).toBe(0);
});

it("under tests it is asked once, however many folders are checked", () => {
  for (let i = 0; i < 20; i++) {
    machineDir();
    cacheDirFor("/some/vault");
    grantsDir();
  }
  expect(asked.times).toBeLessThanOrEqual(1);
});
