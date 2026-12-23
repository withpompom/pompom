// Gate 1a checks that need a whole server: two started at once, a script writing through the
// pompom command, and the vault folder removed or replaced while the server runs.

import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, COMMANDS, Context, cacheDirFor } from "@pompom/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const CLI = join(import.meta.dirname, "../../../apps/cli/src/main.ts");
let work: string;
let vault: string;
let base: string;
const running: RunningServer[] = [];

async function init(path: string) {
  const init = COMMANDS.find((c) => c.name === "init");
  const ctx = new Context({ cacheDir: join(work, `init-${Math.random()}`) });
  await init?.run(ctx, { path });
  ctx.close();
  // The terminal may see Private notes in these vaults, as the user would allow in Settings.
  const id = /^id: (\S+)$/m.exec(readFileSync(join(path, "pompom.yaml"), "utf8"))?.[1];
  if (id) setGrant(id, "cli", true);
}
const cacheOf = (v: string) => {
  const before = process.env.POMPOM_CACHE;
  process.env.POMPOM_CACHE = base;
  try {
    return cacheDirFor(realpathSync(v));
  } finally {
    if (before === undefined) delete process.env.POMPOM_CACHE;
    else process.env.POMPOM_CACHE = before;
  }
};
const log = (v: string) =>
  spawnSync("git", ["log", "--format=%an|%s", "main"], { cwd: v, encoding: "utf8" })
    .stdout.trim()
    .split("\n");
const until = async (check: () => boolean, ms: number, what: () => string) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

/**
 * Rename a folder as a person does in Explorer or the Finder. On Windows a rename is refused
 * (EBUSY, EPERM) while any program has something open inside the folder, here for a moment when
 * the server's git or a save is at work (it passed 52 times and failed 93 on the Windows lanes,
 * 13 to 21 November 2026); the user tries again, so the test does, for up to 10 seconds.
 */
async function renamedAsAPersonWould(from: string, to: string): Promise<void> {
  const end = Date.now() + 10_000;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || (code !== "EBUSY" && code !== "EPERM")) throw error;
      if (Date.now() > end) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

beforeEach(async () => {
  work = realpathSync(mkdtempSync(join(tmpdir(), "pompom-gate-")));
  vault = join(work, "vault");
  base = join(work, "caches");
  await init(vault);
});
afterEach(async () => {
  for (const s of running) {
    await closeAndWait(s);
  }
  running.splice(0);
  rmSync(work, { recursive: true, force: true });
});

describe("gate 1a", () => {
  test("two servers started at the same moment: one serves, the other is refused", async () => {
    const cacheDir = cacheOf(vault);
    const both = await Promise.allSettled([
      startServer({ keychain: memoryKeychain(), vault, cacheDir, port: 0 }),
      startServer({ keychain: memoryKeychain(), vault, cacheDir, port: 0 }),
    ]);
    const served = both.filter((r) => r.status === "fulfilled");
    const refused = both.filter((r) => r.status === "rejected");
    for (const r of served) running.push((r as PromiseFulfilledResult<RunningServer>).value);
    expect(served).toHaveLength(1);
    expect(String((refused[0] as PromiseRejectedResult).reason)).toMatch(/already open/);
  }, 30000);

  test("a script's change through pompom, and another app's, each reach history with an author", async () => {
    const server = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: cacheOf(vault),
      port: 0,
    });
    running.push(server);
    await until(
      () => log(vault).at(-1) === "Pompom|Started history",
      20000,
      () => log(vault).join(" / "),
    );
    // A script runs the pompom command, which goes through the running server.
    // Started without blocking: the server answering it runs in this same process.
    const r = await new Promise<{ code: number | null; err: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [
          ...process.execArgv,
          "--conditions=source",
          "--import",
          "tsx",
          CLI,
          "note",
          "new",
          "From a script",
          "--text",
          "Written by a script.",
          "--vault",
          vault,
        ],
        { env: { ...process.env, POMPOM_CACHE: base, VITEST: "" } },
      );
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => resolve({ code, err }));
    });
    expect(r.code, r.err).toBe(0);
    // Another app writes the file itself.
    writeFileSync(join(vault, "Edited elsewhere.md"), "From another editor.\n");
    await until(
      () => log(vault).some((l) => /^Another app\|.*Edited elsewhere/.test(l)),
      60000,
      () => log(vault).join(" / "),
    );
    // The script's change is an editing session, committed after five quiet minutes or, as here,
    // when the server stops.
    await closeAndWait(server);

    running.splice(0);
    expect(log(vault).find((l) => l.includes("From a script"))).toMatch(/^You\|/);
  }, 90000);

  test("a vault folder replaced while the server runs: it stops, and writes nothing to the new one", async () => {
    const server = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: cacheOf(vault),
      port: 0,
      vaultCheckMs: 100,
    });
    running.push(server);
    await until(
      () => log(vault).at(-1) === "Pompom|Started history",
      20000,
      () => log(vault).join(" / "),
    );
    await renamedAsAPersonWould(vault, join(work, "old vault"));
    await init(vault);
    const before = log(vault);
    // Asked to write before it notices: refused, never written into the new vault.
    const asked = await askServer(server.socket, "POST", "/api/note/new", { name: "Too late" });
    expect(asked.status).not.toBe(200);
    expect(await server.lost).toMatch(/was replaced by another folder/);
    expect(spawnSync("test", ["-e", join(vault, "Too late.md")]).status).toBe(1);
    await closeAndWait(server);

    running.splice(0);
    expect(log(vault)).toEqual(before);
  }, 60000);

  test("a vault folder removed while the server runs: it stops", async () => {
    const server = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: cacheOf(vault),
      port: 0,
      vaultCheckMs: 100,
    });
    running.push(server);
    rmSync(vault, { recursive: true, force: true });
    expect(await server.lost).toMatch(/was removed/);
  }, 30000);
});
