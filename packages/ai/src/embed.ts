// The local embedding model (docs/related-notes-plan.md, sections 3 and 5; docs/search-by-meaning-
// plan.md, section 6), described by its record: multilingual-e5-small for related notes, bge-m3 for
// search by meaning. Through ONNX Runtime's native build on one thread (decision 3), or its
// WebAssembly build where the native one has no files (Intel Macs) or fails to load, and always on
// Windows (runnerFor, below), with the pure JavaScript tokenizer. Each text gets the record's prefix
// (e5's "query: "); its vector is pooled as the record says (e5: the average over its tokens;
// bge-m3: the first token's), scaled to length 1 (the model file does not pool by itself).
// e5 checked against the makers' own vectors on 25 October 2026: a cosine of 1.0000 at full precision.

import { Tokenizer } from "@huggingface/tokenizers";
import {
  BUILT_IN_THREADS,
  E5_SMALL,
  type Embedder,
  type LoadedModel,
  type ModelRecord,
  platform,
  recordId,
  runnerFor,
  type SystemName,
} from "@pompom/core";

export const DIM = E5_SMALL.dim;

/** The reader's version: vectors from another model, runner, pooling or prefix are never mixed. */
export const READER = "e5-small-q8/onnx-node-1.30/mean/query-1";
/** The WebAssembly runner's: its numbers differ slightly, so its vectors are kept apart. */
export const READER_WEB = "e5-small-q8/onnx-web-1.30/mean/query-1";

/**
 * The reader's version for a record and a runner. e5's keeps the names its vectors were written
 * under; any other model's is its whole record (`recordId`), so a change to any of it is new.
 */
export function readerFor(r: ModelRecord, web: boolean): string {
  if (recordId(r) === recordId(E5_SMALL)) return web ? READER_WEB : READER;
  return `${recordId(r)}/${web ? "onnx-web-1.30" : "onnx-node-1.30"}`;
}

/** The files as read and checked. The loader takes the model's bytes and lets go of them. */
export type ModelFiles = LoadedModel;

interface Session {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown }>>;
  release?(): Promise<void>;
}

type Ort = {
  Tensor: new (type: "int64", data: BigInt64Array, dims: number[]) => unknown;
};

/** The native runner, or undefined where it has no files for this system or will not load. */
async function nativeSession(
  model: Uint8Array,
): Promise<{ ort: Ort; session: Session; web: boolean } | undefined> {
  try {
    // The package is CommonJS: its exports come as `default` or as the module, by loader.
    const mod = await import("onnxruntime-node");
    const ort = ((mod as unknown as { default?: typeof mod }).default ?? mod) as typeof mod.default;
    const session = (await ort.InferenceSession.create(model, {
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
      executionMode: "sequential",
      graphOptimizationLevel: "all",
    })) as unknown as Session;
    return { ort: ort as unknown as Ort, session, web: false };
  } catch {
    return undefined;
  }
}

/** The WebAssembly runner, the same everywhere: two threads, its file beside Pompom's code. */
async function webSession(
  model: Uint8Array,
): Promise<{ ort: Ort; session: Session; web: boolean }> {
  const ort = await import("onnxruntime-web");
  ort.env.wasm.numThreads = BUILT_IN_THREADS;
  const session = (await ort.InferenceSession.create(model, {
    graphOptimizationLevel: "all",
  })) as unknown as Session;
  return { ort: ort as unknown as Ort, session, web: true };
}

// Which runner this system may use (Windows: the WebAssembly one, no telemetry, ever), and its
// threads: kept in core, where `pompom version --check` checks the engine the runner would use.
export { runnerFor } from "@pompom/core";

/**
 * The model ready to read. `files.model` is the bytes already checked against their hash: the same
 * copy is handed to the runner, so the file cannot change between the check and the load. Once the
 * runner has its own copy, `files.model` is emptied, so the checked bytes (585 MB for bge-m3) are
 * not held for the worker's life by whoever keeps `files` (docs/search-by-meaning-plan.md, step 2).
 */
// Ending a worker thread while onnxruntime-node is inside a session's run aborts the whole process
// (Napi::Error, exit 134: Stream D's heavy-work bench, 15 November 2026). A model worker is never
// stopped from outside while it may run: asked to end, it starts no more runs, says so once the run
// in flight is over, and only then is stopped (`endModelWorker` in core).
let runsInFlight = 0;
let runsStopped = false;
const runsOver: Array<() => void> = [];

/**
 * In a model worker: start no more model runs; settles once no run (or model loading) is in
 * flight in this thread. Runs asked for afterwards never start and never settle.
 */
export function stopModelRuns(): Promise<void> {
  runsStopped = true;
  if (runsInFlight === 0) return Promise.resolve();
  return new Promise((resolve) => runsOver.push(resolve));
}

/** `work` counted as a native run in flight; never started once runs are stopped. Exported for tests. */
export async function asModelRun<T>(work: () => Promise<T>): Promise<T> {
  if (runsStopped) return new Promise<T>(() => {});
  runsInFlight++;
  try {
    return await work();
  } finally {
    runsInFlight--;
    if (runsInFlight === 0) for (const r of runsOver.splice(0)) r();
  }
}

export async function loadEmbedder(
  files: ModelFiles,
  o: {
    /** Which model: e5-small (related notes) unless said. */
    record?: ModelRecord;
    /** Tests only: the WebAssembly runner even where the native one loads, or this system's choice. */
    runner?: "web";
    platform?: SystemName;
  } = {},
): Promise<Embedder & { close(): Promise<void> }> {
  const r = o.record ?? E5_SMALL;
  const DIMS = r.dim;
  const asWeb = o.runner === "web" || runnerFor(o.platform ?? platform().system) === "web";
  const model = files.model;
  let loaded: Awaited<ReturnType<typeof webSession>>;
  try {
    loaded = await asModelRun(
      async () => (asWeb ? undefined : await nativeSession(model)) ?? (await webSession(model)),
    );
  } finally {
    files.model = new Uint8Array(0);
  }
  const { ort, session, web } = loaded;
  const reader = readerFor(r, web);
  const tok = new Tokenizer(files.tokenizer as never, files.tokenizerConfig as never);
  const ids = (text: string) => tok.encode(text).ids as number[];
  return {
    reader,
    count: (text) => ids(text).length,
    async embed(texts) {
      const encs = texts.map((t) => ids(`${r.prefix}${t}`).slice(0, r.maxTokens));
      const n = encs.length;
      const len = Math.max(1, ...encs.map((e) => e.length));
      const input = new BigInt64Array(n * len);
      const mask = new BigInt64Array(n * len);
      encs.forEach((e, i) => {
        e.forEach((id, j) => {
          input[i * len + j] = BigInt(id);
          mask[i * len + j] = 1n;
        });
      });
      const feeds: Record<string, unknown> = {
        input_ids: new ort.Tensor("int64", input, [n, len]),
        attention_mask: new ort.Tensor("int64", mask, [n, len]),
      };
      if (session.inputNames.includes("token_type_ids"))
        feeds.token_type_ids = new ort.Tensor("int64", new BigInt64Array(n * len), [n, len]);
      const out = await asModelRun(() => session.run(feeds));
      // The model's last layer, by its name where it has one (bge-m3 also gives a pooled output).
      const name = session.outputNames.includes("last_hidden_state")
        ? "last_hidden_state"
        : (session.outputNames[0] as string);
      const h = out[name]?.data as Float32Array;
      return encs.map((e, i) => {
        const v = new Float32Array(DIMS);
        // "cls": the first token's numbers; "mean": the sum over its tokens (scaled away below).
        const upto = r.pooling === "cls" ? Math.min(1, e.length) : e.length;
        for (let j = 0; j < upto; j++) {
          const o = (i * len + j) * DIMS;
          for (let d = 0; d < DIMS; d++) v[d] = (v[d] as number) + (h[o + d] as number);
        }
        let s = 0;
        for (let d = 0; d < DIMS; d++) s += (v[d] as number) * (v[d] as number);
        const k = s > 0 ? 1 / Math.sqrt(s) : 0;
        for (let d = 0; d < DIMS; d++) v[d] = (v[d] as number) * k;
        return v;
      });
    },
    async close() {
      await session.release?.();
    },
  };
}
