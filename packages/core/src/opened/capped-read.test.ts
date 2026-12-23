// Security review S7 a (28 November 2026): no read of a file
// opened from outside the vault is whole. Each is capped at its limit + 1 bytes, so a file over
// the limit, or grown past it since its size was looked at, never lands whole in the server's
// memory. The moments are reached through node:fs: short reads, a file growing while it is read,
// and every whole-file read of the opened note watched for.
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({
  read: undefined as ((n: number) => number) | undefined,
  afterRead: undefined as (() => void) | undefined,
  opened: new Map<number, string>(),
  whole: [] as string[],
  asked: 0,
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const openSync = ((p: Parameters<typeof fs.openSync>[0], ...rest: unknown[]) => {
    const fd = (fs.openSync as (...a: unknown[]) => number)(p, ...rest);
    hook.opened.set(fd, String(p));
    return fd;
  }) as typeof fs.openSync;
  const readFileSync = ((p: unknown, ...rest: unknown[]) => {
    if (typeof p === "number") hook.whole.push(hook.opened.get(p) ?? "?");
    return (fs.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readFileSync;
  const readSync = ((
    fd: number,
    buf: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ) => {
    const len = hook.read ? hook.read(length) : length;
    hook.asked += len;
    const n = fs.readSync(fd, buf, offset, len, position);
    hook.afterRead?.();
    return n;
  }) as typeof fs.readSync;
  const over = { openSync, readFileSync, readSync };
  return { ...fs, ...over, default: { ...fs, ...over } };
});

const { readReached } = await import("./reach.ts");
const { EarlierSaves } = await import("./earlier.ts");
const { readOpened, saveOpened } = await import("./writer.ts");

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-capped-")));
  hook.whole = [];
  hook.asked = 0;
});
afterEach(() => {
  hook.read = hook.afterRead = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("capped reads of opened files", () => {
  it("reads in order through short reads and a file growing, never asking past limit + 1", () => {
    const p = join(dir, "Grows.md");
    const start = Buffer.from(Array.from({ length: 1000 }, (_, i) => 97 + (i % 26)));
    const more = Buffer.from(Array.from({ length: 5000 }, (_, i) => 65 + (i % 26)));
    writeFileSync(p, start);
    let grown = false;
    hook.read = (n) => Math.min(n, 7);
    hook.afterRead = () => {
      if (!grown) appendFileSync(p, more);
      grown = true;
    };
    const got = readReached(p, 3000);
    expect(got.length).toBe(3001);
    expect(got.equals(Buffer.concat([start, more]).subarray(0, 3001))).toBe(true);
    expect(hook.asked).toBeLessThanOrEqual(3001);
    expect(hook.whole).toEqual([]);
  });

  it("opens and saves a note without reading it whole anywhere", () => {
    const p = join(dir, "Note.md");
    writeFileSync(p, "first\n");
    const earlier = new EarlierSaves(join(dir, "cache"));
    saveOpened(p, Buffer.from("second\n"), readOpened(p).hash, { earlier });
    expect(readOpened(p).text).toBe("second\n");
    // Pompom's own kept versions may be read whole (checked by size first); the note never is.
    expect(hook.whole.filter((w) => basename(w).includes("Note"))).toEqual([]);
  });
});
