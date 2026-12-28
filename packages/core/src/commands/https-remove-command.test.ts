// `pompom https remove` while a Pompom server runs (seen on the Windows 11 test machine, 4 November 2026): the
// running server kept serving the certificate taken out, so nothing is removed while one runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SecretStore } from "../platform/types.ts";
import { runForClient } from "../privacy/egress.ts";
import { KeyringError, LOCKED } from "../secrets/secret-service.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let home: string;
const saved = process.env.POMPOM_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pompom-https-remove-"));
  process.env.POMPOM_HOME = home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

it("refuses while a notebook's Pompom runs, naming it, and touches no key", async () => {
  mkdirSync(join(home, "run"));
  // A start under way by this very process: running, whatever answers.
  writeFileSync(
    join(home, "run", "0a1b.key.starting"),
    JSON.stringify({ pid: process.pid, vault: join(home, "Notes") }),
  );
  const touched: string[] = [];
  const keychain: SecretStore = {
    get: async (k) => (touched.push(k), null),
    getBytes: async (k) => (touched.push(k), null),
    set: async (k) => void touched.push(k),
    delete: async (k) => (touched.push(k), false),
  };
  const c = COMMANDS.find((x) => x.name === "https remove");
  if (!c) throw new Error("no https remove");
  const ctx = new Context({ keychain });
  try {
    await expect(c.run(ctx, c.input.parse({}))).rejects.toThrow(
      "Pompom is running for 'Notes'. Stop it first (pompom stop), then run pompom https remove again. Nothing was removed.",
    );
  } finally {
    ctx.close();
  }
  expect(touched).toEqual([]);
});

it('says why in the terminal, never only "That was refused." (Fedora, 19 December 2026)', async () => {
  const locked = async () => {
    throw new KeyringError(LOCKED);
  };
  const c = COMMANDS.find((x) => x.name === "https remove");
  if (!c) throw new Error("no https remove");
  const ctx = new Context({
    client: "cli",
    keychain: { get: locked, lookup: locked, getBytes: locked, set: locked, delete: locked },
  });
  try {
    await expect(runForClient(c, ctx, {})).rejects.toThrow(/the keyring is locked/);
  } finally {
    ctx.close();
  }
});
