// The real model, when a copy is on this computer (POMPOM_MODEL_DIR, a folder holding its three
// files): both runners give vectors of length 1 that agree, and the reader's version says which ran.
// Skipped otherwise: the suites never download it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BGE_M3, recordId } from "@pompom/core";
import { describe, expect, it } from "vitest";
import { loadEmbedder, READER, READER_WEB } from "./embed.ts";

const dir = process.env.POMPOM_MODEL_DIR;
const here = !!dir && existsSync(join(dir, "model_int8.onnx"));
const files = () => ({
  model: readFileSync(join(dir as string, "model_int8.onnx")),
  tokenizer: JSON.parse(readFileSync(join(dir as string, "tokenizer.json"), "utf8")),
  tokenizerConfig: JSON.parse(readFileSync(join(dir as string, "tokenizer_config.json"), "utf8")),
});

describe.skipIf(!here)("the embedding model's two runners", () => {
  it("agree, and say which ran", async () => {
    const texts = ["The gripper's fingers slip on glass.", "夹爪的力矩不够时会打滑。"];
    // This system's own runner: native, except on Windows, where it is WebAssembly (rule 7).
    const native = await loadEmbedder(files());
    const web = await loadEmbedder(files(), { runner: "web" });
    expect(native.reader).toBe(process.platform === "win32" ? READER_WEB : READER);
    expect(web.reader).toBe(READER_WEB);
    const a = await native.embed(texts);
    const b = await web.embed(texts);
    for (let i = 0; i < texts.length; i++) {
      let dot = 0;
      let len = 0;
      for (let d = 0; d < 384; d++) {
        dot += (a[i]?.[d] ?? 0) * (b[i]?.[d] ?? 0);
        len += (a[i]?.[d] ?? 0) ** 2;
      }
      expect(Math.sqrt(len)).toBeCloseTo(1, 4);
      expect(dot).toBeGreaterThan(0.999);
    }
    await native.close();
    await web.close();
    // On Windows the WebAssembly runner is taken without being asked for.
    const windows = await loadEmbedder(files(), { platform: "win32" });
    expect(windows.reader).toBe(READER_WEB);
    await windows.close();
  }, 60_000);
});

// bge-m3, search by meaning's model, when a copy is here (POMPOM_BGE_DIR): described by its record,
// first token's numbers, length 1, 1,024 numbers, and a sentence closer to its translation than to
// an unrelated one. Skipped otherwise.
const bge = process.env.POMPOM_BGE_DIR;
const bgeHere = !!bge && existsSync(join(bge, "model_int8.onnx"));
describe.skipIf(!bgeHere)("bge-m3 from its record", () => {
  it("reads as its record says", async () => {
    const read = (n: string) => readFileSync(join(bge as string, n));
    const files = {
      model: read("model_int8.onnx"),
      tokenizer: JSON.parse(read("tokenizer.json").toString("utf8")),
      tokenizerConfig: JSON.parse(read("tokenizer_config.json").toString("utf8")),
    };
    const e = await loadEmbedder(files, { record: BGE_M3 });
    expect(files.model.length).toBe(0);
    expect(e.reader.startsWith(`${recordId(BGE_M3)}/onnx-`)).toBe(true);
    const [en, zh, other] = await e.embed([
      "The gripper slips when the torque is too low.",
      "夹爪的力矩不够时会打滑。",
      "A recipe for lemon cake with poppy seeds.",
    ]);
    const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
    expect(en?.length).toBe(1024);
    expect(Math.sqrt(dot(en as Float32Array, en as Float32Array))).toBeCloseTo(1, 4);
    expect(dot(en as Float32Array, zh as Float32Array)).toBeGreaterThan(
      dot(en as Float32Array, other as Float32Array) + 0.2,
    );
    await e.close();
  }, 120_000);
});
