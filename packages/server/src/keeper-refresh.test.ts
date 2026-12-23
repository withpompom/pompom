// The keeper is brought up to date only by a server its login service started, after serving for a
// while (docs/update-resilience-plan.md, 1.11).

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Keychain, platform } from "@pompom/core";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const keychain = { get: async () => null, set: async () => {}, delete: async () => false };
const started: Parameters<typeof closeAndWait>[0][] = [];
const work = mkdtempSync(join(tmpdir(), "pompom-keeper-test-"));

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  for (const server of started) await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

describe("the keeper brought up to date", () => {
  test.each([
    ["started by its login service", true, 1],
    ["started by hand", false, 0],
  ])(
    "a server %s",
    async (name, byService, calls) => {
      const refresh = vi.spyOn(platform().service, "refreshKeeper").mockReturnValue(false);
      const vault = join(work, `vault-${byService}`);
      cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
      const server = await startServer({
        vault,
        cacheDir: join(work, `cache-${byService}`),
        port: 0,
        cliOverLoopback: true,
        byService,
        keeperAfterMs: 1,
        keychain: keychain as unknown as Keychain,
        spawnBrowser: () => {},
      });
      try {
        await new Promise((r) => setTimeout(r, 100));
        expect(refresh, name).toHaveBeenCalledTimes(calls);
      } finally {
        started.push(server);
        await closeAndWait(server);
      }
    },
    30_000,
  );
});
