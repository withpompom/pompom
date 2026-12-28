// An optional piece that is off has no route: its command is not served, and comes back once the
// piece is on (docs/preview-additions-plan.md, "The switch"). Tested with a probe of its own, since
// no piece has commands yet.

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, COMMANDS, type Command, type Piece, readFeatures } from "@pompom/core";
import { afterAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-features-gate-"));
const started: RunningServer[] = [];
afterAll(async () => {
  for (const s of started) await closeAndWait(s);
  rmSync(work, { recursive: true, force: true });
});

// The switch's own list, served as a piece's command would be: in the server, for the browser.
const list = COMMANDS.find((c) => c.name === "features list") as Command;
const probe = {
  ...list,
  name: "probe",
  clients: ["cli", "browser"],
  local: false,
  feature: "clipper",
} as Command;

async function serverWith(clipper: boolean, label: string) {
  const vault = join(work, `vault-${label}`);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  const s = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, `cache-${label}`),
    port: 0,
    commands: [...COMMANDS, probe],
    features: { ...readFeatures({}), clipper } as Record<Piece, boolean>,
  });
  started.push(s);
  return s;
}

test("a piece's command is served only while the piece is on", async () => {
  const off = await serverWith(false, "off");
  const r = await askServer(off.socket, "POST", "/api/probe", {});
  expect(r.status).toBe(404);
  expect(r.json).toMatchObject({ error: { message: "No such command" } });
  const on = await serverWith(true, "on");
  const ok = await askServer(on.socket, "POST", "/api/probe", {});
  expect(ok.status).toBe(200);
  expect((ok.json as { pieces: unknown[] }).pieces.length).toBe(26); // examples the twenty-fifth, examples-remove the twenty-sixth
}, 60_000);
