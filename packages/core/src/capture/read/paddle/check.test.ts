// The checks before decoding (docs/picture-reader-plan.md, section 2, item 3): kind, size and
// frames from the file's own bytes; files built by hand, since nothing here decodes them.
import { PNG } from "pngjs";
import { describe, expect, test } from "vitest";
import { checkPicture, notReadFormat } from "./check.ts";

function pngChunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}

const png = (w = 4, h = 4) => PNG.sync.write(new PNG({ width: w, height: h }));

/** A PNG with an `acTL` chunk of `n` frames after its header (33 bytes: signature and IHDR). */
function apng(n: number): Buffer {
  const p = png();
  const body = Buffer.alloc(8);
  body.writeUInt32BE(n, 0);
  return Buffer.concat([p.subarray(0, 33), pngChunk("acTL", body), p.subarray(33)]);
}

/** A GIF of `frames` one-pixel frames, no colour table; `trailer` false leaves it cut short. */
function gif(frames: number, trailer = true): Buffer {
  const head = Buffer.from("GIF89a\x02\x00\x02\x00\x00\x00\x00", "latin1");
  const parts: Buffer[] = [head];
  // a comment block before the first frame, which is not a frame
  parts.push(Buffer.from([0x21, 0xfe, 2, 0x68, 0x69, 0]));
  for (let i = 0; i < frames; i++) {
    parts.push(Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0])); // graphic control
    parts.push(Buffer.from([0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0])); // image descriptor
    parts.push(Buffer.from([2, 2, 0x4c, 0x01, 0])); // LZW minimum size, one sub-block, end
  }
  if (trailer) parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

function riffChunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** A WebP with a VP8X header (animation flag as given) and `frames` ANMF chunks. */
function webp(animated: boolean, frames: number, w = 4, h = 4): Buffer {
  const x = Buffer.alloc(10);
  x[0] = animated ? 0x02 : 0;
  x.writeUIntLE(w - 1, 4, 3);
  x.writeUIntLE(h - 1, 7, 3);
  const chunks = [riffChunk("VP8X", x)];
  if (animated) chunks.push(riffChunk("ANIM", Buffer.alloc(6)));
  for (let i = 0; i < frames; i++) chunks.push(riffChunk("ANMF", Buffer.alloc(16)));
  if (!frames) chunks.push(riffChunk("VP8L", Buffer.alloc(5)));
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length + 4, 4);
  head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, body]);
}

const jpeg = (w: number, h: number) => {
  const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]);
  const sos = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, sos, Buffer.from([0xff, 0xd9])]);
};

describe("checkPicture", () => {
  test("a still PNG, JPEG, GIF and WebP pass with one frame and their shape", () => {
    expect(checkPicture(png(4, 3))).toEqual({
      ok: true,
      kind: "png",
      width: 4,
      height: 3,
      frames: 1,
    });
    expect(checkPicture(jpeg(640, 480))).toMatchObject({
      ok: true,
      kind: "jpg",
      width: 640,
      frames: 1,
    });
    expect(checkPicture(gif(1))).toMatchObject({ ok: true, kind: "gif", frames: 1 });
    expect(checkPicture(webp(false, 0))).toMatchObject({ ok: true, kind: "webp", frames: 1 });
  });

  test("an animated PNG is counted from its acTL chunk; a count below one is still animated", () => {
    expect(checkPicture(apng(5))).toMatchObject({ ok: true, frames: 5 });
    expect(checkPicture(apng(0))).toMatchObject({ ok: true, frames: 2 });
    // one frame by its count, but its default image may be outside the animation (Codex review)
    expect(checkPicture(apng(1))).toMatchObject({ ok: true, frames: 2 });
    // an acTL after the first IDAT is not an animation (the APNG rule)
    const p = png();
    const idatEnd = p.length - 12; // IEND is the last 12 bytes
    const late = Buffer.concat([
      p.subarray(0, idatEnd),
      pngChunk("acTL", Buffer.alloc(8, 9)),
      p.subarray(idatEnd),
    ]);
    expect(checkPicture(late)).toMatchObject({ frames: 1 });
  });

  test("a GIF's frames are its image descriptors; one cut short counts one more", () => {
    expect(checkPicture(gif(3))).toMatchObject({ frames: 3 });
    expect(checkPicture(gif(1, false))).toMatchObject({ frames: 2 });
    const broken = Buffer.concat([gif(2, false), Buffer.from([0x99])]);
    expect(checkPicture(broken)).toMatchObject({ frames: 3 });
  });

  test("a WebP's frames are its ANMF chunks; the animation flag alone counts as animated", () => {
    expect(checkPicture(webp(true, 4))).toMatchObject({ frames: 4 });
    expect(checkPicture(webp(true, 1))).toMatchObject({ frames: 2 });
    expect(checkPicture(webp(true, 0))).toMatchObject({ frames: 2 });
    expect(checkPicture(webp(false, 1))).toMatchObject({ frames: 2 });
    const cut = webp(true, 3).subarray(0, -10);
    expect(checkPicture(cut)).toMatchObject({ frames: 3 });
  });

  test("past 40 megapixels nothing is decoded", () => {
    const sized = (w: number, h: number) => {
      const head = Buffer.from(png(4, 4));
      head.writeUInt32BE(w, 16); // the IHDR's width and height
      head.writeUInt32BE(h, 20);
      return head;
    };
    expect(checkPicture(sized(8000, 5000))).toMatchObject({ ok: true }); // exactly 40 MP
    expect(checkPicture(sized(8001, 5000))).toEqual({ ok: false, reason: "too-large" });
    expect(checkPicture(webp(true, 2, 10000, 5000))).toEqual({ ok: false, reason: "too-large" });
  });

  test("SVG, AVIF, HEIC and BMP are named and not read; anything else is not a picture", () => {
    const ftyp = (brand: string) => Buffer.from(`\0\0\0\x18ftyp${brand}\0\0\0\0mif1`, "latin1");
    expect(checkPicture(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({
      ok: false,
      reason: "not-a-picture",
      format: "svg",
    });
    expect(notReadFormat(Buffer.from('<?xml version="1.0"?>\n<!-- x -->\n<svg width="2">'))).toBe(
      "svg",
    );
    expect(checkPicture(ftyp("avif"))).toMatchObject({ format: "avif" });
    expect(checkPicture(ftyp("heic"))).toMatchObject({ format: "heic" });
    expect(checkPicture(Buffer.from("BM\0\0\0\0", "latin1"))).toMatchObject({ format: "bmp" });
    expect(checkPicture(Buffer.from("hello <svg> in a sentence"))).toEqual({
      ok: false,
      reason: "not-a-picture",
    });
    // a PNG signature with no header to read a shape from
    expect(checkPicture(png().subarray(0, 10))).toEqual({ ok: false, reason: "not-a-picture" });
  });

  test("a JPEG whose frame two readers could see differently is refused (Claude review)", () => {
    const sof = (w: number, h: number) =>
      Buffer.from([0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]);
    const sos = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0]);
    const soi = Buffer.from([0xff, 0xd8]);
    // RST0 read with a length by one reader hides a 65000 by 65000 frame inside its "body"
    const hidden = Buffer.concat([
      soi,
      Buffer.from([0xff, 0xd0, 0, 15]),
      sof(65000, 65000).subarray(0, 13),
      sof(10, 10),
      sos,
    ]);
    expect(checkPicture(hidden)).toEqual({ ok: false, reason: "not-a-picture" });
    // a stuffed FF 00 where a marker belongs, which libjpeg skips and a header reader follows
    const stuffed = Buffer.concat([soi, Buffer.from([0xff, 0x00, 0, 6]), sof(64, 64), sos]);
    expect(checkPicture(stuffed)).toEqual({ ok: false, reason: "not-a-picture" });
    // two frame headers of different sizes
    expect(checkPicture(Buffer.concat([soi, sof(10, 10), sof(9000, 9000), sos]))).toEqual({
      ok: false,
      reason: "not-a-picture",
    });
    // no scan at all
    expect(checkPicture(Buffer.concat([soi, sof(10, 10), Buffer.from([0xff, 0xd9])]))).toEqual({
      ok: false,
      reason: "not-a-picture",
    });
    expect(checkPicture(Buffer.concat([soi, sof(10, 10), sos]))).toMatchObject({
      ok: true,
      width: 10,
    });
  });

  test("a GIF frame outside its screen is refused: decoders grow the canvas to fit it", () => {
    const g = gif(1);
    const at = g.indexOf(0x2c);
    g.writeUInt16LE(65535, at + 5);
    g.writeUInt16LE(65535, at + 7);
    expect(checkPicture(g)).toEqual({ ok: false, reason: "not-a-picture" });
  });

  test("a side past 32,767 is refused, however few the pixels", () => {
    const head = Buffer.from(png(4, 4));
    head.writeUInt32BE(40_000, 16);
    head.writeUInt32BE(10, 20);
    expect(checkPicture(head)).toEqual({ ok: false, reason: "too-large" });
  });
});
