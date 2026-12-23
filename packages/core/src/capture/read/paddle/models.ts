// PP-OCRv5 mobile's three models through ONNX Runtime's native build, two threads, sequential
// (docs/picture-reader-plan.md, section 2, items 1 and 8). Loaded only inside the reader's wall.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dictionary } from "./decode.ts";
import { MODEL_FILES } from "./model-files.ts";
import type { Models, Runner } from "./pipeline.ts";

export { MODEL_FILES, MODEL_SUMS } from "./model-files.ts";

export async function loadModels(dir: string, threads = 2): Promise<Models> {
  const ort = await import("onnxruntime-node");
  const options = {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    executionMode: "sequential" as const,
    graphOptimizationLevel: "all" as const,
    logSeverityLevel: 3 as const,
  };
  const runner = async (file: string): Promise<Runner> => {
    const session = await ort.InferenceSession.create(join(dir, file), options);
    const input = session.inputNames[0] as string;
    const output = session.outputNames[0] as string;
    return async (data, dims) => {
      const result = await session.run({ [input]: new ort.Tensor("float32", data, dims) });
      const out = result[output] as { data: Float32Array; dims: readonly number[] };
      return { data: out.data, dims: out.dims };
    };
  };
  return {
    det: await runner(MODEL_FILES.det),
    cls: await runner(MODEL_FILES.cls),
    rec: await runner(MODEL_FILES.rec),
    names: dictionary(readFileSync(join(dir, MODEL_FILES.dict), "utf8")),
  };
}
