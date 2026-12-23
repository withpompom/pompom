// The checked copy of the records made before moving to a new version.
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { copyRecordsChecked, Records } from "./records.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-copy-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("is one owner-only file that checks out, and only the last two are kept", async () => {
  new Records(dir).close();
  const made: string[] = [];
  for (const v of ["0.1.0", "0.1.1", "0.2.0"]) {
    made.push(await copyRecordsChecked(dir, v));
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(readdirSync(join(dir, "updates")).sort()).toEqual(
    made
      .slice(1)
      .map((p) => basename(p))
      .sort(),
  );
  if (process.getuid) expect(statSync(made[2] as string).mode & 0o777).toBe(0o600);
  await expect(copyRecordsChecked(dir, "../x")).rejects.toThrow(/Not a name/);
});

it("holds what the records held, while the server's own connection is open and writing", async () => {
  const live = new Records(dir);
  try {
    for (let i = 0; i < 200; i++) live.guestCall(i, "client", "search", "ok");
    const copy = await copyRecordsChecked(dir, "0.1.0");
    live.guestCall(999, "client", "search", "after");
    const db = new Database(copy, { readonly: true });
    expect((db.prepare("select count(*) as n from guest_calls").get() as { n: number }).n).toBe(
      200,
    );
    db.close();
  } finally {
    live.close();
  }
});

it("leaves nothing behind when the copy cannot be made", async () => {
  await expect(copyRecordsChecked(join(dir, "no-records-here"), "0.1.0")).rejects.toThrow();
  expect(readdirSync(join(dir, "no-records-here", "updates"))).toEqual([]);
});
