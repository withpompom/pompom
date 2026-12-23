// The trash keeps its promise of 30 days (docs/trash-plan.md, 4.8): the server empties what has
// been there longer, of what history holds, as soon as it has started.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, Context, trashIndexAt } from "@pompom/core";
import { afterAll, expect, it } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-trash-empty-"));
const vault = join(work, "vault");
const cache = join(work, "cache");
let server: RunningServer | undefined;
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});
const NOW = Date.UTC(2026, 10, 1, 9, 0);
const DAY = 24 * 60 * 60 * 1000;

/** A command as the CLI runs it without a server, at a given time. */
async function run(name: string, input: Record<string, unknown>, now: number) {
  const ctx = new Context({ vault, cacheDir: cache, now });
  try {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`no command ${name}`);
    const out = (await c.run(ctx, c.input.parse(input))) as { id: string };
    await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

it("empties a deletion of 31 days at start, and not one of 29", { timeout: 60000 }, async () => {
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
  writeFileSync(join(vault, "Old.md"), "old\n");
  writeFileSync(join(vault, "Young.md"), "young\n");
  const old = await run("note trash", { note: "Old" }, NOW);
  const young = await run("note trash", { note: "Young" }, NOW + 2 * DAY);
  expect(existsSync(join(vault, ".trash", old.id))).toBe(true);
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: cache,
    port: 0,
    now: () => NOW + 31 * DAY,
  });
  const end = Date.now() + 30000;
  while (existsSync(join(vault, ".trash", old.id)) && Date.now() < end)
    await new Promise((r) => setTimeout(r, 100));
  expect(existsSync(join(vault, ".trash", old.id))).toBe(false);
  expect(existsSync(join(vault, ".trash", young.id, "files", "Young.md"))).toBe(true);
});

it("closes the trash's index with the server, so Windows lets its file be deleted", async () => {
  // The same process's index as the server's: opened, then the server closes.
  const index = trashIndexAt(cache);
  expect(index.isFile()).toBe(true);
  await closeAndWait(server);
  server = undefined;
  expect(index.isFile()).toBe(false);
});
