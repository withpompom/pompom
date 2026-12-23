// Inside the Linux wall (run.sh): zxing's WebAssembly loads and reads under the 4 GB address-space
// limit, which needs Node's --disable-wasm-trap-handler (Codex review of steps 2 and 3).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(`${process.argv[2]}/package.json`);
const wasmPath = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
const { readBarcodes, setZXingModuleOverrides } = await import(
  require.resolve("zxing-wasm/reader")
);
setZXingModuleOverrides({ wasmBinary: readFileSync(wasmPath).buffer });
const w = 64;
const data = new Uint8ClampedArray(w * w * 4).fill(255);
const found = await readBarcodes(
  { data, width: w, height: w, colorSpace: "srgb" },
  { formats: ["QRCode"] },
);
console.log(`ok WebAssembly ran, ${found.length} codes`);
