// Codex's finding 7: a write that takes several calls is finished, never taken for a whole save.
// writeSync here writes at most three bytes a call, as a disk may.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const writeSync = (fd: number, buf: Buffer, off = 0, len = buf.length - off, pos?: number) =>
    fs.writeSync(fd, buf, off, Math.min(3, len), pos);
  return { ...fs, default: { ...fs, writeSync }, writeSync };
});

const { EarlierSaves } = await import("./earlier.ts");
const { createOpened, readOpened, saveOpened } = await import("./writer.ts");

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-short-")));
  mkdirSync(join(dir, "files"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("short writes", () => {
  it("a save, its earlier version and a new file are written whole", () => {
    const p = join(dir, "files", "a.md");
    const first = "The first version, long enough to need many calls.\n";
    writeFileSync(p, first);
    const earlier = new EarlierSaves(join(dir, "cache"));
    const o = readOpened(p);
    const next = "The second version, also longer than three bytes.\n";
    saveOpened(p, Buffer.from(next), o.hash, { earlier });
    expect(readFileSync(p, "utf8")).toBe(next);
    const [v] = earlier.list(p);
    expect(v?.size).toBe(Buffer.byteLength(first));
    expect(earlier.bytes(p, v?.id ?? "")?.toString()).toBe(first);
    const q = join(dir, "files", "New.md");
    createOpened(q, Buffer.from("A new file written three bytes at a time.\n"));
    expect(readFileSync(q, "utf8")).toBe("A new file written three bytes at a time.\n");
  });
});
