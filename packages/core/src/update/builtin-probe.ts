// The built-in WebAssembly engine's check, run as a process of its own by `pompom version --check`
// (version-check.ts builtInEngineWorks), so a stuck engine is stopped by its parent's deadline and
// never keeps the check's own process alive (Codex's recheck, 10 December 2026). It makes and runs
// a session of the tiny model with the runner's own settings (packages/ai/src/embed.ts webSession).
import { BUILT_IN_THREADS, TINY_MODEL } from "./builtin-engine.ts";

try {
  const ort = await import("onnxruntime-web");
  ort.env.wasm.numThreads = BUILT_IN_THREADS;
  const session = await ort.InferenceSession.create(Buffer.from(TINY_MODEL, "base64"), {
    graphOptimizationLevel: "all",
  });
  const out = await session.run({ x: new ort.Tensor("float32", new Float32Array([1]), [1]) });
  if ((out.y?.data as Float32Array | undefined)?.[0] !== 1)
    throw new Error("The built-in engine gave a wrong answer.");
  await session.release();
  process.exit(0);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
