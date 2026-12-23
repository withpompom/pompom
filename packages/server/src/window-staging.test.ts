// The Dock app's staging folder (docs/dock-steps4-6-plan.md, 4.2): room reserved before a byte is
// written, within its limits; a file taken only when its length and SHA-256 match what the copy said;
// cleaning by reservations, never by age. In a temporary folder only.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STAGE_LIMIT } from "@pompom/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  MOST_STAGED,
  MOST_STAGED_BYTES,
  MOST_SWEPT,
  STAGE_HOLD_MS,
  STAGING_FOLDER,
  WindowStaging,
} from "./window-staging.ts";

const posix = process.platform !== "win32";
let root: string;
let dir: string;
let logged: string[];
let now: number;
let staging: WindowStaging;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pompom-staging-"));
  dir = join(root, STAGING_FOLDER);
  logged = [];
  now = 1_000_000;
  staging = new WindowStaging({ dir, log: (m) => logged.push(m), now: () => now });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
/** Room reserved and the file written as the copy writes it. */
function staged(
  bytes: Buffer | string,
  generation = 1,
  source?: { path: string; held: string; dev: number; ino: number },
) {
  const got = staging.reserve(generation, Buffer.byteLength(bytes), "a.pdf", source);
  if (!("id" in got)) throw new Error(`refused ${got.refused}`);
  writeFileSync(join(dir, got.id), bytes, { mode: 0o600 });
  return { id: got.id, length: Buffer.byteLength(bytes), sha256: sha(bytes) };
}

describe("the staging folder", () => {
  test.skipIf(!posix)("is made this user's only, and cleared of what no reservation holds", () => {
    mkdirSync(dir, { mode: 0o755 });
    writeFileSync(join(dir, "left-by-an-old-server"), "x");
    mkdirSync(join(dir, "a-folder"));
    expect(staging.prepare()).toBe(true);
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir)).toEqual([]);
  });

  test.skipIf(!posix)(
    "a clean-up never recurses, and removes at most MOST_SWEPT names a pass",
    () => {
      staging.prepare();
      mkdirSync(join(dir, "full"));
      writeFileSync(join(dir, "full", "inside"), "x");
      for (let i = 0; i < MOST_SWEPT + 10; i++) writeFileSync(join(dir, `n${i}`), "x");
      staging.sweep();
      // A folder with something in it stays whole; of the rest, the pass's share went.
      expect(existsSync(join(dir, "full", "inside"))).toBe(true);
      // (The full folder counts toward the pass's names when it comes first.)
      expect(readdirSync(dir).length).toBeGreaterThanOrEqual(11);
      expect(readdirSync(dir).length).toBeLessThanOrEqual(12);
      staging.sweep();
      expect(readdirSync(dir)).toEqual(["full"]);
    },
  );

  test.skipIf(!posix)("a link in its place is refused, and so is every ask for room", () => {
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "keep"), "x");
    symlinkSync(elsewhere, dir);
    expect(staging.prepare()).toBe(false);
    expect(staging.reserve(1, 10, "a.pdf")).toEqual({ refused: "no-folder" });
    // Nothing behind the link was removed, then or by a later clean-up (Codex, 4.2).
    staging.sweep();
    expect(existsSync(join(elsewhere, "keep"))).toBe(true);
  });

  test.skipIf(!posix)(
    "a folder replaced after it was made stops staging; nothing behind it is cleaned or read",
    async () => {
      expect(staging.prepare()).toBe(true);
      const f = staged("abc");
      const elsewhere = join(root, "elsewhere");
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, "keep"), "x");
      writeFileSync(join(elsewhere, f.id), "abc");
      rmSync(dir, { recursive: true });
      symlinkSync(elsewhere, dir);
      staging.sweep();
      expect(await staging.take(1, f)).toEqual({ refused: "no-reservation" });
      expect(staging.reserve(1, 1, "a.txt")).toEqual({ refused: "no-folder" });
      staging.endGeneration(1);
      expect(readdirSync(elsewhere).sort()).toEqual([f.id, "keep"].sort());
      expect(logged.join("\n")).toContain("staging folder was replaced");
    },
  );

  test("room is reserved within 8 files and 100 MB, and a file over 25 MB is refused", () => {
    staging.prepare();
    expect(staging.reserve(1, STAGE_LIMIT + 1, "big.pdf")).toEqual({ refused: "too-large" });
    const ids = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const got = staging.reserve(1, STAGE_LIMIT, "a.pdf");
      expect(got).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/) });
      if ("id" in got) ids.add(got.id);
    }
    expect(ids.size).toBe(4);
    expect(4 * STAGE_LIMIT).toBe(MOST_STAGED_BYTES);
    // A fifth file, however small, does not fit the bytes.
    expect(staging.reserve(1, 1, "a.pdf")).toEqual({ refused: "busy" });
    // Past their time, reservations end and room comes back; small files fit up to the count.
    now += STAGE_HOLD_MS + 1;
    for (let i = 0; i < MOST_STAGED; i++)
      expect(staging.reserve(1, 1, "a.png")).toHaveProperty("id");
    expect(staging.reserve(1, 0, "a.png")).toEqual({ refused: "busy" });
    now += STAGE_HOLD_MS + 1;
    expect(staging.reserve(1, 1, "a.png")).toHaveProperty("id");
    expect(staging.held).toBe(1);
  });

  test("a file whose length and digest match is taken and removed; the reservation ends", async () => {
    staging.prepare();
    const f = staged("%PDF-1.7 hello");
    const got = await staging.take(1, f);
    expect(got).toEqual({ bytes: Buffer.from("%PDF-1.7 hello"), name: "a.pdf" });
    expect(readdirSync(dir)).toEqual([]);
    expect(staging.held).toBe(0);
    // Told twice, the second finds no reservation.
    expect(await staging.take(1, f)).toEqual({ refused: "no-reservation" });
    // Where the copy said it lies is kept with the reservation, for core to judge (never opened).
    const source = {
      path: "/Users/x/Private/a.pdf",
      held: "/Users/x/Private/a.pdf",
      dev: 16777232,
      ino: 9,
    };
    expect(await staging.take(1, staged("%PDF-1.7 there", 1, source))).toEqual({
      bytes: Buffer.from("%PDF-1.7 there"),
      name: "a.pdf",
      source,
    });
  });

  test("a file changed after the copy wrote it is refused, whatever its name or permissions", async () => {
    staging.prepare();
    const f = staged("%PDF-1.7 hello");
    writeFileSync(join(dir, f.id), "%PDF-1.7 HELLO");
    expect(await staging.take(1, f)).toEqual({ refused: "changed" });
    expect(logged).toContain("A file from the Dock app changed before Pompom could take it.");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("an id that is not one, or holds no reservation of this copy, is refused", async () => {
    staging.prepare();
    const f = staged("abc");
    expect(await staging.take(1, { ...f, id: "../../etc/passwd" })).toEqual({
      refused: "no-reservation",
    });
    expect(await staging.take(2, f)).toEqual({ refused: "no-reservation" });
    expect(await staging.take(1, { ...f, id: "0".repeat(32) })).toEqual({
      refused: "no-reservation",
    });
    now += STAGE_HOLD_MS + 1;
    expect(await staging.take(1, f)).toEqual({ refused: "no-reservation" });
  });

  test("a file over its reservation is refused, read no further than one byte past it", async () => {
    staging.prepare();
    const got = staging.reserve(1, 3, "a.txt");
    if (!("id" in got)) throw new Error("refused");
    writeFileSync(join(dir, got.id), "abcd");
    expect(await staging.take(1, { id: got.id, length: 3, sha256: sha("abc") })).toEqual({
      refused: "too-large",
    });
    expect(existsSync(join(dir, got.id))).toBe(false);
  });

  test.skipIf(!posix)(
    "a link, a hard link or a FIFO in a file's place is refused without blocking",
    async () => {
      staging.prepare();
      const outside = join(root, "secret");
      writeFileSync(outside, "abc");
      const a = staging.reserve(1, 3, "a.txt");
      const b = staging.reserve(1, 3, "b.txt");
      const c = staging.reserve(1, 3, "c.txt");
      if (!("id" in a && "id" in b && "id" in c)) throw new Error("refused");
      symlinkSync(outside, join(dir, a.id));
      linkSync(outside, join(dir, b.id));
      execFileSync("mkfifo", [join(dir, c.id)]);
      const f = { length: 3, sha256: sha("abc") };
      expect(await staging.take(1, { ...f, id: a.id })).toEqual({ refused: "not-a-file" });
      expect(await staging.take(1, { ...f, id: b.id })).toEqual({ refused: "not-a-file" });
      expect(await staging.take(1, { ...f, id: c.id })).toEqual({ refused: "not-a-file" });
      // The file the links named is untouched; the names in the folder are gone.
      expect(existsSync(outside)).toBe(true);
      expect(readdirSync(dir)).toEqual([]);
    },
  );

  test("a read that takes too long is refused", async () => {
    const slow = new WindowStaging({ dir, log: () => {}, takeMs: -1 });
    slow.prepare();
    const got = slow.reserve(1, 3, "a.txt");
    if (!("id" in got)) throw new Error("refused");
    writeFileSync(join(dir, got.id), "abc");
    expect(await slow.take(1, { id: got.id, length: 3, sha256: sha("abc") })).toEqual({
      refused: "slow",
    });
    // Removed once the read underneath has ended.
    for (let t = 0; t < 100 && readdirSync(dir).length > 0; t++)
      await new Promise((r) => setTimeout(r, 10));
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a file being taken is kept from clean-ups and still counted (Codex recheck)", async () => {
    staging.prepare();
    const f = staged("abc");
    const taking = staging.take(1, f);
    // A clean-up and a full share of reservations while the read is under way.
    staging.sweep();
    let more = 0;
    while ("id" in staging.reserve(1, 1, "b.txt")) more++;
    expect(more).toBe(MOST_STAGED - 1);
    expect(await taking).toEqual({ bytes: Buffer.from("abc"), name: "a.pdf" });
  });

  test.skipIf(!posix)("a name that cannot be removed never takes a later pass's share", () => {
    staging.prepare();
    for (let i = 0; i < MOST_SWEPT; i++) {
      mkdirSync(join(dir, `a${String(i).padStart(3, "0")}`));
      writeFileSync(join(dir, `a${String(i).padStart(3, "0")}`, "x"), "x");
    }
    writeFileSync(join(dir, "z-left"), "x");
    staging.sweep();
    staging.sweep();
    expect(existsSync(join(dir, "z-left"))).toBe(false);
  });

  test("cleaning follows the reservations: a file with a live one stays, others go", () => {
    staging.prepare();
    const f = staged("abc");
    writeFileSync(join(dir, "f".repeat(32)), "planted");
    staging.sweep();
    expect(readdirSync(dir)).toEqual([f.id]);
    // A copy giving a file up, or its generation ending, ends its reservations and files.
    staging.drop(2, f.id);
    expect(readdirSync(dir)).toEqual([f.id]);
    staging.drop(1, f.id);
    expect(readdirSync(dir)).toEqual([]);
    const g = staged("def", 3);
    staging.endGeneration(3);
    expect(existsSync(join(dir, g.id))).toBe(false);
    expect(staging.held).toBe(0);
  });
});
