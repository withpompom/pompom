import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runCli } from "./cli.ts";

// The install asks its question before pompom init, on a computer with no vault yet: a command
// that needs no vault runs there, through the real CLI and its routing (Codex, step 8, finding 1).
const work = mkdtempSync(join(tmpdir(), "pompom-no-vault-"));
const saved = {
  home: process.env.POMPOM_HOME,
  cache: process.env.POMPOM_CACHE,
  vault: process.env.POMPOM_VAULT,
};
beforeAll(() => {
  process.env.POMPOM_HOME = join(work, "home");
  process.env.POMPOM_CACHE = join(work, "cache");
  delete process.env.POMPOM_VAULT;
  mkdirSync(join(work, "empty"));
});
afterAll(() => {
  for (const [k, v] of [
    ["POMPOM_HOME", saved.home],
    ["POMPOM_CACHE", saved.cache],
    ["POMPOM_VAULT", saved.vault],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(work, { recursive: true, force: true });
});

async function run(...args: string[]) {
  let out = "";
  let err = "";
  const code = await runCli(
    args,
    { out: (t) => (out += `${t}\n`), err: (t) => (err += `${t}\n`) },
    { cwd: join(work, "empty"), ask: async () => null },
  );
  return { code, out, err };
}

test("meaning offer asks, and keeps a no, on a computer with no vault yet", async () => {
  const asked = await run("meaning", "offer", "--json");
  expect(asked.err).toBe("");
  expect(asked.code).toBe(0);
  expect(JSON.parse(asked.out)).toMatchObject({ ask: true, offer: true });
  const no = await run("meaning", "offer", "--answer", "no", "--json");
  expect(no.code).toBe(0);
  expect(JSON.parse(no.out)).toMatchObject({ ask: false, offer: false });
  expect(existsSync(join(work, "home"))).toBe(true);
});

test("a command that needs a vault still says there is none", async () => {
  const r = await run("meaning", "status", "--json");
  expect(r.code).not.toBe(0);
  expect(r.err + r.out).toMatch(/No vault found/);
});
