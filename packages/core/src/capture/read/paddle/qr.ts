// QR codes in a picture (docs/picture-reader-plan.md, section 2, item 1), as the Mac's reader
// returns them, since the privacy check reads them too (`pictureWords()`). Read with zxing-cpp
// compiled to WebAssembly (`zxing-wasm`, its reader only), loaded from the package's own file and
// checked against the sum kept here, never fetched: the library's default is a CDN, which rule 7
// forbids and the reader's wall would refuse anyway. Bounded: the picture is looked at no larger
// than `QR_MOST_PIXELS`, at most `QR_MOST_CODES` codes are taken, and each payload is text only,
// cut at `QR_MOST_CHARS`, never followed or opened. jsQR was measured first and dropped: on 8
// megapixels of noise it took 46 s, where this takes under 0.1 s.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

export const QR_MOST_PIXELS = 8_000_000;
export const QR_MOST_CODES = 4;
export const QR_MOST_CHARS = 4096;

export interface FoundCode {
  text: string;
  /** In the pixels given: left, top, right, bottom. */
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Zxing = typeof import("zxing-wasm/reader");

/** The reader's WebAssembly as zxing-wasm 3.1.6 publishes it, kept here so a changed package fails. */
const WASM_SHA256 = "5003fb4b88c4fbd1fd518a2fd8c8ad365c519e183a08c03a322dddfea3cea84e";

let ready: Promise<Zxing> | undefined;

/** The reader's module, its WebAssembly read from the package beside it and its sum checked. */
function zxing(): Promise<Zxing> {
  if (ready) return ready;
  const loading = (async () => {
    const z = await import("zxing-wasm/reader");
    const require = createRequire(import.meta.url);
    const wasm = readFileSync(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
    const sum = createHash("sha256").update(wasm).digest("hex");
    if (sum !== WASM_SHA256 || sum !== z.ZXING_WASM_SHA256)
      throw new Error("The QR reader's WebAssembly is not the one Pompom was built with.");
    const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
    await z.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
    return z;
  })();
  ready = loading;
  loading.catch(() => {
    if (ready === loading) ready = undefined;
  });
  return loading;
}

/** Codes in RGBA pixels, in the order the reader gives them. */
export async function findCodes(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  most = QR_MOST_CODES,
): Promise<{ codes: FoundCode[]; complete: boolean }> {
  const z = await zxing();
  const found = await z.readBarcodes(
    { data: rgba, width, height, colorSpace: "srgb" } as Parameters<Zxing["readBarcodes"]>[0],
    { formats: ["QRCode", "MicroQRCode"], maxNumberOfSymbols: most + 1, tryHarder: true },
  );
  const valid = found.filter((f) => f.isValid && f.text);
  // More codes than are taken, or a payload cut, is a reading not whole (Codex review).
  const complete = valid.length <= most && valid.every((f) => f.text.length <= QR_MOST_CHARS);
  const codes = valid.slice(0, most).map((f) => {
    const p = f.position;
    const xs = [p.topLeft.x, p.topRight.x, p.bottomLeft.x, p.bottomRight.x];
    const ys = [p.topLeft.y, p.topRight.y, p.bottomLeft.y, p.bottomRight.y];
    return {
      text: f.text.slice(0, QR_MOST_CHARS),
      left: Math.max(0, Math.min(...xs)),
      top: Math.max(0, Math.min(...ys)),
      right: Math.min(width, Math.max(...xs)),
      bottom: Math.min(height, Math.max(...ys)),
    };
  });
  return { codes, complete };
}
