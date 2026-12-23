// Hunt W, lost words (docs/hunts-plan.md): a disk that takes only part of what it is given in one
// call. A backup copy cut short would be found out only on the day it is needed, after the older
// copies it replaced have gone; and the records a restore puts back must be whole.
// writeSync here writes at most 512 bytes a call.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryKeychain } from "../../../../test/memory-keychain.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const writeSync = (
    fd: number,
    buf: Buffer | string,
    off?: number,
    len?: number,
    pos?: number,
  ) => {
    const bytes = typeof buf === "string" ? Buffer.from(buf) : buf;
    const from = typeof off === "number" ? off : 0;
    const most = typeof len === "number" ? len : bytes.length - from;
    return fs.writeSync(fd, bytes, from, Math.min(512, most), pos);
  };
  return { ...fs, default: { ...fs, writeSync }, writeSync };
});

const { VaultHistory } = await import("../history/history.ts");
const { Vault } = await import("../vault/vault.ts");
const { Records, sha256 } = await import("../write/records.ts");
const { VaultWriter } = await import("../write/writer.ts");
const { makeBackup } = await import("./backup.ts");
const { restoreBackup } = await import("./restore.ts");

let dir: string;
const hash = (s: string) => sha256(Buffer.from(s));
const ID = "sh0rtwr1tesvau1t";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-backup-short-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("short writes in backups", () => {
  it("a copy is written whole, and puts history and recent saves back on another computer", async () => {
    const root = join(dir, "here", "vault");
    const cache = join(dir, "here", "cache");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "pompom: 1\n");
    const first = "# Gripper\n\nThe first draft.\n";
    const second = "# Gripper\n\nThe second draft, saved and not yet in a checkpoint.\n";
    writeFileSync(join(root, "Gripper.md"), first);
    const keychain = memoryKeychain();
    const writer = new VaultWriter(new Vault(root), cache);
    let made: Awaited<ReturnType<typeof makeBackup>>;
    let tip: string;
    try {
      const history = new VaultHistory(root, cache, writer.records);
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      writer.write({
        path: "Gripper.md",
        content: second,
        expected: hash(first),
        author: "you",
        reason: "Edited",
      });
      made = await makeBackup(
        { root, vaultId: ID, cacheDir: cache, records: writer.records, history, keychain },
        { create: true, force: true },
      );
      tip = spawnSync("git", ["rev-parse", "main"], { cwd: root, encoding: "utf8" }).stdout.trim();
    } finally {
      writer.close();
    }
    expect(made.file).not.toBeNull();
    expect(made.recoveryKey).toMatch(/^PPK1-/);

    // Another computer: the notes and the copies, no history, no cache, no key but the one typed.
    const other = join(dir, "there");
    mkdirSync(join(other, "vault"), { recursive: true });
    cpSync(join(root, "Gripper.md"), join(other, "vault", "Gripper.md"));
    cpSync(join(root, "pompom.yaml"), join(other, "vault", "pompom.yaml"));
    cpSync(join(dir, "here", "Pompom Backups"), join(other, "Pompom Backups"), { recursive: true });
    const r = await restoreBackup({
      root: join(other, "vault"),
      vaultId: ID,
      cacheDir: join(other, "cache"),
      keychain: memoryKeychain(),
      recoveryKey: made.recoveryKey as string,
    });
    expect(r.copies).toBe(1);
    expect(
      spawnSync("git", ["rev-parse", "main"], {
        cwd: join(other, "vault"),
        encoding: "utf8",
      }).stdout.trim(),
    ).toBe(tip);
    // The recent save came back with its words: the first draft, as it was before the save.
    const restored = new Records(join(other, "cache"));
    try {
      const kept = restored.versions("Gripper.md");
      expect(kept.map((v) => v.hash)).toEqual([hash(first)]);
      expect(restored.content(kept[0]?.id as number)?.toString()).toBe(first);
      expect(restored.db.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      restored.close();
    }
  }, 60_000);
});
