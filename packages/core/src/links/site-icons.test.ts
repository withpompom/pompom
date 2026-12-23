import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  clearIcons,
  ICON_BYTES,
  ICON_KEEP_MS,
  ICON_SITES,
  iconFresh,
  iconKind,
  iconSites,
  iconsKept,
  keepIcon,
  pruneIcons,
  readIcon,
  readIconNamed,
} from "./site-icons.ts";

/** The header of a PNG this size; nothing else of it is read. */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** An ICO holding these pictures. */
function ico(...pictures: Buffer[]): Buffer {
  const dir = Buffer.alloc(6 + 16 * pictures.length);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(pictures.length, 4);
  let offset = dir.length;
  pictures.forEach((p, i) => {
    dir.writeUInt32LE(p.length, 6 + 16 * i + 8);
    dir.writeUInt32LE(offset, 6 + 16 * i + 12);
    offset += p.length;
  });
  return Buffer.concat([dir, ...pictures]);
}

/** The bitmap header an ICO's picture starts with; its height counts the mask as well. */
function bitmap(width: number, height: number): Buffer {
  const b = Buffer.alloc(40);
  b.writeUInt32LE(40, 0);
  b.writeInt32LE(width, 4);
  b.writeInt32LE(height * 2, 8);
  return b;
}

const NAME = Buffer.from("example.com").toString("hex");

describe("what counts as an icon, by its bytes", () => {
  test("a small PNG, and an ICO of small pictures of either kind", () => {
    expect(iconKind(png(32, 32))).toBe("png");
    expect(iconKind(ico(bitmap(16, 16), png(48, 48)))).toBe("ico");
  });

  test("an SVG is refused whatever it is called", () => {
    expect(iconKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });

  test("too many bytes or pixels is refused, from the header", () => {
    expect(iconKind(Buffer.concat([png(32, 32), Buffer.alloc(ICON_BYTES)]))).toBeNull();
    expect(iconKind(png(513, 32))).toBeNull();
    expect(iconKind(png(32, 513))).toBeNull();
  });

  test("an ICO is refused for one picture too large, or one outside the file", () => {
    expect(iconKind(ico(png(16, 16), png(1024, 1024)))).toBeNull();
    expect(iconKind(ico(bitmap(600, 16)))).toBeNull();
    const cut = ico(png(16, 16));
    expect(iconKind(cut.subarray(0, cut.length - 1))).toBeNull();
    expect(iconKind(ico())).toBeNull();
  });

  test("a bitmap's height counts its mask, so 512 by 512 is let through", () => {
    expect(iconKind(ico(bitmap(512, 512)))).toBe("ico");
  });
});

describe("the folder of icons", () => {
  let cache: string;
  beforeEach(() => {
    cache = mkdtempSync(join(tmpdir(), "pompom-icons-"));
  });
  afterEach(() => rmSync(cache, { recursive: true, force: true }));

  test("an icon is kept, listed and read back with its exact type", () => {
    expect(keepIcon(cache, "example.com", png(32, 32))).toBe(true);
    expect(iconSites(cache)).toEqual([{ host: "example.com", name: NAME }]);
    expect(readIcon(cache, "www.Example.com")?.type).toBe("image/png");
    expect(readIconNamed(cache, NAME)?.bytes.equals(png(32, 32))).toBe(true);
  });

  test("bytes that are not an icon are not kept", () => {
    expect(keepIcon(cache, "example.com", Buffer.from("<svg/>"))).toBe(false);
    expect(iconSites(cache)).toEqual([]);
  });

  test("a name that is not hexadecimal never reaches the disk", () => {
    expect(readIconNamed(cache, "../secret")).toBeNull();
    expect(readIconNamed(cache, "abc")).toBeNull();
  });

  test("a link or a folder in the icon's place is neither read nor written through", () => {
    keepIcon(cache, "other.example", png(16, 16));
    const dir = join(cache, "site-icons");
    const outside = join(cache, "outside.png");
    writeFileSync(outside, png(32, 32));
    symlinkSync(outside, join(dir, NAME));
    expect(readIconNamed(cache, NAME)).toBeNull();
    expect(keepIcon(cache, "example.com", png(16, 16))).toBe(false);
    expect(iconSites(cache).map((s) => s.host)).toEqual(["other.example"]);
    const folderName = Buffer.from("folder.example").toString("hex");
    mkdirSync(join(dir, folderName));
    expect(readIconNamed(cache, folderName)).toBeNull();
  });

  test("a picture changed on disk into something else is not served", () => {
    keepIcon(cache, "example.com", png(32, 32));
    writeFileSync(join(cache, "site-icons", NAME), "<svg/>");
    expect(readIconNamed(cache, NAME)).toBeNull();
  });

  test("an icon is fresh for 30 days, and only then asked for again", () => {
    keepIcon(cache, "example.com", png(32, 32));
    const now = Date.now();
    expect(iconFresh(cache, "example.com", now)).toBe(true);
    expect(iconFresh(cache, "example.com", now + 31 * 86_400_000)).toBe(false);
    expect(iconFresh(cache, "never.example", now)).toBe(false);
  });

  test("an icon not got again for about three months goes, as the Call log's sites do (ultrareview)", () => {
    keepIcon(cache, "old.example", png(16, 16));
    const now = Date.now();
    expect(iconSites(cache, now).map((s) => s.host)).toEqual(["old.example"]);
    expect(iconSites(cache, now + ICON_KEEP_MS + 1000)).toEqual([]);
    // Gone from the disk, not only from the list.
    expect(readIcon(cache, "old.example")).toBeNull();
  });

  test("aged icons go at housekeeping and are never read, with no list or new icon (Fable review)", () => {
    keepIcon(cache, "old.example", png(16, 16));
    const later = Date.now() + ICON_KEEP_MS + 1000;
    expect(iconsKept(cache)).toBe(true);
    expect(iconsKept(cache, later)).toBe(false);
    expect(readIcon(cache, "old.example", later)).toBeNull();
    // Before housekeeping it is still on disk, and readable now; after it, gone.
    expect(readIcon(cache, "old.example")?.type).toBe("image/png");
    pruneIcons(cache, later);
    expect(readIcon(cache, "old.example")).toBeNull();
    expect(iconsKept(cache)).toBe(false);
  });

  test("a link put in the folder's place is neither listed, cleared through nor written through (Codex review)", () => {
    const elsewhere = join(cache, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "deadbeef"), "keep me");
    symlinkSync(elsewhere, join(cache, "site-icons"));
    expect(() => clearIcons(cache)).toThrow(/not a plain folder/);
    expect(() => iconSites(cache)).toThrow(/not a plain folder/);
    pruneIcons(cache, Date.now() + ICON_KEEP_MS * 2);
    expect(keepIcon(cache, "a.example", png(16, 16))).toBe(false);
    expect(readIconNamed(cache, "deadbeef")).toBeNull();
    expect(readFileSync(join(elsewhere, "deadbeef"), "utf8")).toBe("keep me");
    expect(iconsKept(cache)).toBe(true);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a folder that cannot be read is never taken for an empty one (Codex review)",
    () => {
      keepIcon(cache, "a.example", png(16, 16));
      const dir = join(cache, "site-icons");
      chmodSync(dir, 0o000);
      try {
        expect(() => clearIcons(cache)).toThrow();
        expect(iconsKept(cache)).toBe(true);
      } finally {
        chmodSync(dir, 0o700);
      }
      expect(iconSites(cache).map((s) => s.host)).toEqual(["a.example"]);
    },
  );

  test("an icon asked for before a Clear is not kept when it arrives (Codex review)", () => {
    const asked = Date.now() - 5000;
    clearIcons(cache, Date.now() - 1000);
    expect(keepIcon(cache, "late.example", png(16, 16), Date.now(), asked)).toBe(false);
    expect(keepIcon(cache, "new.example", png(16, 16))).toBe(true);
    expect(iconSites(cache).map((s) => s.host)).toEqual(["new.example"]);
  });

  test("a Clear's mark from the future (the clock set back) stops no new icon (Codex recheck)", () => {
    clearIcons(cache, Date.now() + 3_600_000);
    expect(keepIcon(cache, "after-reset.example", png(16, 16))).toBe(true);
  });

  test("Clear takes every icon", () => {
    keepIcon(cache, "a.example", png(16, 16));
    keepIcon(cache, "b.example", png(16, 16));
    clearIcons(cache);
    expect(iconSites(cache)).toEqual([]);
  });

  test("a site named in Unicode finds the icon kept under its punycode (ultrareview)", () => {
    keepIcon(cache, "xn--bcher-kva.de", png(16, 16));
    expect(readIcon(cache, "bücher.de")?.type).toBe("image/png");
    expect(readIcon(cache, "www.BÜCHER.de")?.type).toBe("image/png");
    expect(readIcon(cache, "not a host/")).toBeNull();
  });

  test("past the most sites, the oldest goes first and never the one just kept", () => {
    keepIcon(cache, "seed.example", png(16, 16));
    const dir = join(cache, "site-icons");
    const body = png(16, 16);
    for (let i = 0; i < ICON_SITES; i++) {
      const name = Buffer.from(`s${i}.example`).toString("hex");
      writeFileSync(join(dir, name), body);
      // Recent, so the three months' limit leaves them; the oldest first.
      const at = Date.now() / 1000 - 86_400 + i / 1000;
      utimesSync(join(dir, name), at, at);
    }
    keepIcon(cache, "new.example", png(32, 32));
    const hosts = new Set(iconSites(cache).map((s) => s.host));
    expect(hosts.size).toBe(ICON_SITES);
    expect(hosts.has("new.example")).toBe(true);
    expect(hosts.has("seed.example")).toBe(true);
    expect(hosts.has("s0.example")).toBe(false);
    expect(hosts.has("s1.example")).toBe(false);
    expect(hosts.has("s2.example")).toBe(true);
  });
});
