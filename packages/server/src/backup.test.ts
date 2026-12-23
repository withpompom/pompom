import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, COMMANDS, Context, Keychain } from "@pompom/core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const mac = process.platform === "darwin";
const work = mkdtempSync(join(tmpdir(), "pompom-server-backup-"));
const kfile = join(work, "test.keychain-db");
const vault = join(work, "vault");
let server: RunningServer;
const keychain = () => new Keychain({ keychain: kfile, service: "PompomServerTest" });

beforeAll(async () => {
  if (!mac) return;
  spawnSync("/usr/bin/security", ["create-keychain", "-p", "test", kfile]);
  spawnSync("/usr/bin/security", ["unlock-keychain", "-p", "test", kfile]);
  // No lock after five idle minutes or on sleep: a locked test keychain asks for its password in a dialog.
  spawnSync("/usr/bin/security", ["set-keychain-settings", kfile]);
  const init = COMMANDS.find((c) => c.name === "init");
  const ctx = new Context({ cacheDir: join(work, "init-cache") });
  await init?.run(ctx, { path: vault });
  // The terminal may see Private notes here, as the user would allow in Settings.
  const id = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1];
  if (id) setGrant(id, "cli", true);
  ctx.close();
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    keychain: keychain(),
    backupEveryMs: 300,
  });
}, 30000);
afterAll(async () => {
  await closeAndWait(server);
  if (mac) spawnSync("/usr/bin/security", ["delete-keychain", kfile]);
  rmSync(work, { recursive: true, force: true });
});

const copies = () => {
  try {
    const top = join(realpathSync(work), "Pompom Backups");
    return readdirSync(top).flatMap((id) => readdirSync(join(top, id)));
  } catch {
    return [];
  }
};
const ask = (name: string, input: unknown) =>
  askServer(server.socket, "POST", `/api/${name.split(" ").join("/")}`, input);
const until = async (check: () => boolean, ms = 10000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};

test.skipIf(!mac)(
  "copies hourly only once a first copy made the key, and only on change",
  async () => {
    await new Promise((r) => setTimeout(r, 1000));
    expect(copies()).toEqual([]); // no key yet: nothing is made behind the user's back
    const first = await ask("backup", {});
    expect(first.status).toBe(200);
    expect((first.json as { recoveryKey?: string }).recoveryKey).toMatch(/^PPK1-/);
    // Nothing hourly until the user says they kept the recovery key.
    await new Promise((r) => setTimeout(r, 800));
    expect(copies()).toHaveLength(1);
    expect((await ask("backup", { kept: true })).status).toBe(200);
    // History's start-up checkpoint may land just after it, and is copied too; then it is quiet.
    await new Promise((r) => setTimeout(r, 1500));
    const settled = copies().length;
    await new Promise((r) => setTimeout(r, 1000));
    expect(copies()).toHaveLength(settled); // nothing changed since: no copy
    expect((await ask("note new", { name: "Something new" })).status).toBe(200);
    await until(() => copies().length > settled);
  },
  30000,
);
