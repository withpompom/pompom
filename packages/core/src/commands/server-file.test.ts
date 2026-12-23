import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { processExists, recordedServer } from "./server-file.ts";

const eperm = () =>
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });

afterEach(() => {
  vi.restoreAllMocks();
});

it("counts this process as existing, and a number nobody has as gone", () => {
  expect(processExists(process.pid)).toBe(true);
  expect(processExists(2 ** 30)).toBe(false);
  expect(processExists(2 ** 30, "win32")).toBe(false);
});

it("counts a process it may not signal as existing on Windows only (another logon session), never elsewhere", () => {
  eperm();
  expect(processExists(4242, "win32")).toBe(true);
  expect(processExists(4242, "darwin")).toBe(false);
  expect(processExists(4242, "linux")).toBe(false);
  expect(processExists(4242, "strict")).toBe(false);
});

it("finds a recorded server another session holds only when asked to (pompom stop on Windows)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-record-"));
  try {
    writeFileSync(
      join(dir, "server.json"),
      JSON.stringify({ pid: 4242, instance: "i1", vault: "/v", socket: "/s", port: 4747 }),
    );
    eperm();
    // Everywhere else a stale record whose number went to a protected process stays gone.
    expect(recordedServer(dir)).toBeUndefined();
    expect(recordedServer(dir, { otherSession: true, system: "win32" })?.pid).toBe(4242);
    expect(recordedServer(dir, { otherSession: true, system: "darwin" })).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});
