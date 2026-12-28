// A client's search, and what it is given, reads a table's paragraph too (17 December 2026): search
// shows a row as its pairs ("Service · Renewal"), words the file does not hold as they stand, so
// the paragraph was not found again and the hit was dropped without a word.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { noteSearch } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { approveClient, requestClient } from "./clients.ts";
import { runForClient } from "./egress.ts";

const VAULT_ID = "s7kv4c1t0k2zzzzz";
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-client-table-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a match in a table's row reaches a client, with the paragraph as the file has it", async () => {
  const root = join(dir, "vault");
  mkdirSync(root);
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
  const table =
    "| Service | Renewal |\n| --- | --- |\n| Broadband | 3 March |\n| Insurance | 18 May |";
  writeFileSync(join(root, "Bills.md"), `# Bills\n\n${table}\n`);
  const { client } = requestClient(VAULT_ID, { name: "Finder", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
  try {
    const { results } = (
      await runForClient(noteSearch, ctx, noteSearch.input.parse({ query: "broadband", limit: 10 }))
    ).output as { results: { note: string; text: string }[] };
    expect(results.map((r) => r.note)).toEqual(["Bills.md"]);
    expect(results[0]?.text).toContain("3 March");
  } finally {
    ctx.close();
  }
});
