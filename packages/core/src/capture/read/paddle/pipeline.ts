// The whole reading of one picture with PP-OCRv5 mobile (docs/picture-reader-plan.md, section 2,
// item 1): detect, cut each line out straightened, turn upside-down lines round, recognise in
// batches by width, decode, and put lines in reading order. The models run through an injected
// `Runner`, so the steps are tested without ONNX Runtime, and the pixels go through the canvas.
import type { Canvas, Image, SKRSContext2D } from "@napi-rs/canvas";
import { MOST_PIXELS } from "../../picture-bytes.ts";
import { type Checked, checkPicture } from "./check.ts";
import { decodeLine, numberShapes } from "./decode.ts";
import { boxesFromMap, DETECT_DEFAULTS, type DetectOptions, type Quad } from "./geometry.ts";
import { type ReadBox, type ReadLine, readingOrder } from "./lines.ts";
import { type FoundCode, findCodes, QR_MOST_PIXELS } from "./qr.ts";

/** A reading stopped by its caller (a cancel), between one model's run and the next. */
export class Stopped extends Error {
  constructor() {
    super("The reading was stopped.");
  }
}

/** Asked between steps: true stops the reading with `Stopped`. */
export type Stop = () => boolean;

const never: Stop = () => false;

function check(stop: Stop): void {
  if (stop()) throw new Stopped();
}

/** One model: a float32 input of `dims`, its first output's data and dims back. */
export type Runner = (
  input: Float32Array,
  dims: number[],
) => Promise<{ data: Float32Array; dims: readonly number[] }>;

export type Models = { det: Runner; cls: Runner; rec: Runner; names: string[] };

export type Canvases = { createCanvas: (w: number, h: number) => Canvas };

export type ReadOptions = {
  /** The detector's longest side, and its tiles' (plan, item 11). */
  maxSide: number;
  /** The most pixels the detector sees a picture at, down to half size and no further. */
  detectPixels: number;
  detect: DetectOptions;
  /** Lines this many at a time through the recogniser. */
  batch: number;
  /** A line turned round when the classifier says "180" at least this surely. */
  flipAbove: number;
  /** Lines read below this confidence are dropped. */
  minConfidence: number;
};

export const READ_DEFAULTS: ReadOptions = {
  maxSide: 1920,
  // Measured on the accuracy day (plan, Step 1 notes): 1, 2.5 and 6 megapixels read 87.0, 91.0
  // and 91.5% of known lines alike, at about the same time, recognition being most of it.
  detectPixels: 6_000_000,
  detect: DETECT_DEFAULTS,
  batch: 6,
  flipAbove: 0.9,
  minConfidence: 0.5,
};

const REC_H = 48;
const REC_MIN_W = 320;
const CLS_W = 192;
/** The longest line cut out, in recogniser pixels (a 40 to 1 line). */
const REC_MAX_W = REC_H * 40;

/** Pixels as a CHW float tensor, channels in BGR order as PaddleOCR's models were trained. */
export function toTensor(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  mean: readonly number[],
  std: readonly number[],
  into?: Float32Array,
  intoWidth = width,
  offset = 0,
): Float32Array {
  const plane = height * intoWidth;
  const out = into ?? new Float32Array(3 * plane);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const o = offset + y * intoWidth + x;
      for (let c = 0; c < 3; c++) {
        const v = (rgba[i + 2 - c] as number) / 255; // B, G, R
        out[o + c * plane] = (v - (mean[c] as number)) / (std[c] as number);
      }
    }
  return out;
}

/** Draws the quad's contents straightened into a `w` by `h` canvas (an affine map: tl, tr, bl). */
export function cutOut(
  img: Image | Canvas,
  quad: Quad,
  w: number,
  h: number,
  kit: Canvases,
): SKRSContext2D {
  const [tl, tr, , bl] = quad;
  const ux = tr.x - tl.x;
  const uy = tr.y - tl.y;
  const vx = bl.x - tl.x;
  const vy = bl.y - tl.y;
  const det = ux * vy - uy * vx || 1e-9;
  // inverse of [u v], scaled by w and h
  const a = (w * vy) / det;
  const c = (-w * vx) / det;
  const b = (-h * uy) / det;
  const d = (h * ux) / det;
  const g = kit.createCanvas(w, h).getContext("2d");
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.setTransform(a, b, c, d, -(a * tl.x + c * tl.y), -(b * tl.x + d * tl.y));
  g.drawImage(img as Image, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return g;
}

const side = (p: { x: number; y: number }, q: { x: number; y: number }) =>
  Math.hypot(q.x - p.x, q.y - p.y);

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];
/** Tiles overlap by this many detector pixels, so a line across a border is seen whole in one. */
export const TILE_OVERLAP = 128;

/** Runs the detector on a canvas region, padded white to a multiple of 32 on each side. */
async function detectRegion(
  src: Canvas,
  x: number,
  y: number,
  w: number,
  h: number,
  models: Models,
  kit: Canvases,
): Promise<{ data: Float32Array; mw: number; mh: number }> {
  const pw = Math.max(32, Math.ceil(w / 32) * 32);
  const ph = Math.max(32, Math.ceil(h / 32) * 32);
  const g = kit.createCanvas(pw, ph).getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, pw, ph);
  g.drawImage(src, x, y, w, h, 0, 0, w, h);
  const input = toTensor(g.getImageData(0, 0, pw, ph).data, pw, ph, DET_MEAN, DET_STD);
  const det = await models.det(input, [1, 3, ph, pw]);
  return {
    data: det.data,
    mw: det.dims[det.dims.length - 1] as number,
    mh: det.dims[det.dims.length - 2] as number,
  };
}

/** The scale the detector sees a picture at: within the pixel budget, never below half size. */
export function detectScale(width: number, height: number, options: ReadOptions): number {
  return Math.min(1, Math.max(0.5, Math.sqrt(options.detectPixels / (width * height))));
}

/**
 * The detector's map of the whole picture (plan, item 11). The picture is seen at
 * `detectScale()`: whole when it then fits `maxSide`, else in overlapping tiles of `maxSide`,
 * their maps joined (the larger value where they overlap), so a large screenshot's small text is
 * not lost and a line across a border is one region.
 */
export async function detectMap(
  img: Image,
  models: Models,
  kit: Canvases,
  options: ReadOptions = READ_DEFAULTS,
  stop: Stop = never,
): Promise<{ map: Float32Array; mw: number; mh: number; tiles: number }> {
  const side = options.maxSide;
  const s = detectScale(img.width, img.height, options);
  const mw = Math.max(1, Math.round(img.width * s));
  const mh = Math.max(1, Math.round(img.height * s));
  const seen = kit.createCanvas(mw, mh);
  const sg = seen.getContext("2d");
  sg.imageSmoothingQuality = "high";
  sg.drawImage(img, 0, 0, mw, mh);
  if (mw <= side && mh <= side) {
    const d = await detectRegion(seen, 0, 0, mw, mh, models, kit);
    const map = new Float32Array(mw * mh);
    for (let r = 0; r < mh; r++) map.set(d.data.subarray(r * d.mw, r * d.mw + mw), r * mw);
    return { map, mw, mh, tiles: 1 };
  }
  const map = new Float32Array(mw * mh);
  const step = side - TILE_OVERLAP;
  const starts = (n: number) => {
    const out = [0];
    for (let last = 0; last + side < n; out.push(last)) last = Math.min(n - side, last + step);
    return out;
  };
  let tiles = 0;
  for (const y of starts(mh))
    for (const x of starts(mw)) {
      const w = Math.min(side, mw - x);
      const h = Math.min(side, mh - y);
      check(stop);
      const d = await detectRegion(seen, x, y, w, h, models, kit);
      tiles++;
      for (let r = 0; r < h; r++)
        for (let q = 0; q < w; q++) {
          const v = d.data[r * d.mw + q] as number;
          const at = (y + r) * mw + x + q;
          if (v > (map[at] as number)) map[at] = v;
        }
    }
  return { map, mw, mh, tiles };
}

/** Reads one decoded picture. Lines come back in reading order, extents in picture pixels. */
export async function readPicture(
  img: Image,
  models: Models,
  kit: Canvases,
  options: ReadOptions = READ_DEFAULTS,
): Promise<ReadLine[]> {
  return (await readLines(img, models, kit, options)).lines;
}

/** Reads one decoded picture; `complete` is false when regions past the limit were left out. */
export async function readLines(
  img: Image,
  models: Models,
  kit: Canvases,
  options: ReadOptions = READ_DEFAULTS,
  stop: Stop = never,
): Promise<{ lines: ReadLine[]; complete: boolean }> {
  const W = img.width;
  const H = img.height;
  // 1. detect
  const { map, mw, mh } = await detectMap(img, models, kit, options, stop);
  check(stop);
  const report = { dropped: 0 };
  const boxes = boxesFromMap(map, mw, mh, W, H, options.detect, report).filter((b) => {
    const [tl, tr, , bl] = b.quad;
    // Vertical text is not read in 0.1 (plan, item 11).
    return side(tl, tr) >= side(tl, bl) / 1.5;
  });
  const complete = report.dropped === 0;
  if (!boxes.length) return { lines: [], complete };
  check(stop);
  // 2. each line's width at the recogniser's height; lines taken in batches of similar width, so
  // only one batch's cut-outs and tensors are held at a time (Claude review)
  const lines = boxes.map((b) => {
    const [tl, tr, , bl] = b.quad;
    const ratio = side(tl, tr) / Math.max(1, side(tl, bl));
    return { quad: b.quad, w: Math.min(REC_MAX_W, Math.max(1, Math.round(REC_H * ratio))) };
  });
  const order = lines.map((_, i) => i).sort((a, b) => (lines[a]?.w ?? 0) - (lines[b]?.w ?? 0));
  const read: ReadBox[] = [];
  for (let s = 0; s < order.length; s += options.batch) {
    check(stop);
    const ids = order.slice(s, s + options.batch);
    const batch = ids.map((id) => {
      const l = lines[id] as (typeof lines)[number];
      return { ...l, g: cutOut(img, l.quad, l.w, REC_H, kit) };
    });
    // 3. turn upside-down lines round
    const clsIn = new Float32Array(batch.length * 3 * REC_H * CLS_W);
    batch.forEach((l, i) => {
      const cw = Math.min(CLS_W, l.w);
      const g = kit.createCanvas(cw, REC_H).getContext("2d");
      g.drawImage(l.g.canvas, 0, 0, cw, REC_H);
      toTensor(
        g.getImageData(0, 0, cw, REC_H).data,
        cw,
        REC_H,
        [0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
        clsIn,
        CLS_W,
        i * 3 * REC_H * CLS_W,
      );
    });
    const cls = await models.cls(clsIn, [batch.length, 3, REC_H, CLS_W]);
    check(stop);
    batch.forEach((l, i) => {
      const p180 = cls.data[i * 2 + 1] as number;
      if (p180 >= options.flipAbove) {
        const g = kit.createCanvas(l.w, REC_H).getContext("2d");
        g.translate(l.w, REC_H);
        g.rotate(Math.PI);
        g.drawImage(l.g.canvas, 0, 0);
        l.g = g;
      }
    });
    // 4. recognise
    const bw = Math.max(REC_MIN_W, ...batch.map((l) => l.w));
    const recIn = new Float32Array(batch.length * 3 * REC_H * bw);
    batch.forEach((l, k) => {
      toTensor(
        l.g.getImageData(0, 0, l.w, REC_H).data,
        l.w,
        REC_H,
        [0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
        recIn,
        bw,
        k * 3 * REC_H * bw,
      );
    });
    const rec = await models.rec(recIn, [batch.length, 3, REC_H, bw]);
    const steps = rec.dims[1] as number;
    const classes = rec.dims[2] as number;
    // A dictionary that is not the model's would read every line wrongly, silently (Claude review).
    if (classes !== models.names.length)
      throw new Error(
        `The recogniser has ${classes} classes; its dictionary ${models.names.length}.`,
      );
    batch.forEach((l, k) => {
      const one = rec.data.subarray(k * steps * classes, (k + 1) * steps * classes);
      const d = decodeLine(one, steps, classes, models.names);
      if (d.confidence < options.minConfidence || !d.text.trim()) return;
      const shaped = numberShapes(d.text);
      const q = l.quad;
      read.push({
        text: shaped.trim(),
        ...(shaped !== d.text ? { raw: d.text.trim() } : {}),
        confidence: d.confidence,
        left: Math.max(0, Math.min(...q.map((p) => p.x))),
        top: Math.max(0, Math.min(...q.map((p) => p.y))),
        right: Math.min(W, Math.max(...q.map((p) => p.x))),
        bottom: Math.min(H, Math.max(...q.map((p) => p.y))),
      });
    });
  }
  // 5. reading order
  return { lines: readingOrder(read), complete };
}

/** The decoder's shape against the header's, either way round (a JPEG's EXIF turning). */
const sameShape = (img: { width: number; height: number }, h: { width: number; height: number }) =>
  (img.width === h.width && img.height === h.height) ||
  (img.width === h.height && img.height === h.width);

export type BytesRead =
  | {
      ok: true;
      lines: ReadLine[];
      /** QR codes, extents in picture pixels; their payloads are text, never followed. */
      codes: FoundCode[];
      /** False when text regions or codes past the limits were left out: never a whole reading. */
      complete: boolean;
      width: number;
      height: number;
      frames: number;
    }
  | Exclude<Checked, { ok: true }>;

/**
 * Reads a picture's bytes: checked before anything decodes them (`checkPicture()`: kind, the 40
 * megapixel limit, frames from the file's own metadata), then decoded and read. Only the first
 * frame of an animated picture is read; `frames` says how many there are.
 */
export async function readBytes(
  bytes: Buffer,
  models: Models,
  kit: Canvases & { loadImage: (b: Buffer) => Promise<Image> },
  options: ReadOptions = READ_DEFAULTS,
  stop: Stop = never,
): Promise<BytesRead> {
  const checked = checkPicture(bytes);
  if (!checked.ok) return checked;
  let img: Image;
  try {
    img = await kit.loadImage(bytes);
  } catch {
    // A file that passed the header checks but does not decode (cut short, damaged).
    return { ok: false, reason: "not-a-picture" };
  }
  // The decoder's shape must be the header's: a disagreement is a file built to mislead.
  if (img.width * img.height > MOST_PIXELS) return { ok: false, reason: "too-large" };
  if (!sameShape(img, checked)) return { ok: false, reason: "not-a-picture" };
  check(stop);
  const read = await readLines(img, models, kit, options, stop);
  check(stop);
  const qr = await readCodes(img, kit);
  return {
    ok: true,
    lines: read.lines,
    codes: qr.codes,
    complete: read.complete && qr.complete,
    width: img.width,
    height: img.height,
    frames: checked.frames,
  };
}

/** QR codes in a decoded picture, looked at no larger than `QR_MOST_PIXELS`. */
export async function readCodes(
  img: Image,
  kit: Canvases,
): Promise<{ codes: FoundCode[]; complete: boolean }> {
  const scale = Math.min(1, Math.sqrt(QR_MOST_PIXELS / (img.width * img.height)));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const g = kit.createCanvas(w, h).getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.drawImage(img, 0, 0, w, h);
  const found = await findCodes(g.getImageData(0, 0, w, h).data, w, h);
  return {
    complete: found.complete,
    codes: found.codes.map((c) => ({
      text: c.text,
      left: c.left / scale,
      top: c.top / scale,
      right: c.right / scale,
      bottom: c.bottom / scale,
    })),
  };
}
