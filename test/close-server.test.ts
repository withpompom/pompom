import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { closeAndWait } from "./close-server.ts";

it("waits for close, then worker exits, before the folder can be removed or reused", async () => {
  const close = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<void>();
  const server = { close: () => close.promise, workersExited: vi.fn(() => exited.promise) };
  const reuse = vi.fn();
  const waiting = closeAndWait(server).then(reuse);
  await Promise.resolve();
  expect(server.workersExited).not.toHaveBeenCalled();
  close.resolve();
  await Promise.resolve();
  expect(server.workersExited).toHaveBeenCalledOnce();
  expect(reuse).not.toHaveBeenCalled();
  exited.resolve();
  await waiting;
  expect(reuse).toHaveBeenCalledOnce();
});

it.each(["close", "workersExited"] as const)(
  "keeps the folder and forbids reuse if %s fails",
  async (step) => {
    const folder = mkdtempSync(join(tmpdir(), "pompom-close-server-"));
    const server = { close: async () => {}, workersExited: async () => {} };
    server[step] = async () => {
      throw new Error("a worker did not exit; the cache was left as it is");
    };
    const reuse = vi.fn();
    try {
      await expect(
        closeAndWait(server).then(() => {
          rmSync(folder, { recursive: true, force: true });
          reuse();
        }),
      ).rejects.toThrow("a worker did not exit; the cache was left as it is");
      expect(existsSync(folder)).toBe(true);
      expect(reuse).not.toHaveBeenCalled();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
