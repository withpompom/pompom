// Which runner the embedder takes, without the model (rule 7): on Windows ONNX Runtime's native
// build is never imported, and a WebAssembly failure there is reported, not answered by falling
// back to native. Both runners are stand-ins here; the real model's check is in embed.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  nativeImported: 0,
  nativeCreate: 0,
  webCreate: 0,
  /** When set, the WebAssembly stand-in loads and gives these hidden states for every text. */
  hidden: null as null | ((tokens: number, dim: number) => number[]),
  /** Every text the tokenizer was given. */
  encoded: [] as string[],
}));

// Each word is one token: enough to check pooling without the real tokenizer.
vi.mock("@huggingface/tokenizers", () => ({
  Tokenizer: class {
    encode(t: string) {
      seen.encoded.push(t);
      return {
        ids: t
          .split(/\s+/)
          .filter(Boolean)
          .map((_, i) => i + 1),
      };
    }
  },
}));

vi.mock("onnxruntime-node", () => {
  seen.nativeImported++;
  // CommonJS, as the real package: the loader reads `default` first.
  const ort = {
    InferenceSession: {
      create: async () => {
        seen.nativeCreate++;
        throw new Error("native runner stand-in");
      },
    },
  };
  return { default: ort, ...ort };
});

vi.mock("onnxruntime-web", () => ({
  env: { wasm: {} },
  Tensor: class {
    constructor(
      public type: string,
      public data: BigInt64Array,
      public dims: number[],
    ) {}
  },
  InferenceSession: {
    create: async () => {
      seen.webCreate++;
      const hidden = seen.hidden;
      if (!hidden) throw new Error("web runner failed");
      return {
        inputNames: ["input_ids", "attention_mask"],
        // A pooled output first, as bge-m3 has: the last layer is taken by its name.
        outputNames: ["sentence_embedding", "last_hidden_state"],
        run: async (feeds: Record<string, { dims: number[] }>) => {
          const [n, len] = (feeds.input_ids as { dims: number[] }).dims as [number, number];
          const one = hidden(len, 1024);
          const data = new Float32Array(n * one.length);
          for (let i = 0; i < n; i++) data.set(one, i * one.length);
          return {
            sentence_embedding: { data: new Float32Array(n * 1024).fill(9) },
            last_hidden_state: { data },
          };
        },
      };
    },
  },
}));

import { BGE_M3, E5_SMALL } from "@pompom/core";
import { loadEmbedder, runnerFor } from "./embed.ts";

const files = { model: new Uint8Array(), tokenizer: {}, tokenizerConfig: {} };

beforeEach(() => {
  seen.nativeCreate = 0;
  seen.webCreate = 0;
  seen.hidden = null;
  seen.encoded = [];
});

describe("which runner a system takes (rule 7)", () => {
  it("Windows never loads the native build, whose ETW telemetry provider cannot be switched off", () => {
    expect(runnerFor("win32")).toBe("web");
    expect(runnerFor("darwin")).toBe("native");
    expect(runnerFor("linux")).toBe("native");
  });

  it("on Windows the loader never imports the native build, and a WebAssembly failure is not answered by native", async () => {
    await expect(loadEmbedder(files, { platform: "win32" })).rejects.toThrow("web runner failed");
    expect(seen.webCreate).toBe(1);
    expect(seen.nativeCreate).toBe(0);
    expect(seen.nativeImported).toBe(0);
  });

  it("elsewhere the loader tries native first and takes WebAssembly only when native will not load", async () => {
    await expect(loadEmbedder(files, { platform: "darwin" })).rejects.toThrow("web runner failed");
    expect(seen.nativeCreate).toBe(1);
    expect(seen.webCreate).toBe(1);
  });

  it("lets go of the checked bytes once the runner has them, even when it fails", async () => {
    const big = { model: new Uint8Array(1000), tokenizer: {}, tokenizerConfig: {} };
    await expect(loadEmbedder(big, { platform: "win32" })).rejects.toThrow("web runner failed");
    expect(big.model.length).toBe(0);
  });
});

describe("the model as its record says (docs/search-by-meaning-plan.md, section 6)", () => {
  // Token j's numbers: 1 at place j, so first-token and average pooling give different vectors.
  const states = (tokens: number, dim: number) => {
    const out = new Array<number>(tokens * dim).fill(0);
    // Not of length 1, so the scaling is seen.
    for (let j = 0; j < tokens; j++) out[j * dim + j] = 2;
    return out;
  };

  it("bge-m3: the first token's numbers from the last layer, 1,024 of them, length 1, no prefix", async () => {
    seen.hidden = states;
    const e = await loadEmbedder(
      { model: new Uint8Array(8), tokenizer: {}, tokenizerConfig: {} },
      { record: BGE_M3, platform: "win32" },
    );
    const [v] = await e.embed(["three words here"]);
    expect(v?.length).toBe(1024);
    expect([v?.[0], v?.[1], v?.[2]]).toEqual([1, 0, 0]);
    // No prefix: the model was given the words as they are.
    expect(seen.encoded.at(-1)).toBe("three words here");
  });

  it("e5-small: the average over its tokens, with its prefix", async () => {
    seen.hidden = (tokens) => states(tokens, 384);
    const e = await loadEmbedder(
      { model: new Uint8Array(8), tokenizer: {}, tokenizerConfig: {} },
      { record: E5_SMALL, platform: "win32" },
    );
    const [v] = await e.embed(["two words"]);
    expect(seen.encoded.at(-1)).toBe("query: two words");
    // "query: two words" is three tokens, each 1/sqrt(3) after scaling.
    expect(v?.length).toBe(384);
    expect(v?.[0]).toBeCloseTo(1 / Math.sqrt(3), 5);
    expect(v?.[2]).toBeCloseTo(1 / Math.sqrt(3), 5);
  });
});
