import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const reading = vi.hoisted(() => ({ ended: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readSync: (...args: Parameters<typeof fs.readSync>) =>
      reading.ended ? 0 : fs.readSync(...args),
  };
});

import { listFolder, readListed, type SourceFile } from "./source.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-source-"));
});
afterEach(() => {
  reading.ended = false;
  rmSync(dir, { recursive: true, force: true });
});

it("refuses an early end instead of returning zero-filled words", () => {
  writeFileSync(join(dir, "Note.md"), "The user's words\n");
  const listing = listFolder(dir);
  reading.ended = true;
  expect(() => readListed(listing, listing.files[0] as never)).toThrow(/ends early/);
});

it.each([false, true])(
  "refuses a listed CSV edited in place with the same size (read before edit: %s)",
  (readFirst) => {
    const path = join(dir, "Tasks.csv");
    const before = "Name,Status\nPlan,Open\n";
    const time = new Date("2026-01-01T00:00:00Z");
    writeFileSync(path, before);
    utimesSync(path, time, time);
    const listing = listFolder(dir);
    const file = listing.files[0] as SourceFile;
    if (readFirst) expect(readListed(listing, file).toString()).toBe(before);
    writeFileSync(path, "Name,Status\nPlan,Done\n");
    const later = new Date("2026-01-02T00:00:00Z");
    utimesSync(path, later, later);
    expect(statSync(path)).toMatchObject({ ino: file.ino, dev: file.dev, size: file.size });
    expect(() => readListed(listing, file)).toThrow(/changed since/);
  },
);

it("refuses a listed CSV whose size changed even when its modification time is restored", () => {
  const path = join(dir, "Tasks.csv");
  const time = new Date("2026-01-01T00:00:00Z");
  writeFileSync(path, "Name\nPlan\n");
  utimesSync(path, time, time);
  const listing = listFolder(dir);
  const file = listing.files[0] as SourceFile;
  writeFileSync(path, "Name\nPlan\nAnother plan\n");
  utimesSync(path, time, time);
  expect(statSync(path)).toMatchObject({ ino: file.ino, dev: file.dev, mtimeMs: file.mtimeMs });
  expect(() => readListed(listing, file)).toThrow(/changed since/);
});
