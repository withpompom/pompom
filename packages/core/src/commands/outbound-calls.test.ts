// `calls list` and `calls clear` with the web pages and updates beside the model calls
// (docs/outbound-log-plan.md).
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { iconSites, keepIcon } from "../links/site-icons.ts";
import { readOutbound, recordOutbound } from "../outbound/log.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { NoTestKeychain } from "../secrets/keychain.ts";
import { readSettings } from "../vault/settings.ts";
import { Vault } from "../vault/vault.ts";
import { machineDir } from "./config.ts";
import { Context } from "./context.ts";
import { index } from "./index-command.ts";
import { callsClear, callsList } from "./provider-commands.ts";
import { allows } from "./registry.ts";

const SAMPLE = join(import.meta.dirname, "../../../../fixtures/sample-vault");
let dir: string;
let vault: string;
let saved: { home?: string; cache?: string };

const context = (client?: "cli" | "browser", root = vault) =>
  new Context({
    vault: root,
    keychain: new NoTestKeychain(),
    ...(client ? { client } : {}),
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-calls-"));
  vault = join(dir, "vault");
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  saved = { home: process.env.POMPOM_HOME, cache: process.env.POMPOM_CACHE };
  process.env.POMPOM_HOME = join(dir, "home");
  process.env.POMPOM_CACHE = join(dir, "cache");
  mkdirSync(join(dir, "home"));
});
afterEach(() => {
  process.env.POMPOM_HOME = saved.home;
  process.env.POMPOM_CACHE = saved.cache;
  if (saved.home === undefined) delete process.env.POMPOM_HOME;
  if (saved.cache === undefined) delete process.env.POMPOM_CACHE;
  rmSync(dir, { recursive: true, force: true });
});

const listed = async (ctx: Context) =>
  (await callsList.run(ctx, { limit: 50 })) as {
    calls: Record<string, unknown>[];
    clearable?: boolean;
  };

describe("the Call log's web pages and updates", () => {
  it("both commands run in the server, for the browser's Settings", () => {
    for (const c of [callsList, callsClear]) expect(allows(c, "browser"), c.name).toBe(true);
  });

  it("never runs for a guest", () => {
    for (const c of [callsList, callsClear]) expect(allows(c, "guest"), c.name).toBe(false);
  });

  it("model calls appear as before, their keys apart from the new rows, and Clear leaves them", async () => {
    const ctx = context("browser");
    const id = ctx.writer().records.callPreparing({
      at: Date.now(),
      purpose: "check",
      model: "claude-haiku-5-5",
    });
    ctx.writer().records.callFinished(id, { state: "failed", costMicro: 0 });
    recordOutbound(ctx.cacheDir(), { kind: "clip", site: "a.example", group: "c1" });
    const { calls } = await listed(ctx);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.id)).size).toBe(2);
    const model = calls.find((c) => !("kind" in c));
    expect(model).toMatchObject({ id, purpose: "check", state: "failed" });
    await callsClear.run(ctx, {});
    const left = (await listed(context("browser"))).calls;
    expect(left.map((c) => c.id)).toEqual([id]);
  });

  it("shows both logs' rows, newest first, in Pompom's own screen", async () => {
    const ctx = context("browser");
    recordOutbound(ctx.cacheDir(), { kind: "clip", site: "a.example", group: "c1" }, Date.now());
    recordOutbound(machineDir(), { kind: "update-check", site: "github.com" }, Date.now() + 5);
    const { calls } = await listed(ctx);
    expect(calls.map((c) => [c.what, c.site])).toEqual([
      ["update-check", "github.com"],
      ["clip", "a.example"],
    ]);
  });

  it("through the real boundary: a terminal without the grant sees 'a web page' and no site in any field", async () => {
    const ctx = context("cli");
    await index.run(ctx, {});
    recordOutbound(ctx.cacheDir(), { kind: "clip", site: "a.example", group: "c1" });
    recordOutbound(machineDir(), { kind: "update-check", site: "github.com" });
    const asked = async () => {
      const c = context("cli");
      const { output } = await runForClient(callsList, c, { limit: 50 }, (o) => o);
      return output as { calls: Record<string, unknown>[]; clearable?: boolean };
    };
    const hidden = await asked();
    expect(hidden.calls.map((r) => r.site).sort()).toEqual(["a web page", "github.com"]);
    expect(JSON.stringify(hidden)).not.toContain("a.example");
    setGrant(readSettings(new Vault(vault)).settings.id, "cli", true);
    const shown = await asked();
    expect(shown.calls.map((r) => r.site).sort()).toEqual(["a.example", "github.com"]);
  });

  it("Clear is offered when the web pages have fallen outside the list", async () => {
    const ctx = context("browser");
    recordOutbound(ctx.cacheDir(), { kind: "clip", site: "a.example" }, Date.now() - 5000);
    const records = ctx.writer().records;
    const id = records.callPreparing({ at: Date.now(), purpose: "check", model: "m" });
    records.callFinished(id, { state: "failed", costMicro: 0 });
    const out = (await callsList.run(ctx, { limit: 1 })) as {
      calls: { id: unknown }[];
      clearable?: boolean;
    };
    expect(out.calls.map((c) => c.id)).toEqual([id]);
    expect(out.clearable).toBe(true);
  });

  it("another vault's list does not show a page clipped in this one", async () => {
    const other = join(dir, "other");
    cpSync(SAMPLE, other, { recursive: true, verbatimSymlinks: true });
    recordOutbound(context("browser").cacheDir(), { kind: "clip", site: "a.example" });
    expect(context("browser", vault).cacheDir()).not.toBe(context("browser", other).cacheDir());
    expect((await listed(context("browser", other))).calls).toEqual([]);
  });

  it("Clear removes the web pages and updates, leaving no rows", async () => {
    const ctx = context("browser");
    recordOutbound(ctx.cacheDir(), { kind: "clip", site: "a.example" });
    recordOutbound(machineDir(), { kind: "update-check", site: "github.com" });
    await callsClear.run(ctx, {});
    expect(readOutbound(ctx.cacheDir()).rows).toEqual([]);
    expect(readOutbound(machineDir()).rows).toEqual([]);
  });

  it("Clear takes the sites' icons too, which name the same sites (ultrareview)", async () => {
    const ctx = context("browser");
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(16, 16);
    png.writeUInt32BE(16, 20);
    expect(keepIcon(ctx.cacheDir(), "secret.example", png)).toBe(true);
    let told = 0;
    const withTell = new Context({
      vault,
      keychain: new NoTestKeychain(),
      client: "browser",
      iconsChanged: () => told++,
    });
    // With no log at all (cleared before icons were cleared, or pruned first), Clear is still offered.
    expect((await listed(ctx)).clearable).toBe(true);
    await callsClear.run(withTell, {});
    expect(iconSites(ctx.cacheDir())).toEqual([]);
    expect(told).toBe(1);
    expect((await listed(ctx)).clearable).toBeUndefined();
  });
});
