// Ending a model worker in the middle of reading (Stream D's heavy-work bench, 15 November 2026):
// stopped inside onnxruntime-node's run, the whole process aborts (exit 134). This runs the real
// Related notes reader with e5-small over a made-up vault and ends it mid-reading, each round.
// Usage: pnpm exec tsx --conditions=source bench/model-end-check.ts <e5-small folder> <asked|at-once> [rounds]
//   asked    endModelWorker: asked to end, stopped once its run in flight is over (no abort)
//   at-once  endWorker, as before the fix (aborts)
// Writes only in a temporary folder.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

// The worker imports @pompom/ai and @pompom/core by name: without the source condition they are
// the built dist/, not this branch's code (Opus review, 15 November 2026).
if (!process.execArgv.some((a) => a.includes("conditions=source")))
  throw new Error("Run with tsx --conditions=source, so the worker runs this branch's source.");
import { endModelWorker, endWorker, watchLoaded } from "../packages/core/src/index.ts";

const [modelDir, mode = "asked", rounds = "6"] = process.argv.slice(2);
if (!modelDir) throw new Error("Give the e5-small folder.");
if (mode !== "asked" && mode !== "at-once") throw new Error(`Not a mode: ${mode} (asked or at-once).`);
if (!(Number(rounds) >= 1)) throw new Error("Rounds is a whole number above 0.");
const words = "the quick reader turns each long passage into numbers while the vault is read ".repeat(30);
for (let i = 0; i < Number(rounds); i++) {
  const dir = mkdtempSync(join(tmpdir(), "pompom-model-end-"));
  try {
  const vault = join(dir, "vault");
  mkdirSync(vault);
  mkdirSync(join(dir, "cache"));
  for (let n = 0; n < 300; n++) writeFileSync(join(vault, `n${n}.md`), `# Note ${n}\n\n${n} ${words}\n`);
  const w = watchLoaded(
    new Worker(new URL("../packages/server/src/related-worker.ts", import.meta.url), {
      workerData: { vaultRoot: vault, cacheDir: join(dir, "cache"), modelDir },
    }),
  );
  let exit: number | undefined;
  let vectors = 0;
  w.on("exit", (c) => {
    exit = c;
  });
  await new Promise<void>((resolve, reject) => {
    w.on("message", (m: { type: string; message?: string }) => {
      if (m.type === "ready") w.postMessage({ type: "changed", paths: "all" });
      // A note the model read: progress alone also counts notes the model failed on (Codex review).
      if (m.type === "vector") vectors++;
      if (m.type === "progress")
        if (vectors > 0) resolve();
        else reject(new Error("The reader made progress but read no note with the model."));
      if (m.type === "error") reject(new Error(m.message));
    });
    w.on("exit", (c) => reject(new Error(`The worker ended (exit ${c}) before it began reading.`)));
  });
  await new Promise((r) => setTimeout(r, 150 + i * 37));
  const t = performance.now();
  await (mode === "at-once" ? endWorker(w) : endModelWorker(w));
  console.log(`round ${i} (${mode}): ended in ${(performance.now() - t).toFixed(0)} ms, exit ${exit}`);
  if (exit === undefined) {
    // The wait's limit passed with the worker still running: stop it, and do not call the run clean.
    await w.terminate();
    throw new Error(`round ${i}: the worker had not ended when the wait gave up`);
  }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log("no abort");
