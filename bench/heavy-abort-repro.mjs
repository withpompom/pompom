// Why the heavy-work bench aborted (libc++abi: terminating due to uncaught exception of type
// Napi::Error): a worker thread ended while onnxruntime-node runs the model takes the whole process
// down. onnxruntime-node's `session.run` is one synchronous native call on the worker's own thread
// (dist/backend.js: inside a setImmediate), so `worker.terminate()` lands in the middle of it.
//
// Usage: node bench/heavy-abort-repro.mjs <model folder> <mode> [rounds]
//   mid    end the worker while it runs the model, as the server's endWorker does when a reader
//          gives way, is removed or the server closes: aborts (exit 134)
//   idle   end it while it holds the model but runs nothing, as after two idle minutes: no abort
//   asked  ask it to stop, end it once it says the run in flight is over: no abort (the fix proposed)
// Reads the model's file only; writes nothing.
import { createRequire } from "node:module";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

const [dir, mode = "mid", rounds = "5"] = process.argv.slice(2);
if (!dir) throw new Error("Give the model's folder.");
if (!["mid", "idle", "asked"].includes(mode)) throw new Error(`Not a mode: ${mode} (mid, idle or asked).`);
if (!(Number(rounds) >= 1)) throw new Error("Rounds is a whole number above 0.");
const require = createRequire(new URL("../packages/ai/package.json", import.meta.url));
const ortPath = require.resolve("onnxruntime-node");
const CODE = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
(async () => {
  const ort = require(workerData.ortPath);
  const session = await ort.InferenceSession.create(fs.readFileSync(workerData.model), {
    intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: "sequential", graphOptimizationLevel: "all",
  });
  const len = 400;
  const feeds = () => {
    const f = {
      input_ids: new ort.Tensor("int64", new BigInt64Array(len).fill(100n), [1, len]),
      attention_mask: new ort.Tensor("int64", new BigInt64Array(len).fill(1n), [1, len]),
    };
    if (session.inputNames.includes("token_type_ids"))
      f.token_type_ids = new ort.Tensor("int64", new BigInt64Array(len), [1, len]);
    return f;
  };
  let stop = false;
  parentPort.on("message", () => { stop = true; });
  const t = performance.now();
  await session.run(feeds());
  parentPort.postMessage({ ready: performance.now() - t });
  if (workerData.mode === "idle") return;
  while (!stop) await session.run(feeds());
  parentPort.postMessage({ stopped: true });
})();
`;
for (let i = 0; i < Number(rounds); i++) {
  const w = new Worker(CODE, { eval: true, workerData: { ortPath, model: join(dir, "model_int8.onnx"), mode } });
  const one = await new Promise((r) => w.once("message", r));
  await new Promise((r) => setTimeout(r, 300 + i * 37));
  const t = performance.now();
  if (mode === "asked") {
    w.postMessage("stop");
    await new Promise((r) => w.once("message", r));
  }
  await w.terminate();
  console.log(
    `round ${i} (${mode}): one run of 400 tokens ${one.ready.toFixed(0)} ms; ended in ${(performance.now() - t).toFixed(0)} ms`,
  );
}
console.log("no abort");
