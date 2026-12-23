// The PDF picture drawer: a short process of its own that draws one page of a PDF, the one place
// native code (Skia, through @napi-rs/canvas) meets an untrusted PDF (docs/capture-step4-plan.md,
// part A item 7). Started by the checker after the text reader, never beside it; it writes one frame
// with the picture as PNG, or `fail`, and nothing anywhere else. With no page given it draws the
// first, 1440 pixels wide, for the card; given a page and a resolution, that page at that many dots
// an inch, for Pompom Read to read a scanned page (docs/capture-step5-plan.md, part A item 4).
//
//   node <flags> pdf-picture.js <pdf.js module URL> <canvas module URL> <pdf path> [page dpi]
import { readFileSync } from "node:fs";
import { frame, resourceDir } from "./frames.ts";

const [moduleUrl, canvasUrl, path, pageArg, dpiArg] = process.argv.slice(2);

/** The picture's width, and the most pixels it may have (the capture plan's picture limit). */
const WIDTH = 1440;
const MOST_PIXELS = 40_000_000;

function send(value: unknown): Promise<void> {
  return new Promise((resolve) => {
    if (process.stdout.write(frame(value))) resolve();
    else process.stdout.once("drain", () => resolve());
  });
}

async function main() {
  if (!moduleUrl || !canvasUrl || !path)
    throw new Error("usage: pdf-picture <pdfjs> <canvas> <pdf>");
  const canvasModule = (await import(canvasUrl)) as typeof import("@napi-rs/canvas");
  // pdf.js looks for the canvas package by its own name, through a link this process may not read;
  // the drawing classes it wants are given here, from the canvas module already loaded.
  const g = globalThis as Record<string, unknown>;
  g.DOMMatrix ??= canvasModule.DOMMatrix;
  g.Path2D ??= canvasModule.Path2D;
  g.ImageData ??= canvasModule.ImageData;
  const pdfjs = (await import(moduleUrl)) as typeof import("pdfjs-dist/legacy/build/pdf.mjs");
  /**
   * The canvases pdf.js makes for itself (a page's text in a font not in the PDF, patterns,
   * masks), from the canvas module already loaded: its own factory asks for the package by name,
   * which this process may not look up, so such a page was never drawn.
   */
  type Pair = { canvas: { width: number; height: number } | null; context: unknown };
  class CanvasFactory {
    create(width: number, height: number): Pair {
      if (width <= 0 || height <= 0) throw new Error("Invalid canvas size");
      const canvas = canvasModule.createCanvas(width, height);
      return { canvas, context: canvas.getContext("2d") };
    }
    reset(pair: Pair, width: number, height: number) {
      if (!pair.canvas || width <= 0 || height <= 0) throw new Error("Invalid canvas size");
      pair.canvas.width = width;
      pair.canvas.height = height;
    }
    destroy(pair: Pair) {
      if (!pair.canvas) throw new Error("Canvas is not specified");
      pair.canvas.width = pair.canvas.height = 0;
      pair.canvas = null;
      pair.context = null;
    }
    getNoAlphaContext(canvas: { getContext: (k: "2d", o: object) => unknown }) {
      return canvas.getContext("2d", { alpha: false });
    }
  }
  // A file path, not the address's own: spaces, other letters and Windows drives as they are.
  const base = resourceDir(moduleUrl);
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(readFileSync(path)),
    enableXfa: false,
    CanvasFactory: CanvasFactory as never,
    disableFontFace: true,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    maxImageSize: MOST_PIXELS,
    canvasMaxAreaInBytes: MOST_PIXELS * 4,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
    verbosity: 0,
  }).promise;
  const n = pageArg === undefined ? 1 : Number(pageArg);
  const dpi = dpiArg === undefined ? 0 : Number(dpiArg);
  if (!Number.isSafeInteger(n) || n < 1 || n > doc.numPages) throw new Error("No such page.");
  if (!Number.isFinite(dpi) || dpi < 0 || dpi > 600) throw new Error("No such resolution.");
  const page = await doc.getPage(n);
  const first = page.getViewport({ scale: 1 });
  // A PDF's unit is a point, 72 to the inch.
  let scale = dpi > 0 ? dpi / 72 : WIDTH / first.width;
  if (first.width * scale * first.height * scale > MOST_PIXELS)
    scale = Math.sqrt(MOST_PIXELS / (first.width * first.height));
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));
  const canvas = canvasModule.createCanvas(width, height);
  const context = canvas.getContext("2d");
  // A page is drawn on white, as a reader shows it, so a transparent page never shows the card.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport,
  }).promise;
  const png = await canvas.encode("png");
  await send({ k: "picture", width, height, png: Buffer.from(png).toString("base64") });
  await doc.loadingTask.destroy();
}

const finish = () => process.stdout.end(() => process.exit(0));
main().then(finish, async () => {
  await send({ k: "fail", reason: "undrawn" });
  finish();
});
