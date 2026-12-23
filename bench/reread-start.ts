// The first usable screen while every note is read again after an update that moved the parser's
// version (a-bom-private, 12 December 2026): the budget is 2 seconds (CLAUDE.md, Speed budgets).
// Each run is a new server on an index whose version is put back by one, as the last release left it,
// beside a start with nothing to reread.
// Usage: pnpm bench:reread-start [notes] [runs]. Writes only to the system temp folder.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Keychain, SearchIndex, Vault } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import Database from "better-sqlite3";
import { chromium } from "playwright";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));

const notes = Number(process.argv[2] ?? 10_000);
const runs = Number(process.argv[3] ?? 3);
const work = mkdtempSync(join(tmpdir(), "pompom-reread-"));
const vaultDir = join(work, "vault");
const cache = join(work, "cache");
generateVault({ out: vaultDir, notes, seed: 1 });
const first = new SearchIndex(new Vault(vaultDir), cache);
first.sync();
const file = first.db.name;
first.close();

const browser = await chromium.launch();
const worst = { ordinary: 0, rereading: 0 };
try {
  for (let i = 0; i < runs; i++)
    for (const kind of ["ordinary", "rereading"] as const) {
      if (kind === "rereading") {
        const db = new Database(file);
        const changed = db.prepare("update meta set v = '7' where k = 'parser'").run();
        db.close();
        if (changed.changes !== 1) throw new Error("The index's parser version was not found");
      }
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        bypassCSP: true,
      });
      const start = performance.now();
      const server = await startServer({
        keychain: memoryKeychain() as unknown as Keychain,
        vault: vaultDir,
        cacheDir: cache,
        port: 0,
        webRoot: "apps/web/dist",
      });
      const up = performance.now() - start;
      await page.goto(server.signInUrl());
      await page.waitForFunction("document.body.dataset.homeShown", null, { timeout: 120_000 });
      const shown = performance.now() - start;
      const reading = server.host.status.indexing;
      // Usable, not only drawn: the command bar opens and takes a key.
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator(".bar-input").waitFor();
      await page.keyboard.type("a");
      await page.waitForFunction("document.querySelector('.bar-input')?.value === 'a'");
      const usable = performance.now() - start;
      worst[kind] = Math.max(worst[kind], usable);
      while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 250));
      const read = performance.now() - start;
      console.log(
        `${i + 1} ${kind}: server ${up.toFixed(0)} ms, first screen ${shown.toFixed(0)} ms, usable ${usable.toFixed(0)} ms, still reading then: ${reading}, all read ${(read / 1000).toFixed(1)} s`,
      );
      await page.close();
      await server.close();
    }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(
  `WORST of ${runs}, ${notes} notes: ordinary ${worst.ordinary.toFixed(0)} ms, rereading ${worst.rereading.toFixed(0)} ms (budget 2000 ms: ${worst.rereading <= 2000 ? "ok" : "OVER"})`,
);
