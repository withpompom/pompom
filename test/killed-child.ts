import type { SpawnSyncReturns } from "node:child_process";
import { expect } from "vitest";

export function expectKilled(result: SpawnSyncReturns<string>): void {
  expect(result.error, result.stderr).toBeUndefined();
  if (process.platform === "win32") {
    // Windows terminates the child with an exit code and does not report a Unix signal.
    expect(result.signal, result.stderr).toBeNull();
    expect(result.status, result.stderr).toBeTypeOf("number");
    expect(result.status, result.stderr).toBeGreaterThan(0);
  } else {
    expect(result.signal, result.stderr).toBe("SIGKILL");
  }
}
