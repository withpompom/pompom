import { PNG } from "pngjs";
import { describe, expect, test } from "vitest";
import { PictureShapes, shapeOf } from "./picture-shape.ts";

/** A JPEG's header: an EXIF block with this orientation, then a frame of this size. */
function jpeg(width: number, height: number, turn = 1): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write("II", 0, "latin1");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(turn, 18);
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(exif.length + 2, 2);
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, exif, sof]);
}

describe("a picture's shape from its first bytes", () => {
  test("PNG, GIF, BMP, WebP and SVG", () => {
    expect(shapeOf(PNG.sync.write(new PNG({ width: 960, height: 640 })))).toEqual({
      width: 960,
      height: 640,
    });
    const gif = Buffer.from("GIF89a\x40\x01\xf0\x00", "latin1");
    expect(shapeOf(gif)).toEqual({ width: 320, height: 240 });
    const bmp = Buffer.alloc(30);
    bmp.write("BM", 0, "latin1");
    bmp.writeInt32LE(50, 18);
    bmp.writeInt32LE(-40, 22);
    expect(shapeOf(bmp)).toEqual({ width: 50, height: 40 });
    const webp = Buffer.alloc(30);
    webp.write("RIFF", 0, "latin1");
    webp.write("WEBPVP8X", 8, "latin1");
    webp.writeUIntLE(1919, 24, 3);
    webp.writeUIntLE(1079, 27, 3);
    expect(shapeOf(webp)).toEqual({ width: 1920, height: 1080 });
    expect(shapeOf(Buffer.from('<svg xmlns="x" width="120" height="80px"></svg>'))).toEqual({
      width: 120,
      height: 80,
    });
    expect(shapeOf(Buffer.from('<svg viewBox="0 0 300 150"></svg>'))).toEqual({
      width: 300,
      height: 150,
    });
  });

  test("a JPEG, and a phone photo turned a quarter by its EXIF orientation", () => {
    expect(shapeOf(jpeg(4032, 3024))).toEqual({ width: 4032, height: 3024 });
    expect(shapeOf(jpeg(4032, 3024, 6))).toEqual({ width: 3024, height: 4032 });
  });

  test("anything else, a cut-off header or nonsense, has no shape", () => {
    expect(shapeOf(Buffer.from("not a picture"))).toBeNull();
    expect(shapeOf(jpeg(10, 10).subarray(0, 20))).toBeNull();
    expect(shapeOf(Buffer.alloc(0))).toBeNull();
    expect(shapeOf(Buffer.from('<svg width="100%" height="auto"></svg>'))).toBeNull();
  });

  test("each file version is read once; a changed file is read again; a missing one is left out", () => {
    let reads = 0;
    let mtimeMs = 1;
    const shapes = new PictureShapes({
      stat: (p) => (p === "a.png" ? { size: 10, mtimeMs } : undefined),
      readHead: () => {
        reads++;
        return PNG.sync.write(new PNG({ width: 4, height: 3 }));
      },
    });
    expect(shapes.of(["a.png", "a.png", "gone.png"])).toEqual({ "a.png": { width: 4, height: 3 } });
    shapes.of(["a.png"]);
    expect(reads).toBe(1);
    mtimeMs = 2;
    shapes.of(["a.png"]);
    expect(reads).toBe(2);
  });
});
