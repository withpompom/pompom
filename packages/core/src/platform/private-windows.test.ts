import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { othersAllowed, readAccessLists } = vi.hoisted(() => ({
  readAccessLists: vi.fn<(paths: readonly string[]) => void>(),
  othersAllowed: vi.fn<(path: string) => string | null>(),
}));
vi.mock("./platform.ts", () => ({
  platform: () => ({ othersAllowed, readAccessLists, othersMayChange: () => null }),
}));
let privacy: typeof import("./private.ts");
let dir: string;
beforeAll(async () => {
  // Run the access-list branch with an injected platform, never Windows' real account or ACLs.
  vi.stubGlobal("process", { ...process, getuid: undefined });
  // On Windows test/setup.ts loads the platform layer before this file's mock is in place, which
  // keeps the real private.ts (and its real platform) in the module cache: start afresh so the mock
  // is the one used (Windows CI 41877444024).
  vi.resetModules();
  privacy = await import("./private.ts");
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-private-windows-"));
  readAccessLists.mockReset();
  othersAllowed.mockReset().mockImplementation((path) => (existsSync(path) ? null : "unreadable"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("private files on the Windows branch", () => {
  it("refuses a restored database whose own access list allows others in", () => {
    const file = join(dir, "records.db");
    writeFileSync(file, "kept records");
    othersAllowed.mockImplementation((path) => (path === file ? "Users: Read" : null));
    expect(() => privacy.privateDatabase(file)).toThrow("Users: Read");
    expect(privacy.checkPrivateTree(dir).refused).toEqual([
      { path: file, why: "has an access list that lets Users: Read in" },
    ]);
  });

  it("does not ask for an access list on absent SQLite sidecars", () => {
    const file = join(dir, "records.db");
    expect(privacy.privateDatabase(file)).toBe(file);
    expect(existsSync(file)).toBe(true);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      expect(othersAllowed).not.toHaveBeenCalledWith(file + suffix);
      expect(() => privacy.checkPrivate(file + suffix)).toThrow(
        expect.objectContaining({ code: "ENOENT" }),
      );
    }
  });

  it("takes a SQLite side file gone while its list was read for missing, not refused", () => {
    // A friend's Windows 11 (5 November 2026): the graph's -wal went as its last connection closed,
    // while PowerShell read its list, and the Graph stayed empty with a refusal.
    const file = join(dir, "graph.sqlite");
    writeFileSync(file, "");
    writeFileSync(`${file}-wal`, "");
    othersAllowed.mockImplementation((path) => {
      if (!path.endsWith("-wal")) return null;
      rmSync(path);
      return "someone (its access list could not be read)";
    });
    expect(privacy.privateDatabase(file)).toBe(file);
    // One still there with that answer is refused, as before.
    writeFileSync(`${file}-wal`, "");
    othersAllowed.mockImplementation((path) =>
      path.endsWith("-wal") ? "someone (its access list could not be read)" : null,
    );
    expect(() => privacy.privateDatabase(file)).toThrow(/could not be read/);
  });

  it("reports access lists on nested children as well as the root", () => {
    mkdirSync(join(dir, "nested"));
    const file = join(dir, "nested", "server.json");
    writeFileSync(file, "kept");
    othersAllowed.mockImplementation((path) => (path === file ? "Everyone: Read" : null));
    expect(privacy.checkPrivateTree(dir).refused).toEqual([
      { path: file, why: "has an access list that lets Everyone: Read in" },
    ]);
  });

  it("has every list under the folder read together before the first file is asked about", () => {
    mkdirSync(join(dir, "nested"));
    const files = [join(dir, "nested", "a.jpg"), join(dir, "records.db")];
    for (const f of files) writeFileSync(f, "kept");
    const elsewhere = mkdtempSync(join(tmpdir(), "pompom-private-elsewhere-"));
    try {
      writeFileSync(join(elsewhere, "theirs"), "x");
      symlinkSync(elsewhere, join(dir, "link"), "junction");
      let asked: string[] = [];
      readAccessLists.mockImplementation(() => {
        asked = othersAllowed.mock.calls.map(([p]) => p);
      });
      const { refused } = privacy.checkPrivateTree(dir);
      expect(readAccessLists).toHaveBeenCalledTimes(1);
      // A link is refused as before, and neither it nor what it leads to is read.
      expect([...(readAccessLists.mock.calls[0]?.[0] ?? [])].sort()).toEqual(
        [join(dir, "nested"), ...files].sort(),
      );
      expect(refused).toEqual([{ path: join(dir, "link"), why: "is a link to somewhere else" }]);
      expect(asked).toEqual([dir]);
      for (const f of files) expect(othersAllowed).toHaveBeenCalledWith(f);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
