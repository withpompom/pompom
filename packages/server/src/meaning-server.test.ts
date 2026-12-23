// Search by meaning in a running server (docs/search-by-meaning-plan.md, steps 4 and 5), with the
// small fake model: the piece's host reads the vault after the index's first check, the terminal's
// `search-meaning` and `search --meaning` answer through it, and `meaning status` says how far it is.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, COMMANDS, Context, type Piece, readFeatures } from "@pompom/core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { meaningRead } from "../../../test/meaning-waits.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-meaning-server-"));
let server: RunningServer;
let vaultId = "";
beforeAll(async () => {
  const vault = join(work, "vault");
  const init = COMMANDS.find((c) => c.name === "init");
  const ctx = new Context({ cacheDir: join(work, "init") });
  await init?.run(ctx, { path: vault });
  ctx.close();
  vaultId = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
  mkdirSync(join(vault, "Notes"), { recursive: true });
  writeFileSync(join(vault, "Notes/Bread.md"), "# Bread\n\nSourdough starter needs flour.\n");
  writeFileSync(join(vault, "Notes/Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    commands: COMMANDS,
    features: { ...readFeatures({}), "search-meaning": true } as Record<Piece, boolean>,
    testMeaning: true,
  });
});
afterAll(async () => {
  await closeAndWait(server);

  rmSync(work, { recursive: true, force: true });
});

const ask = (path: string, body: unknown) => askServer(server.socket, "POST", path, body);

test("the server reads the vault by meaning and answers the terminal's searches", async () => {
  // A terminal without Private access is refused both ways in, as the scoped form has no meaning.
  setGrant(vaultId, "cli", false);
  expect((await ask("/api/search-meaning", { query: "oolong teapot" })).status).toBe(403);
  expect((await ask("/api/search", { query: "oolong", meaning: true })).status).toBe(403);
  setGrant(vaultId, "cli", true);
  const status = await meaningRead(async () => {
    const s = await ask("/api/meaning/status", {});
    expect(s.status).toBe(200);
    return s.json as { complete: boolean; reading: boolean; pieces: number };
  });
  expect(status).toMatchObject({ model: "here", complete: true });
  expect(status.pieces).toBeGreaterThan(0);
  expect(JSON.stringify(status)).not.toMatch(/Bread|Tea|\.md/);

  const found = await ask("/api/search-meaning", { query: "oolong teapot" });
  expect(found.status).toBe(200);
  const out = found.json as { state: string; results: { path: string; why: string }[] };
  expect(out.state).toBe("ready");
  expect(out.results[0]).toMatchObject({ path: "Notes/Tea.md", why: "meaning" });

  // Both halves: the words find Tea, so the meaning half leaves it out.
  const both = await ask("/api/search", { query: "oolong", meaning: true });
  expect(both.status).toBe(200);
  const b = both.json as {
    results: { path: string }[];
    meaning: { state: string; results: { path: string }[] };
  };
  expect(b.results.map((r) => r.path)).toEqual(["Notes/Tea.md"]);
  expect(b.meaning.state).toBe("ready");
  expect(b.meaning.results.map((r) => r.path)).not.toContain("Notes/Tea.md");
}, 100_000);
