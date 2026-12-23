// git closes with Pompom: nothing it started is left running, and a write is never cut short
// (Stream C's Windows finding, 12 December 2026; the server's side is in close-git.test.ts).

import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { Git, onlyReads } from "./git.ts";
import { VaultHistory } from "./history.ts";

/** Set by a test to hold the next program still from its first moment; the program it held. */
const still: { next: boolean; child?: ChildProcess } = { next: false };
vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: (...a: Parameters<typeof real.spawn>) => {
      const child = real.spawn(...a);
      if (still.next) {
        still.next = false;
        still.child = child;
        child.kill("SIGSTOP");
      }
      return child;
    },
  };
});

let work: string;
let git: Git;
beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "pompom-git-close-"));
  mkdirSync(join(work, "vault"));
  git = new Git(join(work, "vault"), join(work, "cache"));
  await git.run(["init", "--quiet", "--template=", "--initial-branch=main"]);
});
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("a write under way when git closes is finished, and nothing starts after it", async () => {
  const big = Buffer.alloc(40 * 1024 * 1024, "a line of words\n");
  // Asked once before, so the write below starts at once, not after the settings are read.
  await git.run(["config", "--list", "-z"], { ok: [1] });
  const writing = git.run(["hash-object", "-w", "--stdin"], { input: big });
  await new Promise((r) => setImmediate(r));
  const closed = git.close();
  const id = (await writing).out.toString("utf8").trim();
  expect(id).toMatch(/^[0-9a-f]{40}$/);
  await closed;
  await expect(git.run(["cat-file", "-e", id])).rejects.toThrow("Pompom is closing");
  await expect(git.objectReader()).rejects.toThrow("Pompom is closing");
  // Whole in the repository, as another git reads it.
  const after = new Git(join(work, "vault"), join(work, "cache"));
  expect((await after.run(["cat-file", "-s", id])).out.toString("utf8").trim()).toBe(
    String(big.length),
  );
});

test("a reader kept open for many objects ends when git closes", async () => {
  const id = (await git.run(["hash-object", "-w", "--stdin"], { input: "words\n" })).out
    .toString("utf8")
    .trim();
  const reader = await git.objectReader();
  expect((await reader.get(id))?.bytes.toString("utf8")).toBe("words\n");
  const from = performance.now();
  await git.close();
  // By itself, its input ended: never by waiting for the time that stops a stuck one.
  expect(performance.now() - from).toBeLessThan(1500);
  await expect(reader.get(id)).rejects.toThrow("git stopped reading objects");
});

test("only a git known to read is ever stopped: its settings listed are, its settings changed are not", () => {
  for (const args of [
    ["cat-file", "--batch"],
    ["config", "--list", "-z", "--name-only"],
    ["config", "--get-all", "gc.recentObjectsHook"],
    ["diff", "--name-only", "-z", "a", "b", "--"],
  ])
    expect(onlyReads(args), args.join(" ")).toBe(true);
  for (const args of [
    ["config", "core.hooksPath", "x"],
    ["config", "--unset", "core.hooksPath"],
    ["commit-tree", "a"],
    ["update-ref", "refs/heads/main", "a"],
    ["update-index", "--index-info"],
    ["hash-object", "-w", "--stdin"],
    ["gc"],
    ["something-new"],
  ])
    expect(onlyReads(args), args.join(" ")).toBe(false);
});

// Held still by a signal Windows does not have.
test.skipIf(process.platform === "win32")(
  "a write that takes longer than a read is given is still never stopped",
  async () => {
    await git.run(["config", "--list", "-z"], { ok: [1] });
    still.next = true;
    const writing = git.run(["hash-object", "-w", "--stdin"], { input: "slow words\n" });
    await expect.poll(() => still.child !== undefined).toBe(true);
    const child = still.child as ChildProcess;
    let closed = false;
    const closing = git.close().then(() => {
      closed = true;
    });
    try {
      await new Promise((r) => setTimeout(r, 2600));
      expect({ closed, signal: child.signalCode, code: child.exitCode }).toEqual({
        closed: false,
        signal: null,
        code: null,
      });
    } finally {
      child.kill("SIGCONT");
    }
    expect((await writing).out.toString("utf8").trim()).toMatch(/^[0-9a-f]{40}$/);
    await closing;
  },
  15_000,
);

test("a save point asked for just before closing is made whole, its name on it", async () => {
  const root = join(work, "vault");
  rmSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, "A.md"), "one\n");
  const writer = new VaultWriter(new Vault(root), join(work, "cache"));
  const history = new VaultHistory(root, join(work, "cache"), writer.records, {});
  expect((await history.open()).state).toBe("ready");
  const asked = history.savepoint("Before the move", "Me");
  // As the server closes (server.ts, "history").
  await history.flushDue();
  await history.close();
  expect((await asked)?.name).toBe("Before the move");
  writer.close();
});
