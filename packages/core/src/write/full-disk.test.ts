// Hunt W, lost words (docs/hunts-plan.md): a really full disk. The writer's own tests inject
// "no space" at one method at a time; here the vault, its history and Pompom's records all live on
// a small disk of the test's own that fills up for real while a note is saved again and again, so
// every write anywhere (the temporary file, the records, git's objects and refs) meets the full
// disk in whatever order the system gives. On a Mac the disk is an image made with hdiutil and
// attached under the test's temporary folder; it is never the Mac's own disk. Other systems skip
// it (a Linux tmpfs needs root).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { VaultHistory } from "../history/history.ts";
import { EarlierSaves } from "../opened/earlier.ts";
import { readOpened, saveOpened } from "../opened/writer.ts";
import { Vault } from "../vault/vault.ts";
import { Records, sha256 } from "./records.ts";
import { VaultWriter } from "./writer.ts";

const mac = process.platform === "darwin";
const dir = mkdtempSync(join(tmpdir(), "pompom-full-disk-"));
const image = join(dir, "disk.dmg");
const mount = join(dir, "disk");
let attached = false;

const hdiutil = (args: string[]) => spawnSync("/usr/bin/hdiutil", args, { encoding: "utf8" });
const hash = (s: string | Uint8Array) => sha256(typeof s === "string" ? Buffer.from(s) : s);

/** The files the test fills the disk with: removed by name after each test. */
const FILLERS = ["filler-1.bin", "filler-2.bin", "filler-a.bin"];
const emptyFillers = () => {
  for (const n of FILLERS) rmSync(join(mount, n), { force: true });
};

/** Take space on the disk, at most `bytes`: a file of the test's own grows until it has it or the disk is full. */
function eat(name: string, bytes: number): number {
  let fd: number;
  try {
    fd = openSync(join(mount, name), "a");
  } catch {
    // So full that not even a name can be made: nothing more to take.
    return 0;
  }
  let done = 0;
  try {
    for (const chunk of [1 << 20, 1 << 16, 1 << 12, 512]) {
      const buf = randomBytes(chunk);
      while (done + chunk <= bytes) {
        try {
          const n = writeSync(fd, buf);
          done += n;
          if (n < chunk) break;
        } catch {
          break;
        }
      }
    }
  } finally {
    closeSync(fd);
  }
  return done;
}

/**
 * Fill the disk so that about `room` bytes can still be written. Measured by filling it whole
 * first: the room a full disk reports (APFS keeps some back) is not room a file can have.
 */
function leave(name: string, room: number): void {
  const all = eat(name, Number.MAX_SAFE_INTEGER);
  rmSync(join(mount, name), { force: true });
  eat(name, Math.max(0, all - room));
}

/** A note's text that does not pack down: about `kb` thousand bytes of letters and digits. */
const body = (title: string, kb: number) =>
  `# ${title}\n\n${Array.from({ length: kb * 16 }, () => randomBytes(45).toString("base64")).join("\n")}\n`;

beforeAll(() => {
  if (!mac) return;
  const made = hdiutil([
    "create",
    "-size",
    "200m",
    "-fs",
    "APFS",
    "-volname",
    "PompomHuntW",
    "-quiet",
    image,
  ]);
  if (made.status !== 0) throw new Error(`hdiutil create: ${made.stderr}`);
  mkdirSync(mount);
  const on = hdiutil(["attach", image, "-mountpoint", mount, "-nobrowse", "-quiet"]);
  if (on.status !== 0) throw new Error(`hdiutil attach: ${on.stderr}`);
  attached = true;
}, 120_000);

afterAll(() => {
  // Detached and removed by their own full paths, nothing by a pattern.
  if (attached) hdiutil(["detach", mount, "-force", "-quiet"]);
  rmSync(dir, { recursive: true, force: true });
}, 120_000);

/** Every version that can be had back, by hash: the file, the recent saves, what waits, and history. */
function recoverable(root: string, cache: string, path: string): Set<string> {
  const have = new Set<string>();
  if (existsSync(join(root, path))) have.add(hash(readFileSync(join(root, path))));
  const records = new Records(cache);
  try {
    expect(records.db.pragma("integrity_check", { simple: true })).toBe("ok");
    for (const v of records.versions(path)) {
      if (!v.hash) continue;
      // Had back for real: the stored bytes read whole.
      expect(hash(records.blob(v.hash))).toBe(v.hash);
      have.add(v.hash);
    }
    for (const d of records.due()) if (d.hash) have.add(d.hash);
  } finally {
    records.close();
  }
  const git = (args: string[]) =>
    spawnSync("git", args, { cwd: root, encoding: "buffer", maxBuffer: 512 * 1024 * 1024 });
  const listed = git(["rev-list", "--all", "--objects"]).stdout.toString("utf8");
  for (const line of listed.split("\n")) {
    if (!line.endsWith(` ${path}`)) continue;
    const blob = git(["cat-file", "blob", line.slice(0, line.indexOf(" "))]);
    if (blob.status === 0) have.add(hash(blob.stdout));
  }
  return have;
}

describe.skipIf(!mac)("a really full disk", () => {
  afterEach(emptyFillers);

  it("the disk fills while a note is saved and checkpointed again and again: a save is whole or refused, and nothing said to be saved is lost", async () => {
    const root = join(mount, "one", "vault");
    const cache = join(mount, "one", "cache");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "pompom: 1\n");
    let current = body("Round start", 40);
    writeFileSync(join(root, "Note.md"), current);
    let writer = new VaultWriter(new Vault(root), cache);
    let history = new VaultHistory(root, cache, writer.records);
    expect((await history.open()).state).toBe("ready");
    await history.catchUp();
    // Most of the disk goes at once; the rest a little each round, until nothing is left. Room
    // for several saves first: each round takes about 0.4 MB on a Mac (the note, its git objects,
    // the records' WAL), and 1.5 MB let only two or three in, one fewer once a new records file
    // gives pages back as it goes (auto_vacuum, 22 November 2026).
    leave("filler-1.bin", 3_000_000);
    const saved: string[] = [hash(current)];
    const refused: string[] = [];
    for (let round = 0; round < 70; round++) {
      const next = body(`Round ${round}`, 40);
      try {
        const r = writer.write({
          path: "Note.md",
          content: next,
          expected: hash(current),
          author: "you",
          reason: "Edited",
        });
        expect(r.hash).toBe(hash(next));
        current = next;
        saved.push(r.hash);
      } catch (error) {
        refused.push((error as Error).message);
      }
      // Saved whole or not at all: the file is the last version said to be saved, byte for byte.
      expect(hash(readFileSync(join(root, "Note.md")))).toBe(hash(current));
      // History may fail to make its checkpoint; it must never throw, and never forget the save.
      await history.flushDue();
      eat("filler-2.bin", 96_000);
    }
    // The disk did fill: saves were refused whole. (What each refusal says is the proposal below.)
    expect(refused.length).toBeGreaterThan(5);
    // And not from the first round: some saves went in while there was still room.
    expect(saved.length).toBeGreaterThan(3);
    writer.close();

    // Space again: Pompom starts, saves and checkpoints as before.
    emptyFillers();
    writer = new VaultWriter(new Vault(root), cache);
    try {
      history = new VaultHistory(root, cache, writer.records);
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      const last = body("After", 40);
      writer.write({
        path: "Note.md",
        content: last,
        expected: hash(current),
        author: "you",
        reason: "Edited",
      });
      saved.push(hash(last));
      await history.flushDue();
      expect(writer.records.due()).toEqual([]);
    } finally {
      writer.close();
    }
    // No temporary file of a refused save is left beside the note.
    expect(readdirSync(root).filter((n) => n.includes("pompom-tmp"))).toEqual([]);
    // History is whole: every object reads, as the user's own git would read it.
    const fsck = spawnSync("git", ["fsck", "--no-dangling", "--no-progress"], {
      cwd: root,
      encoding: "utf8",
    });
    expect({ status: fsck.status, said: fsck.stderr }).toEqual({ status: 0, said: "" });
    expect(
      spawnSync("git", ["show", "main:Note.md"], { cwd: root, encoding: "utf8" }).stdout,
    ).toContain("# After");
    const have = recoverable(root, cache, "Note.md");
    expect(saved.filter((h) => !have.has(h))).toEqual([]);
  }, 300_000);

  it("the disk fills between a save and its checkpoint: history waits, and holds every save whole once there is room", async () => {
    const root = join(mount, "three", "vault");
    const cache = join(mount, "three", "cache");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "pompom: 1\n");
    let current = body("Start", 40);
    writeFileSync(join(root, "Note.md"), current);
    const writer = new VaultWriter(new Vault(root), cache);
    const saved: string[] = [];
    try {
      const history = new VaultHistory(root, cache, writer.records);
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      // Each time: saved while there is room, then the room is taken down to less than the
      // checkpoint needs (the version stored for it is about 45,000 bytes), then the checkpoint.
      for (const room of [0, 3_000, 12_000, 24_000, 40_000, 70_000, 120_000]) {
        emptyFillers();
        const next = body(`Room ${room}`, 40);
        writer.write({
          path: "Note.md",
          content: next,
          expected: hash(current),
          author: "you",
          reason: "Edited",
        });
        current = next;
        saved.push(hash(next));
        leave("filler-1.bin", room);
        await history.flushDue();
        // Whatever the checkpoint managed, what it stored reads back whole.
        const fsck = spawnSync("git", ["fsck", "--no-dangling", "--no-progress"], {
          cwd: root,
          encoding: "utf8",
        });
        expect({ room, status: fsck.status, said: fsck.stderr }).toEqual({
          room,
          status: 0,
          said: "",
        });
      }
      emptyFillers();
      await history.flushDue();
      expect(writer.records.due()).toEqual([]);
    } finally {
      writer.close();
      emptyFillers();
    }
    expect(spawnSync("git", ["show", "main:Note.md"], { cwd: root, encoding: "utf8" }).stdout).toBe(
      current,
    );
    const have = recoverable(root, cache, "Note.md");
    expect(saved.filter((h) => !have.has(h))).toEqual([]);
  }, 300_000);

  it("an opened file (Any Markdown file) saved while the disk fills: whole or refused, and each version replaced is in Earlier saves", () => {
    const folder = join(mount, "four", "files");
    mkdirSync(folder, { recursive: true });
    const file = realpathSync.native(folder).concat("/Readme.md");
    let current = body("Opened start", 40);
    writeFileSync(file, current);
    const earlier = new EarlierSaves(join(mount, "four", "cache"));
    leave("filler-1.bin", 1_500_000);
    const replaced: string[] = [];
    const refused: string[] = [];
    let saves = 0;
    for (let round = 0; round < 60; round++) {
      const next = body(`Opened round ${round}`, 40);
      try {
        saveOpened(file, Buffer.from(next), readOpened(file).hash, { earlier });
        replaced.push(current);
        current = next;
        saves++;
      } catch (error) {
        refused.push((error as Error).message);
      }
      // Saved whole or not at all.
      expect(hash(readFileSync(file))).toBe(hash(current));
      eat("filler-2.bin", 96_000);
    }
    expect(refused.length).toBeGreaterThan(5);
    expect(saves).toBeGreaterThan(3);
    // Each refusal in the writer's own fixed words, never a path or a program's message.
    for (const m of new Set(refused)) expect(m).not.toMatch(/ENOSPC|\/|pompom-/);
    emptyFillers();
    // Room again: saved, and every version a save replaced can be had back whole (those within
    // the store's own limits; nothing here comes near them).
    const last = body("Opened after", 40);
    saveOpened(file, Buffer.from(last), readOpened(file).hash, { earlier });
    replaced.push(current);
    expect(readFileSync(file, "utf8")).toBe(last);
    const kept = new Set(
      earlier.list(file).map((v) => hash(earlier.bytes(file, v.id) ?? Buffer.alloc(0))),
    );
    expect(replaced.filter((t) => !kept.has(hash(t)))).toEqual([]);
    // Beside the file: nothing but Pompom's own temporary copies, if any, for its next sweep.
    for (const name of readdirSync(folder))
      expect(name).toMatch(/^(Readme\.md|\.Readme\.md\.pompom-[0-9a-f]{16}\.tmp)$/);
  }, 300_000);

  it("a change across several files on a full disk leaves each file whole, and the change finished or put back", async () => {
    const root = join(mount, "two", "vault");
    const cache = join(mount, "two", "cache");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "pompom: 1\n");
    const names = ["A.md", "B.md", "C.md"];
    const before = new Map(names.map((n) => [n, body(`${n} before`, 40)]));
    const after = new Map(names.map((n) => [n, body(`${n} after`, 40)]));
    for (const n of names) writeFileSync(join(root, n), before.get(n) as string);
    let writer = new VaultWriter(new Vault(root), cache);
    const outcomes: string[] = [];
    try {
      // Tried with less and less room, from enough for all three files down to none.
      for (const room of [400_000, 150_000, 100_000, 60_000, 20_000, 0]) {
        emptyFillers();
        leave("filler-a.bin", room);
        const from = new Map(names.map((n) => [n, readFileSync(join(root, n), "utf8")]));
        const to = new Map(
          names.map((n) => [
            n,
            from.get(n) === before.get(n) ? (after.get(n) as string) : (before.get(n) as string),
          ]),
        );
        let made = true;
        try {
          writer.change({
            kind: "edit",
            author: "you",
            reason: "Edited three notes",
            ops: names.map((n) => ({
              op: "write" as const,
              path: n,
              content: to.get(n) as string,
              expected: hash(from.get(n) as string),
            })),
          });
        } catch (error) {
          made = false;
          outcomes.push(`${room}: ${(error as Error).message}`);
        }
        // Each file is whole: one of its two versions, never a part of one.
        const now = names.map((n) => readFileSync(join(root, n), "utf8"));
        for (const [i, n] of names.entries())
          expect([hash(from.get(n) as string), hash(to.get(n) as string)]).toContain(
            hash(now[i] as string),
          );
        if (made) {
          expect(now).toEqual(names.map((n) => to.get(n)));
          outcomes.push(`${room}: made`);
        } else {
          // Refused: all as they were, or the change waits, set aside, to be finished or put back.
          const untouched = names.every((n, i) => now[i] === from.get(n));
          const waiting = writer.needsYou().length;
          expect({ room, untouched, waiting: waiting > 0 }).not.toEqual({
            room,
            untouched: false,
            waiting: false,
          });
          // Room again, and whatever waits is put back, so the next round starts whole.
          emptyFillers();
          writer.finishLeftovers();
          for (const p of writer.needsYou()) writer.settleChange(p.id, "put back", "you");
          expect(writer.needsYou()).toEqual([]);
          expect(names.map((n) => readFileSync(join(root, n), "utf8"))).toEqual(
            names.map((n) => from.get(n)),
          );
        }
      }
    } finally {
      writer.close();
      emptyFillers();
    }
    // The disk did get in the way at least once, and the records came through it whole.
    expect(outcomes.some((o) => !o.endsWith("made"))).toBe(true);
    writer = new VaultWriter(new Vault(root), cache);
    try {
      expect(writer.records.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(writer.needsYou()).toEqual([]);
    } finally {
      writer.close();
    }
    expect(readdirSync(root).filter((n) => n.includes("pompom-tmp"))).toEqual([]);
  }, 300_000);
});

// Found on the real disk above, and fixed after the hunt (finding 9, decided 14 November 2026): of the places a save meets a full disk, only one said "The disk is
// full…"; the others passed on "ENOSPC: no space left on device, open '/…/.Note.md.0f70….pompom-tmp'"
// or SQLite's "database or disk is full", which the server showed as "Something went wrong". Now
// the same plain sentence for ENOSPC and SQLITE_FULL anywhere in a write (VaultWriter.write).
describe("a full disk, said in plain words on every system", () => {
  const full = (code: string, message: string) => Object.assign(new Error(message), { code });
  let work: string;
  let root: string;
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "pompom-full-said-"));
    root = join(work, "vault");
    mkdirSync(root);
    writeFileSync(join(root, "Note.md"), "first\n");
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));
  const save = (writer: VaultWriter) =>
    writer.write({
      path: "Note.md",
      content: "second\n",
      expected: hash("first\n"),
      author: "you",
      reason: "Edited",
    });
  const SAID = "The disk is full. Note.md was not changed; free some space and save again.";

  it("when the disk is full as the new file is put in place (APFS needs room for a rename)", () => {
    const writer = new VaultWriter(new Vault(root), join(work, "cache"), {
      rename: () => {
        throw full("ENOSPC", "ENOSPC: no space left on device, rename");
      },
    });
    try {
      expect(() => save(writer)).toThrow(SAID);
      expect(readFileSync(join(root, "Note.md"), "utf8")).toBe("first\n");
      expect(readdirSync(root)).toEqual(["Note.md"]);
    } finally {
      writer.close();
    }
  });

  it("when another app changed the note meanwhile, it is not said to be unchanged (Codex)", () => {
    const writer = new VaultWriter(new Vault(root), join(work, "cache"), {
      at: (step) => {
        if (step !== "temp-written") return;
        writeFileSync(join(root, "Note.md"), "the other app's\n");
        throw full("ENOSPC", "ENOSPC: no space left on device, write");
      },
    });
    try {
      expect(() => save(writer)).toThrow("The disk is full. Free some space and save again.");
      expect(readFileSync(join(root, "Note.md"), "utf8")).toBe("the other app's\n");
    } finally {
      writer.close();
    }
  });

  it.each(["saveVersion", "addTemp", "setDuePending"] as const)(
    "when Pompom's records cannot grow (%s)",
    (method) => {
      const writer = new VaultWriter(new Vault(root), join(work, "cache"));
      try {
        const real = writer.records[method].bind(writer.records) as (...a: unknown[]) => unknown;
        let failed = false;
        (writer.records as unknown as Record<string, unknown>)[method] = (...a: unknown[]) => {
          if (!failed) {
            failed = true;
            throw full("SQLITE_FULL", "database or disk is full");
          }
          return real(...a);
        };
        expect(() => save(writer)).toThrow(SAID);
        expect(readFileSync(join(root, "Note.md"), "utf8")).toBe("first\n");
        // Room again: the same save goes in, and the old version is kept.
        expect(save(writer).hash).toBe(hash("second\n"));
        expect(writer.records.versions("Note.md").some((v) => v.hash === hash("first\n"))).toBe(
          true,
        );
        expect(readdirSync(root)).toEqual(["Note.md"]);
      } finally {
        writer.close();
      }
    },
  );
});
