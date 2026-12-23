// What a picture is, checked from its own bytes before anything decodes it (docs/picture-reader-plan.md,
// section 2, item 3): its kind by the code the card's previews use (`kindOf()`), its size from the
// header (`shapeOf()`, one limit for both readers, `MOST_PIXELS`), and its frame count from the
// file's own metadata, never the decoder's, so a reading of an animated picture's first frame is
// marked partial and never releases a private picture's hold. Pure: bytes in, numbers out.
import { shapeOf } from "../../../markdown/picture-shape.ts";
import { kindOf, MOST_PIXELS, type PictureKind } from "../../picture-bytes.ts";

/** Formats named when they are not read, so the card can say which (plan, item 9). */
export type NotReadFormat = "svg" | "avif" | "heic" | "bmp";

export type Checked =
  | { ok: true; kind: PictureKind; width: number; height: number; frames: number }
  | { ok: false; reason: "not-a-picture"; format?: NotReadFormat }
  | { ok: false; reason: "too-large" };

/** A format Pompom knows but does not read, from its first bytes. */
export function notReadFormat(b: Buffer): NotReadFormat | undefined {
  if (b.length >= 2 && b.toString("latin1", 0, 2) === "BM") return "bmp";
  if (b.length >= 12 && b.toString("latin1", 4, 8) === "ftyp") {
    const brand = b.toString("latin1", 8, 12);
    if (/^avi[fs]$/.test(brand)) return "avif";
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return "heic";
  }
  const text = b.toString("utf8", 0, Math.min(b.length, 1024)).replace(/^﻿/, "");
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg\b/i.test(text))
    return "svg";
  return undefined;
}

/**
 * A PNG's frames: an `acTL` chunk before the first `IDAT` makes it animated (APNG), counted as
 * at least two whatever its count says.
 */
function pngFrames(b: Buffer): number {
  for (let at = 8; at + 8 <= b.length; ) {
    const length = b.readUInt32BE(at);
    const type = b.toString("latin1", at + 4, at + 8);
    if (type === "IDAT" || type === "IEND") return 1;
    if (type === "acTL") {
      // Any APNG counts as animated: its default image may sit outside the animation, which a
      // still decoder reads while a viewer shows the frames, so one reading never covers it all
      // (Codex review).
      if (at + 12 > b.length) return 2;
      return Math.max(2, b.readUInt32BE(at + 8));
    }
    at += 12 + length;
  }
  return 1;
}

/**
 * A GIF's frames: its image descriptors, counted by walking its blocks. A file that ends or
 * breaks before its trailer after a frame counts one more, since what follows is unknown.
 */
function gifFrames(b: Buffer): number {
  if (b.length < 13) return 1;
  const flags = b[10] as number;
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let frames = 0;
  const blocks = (from: number): number | null => {
    let i = from;
    while (i < b.length) {
      const n = b[i] as number;
      i += 1 + n;
      if (n === 0) return i <= b.length ? i : null;
    }
    return null;
  };
  const unknown = () => (frames === 0 ? 1 : frames + 1);
  for (;;) {
    if (at >= b.length) return unknown();
    const kind = b[at];
    if (kind === 0x3b) return Math.max(1, frames);
    if (kind === 0x2c) {
      if (at + 10 > b.length) return unknown();
      const f = b[at + 9] as number;
      const end = blocks(at + 10 + (f & 0x80 ? 3 * 2 ** ((f & 7) + 1) : 0) + 1);
      frames++;
      if (end === null) return unknown();
      at = end;
    } else if (kind === 0x21) {
      const end = blocks(at + 2);
      if (end === null) return unknown();
      at = end;
    } else return unknown();
  }
}

/**
 * A WebP's frames: its `ANMF` chunks; the animation flag in `VP8X` with fewer than two counts as
 * animated all the same, and so does a chunk list cut short after the flag.
 */
function webpFrames(b: Buffer): number {
  let animated = false;
  let frames = 0;
  let at = 12;
  for (; at + 8 <= b.length; ) {
    const type = b.toString("latin1", at, at + 4);
    const length = b.readUInt32LE(at + 4);
    if (at + 8 + length > b.length) break; // cut short: only whole chunks count
    if (type === "VP8X" && length >= 1) animated = ((b[at + 8] as number) & 0x02) !== 0;
    if (type === "ANMF") frames++;
    at += 8 + length + (length % 2);
  }
  const cut = at !== b.length;
  if (frames >= 2) return cut ? frames + 1 : frames;
  return animated || frames === 1 ? 2 : 1;
}

/**
 * A JPEG's frames before its first scan, walked as libjpeg walks them, strictly: every marker
 * where one is expected, none of the stand-alone ones (RST, TEM) that libjpeg reads without a
 * length where `shapeOf()` reads one, and every frame header the same size. Null refuses the file:
 * where the two readers could see different frames, the size checked would not be the size
 * decoded (Claude review).
 */
function jpegFrame(b: Buffer): { width: number; height: number } | null {
  let at = 2;
  let frame: { width: number; height: number } | null = null;
  for (;;) {
    if (at + 4 > b.length || b[at] !== 0xff) return null;
    while (b[at] === 0xff && at < b.length) at++;
    const marker = b[at] as number;
    at++;
    // Only the markers a JPEG holds before its scan: frames and tables (C0 to CF), quantisation,
    // restart interval and the like (DB to DF), applications (E0 to EF) and comments (FE), and the
    // scan. Anything else, a stuffed FF 00 among them, libjpeg skips or reads differently from
    // `shapeOf()`, so the two could see different frames (Codex review).
    const known =
      (marker >= 0xc0 && marker <= 0xcf) ||
      (marker >= 0xda && marker <= 0xdf) ||
      (marker >= 0xe0 && marker <= 0xef) ||
      marker === 0xfe;
    if (!known) return null;
    if (at + 2 > b.length) return null;
    const length = b.readUInt16BE(at);
    if (length < 2 || at + length > b.length) return null;
    const sof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (length < 7) return null;
      const f = { height: b.readUInt16BE(at + 3), width: b.readUInt16BE(at + 5) };
      if (f.width === 0 || f.height === 0) return null;
      if (frame && (frame.width !== f.width || frame.height !== f.height)) return null;
      frame = f;
    }
    if (marker === 0xda) return frame;
    at += length;
  }
}

/**
 * Every GIF frame inside its logical screen: decoders grow the canvas to fit a first frame larger
 * than the screen, so a small screen over a huge frame would pass the size check and then be
 * decoded at the frame's size (Claude review). False refuses the file.
 */
function gifFramesInside(b: Buffer): boolean {
  if (b.length < 13) return false;
  const sw = b.readUInt16LE(6);
  const sh = b.readUInt16LE(8);
  const flags = b[10] as number;
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const blocks = (from: number): number | null => {
    let i = from;
    while (i < b.length) {
      const n = b[i] as number;
      i += 1 + n;
      if (n === 0) return i <= b.length ? i : null;
    }
    return null;
  };
  while (at < b.length) {
    const kind = b[at];
    if (kind === 0x3b) return true;
    if (kind === 0x2c) {
      if (at + 10 > b.length) return true; // cut short: no frame left to grow the canvas
      const left = b.readUInt16LE(at + 1);
      const top = b.readUInt16LE(at + 3);
      const w = b.readUInt16LE(at + 5);
      const h = b.readUInt16LE(at + 7);
      if (left + w > sw || top + h > sh) return false;
      const f = b[at + 9] as number;
      const end = blocks(at + 10 + (f & 0x80 ? 3 * 2 ** ((f & 7) + 1) : 0) + 1);
      if (end === null) return true;
      at = end;
    } else if (kind === 0x21) {
      const end = blocks(at + 2);
      if (end === null) return true;
      at = end;
    } else return true;
  }
  return true;
}

/** The longest side read: wider is a strip no screen makes, and costs the detector without end. */
export const MOST_SIDE = 32_767;

/** The checks before decoding: a picture read, its shape within the limit, and its frames. */
export function checkPicture(b: Buffer): Checked {
  const kind = kindOf(b);
  if (!kind) {
    const format = notReadFormat(b);
    return format
      ? { ok: false, reason: "not-a-picture", format }
      : { ok: false, reason: "not-a-picture" };
  }
  const shape = shapeOf(b.subarray(0, 256 * 1024));
  if (!shape) return { ok: false, reason: "not-a-picture" };
  if (kind === "jpg") {
    const frame = jpegFrame(b);
    if (!frame) return { ok: false, reason: "not-a-picture" };
    if (frame.width * frame.height > MOST_PIXELS) return { ok: false, reason: "too-large" };
    const same =
      (frame.width === shape.width && frame.height === shape.height) ||
      (frame.width === shape.height && frame.height === shape.width);
    if (!same) return { ok: false, reason: "not-a-picture" };
  }
  if (kind === "gif" && !gifFramesInside(b)) return { ok: false, reason: "not-a-picture" };
  if (shape.width * shape.height > MOST_PIXELS || Math.max(shape.width, shape.height) > MOST_SIDE)
    return { ok: false, reason: "too-large" };
  const frames =
    kind === "png"
      ? pngFrames(b)
      : kind === "gif"
        ? gifFrames(b)
        : kind === "webp"
          ? webpFrames(b)
          : 1;
  return { ok: true, kind, width: shape.width, height: shape.height, frames };
}
