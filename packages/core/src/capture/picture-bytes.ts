// A clipped page's pictures (docs/preview-additions-plan.md, section 2): PNG, JPEG, GIF or WebP by
// their bytes, never SVG; over 40 megapixels refused, read from the header; their metadata (a
// camera's GPS among it) taken out chunk by chunk, without decoding the picture.
import { shapeOf } from "../markdown/picture-shape.ts";

/** The most pixels a clipped picture may have. */
export const MOST_PIXELS = 40_000_000;

export type PictureKind = "png" | "jpg" | "gif" | "webp";

/** A picture's kind by its first bytes, whatever the server said; null if it is not one kept. */
export function kindOf(b: Buffer): PictureKind | null {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a)
    return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return "gif";
  if (
    b.length >= 12 &&
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  )
    return "webp";
  return null;
}

/**
 * The ending of a picture or PDF Pompom does not clean or draw in a note but knows by its bytes, as
 * the checker does (`sniff`, check-worker.ts): for a file that came without one.
 */
export function endingOf(b: Buffer): "pdf" | "tiff" | "bmp" | "avif" | "heic" | null {
  const is = (at: number, words: string) => b.toString("latin1", at, at + words.length) === words;
  if (is(0, "%PDF-")) return "pdf";
  if (is(0, "II*\0") || is(0, "MM\0*")) return "tiff";
  if (is(0, "BM") && b.length > 26 && (b[14] ?? 0) >= 12) return "bmp";
  if (is(4, "ftypavif")) return "avif";
  if (is(4, "ftyp") && /^(heic|heix|hevc|mif1|msf1)$/.test(b.toString("latin1", 8, 12)))
    return "heic";
  return null;
}

/** PNG without its text, time and EXIF chunks. */
function png(b: Buffer): Buffer {
  const keep: Buffer[] = [b.subarray(0, 8)];
  for (let at = 8; at + 12 <= b.length; ) {
    const length = b.readUInt32BE(at);
    const type = b.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > b.length) break;
    if (!/^(tEXt|zTXt|iTXt|eXIf|tIME)$/.test(type)) keep.push(b.subarray(at, end));
    at = end;
    if (type === "IEND") break;
  }
  return Buffer.concat(keep);
}

/**
 * JPEG without its application segments (EXIF, XMP, Photoshop's) and comments; its colour profile
 * kept. Every segment is walked, scans included (a progressive picture has many, with tables
 * between); fill bytes are skipped; anything it cannot follow is refused, never kept as it came
 * (Codex review).
 */
function jpg(b: Buffer): Buffer | null {
  const keep: Buffer[] = [b.subarray(0, 2)];
  let at = 2;
  for (;;) {
    if (at >= b.length || b[at] !== 0xff) return null;
    while (b[at] === 0xff) at++;
    const marker = b[at] as number;
    at++;
    if (marker === 0xd9) {
      keep.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(keep);
    }
    // Restart markers and TEM carry no length.
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      keep.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (at + 2 > b.length) return null;
    const end = at + b.readUInt16BE(at);
    if (end > b.length || end < at + 2) return null;
    // APP0 (JFIF) and APP2 (the colour profile) stay; APP1 and APP3 to APP15 and comments go.
    const drop = (marker >= 0xe1 && marker <= 0xef && marker !== 0xe2) || marker === 0xfe;
    if (!drop) keep.push(Buffer.from([0xff, marker]), b.subarray(at, end));
    at = end;
    if (marker === 0xda) {
      // The scan's data, up to the next marker that is not a stuffed byte or a restart.
      let to = at;
      while (to + 1 < b.length) {
        if (b[to] === 0xff) {
          const next = b[to + 1] as number;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            to += 2;
            continue;
          }
          if (next === 0xff) {
            to++;
            continue;
          }
          break;
        }
        to++;
      }
      if (to + 1 >= b.length) return null;
      keep.push(b.subarray(at, to));
      at = to;
    }
  }
}

/**
 * GIF without its comments and its application blocks other than the looping one (an XMP packet is
 * one): the frames, their timing and the loop kept. Refused if its blocks cannot be followed.
 */
function gif(b: Buffer): Buffer | null {
  if (b.length < 13) return null;
  const flags = b[10] as number;
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  if (at > b.length) return null;
  const keep: Buffer[] = [b.subarray(0, at)];
  /** The end of a run of sub-blocks starting at `from`. */
  const blocks = (from: number): number | null => {
    let i = from;
    while (i < b.length) {
      const n = b[i] as number;
      i += 1 + n;
      if (n === 0) return i <= b.length ? i : null;
    }
    return null;
  };
  for (;;) {
    const kind = b[at];
    if (kind === 0x3b) {
      keep.push(Buffer.from([0x3b]));
      return Buffer.concat(keep);
    }
    if (kind === 0x2c) {
      if (at + 10 > b.length) return null;
      const f = b[at + 9] as number;
      const data = at + 10 + (f & 0x80 ? 3 * 2 ** ((f & 7) + 1) : 0) + 1;
      const end = blocks(data);
      if (end === null) return null;
      keep.push(b.subarray(at, end));
      at = end;
    } else if (kind === 0x21) {
      const label = b[at + 1];
      const end = blocks(at + 2);
      if (end === null || label === undefined) return null;
      const app = label === 0xff ? b.toString("latin1", at + 3, at + 14) : "";
      const kept = label === 0xf9 || label === 0x01 || /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(app);
      if (kept) keep.push(b.subarray(at, end));
      at = end;
    } else return null;
  }
}

/** WebP without its EXIF and XMP chunks (its flags left: a reader ignores a missing chunk). */
function webp(b: Buffer): Buffer {
  const keep: Buffer[] = [];
  for (let at = 12; at + 8 <= b.length; ) {
    const type = b.toString("latin1", at, at + 4);
    const length = b.readUInt32LE(at + 4);
    const end = at + 8 + length + (length % 2);
    if (end > b.length) break;
    if (type !== "EXIF" && type !== "XMP ") keep.push(b.subarray(at, end));
    at = end;
  }
  const body = Buffer.concat(keep);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length + 4, 4);
  head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, body]);
}

/**
 * A fetched picture as kept: its kind by its bytes, refused past the pixel limit, its metadata
 * taken out. Null when it is not a picture kept (SVG, an unknown kind, too large or unreadable).
 */
export function keptPicture(b: Buffer): { kind: PictureKind; bytes: Buffer } | null {
  const kind = kindOf(b);
  if (!kind) return null;
  const shape = shapeOf(b.subarray(0, 256 * 1024));
  if (!shape || shape.width * shape.height > MOST_PIXELS) return null;
  const bytes =
    kind === "png" ? png(b) : kind === "jpg" ? jpg(b) : kind === "webp" ? webp(b) : gif(b);
  return bytes ? { kind, bytes } : null;
}
