// A picture's width and height, read from the first bytes of its file, so the editor and the page
// hold its space before it loads (docs/code-and-pictures-plan.md, section 2, item 12; rule 17).
// Only numbers come out: nothing of the file is shown or sent.

/** As the picture is shown: a phone photo's turning (EXIF orientation 5 to 8) swaps the two. */
export interface Shape {
  width: number;
  height: number;
}

/** How much of a file is read: enough for every format here, the JPEG's EXIF block included. */
export const HEAD_BYTES = 256 * 1024;

const ok = (width: number, height: number): Shape | null =>
  width > 0 && height > 0 && width < 1e6 && height < 1e6 ? { width, height } : null;

function png(b: Buffer): Shape | null {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("latin1", 12, 16) !== "IHDR")
    return null;
  return ok(b.readUInt32BE(16), b.readUInt32BE(20));
}

function gif(b: Buffer): Shape | null {
  if (b.length < 10 || !/^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return null;
  return ok(b.readUInt16LE(6), b.readUInt16LE(8));
}

function bmp(b: Buffer): Shape | null {
  if (b.length < 26 || b.toString("latin1", 0, 2) !== "BM") return null;
  return ok(Math.abs(b.readInt32LE(18)), Math.abs(b.readInt32LE(22)));
}

function webp(b: Buffer): Shape | null {
  if (
    b.length < 30 ||
    b.toString("latin1", 0, 4) !== "RIFF" ||
    b.toString("latin1", 8, 12) !== "WEBP"
  )
    return null;
  const kind = b.toString("latin1", 12, 16);
  if (kind === "VP8 ") return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
  if (kind === "VP8L") {
    const bits = b.readUInt32LE(21);
    return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (kind === "VP8X") return ok(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
  return null;
}

/** The EXIF orientation in an APP1 block, or 1. */
function orientation(b: Buffer, at: number, end: number): number {
  if (b.toString("latin1", at, at + 6) !== "Exif\0\0") return 1;
  const tiff = at + 6;
  if (tiff + 8 > end) return 1;
  const little = b.toString("latin1", tiff, tiff + 2) === "II";
  const u16 = (o: number) => (little ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (little ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 1;
}

function jpeg(b: Buffer): Shape | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  let turn = 1;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] as number;
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = b.readUInt16BE(at + 2);
    if (marker === 0xe1) turn = orientation(b, at + 4, Math.min(b.length, at + 2 + length));
    // Start of frame, any kind but the table and marker ones that share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return null;
      const height = b.readUInt16BE(at + 5);
      const width = b.readUInt16BE(at + 7);
      return turn >= 5 && turn <= 8 ? ok(height, width) : ok(width, height);
    }
    at += 2 + length;
  }
  return null;
}

/** AVIF and HEIC: the `ispe` box gives the size, an `irot` of a quarter or three quarters swaps it. */
function isobmff(b: Buffer): Shape | null {
  if (b.length < 16 || b.toString("latin1", 4, 8) !== "ftyp") return null;
  const brand = b.toString("latin1", 8, 12);
  if (!/^(avif|avis|heic|heix|hevc|mif1|msf1)$/.test(brand)) return null;
  const ispe = b.indexOf("ispe", 0, "latin1");
  if (ispe < 4 || ispe + 16 > b.length) return null;
  const width = b.readUInt32BE(ispe + 8);
  const height = b.readUInt32BE(ispe + 12);
  const irot = b.indexOf("irot", 0, "latin1");
  const quarter =
    irot > 0 && irot + 5 <= b.length ? ((b[irot + 4] as number) & 3) % 2 === 1 : false;
  return quarter ? ok(height, width) : ok(width, height);
}

/** An SVG's own width and height, else its viewBox. Only plain numbers (px or none) count. */
function svg(b: Buffer): Shape | null {
  const text = b.toString("utf8", 0, Math.min(b.length, 8192));
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, "i").exec(tag)?.[1];
  const w = Number(attr("width"));
  const h = Number(attr("height"));
  if (w > 0 && h > 0) return ok(Math.round(w), Math.round(h));
  const box =
    /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(tag);
  return box ? ok(Math.round(Number(box[1])), Math.round(Number(box[2]))) : null;
}

/** The shape of a picture from its first bytes, or null when it cannot be told. */
export function shapeOf(head: Buffer): Shape | null {
  for (const read of [png, jpeg, gif, webp, isobmff, bmp, svg]) {
    try {
      const shape = read(head);
      if (shape) return shape;
    } catch {
      // A truncated or odd header: try the next format, then give up.
    }
  }
  return null;
}

/** What the shapes need of the vault: a file's size and time, and its first bytes. */
export interface PictureFiles {
  stat(path: string): { size: number; mtimeMs: number } | undefined;
  readHead(path: string, length: number): Buffer;
}

/** Shapes read once per file version, kept while the process runs. */
export class PictureShapes {
  #seen = new Map<string, Shape | null>();
  readonly #limit: number;
  vault: PictureFiles;
  constructor(vault: PictureFiles, limit = 5000) {
    this.vault = vault;
    this.#limit = limit;
  }

  /** The shape of each picture that is there and can be read; the others are left out. */
  of(paths: Iterable<string>): Record<string, Shape> {
    const out: Record<string, Shape> = {};
    for (const path of new Set(paths)) {
      const st = this.vault.stat(path);
      if (!st) continue;
      const key = `${path}\n${st.size}\n${st.mtimeMs}`;
      let shape = this.#seen.get(key);
      if (shape === undefined) {
        try {
          shape = shapeOf(this.vault.readHead(path, HEAD_BYTES));
        } catch {
          shape = null;
        }
        if (this.#seen.size >= this.#limit) this.#seen.clear();
        this.#seen.set(key, shape);
      }
      if (shape) out[path] = shape;
    }
    return out;
  }
}
