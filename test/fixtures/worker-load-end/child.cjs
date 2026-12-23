// A native abort fails a child, never Vitest. No referenced timer or IPC may hide a lost ref.
const assert = require("node:assert/strict");
const { Worker } = require("node:worker_threads");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const { resolve } = require("node:path");

async function main() {
  const root = resolve(__dirname, "../../..");
  const api = await import(
    pathToFileURL(resolve(root, "packages/core/src/platform/worker-end.ts"))
  );
  const mode = process.argv[2];
  const cap = mode === "cap" || mode === "model-cap";
  api.setLoadingWaitForTests(40);
  api.setLoadingHardCapForTests?.(600);
  const state = new Int32Array(new SharedArrayBuffer(8));
  const sqlite = createRequire(resolve(root, "packages/core/package.json")).resolve(
    "better-sqlite3",
  );
  const worker = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    const Module = require('node:module');
    const state = workerData.state;
    const load = Module._load;
    Module._load = function(spec, ...args) {
      const result = load.call(this, spec, ...args);
      if (spec === workerData.sqlite) {
        new result(':memory:').close();
        // Still INSIDE require: SQLite has loaded, but the loader has not returned.
        Atomics.store(state, 0, 1);
        Atomics.wait(state, 1, 0);
      }
      return result;
    };
    require(workerData.sqlite);
    Atomics.store(state, 0, 2);
    parentPort.postMessage({ type: 'loaded' });
    if (workerData.stuck) {
      // Atomics.wait is interruptible. Together with the unit order assertion this checks
      // termination then unref, not shutdown during a non-interruptible native call.
      Atomics.wait(state, 1, 1);
    }
    parentPort.on('message', m => {
      if (m.type === 'end') parentPort.postMessage({ type: 'ended' });
    });
  `,
    { eval: true, workerData: { state, sqlite, stuck: mode === "stuck" } },
  );
  worker.on("error", (error) => {
    throw error;
  });
  const gone = new Promise((resolve) =>
    worker.once("exit", (code) => {
      assert.equal(Atomics.load(state, 0), 2, "terminated before the load returned");
      assert.equal(code, 1, "worker was not terminated after speaking");
      resolve();
    }),
  );
  while (Atomics.load(state, 0) === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  let close;
  if (mode === "host") {
    const threads = require("node:worker_threads");
    threads.Worker = new Proxy(Worker, {
      construct(target, args) {
        return String(args[0]).endsWith("/related-finder.ts")
          ? worker
          : Reflect.construct(target, args);
      },
    });
    require("node:module").syncBuiltinESMExports();
    const { RelatedHost } = await import(
      pathToFileURL(resolve(root, "packages/server/src/related-host.ts"))
    );
    const { mkdtempSync, rmSync } = require("node:fs");
    const dir = mkdtempSync(resolve(require("node:os").tmpdir(), "pompom-stuck-load-"));
    const host = new RelatedHost({
      vaultRoot: dir,
      cacheDir: dir,
      modelDir: dir,
      writing: () => false,
    });
    close = () => host.close().finally(() => rmSync(dir, { recursive: true, force: true }));
  } else {
    api.watchLoaded(worker);
    close = () => (mode === "model-cap" ? api.endModelWorker(worker) : api.endWorker(worker));
  }
  if (mode === "stuck") {
    const spoken = new Promise((resolve) => worker.once("message", resolve));
    Atomics.store(state, 1, 1);
    Atomics.notify(state, 1);
    await spoken;
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.send?.({ ready: true });
    worker.unref();
    void api.stopStuckNativeWorker(worker);
    process.send?.({ ok: true });
    process.disconnect?.();
    return;
  }
  process.send?.({ ready: true });
  const start = performance.now();
  await close();
  assert.ok(
    performance.now() - start < (mode === "model-cap" ? 1000 : 400),
    "shutdown exceeded its loading deadline",
  );
  assert.equal(Atomics.load(state, 0), 1, "shutdown waited for the load");
  process.send?.({ settled: true });
  process.disconnect?.();
  // With the old unref-on-settle behaviour the process leaves before this callback runs.
  setTimeout(async () => {
    assert.equal(Atomics.load(state, 0), 1);
    if (cap) return;
    Atomics.store(state, 1, 1);
    Atomics.notify(state, 1);
    await gone;
    console.log("released and terminated");
  }, 200).unref();
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
