import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, test } from "vitest";
import {
  copiesIn,
  type HeicConverter,
  PictureCopies,
  previewWidth,
  systemHeicConverter,
} from "./picture-copies.ts";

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
