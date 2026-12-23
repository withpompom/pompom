import { PNG } from "pngjs";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { keptPicture, kindOf } from "./picture-bytes.ts";

/** A PNG chunk of a type and body, with a CRC the reader does not check. */
function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}

describe("a clipped page's pictures", () => {
  test("the kind is read from the bytes, never the server's word; SVG is not kept", () => {
    const png = PNG.sync.write(new PNG({ width: 4, height: 4 }));
    expect(kindOf(png)).toBe("png");
    expect(kindOf(Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"))).toBe("gif");
    expect(kindOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(keptPicture(Buffer.from("<svg onload=alert(1)/>"))).toBeNull();
  });

  test("a PNG's text chunks go, its pixels stay", () => {
    const png = PNG.sync.write(new PNG({ width: 4, height: 4 }));
    // A text chunk after the header, as a camera or editor writes it.
    const withText = Buffer.concat([
      png.subarray(0, 33),
      chunk("tEXt", Buffer.from("GPS\x0051.5,-0.1", "latin1")),
      png.subarray(33),
    ]);
    const kept = keptPicture(withText);
    expect(kept?.kind).toBe("png");
    expect(kept?.bytes.includes(Buffer.from("GPS"))).toBe(false);
    expect(PNG.sync.read(kept?.bytes as Buffer).width).toBe(4);
  });

  test("a JPEG's EXIF goes, its colour profile stays", () => {
    const seg = (marker: number, body: string) => {
      const b = Buffer.from(body, "latin1");
      const h = Buffer.from([0xff, marker, 0, 0]);
      h.writeUInt16BE(b.length + 2, 2);
      return Buffer.concat([h, b]);
    };
    // Start, EXIF, ICC, a frame header of 10 by 8, then the scan.
    const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 8, 0, 10, 1, 1, 0x11, 0]);
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      seg(0xe1, "Exif\0\0GPS-here"),
      seg(0xe2, "ICC_PROFILE\0x"),
      sof,
      Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]),
    ]);
    const kept = keptPicture(jpeg);
    expect(kept?.kind).toBe("jpg");
    expect(kept?.bytes.includes(Buffer.from("GPS-here"))).toBe(false);
    expect(kept?.bytes.includes(Buffer.from("ICC_PROFILE"))).toBe(true);
  });

  test("a picture past 40 megapixels is refused from its header", () => {
    const png = PNG.sync.write(new PNG({ width: 4, height: 4 }));
    const huge = Buffer.from(png);
    huge.writeUInt32BE(10_000, 16);
    huge.writeUInt32BE(5_000, 20);
    expect(keptPicture(huge)).toBeNull();
  });

  test("real JPEGs, plain and progressive, lose their EXIF and still decode; fill bytes are followed", async () => {
    const base = sharp({ create: { width: 40, height: 30, channels: 3, background: "#8a6" } });
    for (const progressive of [false, true]) {
      const made = await base
        .clone()
        .jpeg({ progressive })
        .withExif({ IFD0: { Artist: "GPS-secret-artist" } })
        .toBuffer();
      expect(made.includes(Buffer.from("GPS-secret-artist"))).toBe(true);
      // A fill byte before the first segment's marker, as some cameras write.
      const filled = Buffer.concat([made.subarray(0, 2), Buffer.from([0xff]), made.subarray(2)]);
      for (const jpeg of [made, filled]) {
        const kept = keptPicture(jpeg);
        expect(kept?.bytes.includes(Buffer.from("GPS-secret-artist"))).toBe(false);
        const meta = await sharp(kept?.bytes as Buffer).metadata();
        expect([meta.width, meta.height, meta.exif]).toEqual([40, 30, undefined]);
        expect(
          (
            await sharp(kept?.bytes as Buffer)
              .raw()
              .toBuffer()
          ).length,
        ).toBe(40 * 30 * 3);
      }
    }
    // What cannot be followed is refused, never kept as it came.
    expect(
      keptPicture(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 8, 0, 10, 0x12])),
    ).toBeNull();
  });

  test("a GIF's comments and XMP go, its frames and its loop stay", async () => {
    const gif = await sharp({ create: { width: 6, height: 4, channels: 3, background: "#456" } })
      .gif()
      .toBuffer();
    const end = gif.length - 1;
    const ext = (label: number, body: Buffer) =>
      Buffer.concat([Buffer.from([0x21, label, body.length]), body, Buffer.from([0])]);
    const app = (name: string, data: string) =>
      Buffer.concat([
        Buffer.from([0x21, 0xff, 11]),
        Buffer.from(name, "latin1"),
        Buffer.from([data.length]),
        Buffer.from(data, "latin1"),
        Buffer.from([0]),
      ]);
    const loop = app("NETSCAPE2.0", "\x01\x00\x00");
    const xmp = app("XMP DataXMP", "<x:xmpmeta>GPS-secret</x:xmpmeta>");
    const comment = ext(0xfe, Buffer.from("taken at home, GPS-secret"));
    // Placed after the colour table and before the first frame's blocks.
    const flags = gif[10] as number;
    const head = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
    const marked = Buffer.concat([
      gif.subarray(0, head),
      loop,
      xmp,
      comment,
      gif.subarray(head, end),
      Buffer.from([0x3b]),
    ]);
    const kept = keptPicture(marked);
    expect(kept?.kind).toBe("gif");
    expect(kept?.bytes.includes(Buffer.from("GPS-secret"))).toBe(false);
    expect(kept?.bytes.includes(Buffer.from("NETSCAPE2.0"))).toBe(true);
    expect((await sharp(kept?.bytes as Buffer).metadata()).width).toBe(6);
  });
});
