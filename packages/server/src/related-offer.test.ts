// Related notes in a running server while search by meaning's model is here or on its way but its
// pieces are not yet read (a friend's report, 13 November 2026): `related status` says Related waits
// for search by meaning, never that e5-small's file is missing, so the rail never offers 135 MB it
// would not use. Read from the files, as the start's own check runs before search's host is made.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  askServer,
  BGE_M3,
  COMMANDS,
  Context,
  clearWanted,
  machineDir,
  markWanted,
  type Piece,
  readFeatures,
} from "@pompom/core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-related-offer-"));
const bge = join(machineDir(), "models", BGE_M3.name);
const progress = join(bge, "download.json");
let server: RunningServer;
beforeAll(async () => {
  const vault = join(work, "vault");
  const init = COMMANDS.find((c) => c.name === "init");
  const ctx = new Context({ cacheDir: join(work, "init") });
  await init?.run(ctx, { path: vault });
  ctx.close();
  writeFileSync(join(vault, "Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
  // bge-m3 on its way, held by this process (alive), so search's host starts no download itself.
  mkdirSync(bge, { recursive: true });
  writeFileSync(progress, JSON.stringify({ got: 5, pid: process.pid }));
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    commands: COMMANDS,
    features: {
      ...readFeatures({}),
      "related-notes": true,
      "search-meaning": true,
    } as Record<Piece, boolean>,
  });
}, 120_000);
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

const status = async () =>
  (await askServer(server.socket, "POST", "/api/related/status", {})).json as {
    model: string;
    waitsForMeaning?: boolean;
  };

test("Related waits for search by meaning, never offering e5-small, while bge-m3 is got or asked for", async () => {
  expect(await status()).toMatchObject({ model: "here", waitsForMeaning: true });
  // The download ended and nothing asks for bge-m3: e5-small is Related's own again.
  rmSync(progress);
  expect((await status()).model).toBe("missing");
  // Asked for (a yes kept from the install): waits again.
  markWanted(BGE_M3, machineDir());
  expect(await status()).toMatchObject({ model: "here", waitsForMeaning: true });
  clearWanted(BGE_M3, machineDir());
}, 60_000);
