// The Graph's daily look at its topics, scheduled by the server (docs/graph-plan.md, section 2):
// it runs by itself once nobody has used Pompom for a while, and gives new notes their own topic.

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, Context } from "@pompom/core";
import { afterAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-graph-daily-"));
const vault = join(work, "vault");
const cacheDir = join(work, "cache");
let server: RunningServer | undefined;

afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

test("the server looks at the Graph's topics by itself at a quiet time, and new notes get their own", async () => {
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  // The map made once, as the Graph's first opening does.
  const ctx = new Context({ vault, cacheDir, client: "browser" });
  try {
    const map = COMMANDS.find((c) => c.name === "graph map");
    if (!map) throw new Error("no graph map");
    await map.run(ctx, map.input.parse({}));
  } finally {
    ctx.close();
  }
  const logged: string[] = [];
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir,
    port: 0,
    log: (m) => logged.push(m),
    topicsCheckMs: 100,
    topicsQuietMs: 0,
    topicsEveryMs: 0,
  });
  // A cluster of new notes with no home, written by another app while the server runs.
  mkdirSync(join(vault, "Pottery"), { recursive: true });
  const names = Array.from({ length: 6 }, (_, i) => `Pottery ${i + 1}`);
  for (const t of names)
    writeFileSync(
      join(vault, "Pottery", `${t}.md`),
      `# ${t}\n\n${names
        .filter((x) => x !== t)
        .map((x) => `[[${x}]]`)
        .join(" ")}\n`,
    );
  const end = Date.now() + 20_000;
  while (!logged.some((m) => /daily look: .* 1 new topics/.test(m)) && Date.now() < end)
    await new Promise((r) => setTimeout(r, 100));
  expect(logged.filter((m) => /Graph's daily look/.test(m))).toEqual([
    expect.stringMatching(/The Graph's daily look: \d+ notes changed topic, 1 new topics\./),
  ]);
}, 60_000);
