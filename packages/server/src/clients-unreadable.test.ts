// A damaged list of connected apps: the server starts all the same, with the file set aside and
// nothing in it trusted (OpenAI's review of main, 12 December 2026, Private rule, finding 8).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { approveClient, clientById, requestClient } from "../../core/src/privacy/clients.ts";
import { grantsFile } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const ID = "c1kv4c1t0k2zzzzz";
let server: RunningServer | undefined;
afterAll(async () => {
  if (server) await closeAndWait(server);
});

test("a damaged list of connected apps is set aside at the start, and said in the log", async () => {
  const work = mkdtempSync(join(tmpdir(), "pompom-clients-unreadable-"));
  const vault = join(work, "vault");
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
  writeFileSync(join(vault, "Note.md"), "# Note\n");
  const { client } = requestClient(ID, { name: "Damaged at start", scope: "read" });
  approveClient(ID, client.id);
  const file = grantsFile(ID, "clients");
  const damaged = readFileSync(file, "utf8").slice(0, -5);
  writeFileSync(file, damaged);
  const said: string[] = [];
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    log: (line) => said.push(line),
  });
  const aside = readdirSync(dirname(file)).filter((f) =>
    f.startsWith(`${basename(file)}.unreadable-`),
  );
  expect(aside).toHaveLength(1);
  expect(readFileSync(join(dirname(file), aside[0] as string), "utf8")).toBe(damaged);
  expect(existsSync(file)).toBe(false);
  expect(clientById(ID, client.id)).toBeNull();
  expect(said.filter((l) => l.includes("connected apps could not be read"))).toHaveLength(1);
}, 60_000);
