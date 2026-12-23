// What a save waits for while another program keeps changing the vault (found by the heavy-work
// bench, 15 November 2026): a note is written through the server as the page writes it (`note
// write`), and two moments are timed from the ask: the words on disk, and the server's answer. The
// page sends its next save only after the last one is answered, so a late answer holds back
// everything typed since.
//
// Usage: HEAVY_VAULT=<the heavy-work bench's kept vault> pnpm exec tsx --conditions=source bench/heavy-save-wait.ts [notes]
// For each churn (none; 20 notes every 2 s; 300 every 250 ms): 5 saves, 30 seconds' patience each.
// No models, so no reader runs. Writes only in the system temp folder.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { webkit } from "playwright";

const NOTES = Number(process.argv[2] ?? 500);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const work = mkdtempSync(join(tmpdir(), "pompom-heavy-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
process.env.POMPOM_HOME = join(work, "home");
const kept = process.env.HEAVY_VAULT ? resolve(process.env.HEAVY_VAULT) : undefined;
if (kept && !kept.startsWith(resolve(tmpdir()) + sep)) throw new Error("HEAVY_VAULT must be in the system temp folder.");
const vault = kept ?? join(work, "vault");
if (!existsSync(join(vault, ".heavy-vault.json"))) {
  if (existsSync(vault)) throw new Error(`${vault} is there and is not the heavy-work bench's vault.`);
  generateVault({ out: vault, notes: NOTES, seed: 7 });
  writeFileSync(join(vault, ".heavy-vault.json"), JSON.stringify({ notes: NOTES }));
}
const generated = (readdirSync(vault, { recursive: true }) as string[]).filter(
  (p) => p.endsWith(".md") && !p.split("/").some((s) => s.startsWith(".")) && !/^(Long note \d+|World models|Fresh words)\.md$/.test(p),
);
if (!realpathSync(vault).startsWith(realpathSync(tmpdir()) + sep)) throw new Error(`${vault} leads outside the temp folder.`);
const note = "Fresh words.md";
const own = lstatSync(join(vault, note), { throwIfNoEntry: false });
if (own && !own.isFile()) throw new Error(`${note} is not a plain file.`);
writeFileSync(join(vault, note), "# Fresh words\n\nNothing yet.\n");
const list = join(work, "churn.json");
writeFileSync(list, JSON.stringify(generated.map((p) => join(vault, p))));
const CHURN = `
const fs = require("node:fs");
const files = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const each = Number(process.argv[2]), every = Number(process.argv[3]);
let i = 0;
const step = () => {
  // The bench gone without stopping this (an abort): it stops by itself.
  if (process.ppid === 1) process.exit(0);
  for (let k = 0; k < each; k++, i++) {
    const f = files[i % files.length];
    try {
      const text = fs.readFileSync(f, "utf8").replace(/\\nLooked over again[^\\n]*\\n?$/, "\\n");
      fs.writeFileSync(f, text.trimEnd() + "\\nLooked over again, " + i + ".\\n");
    } catch {}
  }
  setTimeout(step, every);
};
step();
`;

const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
  scriptGrantsDir: join(work, "grants"),
});
while (!server.host.status.lastSync) await sleep(50);
const browser = await webkit.launch();
const page = await browser.newPage();
let churn: ChildProcess | undefined;
try {
  await page.goto(server.signInUrl());
  await page.waitForFunction(`localStorage.getItem("pompom.header")`);
  let n = 0;
  for (const [each, every] of [
    [0, 0],
    [20, 2000],
    [300, 250],
  ] as const) {
    churn = undefined;
    if (each) churn = spawn(process.execPath, ["-e", CHURN, list, String(each), String(every)], { stdio: "ignore" });
    await sleep(each ? 8000 : 500);
    const onDisk: (number | null)[] = [];
    const answered: (number | null)[] = [];
    for (let i = 0; i < 5; i++) {
      const before = readFileSync(join(vault, note), "utf8");
      const text = `${before.trimEnd()} word${n++}\n`;
      const t = Date.now();
      // The answer's time, or null when none came in 30 seconds.
      const answer = page.evaluate(
        async ([note, text, expected]) => {
          const began = performance.now();
          const stop = new AbortController();
          const timer = setTimeout(() => stop.abort(), 30_000);
          try {
            const r = await fetch("/api/note/write", {
              method: "POST",
              signal: stop.signal,
              headers: {
                "content-type": "application/json",
                "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
              },
              body: JSON.stringify({ note, text, expected }),
            });
            if (!r.ok) throw new Error(`note write: ${r.status} ${await r.text()}`);
            // The answer's own time, not when the disk poll below let it be read.
            return Math.round(performance.now() - began);
          } catch (e) {
            if (stop.signal.aborted) return null;
            throw e;
          } finally {
            clearTimeout(timer);
          }
        },
        [note, text, createHash("sha256").update(before).digest("hex")] as const,
      );
      // A refused write throws when awaited below; until then it is held, never left unhandled.
      answer.catch(() => {});
      while (readFileSync(join(vault, note), "utf8") !== text && Date.now() - t < 30_000) await sleep(5);
      onDisk.push(readFileSync(join(vault, note), "utf8") === text ? Date.now() - t : null);
      answered.push(await answer);
      await sleep(300);
    }
    churn?.kill();
    console.log(
      `${each ? `${each} notes rewritten every ${every} ms` : "No churn"}: on disk after ${onDisk.map((d) => d ?? "not in 30 s").join(", ")} ms; answered after ${answered.map((a) => a ?? "none in 30 s").join(", ")} ms`,
    );
    // The index catches up before the next pace.
    await sleep(each ? 20_000 : 0);
  }
} finally {
  churn?.kill();
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
