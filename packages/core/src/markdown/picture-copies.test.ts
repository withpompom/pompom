import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, test, vi } from "vitest";
import {
  copiesIn,
  decodable,
  type HeicConverter,
  PictureCopies,
  previewWidth,
  systemHeicConverter,
} from "./picture-copies.ts";

/** Every buffer handed to sharp, Pompom's calls and this file's own: what reached a decoder. */
const handed = vi.hoisted(() => [] as Buffer[]);
vi.mock("sharp", async (importOriginal) => {
  const real = ((await importOriginal()) as { default: typeof import("sharp").default }).default;
  const wrapped = (input?: unknown, ...rest: unknown[]) => {
    if (Buffer.isBuffer(input)) handed.push(input);
    return (real as (...a: unknown[]) => unknown)(input, ...rest);
  };
  return { default: Object.assign(wrapped, real) };
});

/** An uncompressed RGB TIFF with three channels more, written by hand (sharp writes at most four). */
function tiffOfSix(width: number, height: number): Buffer {
  const spp = 6;
  const pixels = Buffer.alloc(width * height * spp, 120);
  // Tag, type (3 short, 4 long), count, value; null: an offset filled in below.
  const entries: [number, number, number, number | null][] = [
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, spp, null],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, null],
    [277, 3, 1, spp],
    [278, 4, 1, height],
    [279, 4, 1, pixels.length],
    [284, 3, 1, 1],
    [338, 3, 3, null],
  ];
  const ifdAt = 8;
  const bitsAt = ifdAt + 2 + entries.length * 12 + 4;
  const extraAt = bitsAt + spp * 2;
  const dataAt = extraAt + 6;
  const b = Buffer.alloc(dataAt + pixels.length);
  b.write("II*\0", 0, "latin1");
  b.writeUInt32LE(ifdAt, 4);
  b.writeUInt16LE(entries.length, ifdAt);
  entries.forEach(([tag, type, count, value], i) => {
    const at = ifdAt + 2 + i * 12;
    b.writeUInt16LE(tag, at);
    b.writeUInt16LE(type, at + 2);
    b.writeUInt32LE(count, at + 4);
    const v = tag === 258 ? bitsAt : tag === 273 ? dataAt : tag === 338 ? extraAt : (value ?? 0);
    if (type === 3 && count === 1) b.writeUInt16LE(v, at + 8);
    else b.writeUInt32LE(v, at + 8);
  });
  for (let i = 0; i < spp; i++) b.writeUInt16LE(8, bitsAt + i * 2);
  pixels.copy(b, dataAt);
  return b;
}

/** An ISO file-type box of these brands, the first the major one, then a few bytes. */
const ftyp = (...brands: string[]) => {
  const box = Buffer.alloc(16 + (brands.length - 1) * 4);
  box.writeUInt32BE(box.length, 0);
  box.write("ftyp", 4, "latin1");
  box.write(brands[0] as string, 8, "latin1");
  brands.slice(1).forEach((x, i) => {
    box.write(x, 16 + i * 4, "latin1");
  });
  return Buffer.concat([box, Buffer.alloc(16)]);
};

const work = mkdtempSync(join(tmpdir(), "pompom-copies-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A folder of pictures, read as the vault reads them, and its copies' cache. */
function folder(heic?: HeicConverter | null) {
  const dir = mkdtempSync(join(work, "v-"));
  const reads: string[] = [];
  const copies = new PictureCopies(
    join(dir, "cache"),
    {
      stat: (p) => {
        try {
          const s = statSync(join(dir, p));
          return { size: s.size, mtimeMs: s.mtimeMs };
        } catch {
          return undefined;
        }
      },
      read: async (p) => {
        reads.push(p);
        return readFileSync(join(dir, p));
      },
    },
    heic,
  );
  return { dir, copies, reads };
}

/** The first bytes of an iPhone picture of this size, as its header names it. */
function heicHeader(width: number, height: number): Buffer {
  const ftyp = Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic", "latin1");
  const ispe = Buffer.alloc(20);
  ispe.writeUInt32BE(20, 0);
  ispe.write("ispe", 4, "latin1");
  ispe.writeUInt32BE(width, 12);
  ispe.writeUInt32BE(height, 16);
  return Buffer.concat([ftyp, ispe]);
}

const photo = (width: number, height: number, alpha = false) =>
  sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 40, g: 120, b: 200, alpha: 0.5 } : { r: 40, g: 120, b: 200 },
    },
  });

describe("copies of pictures, made once into the cache", () => {
  // A preview of a private picture is as private: owner-only from the start (security review, area 5).
  test.skipIf(process.platform === "win32")(
    "makes its folder and each preview yours alone, whatever the umask",
    async () => {
      const { dir, copies } = folder();
      writeFileSync(join(dir, "big.jpg"), await photo(4000, 3000).jpeg().toBuffer());
      const old = process.umask(0o022);
      let file: string | undefined;
      try {
        file = (await copies.preview("big.jpg", 900))?.file;
      } finally {
        process.umask(old);
      }
      expect(file).toBeDefined();
      expect(statSync(join(dir, "cache", "pictures")).mode & 0o777).toBe(0o700);
      expect(statSync(file as string).mode & 0o777).toBe(0o600);
    },
  );

  test("a preview of a large photo at the width asked, rounded up, its colour profile kept", async () => {
    const { dir, copies, reads } = folder();
    writeFileSync(
      join(dir, "big.jpg"),
      await photo(4000, 3000).withIccProfile("p3").jpeg().toBuffer(),
    );
    const copy = await copies.preview("big.jpg", 900);
    expect(copy?.type).toBe("image/jpeg");
    const meta = await sharp(readFileSync(copy?.file as string)).metadata();
    expect(meta.width).toBe(960);
    expect(meta.height).toBe(720);
    // Display P3, as the photo was.
    expect(meta.icc).toBeDefined();
    // Made once: asked again, the copy in the cache, the picture not read again.
    expect((await copies.preview("big.jpg", 960))?.file).toBe(copy?.file);
    expect(reads).toEqual(["big.jpg"]);
  });

  test("a photo turned by its EXIF orientation is turned in its preview", async () => {
    const { dir, copies } = folder();
    writeFileSync(
      join(dir, "turned.jpg"),
      await photo(4000, 3000).withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    );
    const meta = await sharp(
      readFileSync((await copies.preview("turned.jpg", 960))?.file as string),
    ).metadata();
    expect([meta.width, meta.height]).toEqual([960, 1280]);
    expect(meta.orientation ?? 1).toBe(1);
  });

  test("a see-through picture keeps its transparency; a small one, a GIF or a missing one has none", async () => {
    const { dir, copies } = folder();
    writeFileSync(join(dir, "clear.png"), await photo(3000, 2000, true).png().toBuffer());
    const clear = await copies.preview("clear.png", 960);
    expect(clear?.type).toBe("image/webp");
    expect((await sharp(readFileSync(clear?.file as string)).metadata()).hasAlpha).toBe(true);
    writeFileSync(join(dir, "small.png"), await photo(1000, 600).png().toBuffer());
    expect(await copies.preview("small.png", 960)).toBeNull();
    writeFileSync(join(dir, "moving.gif"), await photo(3000, 2000).gif().toBuffer());
    expect(await copies.preview("moving.gif", 960)).toBeNull();
    expect(await copies.preview("gone.jpg", 960)).toBeNull();
    writeFileSync(join(dir, "broken.jpg"), "not a picture");
    expect(await copies.preview("broken.jpg", 960)).toBeNull();
  });

  test("a picture found to need no copy is not read again", async () => {
    const { dir, copies, reads } = folder();
    writeFileSync(join(dir, "small.png"), await photo(800, 600).png().toBuffer());
    expect(await copies.preview("small.png", 960)).toBeNull();
    expect(await copies.preview("small.png", 960)).toBeNull();
    expect(reads).toEqual(["small.png"]);
  });

  test("an iPhone picture is converted once, its previews made from that copy", async () => {
    let runs = 0;
    const { dir, copies, reads } = folder(async (_input, output) => {
      runs++;
      await photo(4000, 3000).jpeg().toFile(output);
    });
    writeFileSync(join(dir, "IMG_1.HEIC"), heicHeader(4000, 3000));
    expect((await copies.preview("IMG_1.HEIC", 960))?.type).toBe("image/jpeg");
    expect((await copies.preview("IMG_1.HEIC", 1900))?.type).toBe("image/jpeg");
    expect((await copies.full("IMG_1.HEIC"))?.type).toBe("image/jpeg");
    expect(runs).toBe(1);
    expect(reads).toEqual(["IMG_1.HEIC"]);
    // Nothing of the converter's left behind.
    expect(copiesIn(join(dir, "cache")).filter((n) => !/^[0-9a-f]{32}\.jpg$/.test(n))).toEqual([]);
  });

  test("what a stop half way left behind goes at the next start", async () => {
    const { dir, copies } = folder(null);
    const pics = join(dir, "cache", "pictures");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(pics, { recursive: true });
    writeFileSync(join(pics, "abc.jpg.1234.part"), "half");
    mkdirSync(join(pics, "work-5678"));
    writeFileSync(join(pics, "work-5678", "in.heic"), "half");
    writeFileSync(join(pics, `${"a".repeat(32)}.jpg`), "a copy");
    await copies.tidy(true);
    expect(copiesIn(join(dir, "cache"))).toEqual([`${"a".repeat(32)}.jpg`]);
  });

  test("Windows's converter is a script of Pompom's own, given the two paths as its arguments, never through a shell", async () => {
    const calls: [string, string[]][] = [];
    const scripts = mkdtempSync(join(work, "s-"));
    const convert = systemHeicConverter(
      scripts,
      "win32",
      async (cmd, args) => {
        calls.push([cmd, args]);
      },
      () => true,
    );
    await convert?.("C:\\Users\\Jane Doe\\in.heic", "C:\\Users\\Jane Doe\\out.jpg");
    const [cmd, args] = calls[0] as [string, string[]];
    // Windows's own, in System32, never one found in the folder Pompom started in.
    expect(cmd).toMatch(/System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    expect(args.slice(args.indexOf("-From"))).toEqual([
      "-From",
      "C:\\Users\\Jane Doe\\in.heic",
      "-To",
      "C:\\Users\\Jane Doe\\out.jpg",
    ]);
    expect(readFileSync(args[args.indexOf("-File") + 1] as string, "utf8")).toContain(
      "param([string]$From, [string]$To)",
    );
    expect(systemHeicConverter(scripts, "aix")).toBeNull();
  });

  test("a link put where a copy would be is never followed: the copy is made again in its place", async () => {
    const { dir, copies } = folder();
    writeFileSync(join(dir, "big.png"), await photo(3000, 2000).png().toBuffer());
    const made = (await copies.preview("big.png", 960))?.file as string;
    const { rmSync: rm, symlinkSync } = await import("node:fs");
    rm(made);
    writeFileSync(join(dir, "outside.txt"), "not the vault's");
    symlinkSync(join(dir, "outside.txt"), made);
    const again = await copies.preview("big.png", 960);
    // Not the link's target: a picture, or none.
    if (again) expect(readFileSync(again.file, "utf8")).not.toBe("not the vault's");
  });

  test("a copies folder that is a link elsewhere is not used", async () => {
    const { dir, copies } = folder();
    const { mkdirSync, symlinkSync } = await import("node:fs");
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(dir, "cache"), { recursive: true });
    symlinkSync(elsewhere, join(dir, "cache", "pictures"));
    writeFileSync(join(dir, "big.png"), await photo(3000, 2000).png().toBuffer());
    expect(await copies.preview("big.png", 960)).toBeNull();
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test("an iPhone picture of too many pixels is refused before its converter runs", async () => {
    let runs = 0;
    const { dir, copies } = folder(async () => {
      runs++;
    });
    // A HEIC's header naming 20,000 by 20,000 pixels.
    writeFileSync(join(dir, "huge.heic"), heicHeader(20000, 20000));
    expect(await copies.full("huge.heic")).toBeNull();
    expect(runs).toBe(0);
  });

  // sharp picks its decoder by the bytes, not the name: a crafted picture under another name must
  // never reach a decoder Pompom does not use (0.1.1, package audit of 23 December 2026).
  test("a picture whose bytes are not a kind Pompom previews is never decoded, whatever its name", async () => {
    const { dir, copies } = folder();
    const big = photo(3000, 2000);
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="2000"><rect width="3000" height="2000" fill="red"/></svg>',
    );
    const crafted: [string, Buffer][] = [
      ["gif-as.jpg", await big.clone().gif().toBuffer()],
      ["svg-as.png", svg],
      ["ppm-as.png", Buffer.from(`P6\n3000 2000\n255\n${"\0".repeat(64)}`, "latin1")],
      ["csv-as.tiff", Buffer.from(`${"1,".repeat(2999)}1\n`.repeat(4))],
      ["heic-as.jpg", heicHeader(3000, 2000)],
    ];
    for (const [name, bytes] of crafted) {
      writeFileSync(join(dir, name), bytes);
      expect(await copies.preview(name, 960), name).toBeNull();
      // Refused before sharp, not by it: these bytes never reached a decoder.
      expect(
        handed.some((b) => b.equals(bytes)),
        name,
      ).toBe(false);
    }
    // Kinds Pompom previews are previewed by their bytes, under their own names or another
    // (a WebP saved as `.jpg` is common); BigTIFF too.
    const made: [string, Buffer][] = [
      ["scan.tiff", await big.clone().tiff().toBuffer()],
      ["big-scan.tif", await big.clone().tiff({ bigtiff: true }).toBuffer()],
      ["photo.avif", await big.clone().avif().toBuffer()],
      ["webp-as.jpg", await big.clone().webp().toBuffer()],
      ["png-as.jpeg", await big.clone().png().toBuffer()],
      // Six channels: sharp 0.35 refuses more than five unless asked.
      ["six.tiff", tiffOfSix(1200, 20)],
    ];
    for (const [name, bytes] of made) {
      writeFileSync(join(dir, name), bytes);
      // The six-channel scan's extra channels count as see-through, so it is kept as WebP.
      expect((await copies.preview(name, 960))?.type, name).toBe(
        name === "six.tiff" ? "image/webp" : "image/jpeg",
      );
    }
  });

  test("which bytes are handed to sharp", async () => {
    const small = (f: "png" | "jpeg" | "webp" | "tiff" | "avif" | "gif") =>
      photo(8, 8).toFormat(f).toBuffer();
    for (const f of ["png", "jpeg", "webp", "tiff", "avif"] as const)
      expect(decodable(await small(f)), f).toBe(true);
    expect(decodable(await photo(8, 8).tiff({ bigtiff: true }).toBuffer())).toBe(true);
    expect(decodable(await small("gif"))).toBe(false);
    expect(decodable(heicHeader(8, 8))).toBe(false);
    expect(decodable(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe(false);
    expect(decodable(Buffer.from("BM"))).toBe(false);
    expect(decodable(Buffer.alloc(0))).toBe(false);
    // AVIF by its brands, as far into the box as libvips reads them; never with an HEVC brand.
    expect(decodable(ftyp("mif1", ...Array(20).fill("miaf"), "avif"))).toBe(true);
    expect(decodable(ftyp("avis", "msf1"))).toBe(true);
    expect(decodable(ftyp("avif", "mif1", "heic"))).toBe(false);
    expect(decodable(ftyp("mif1", "miaf"))).toBe(false);
  });

  test("sharp's decoders Pompom never uses are blocked once it is loaded", async () => {
    const { dir, copies } = folder();
    writeFileSync(join(dir, "big.jpg"), await photo(3000, 2000).jpeg().toBuffer());
    expect(await copies.preview("big.jpg", 960)).not.toBeNull();
    const gif = await photo(20, 20).gif().toBuffer();
    await expect(sharp(gif).metadata()).rejects.toThrow();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>');
    await expect(sharp(svg).metadata()).rejects.toThrow();
    // Not named anywhere in Pompom: blocked as every decoder not allowed is.
    await expect(sharp(Buffer.from("1,2\n3,4\n")).metadata()).rejects.toThrow();
    await expect(sharp(Buffer.from("P3\n1 1\n255\n255 0 0\n")).metadata()).rejects.toThrow();
    // The ones Pompom uses still decode.
    expect((await sharp(await photo(8, 8).avif().toBuffer()).metadata()).format).toBe("heif");
  });

  test("only an iPhone picture by its bytes goes to the system's converter", async () => {
    let asked = 0;
    const { dir, copies } = folder(async () => {
      asked++;
    });
    writeFileSync(join(dir, "scan.heic"), await photo(3000, 2000).tiff().toBuffer());
    expect(await copies.full("scan.heic")).toBeNull();
    expect(await copies.preview("scan.heic", 960)).toBeNull();
    expect(asked).toBe(0);
    // A HEIF file of any brands is asked of the converter (here one that makes nothing).
    writeFileSync(join(dir, "other.heif"), ftyp("miaf", "heic"));
    expect(await copies.full("other.heif")).toBeNull();
    expect(asked).toBe(1);
  });

  test("an iPhone picture's converter output is decoded only if it is a JPEG", async () => {
    const tiff = await photo(3000, 2000).tiff().toBuffer();
    const { dir, copies } = folder(async (_input, output) => writeFileSync(output, tiff));
    writeFileSync(join(dir, "phone.heic"), heicHeader(3000, 2000));
    expect(await copies.full("phone.heic")).toBeNull();
    expect(await copies.preview("phone.heic", 960)).toBeNull();
  });

  test("the widths kept", () => {
    expect(previewWidth(300)).toBe(480);
    expect(previewWidth(1357)).toBe(1440);
    expect(previewWidth(9000)).toBe(2880);
    expect(previewWidth(0)).toBeNull();
    expect(previewWidth(Number.NaN)).toBeNull();
  });

  test("an iPhone picture with no converter on this computer has no copy", async () => {
    const { dir, copies } = folder(null);
    writeFileSync(join(dir, "phone.heic"), "anything");
    expect(await copies.full("phone.heic")).toBeNull();
    expect(await copies.preview("phone.heic", 960)).toBeNull();
  });

  test.runIf(process.platform === "darwin")(
    "an iPhone picture is converted by the Mac's own sips, turned and with its colours, never changed in the vault",
    async () => {
      const { dir, copies } = folder();
      const png = join(dir, "source.png");
      writeFileSync(png, await photo(3000, 2000).withIccProfile("p3").png().toBuffer());
      execFileSync("/usr/bin/sips", [
        "-s",
        "format",
        "heic",
        png,
        "--out",
        join(dir, "IMG_0001.HEIC"),
      ]);
      const before = readFileSync(join(dir, "IMG_0001.HEIC"));
      const full = await copies.full("IMG_0001.HEIC");
      expect(full?.type).toBe("image/jpeg");
      const meta = await sharp(readFileSync(full?.file as string)).metadata();
      expect([meta.width, meta.height]).toEqual([3000, 2000]);
      expect(meta.icc).toBeDefined();
      const preview = await copies.preview("IMG_0001.HEIC", 960);
      expect((await sharp(readFileSync(preview?.file as string)).metadata()).width).toBe(960);
      expect(readFileSync(join(dir, "IMG_0001.HEIC")).equals(before)).toBe(true);
    },
    30_000,
  );
});
