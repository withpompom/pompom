// Copies of pictures, made once into the cache and never written to the vault
// (docs/code-and-pictures-plan.md, section 2, items 8 and 9, and rule 17's point 6):
//
// - a small preview of a large picture, at a width the editor asks for (the column, twice it for a
//   sharp screen), so a note full of large photos opens fast; the original is shown when opened large;
// - an iPhone picture (HEIC), which Chrome cannot draw, converted to JPEG by the computer's own tool
//   (macOS's sips, Windows's own decoder with its HEIF extension, Linux's heif-convert), never by a
//   decoder bundled with Pompom (26 October 2026), once, its previews made from that copy.
//
// Both keep the picture's colour profile (Display P3) and apply its turning. They are made by sharp
// (26 October 2026), loaded only when a copy is first wanted, off the server's main thread's
// way: every read and write waits without holding it. The folder is kept to a size, the copies
// used longest ago going first. Deleting the cache only means making them again.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import { kindOf } from "../capture/picture-bytes.ts";
import { powershellPath } from "../platform/windows-programs.ts";

/** The widths a preview is made at: the one asked for is rounded up to these, so few are kept. */
export const PREVIEW_WIDTHS = [480, 960, 1440, 1920, 2880] as const;

/** The pictures a preview is made of; others (GIF, SVG, a tiny icon) are shown as they are. */
const PREVIEWED = /\.(jpe?g|png|webp|avif|heic|heif|tiff?|bmp)$/i;
const HEIC = /\.(heic|heif)$/i;

/**
 * Whether these bytes are a kind sharp is given: JPEG, PNG, WebP, TIFF (BigTIFF too) or AVIF, by
 * the bytes alone, as sharp picks its decoder by them. The name is not asked: a WebP saved as
 * `.jpg` is common and still gets its preview, and whoever made the bytes chose the name too.
 * Anything else (GIF, SVG, libvips's own formats, HEIC's own) is shown as it is (0.1.1, package
 * audit of 23 December 2026).
 */
export function decodable(bytes: Buffer): boolean {
  const kind = kindOf(bytes);
  if (kind !== null && kind !== "gif") return true;
  const head = bytes.toString("latin1", 0, 4);
  if (head === "II*\0" || head === "MM\0*" || head === "II+\0" || head === "MM\0+") return true;
  return avif(bytes);
}

/**
 * An AVIF picture: an ISO file whose file-type box names the AVIF brand (as its major brand or among
 * those it is compatible with, read as far as libvips reads them) and no HEVC one, so an iPhone
 * picture's HEVC image dressed as AVIF never reaches sharp's HEIF decoder.
 */
function avif(b: Buffer): boolean {
  if (b.length < 16 || b.toString("latin1", 4, 8) !== "ftyp") return false;
  const end = Math.min(b.readUInt32BE(0), b.length, 2048);
  const brands = [b.toString("latin1", 8, 12)];
  for (let at = 16; at + 4 <= end; at += 4) brands.push(b.toString("latin1", at, at + 4));
  return (
    brands.some((x) => x === "avif" || x === "avis") &&
    !brands.some((x) => /^(heic|heix|heim|heis|hevc|hevx|hevm|hevs)$/.test(x))
  );
}

/**
 * The only decoders sharp may use, for the whole server: every other is blocked (GIF, SVG, PDF,
 * libvips's own formats and any a later libvips adds), so a picture reaching one by mistake is
 * refused, not decoded. Blocking a decoder blocks its file, buffer and stream forms with it.
 */
const ALLOWED = [
  "VipsForeignLoadJpeg",
  "VipsForeignLoadPng",
  "VipsForeignLoadWebp",
  "VipsForeignLoadTiff",
  "VipsForeignLoadHeif",
];

/** Nor one of more channels than this (a scan's TIFF may have a few beyond colour and alpha). */
const MOST_CHANNELS = 8;
/** No picture larger than this is read for a copy: it is shown as it is. */
const MOST_BYTES = 80 * 1024 * 1024;
/** Nor one of more pixels than this (a 48-megapixel phone photo is well inside). */
const MOST_PIXELS = 60_000_000;
/** The copies folder is kept under this, the copies used longest ago going first. */
const MOST_KEPT = 2 * 1024 * 1024 * 1024;
/** Copies waiting their turn beyond these are not made: the original is shown instead. */
const MOST_WAITING = 64;
/** Pictures found to need no copy (or to have none), remembered so they are not read again. */
const MOST_REMEMBERED = 10_000;
/** No converter's output larger than this is read: a picture past the pixel limit is refused first. */
const MOST_CONVERTED = 256 * 1024 * 1024;
/** Where Linux's heif-convert is looked for: never through PATH or the folder Pompom started in. */
const HEIF_CONVERT = ["/usr/bin/heif-convert", "/usr/local/bin/heif-convert"];

/** A copy in the cache, its type, and the version of the picture it was made from. */
export interface PictureCopy {
  file: string;
  type: string;
  version: string;
}

/** What a copy needs of the vault, through its path policy: a file's size and time, and its bytes. */
export interface CopySource {
  stat(path: string): { size: number; mtimeMs: number } | undefined;
  /** Its bytes, refused (thrown) when it is larger than `most` as opened. */
  read(path: string, most: number): Promise<Buffer>;
}

/** Converts an iPhone picture at `input` to a JPEG at `output`, or throws when it cannot. */
export type HeicConverter = (input: string, output: string) => Promise<void>;

/** A program and its arguments, as given to execFile: no shell ever reads them. */
export type Run = (cmd: string, args: string[]) => Promise<void>;

const runFile: Run = (cmd, args) =>
  new Promise<void>((resolve, reject) => {
    execFile(cmd, args, { timeout: 60_000, windowsHide: true }, (error) =>
      error ? reject(error) : resolve(),
    );
  });

/**
 * Windows's own decoder, through PowerShell, given its HEIF extension: a script of Pompom's own,
 * written into the cache, that takes the two paths as its own arguments.
 */
export const WINDOWS_HEIC = `param([string]$From, [string]$To)
Add-Type -AssemblyName PresentationCore
$in = [System.IO.File]::OpenRead($From)
try {
  $d = [System.Windows.Media.Imaging.BitmapDecoder]::Create($in, 'PreservePixelFormat', 'OnLoad')
  $e = New-Object System.Windows.Media.Imaging.JpegBitmapEncoder
  $e.QualityLevel = 90
  $e.Frames.Add($d.Frames[0])
  $out = [System.IO.File]::Create($To)
  try { $e.Save($out) } finally { $out.Close() }
} finally { $in.Close() }
`;

/** The computer's own HEIC converter, or none; `scripts` is where Windows's script is written. */
export function systemHeicConverter(
  scripts: string,
  os = platform(),
  run: Run = runFile,
  exists: (path: string) => boolean = existsSync,
): HeicConverter | null {
  if (os === "darwin")
    return (input, output) =>
      run("/usr/bin/sips", [
        "-s",
        "format",
        "jpeg",
        "-s",
        "formatOptions",
        "90",
        input,
        "--out",
        output,
      ]);
  if (os === "win32")
    return async (input, output) => {
      // Windows's own PowerShell in System32, never one found in the folder Pompom started in.
      const program = powershellPath();
      if (!exists(program)) throw new Error("No Windows PowerShell");
      const script = join(scripts, "heic-to-jpeg.ps1");
      await mkdir(scripts, { recursive: true });
      await writeFile(script, WINDOWS_HEIC);
      await run(program, [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        "-From",
        input,
        "-To",
        output,
      ]);
    };
  if (os === "linux")
    return async (input, output) => {
      const program = HEIF_CONVERT.find((p) => exists(p));
      if (!program) throw new Error("No heif-convert");
      await run(program, ["-q", "90", input, output]);
      // A file holding several pictures is written as out-1.jpg, out-2.jpg …: the first is taken.
      const first = output.replace(/\.jpg$/, "-1.jpg");
      if (!existsSync(output) && existsSync(first)) await rename(first, output);
    };
  return null;
}

type Sharp = typeof import("sharp").default;
let sharpLoaded: Promise<Sharp | null> | undefined;
/** sharp, loaded once on first use; null where it cannot load, so the originals are shown. */
function loadSharp(): Promise<Sharp | null> {
  sharpLoaded ??= import("sharp").then(
    (m) => {
      const sharp = (m.default ?? m) as Sharp;
      sharp.block({ operation: ["VipsForeignLoad"] });
      sharp.unblock({ operation: ALLOWED });
      // One picture at a time each, so two copies made at once keep the server's other work going.
      sharp.concurrency(1);
      return sharp;
    },
    () => null,
  );
  return sharpLoaded;
}

/** Whether a picture of this name is an iPhone picture, which the browser cannot draw. */
export const isHeic = (path: string) => HEIC.test(path);

/** The width a preview is made at, for one asked for: rounded up to the kept widths. */
export function previewWidth(asked: number): number | null {
  if (!Number.isFinite(asked) || asked <= 0) return null;
  return (
    PREVIEW_WIDTHS.find((w) => w >= asked) ?? PREVIEW_WIDTHS[PREVIEW_WIDTHS.length - 1] ?? null
  );
}

/** Copies made once per picture version, in the cache's `pictures` folder. */
export class PictureCopies {
  readonly dir: string;
  readonly source: CopySource;
  readonly heic: HeicConverter | null;
  /** Copies being made, so two askers share one. */
  #making = new Map<string, Promise<PictureCopy | null>>();
  /** Versions found to need no copy, or to have none. */
  #none = new Set<string>();
  /** At most two made at once: a note of fifty photos does not take every core. */
  #running = 0;
  #waiting: (() => void)[] = [];
  /** Copies made since the folder was last kept to its size. */
  #since = 0;
  /** What a stop half way left behind, gone before the first copy is made. */
  #ready: Promise<void>;

  constructor(cacheDir: string, source: CopySource, heic?: HeicConverter | null) {
    this.dir = join(cacheDir, "pictures");
    this.source = source;
    this.heic = heic === undefined ? systemHeicConverter(join(this.dir, "scripts")) : heic;
    // What a stop half way left behind, gone, and the folder kept to its size, before any copy.
    this.#ready = this.tidy(true);
  }

  /**
   * A preview of the picture at about `asked` pixels wide, or null when the original should be
   * shown: not a kind previewed, no larger than the preview would be, or not readable as a picture.
   * An iPhone picture's preview is made from its converted copy.
   */
  async preview(path: string, asked: number): Promise<PictureCopy | null> {
    const width = previewWidth(asked);
    if (!width || !PREVIEWED.test(path)) return null;
    const from = isHeic(path) ? await this.full(path) : null;
    if (isHeic(path) && !from) return null;
    return this.#once(
      path,
      `w${width}`,
      async (bytes, _key, version) => {
        // Made from the iPhone picture's copy of this very version, never an earlier one's.
        if (from && from.version !== version) return "again";
        const sharp = await loadSharp();
        if (!sharp) return null;
        const input = from ? await readFile(from.file) : bytes;
        // Bytes of a kind sharp is given (an iPhone picture's copy: a JPEG), or never decoded.
        if (from ? kindOf(input) !== "jpg" : !decodable(input)) return null;
        const image = sharp(input, {
          limitInputPixels: MOST_PIXELS,
          // sharp 0.35 refuses more than five channels by default; a scan's TIFF may have six.
          limitInputChannels: MOST_CHANNELS,
          failOn: "none",
        });
        const meta = await image.metadata();
        // Turned a quarter, a photo's width is its height.
        const turned = (meta.orientation ?? 1) >= 5;
        const own = turned ? meta.height : meta.width;
        if (!own || own <= width * 1.15) return null;
        // See-through somewhere: WebP, which keeps it; else JPEG (a screenshot's PNG is often opaque).
        const alpha = meta.hasAlpha === true && !(await image.stats()).isOpaque;
        const out = image.rotate().resize({ width, withoutEnlargement: true }).keepIccProfile();
        const data = await (alpha
          ? out.webp({ quality: 82 })
          : out.jpeg({ quality: 82, mozjpeg: true })
        ).toBuffer();
        return { data, type: alpha ? "image/webp" : "image/jpeg" };
      },
      // An iPhone picture's preview is made from its copy, not its original read again.
      !from,
    );
  }

  /** An iPhone picture as a JPEG the browser can draw, turned and with its colours; null if none. */
  full(path: string): Promise<PictureCopy | null> {
    if (!isHeic(path)) return Promise.resolve(null);
    return this.#once(path, "full", async (bytes) => {
      // Too many pixels to draw: refused before the converter decodes it. Every image size its
      // header names counts (a thumbnail's is named too), the largest judged.
      if (largestNamed(bytes) > MOST_PIXELS) return null;
      // Only an ISO picture file (HEIF, whatever its brands) goes to the system's converter: a TIFF
      // or any other kind named `.heic` never reaches the system's own decoders that way.
      if (bytes.toString("latin1", 4, 8) !== "ftyp") return null;
      const jpeg = await this.#converted(bytes);
      // The converter's output is decoded only if it is the JPEG asked for.
      if (!jpeg || kindOf(jpeg) !== "jpg") return null;
      const sharp = await loadSharp();
      const data = sharp
        ? await sharp(jpeg, { limitInputPixels: MOST_PIXELS, failOn: "none" })
            .rotate()
            .keepIccProfile()
            .jpeg({ quality: 90, mozjpeg: true })
            .toBuffer()
        : jpeg;
      return { data, type: "image/jpeg" };
    });
  }

  /** Whether there is room to make a copy now; else the original is shown. */
  get busy(): boolean {
    return this.#waiting.length >= MOST_WAITING;
  }

  /** The picture's version key, and its copy made once, in turn with others. */
  async #once(
    path: string,
    variant: string,
    make: (
      bytes: Buffer,
      key: string,
      version: string,
    ) => Promise<{ data: Buffer; type: string } | null | "again">,
    readOriginal = true,
  ): Promise<PictureCopy | null> {
    await this.#ready;
    if (!this.#safe()) return null;
    const seen = this.source.stat(path);
    if (!seen || seen.size > MOST_BYTES) return null;
    const version = `${seen.size}:${seen.mtimeMs}`;
    const key = keyOf(path, seen, variant);
    if (this.#none.has(key)) return null;
    for (const [ext, type] of [
      ["jpg", "image/jpeg"],
      ["webp", "image/webp"],
    ] as const) {
      const file = join(this.dir, `${key}.${ext}`);
      // Only a file of Pompom's own making: never a link put in its place.
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        // Used now: kept longest when the folder is kept to its size.
        const now = new Date();
        void utimes(file, now, now).catch(() => {});
        return { file, type, version };
      }
    }
    const going = this.#making.get(key);
    if (going) return going;
    if (this.busy) return null;
    const job = this.#turn(async () => {
      let part = "";
      try {
        const bytes = readOriginal ? await this.source.read(path, MOST_BYTES) : Buffer.alloc(0);
        // Changed while it waited its turn: made at the next asking, under the new version's key.
        const now = this.source.stat(path);
        if (!now || now.size !== seen.size || now.mtimeMs !== seen.mtimeMs) return null;
        const made = await make(bytes, key, version);
        // Not made now, but may be at the next asking (its iPhone copy was of another version).
        if (made === "again") return null;
        if (!made) {
          this.#remember(key);
          return null;
        }
        // Previews of private pictures: yours alone from the start (security review, area 5).
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        if (!this.#safe()) return null;
        const file = join(this.dir, `${key}.${made.type === "image/webp" ? "webp" : "jpg"}`);
        // Whole or not at all: written beside, then put in place.
        part = `${file}.${randomBytes(4).toString("hex")}.part`;
        await writeFile(part, made.data, { mode: 0o600 });
        await rename(part, file);
        part = "";
        if (++this.#since >= 50) void this.tidy(false);
        return { file, type: made.type, version };
      } catch {
        this.#remember(key);
        return null;
      } finally {
        if (part) await rm(part, { force: true }).catch(() => {});
      }
    }).finally(() => this.#making.delete(key));
    this.#making.set(key, job);
    return job;
  }

  #remember(key: string) {
    if (this.#none.size >= MOST_REMEMBERED) this.#none.clear();
    this.#none.add(key);
  }

  /**
   * An iPhone picture's bytes as a JPEG, by the computer's own tool, in a folder of its own that
   * goes whole afterwards, whatever the tool wrote there; null with none or on failure.
   */
  async #converted(bytes: Buffer): Promise<Buffer | null> {
    if (!this.heic) return null;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!this.#safe()) return null;
    const work = await mkdtemp(join(this.dir, "work-"));
    try {
      const input = join(work, "in.heic");
      const output = join(work, "out.jpg");
      await writeFile(input, bytes, { mode: 0o600 });
      await this.heic(input, output);
      const made = await lstat(output);
      if (!made.isFile() || made.size > MOST_CONVERTED) return null;
      return await readFile(output);
    } catch {
      return null;
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** The copies folder is Pompom's own: not a link to somewhere else, inside the cache. */
  #safe(): boolean {
    try {
      const own = lstatSync(this.dir, { throwIfNoEntry: false });
      if (!own) return true;
      if (!own.isDirectory()) return false;
      return realpathSync(this.dir) === join(realpathSync(join(this.dir, "..")), "pictures");
    } catch {
      return false;
    }
  }

  /**
   * The folder kept to its size, the copies used longest ago going first; at start, what a stop
   * half way left behind (a part written, a converter's input or output) goes too.
   */
  async tidy(starting: boolean): Promise<void> {
    this.#since = 0;
    // Never through a copies folder that is a link elsewhere.
    if (!existsSync(this.dir) || !this.#safe()) return;
    try {
      const names = await readdir(this.dir);
      const kept: { file: string; size: number; used: number }[] = [];
      for (const name of names) {
        const file = join(this.dir, name);
        const s = await lstat(file).catch(() => null);
        if (!s) continue;
        // A converter's folder or a part written, left by a stop half way: gone at start.
        if (/^work-/.test(name) || /\.part$/.test(name)) {
          if (starting) await rm(file, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        if (!s.isFile()) continue;
        if (/^[0-9a-f]{32}\.(jpg|webp)$/.test(name))
          kept.push({ file, size: s.size, used: s.mtimeMs });
      }
      let total = kept.reduce((n, k) => n + k.size, 0);
      kept.sort((a, b) => a.used - b.used);
      for (const k of kept) {
        if (total <= MOST_KEPT) break;
        await rm(k.file, { force: true }).catch(() => {});
        total -= k.size;
      }
    } catch {
      // The folder kept as it is: tried again after the next fifty copies.
    }
  }

  async #turn<T>(work: () => Promise<T>): Promise<T> {
    if (this.#running >= 2) await new Promise<void>((r) => this.#waiting.push(r));
    this.#running++;
    try {
      return await work();
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }
}

/**
 * The largest image size an iPhone picture's header names (its `ispe` boxes, a thumbnail's
 * among them), by pixels; none named, zero by zero.
 */
export function largestNamedSize(bytes: Buffer): { width: number; height: number } {
  let most = { width: 0, height: 0 };
  // The whole file: a size named far along counts as much as one named first.
  const head = bytes;
  for (
    let at = head.indexOf("ispe", 0, "latin1");
    at >= 4;
    at = head.indexOf("ispe", at + 4, "latin1")
  ) {
    if (at + 16 > head.length) break;
    const width = head.readUInt32BE(at + 8);
    const height = head.readUInt32BE(at + 12);
    if (width * height > most.width * most.height) most = { width, height };
  }
  return most;
}

/** The most pixels any image size an iPhone picture's header names comes to. */
function largestNamed(bytes: Buffer): number {
  const { width, height } = largestNamedSize(bytes);
  // None named: the size checked on what the converter writes (MOST_CONVERTED), as ever.
  return width * height;
}

/** A picture version's key: its path, size and time, and the copy's kind. */
function keyOf(path: string, s: { size: number; mtimeMs: number }, variant: string): string {
  return createHash("sha256")
    .update(`${path}\0${s.size}\0${s.mtimeMs}\0${variant}`)
    .digest("hex")
    .slice(0, 32);
}

/** For tests: the names in the copies folder. */
export function copiesIn(dir: string): string[] {
  try {
    return readdirSync(join(dir, "pictures")).sort();
  } catch {
    return [];
  }
}
