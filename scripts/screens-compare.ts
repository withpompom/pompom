// Compares two folders of screens-set pictures and shows only what changed: each picture name in
// either folder is same, changed, new or gone. Writes compare.html in <after>/compare/ (a static
// page, no script), with before, after and a diff picture for each picture that is not the same,
// most changed first. It reports and does not judge: it exits 0 whether or not pictures changed.
// See design/screens/README.md.
//
//   pnpm screens:compare <before-dir> <after-dir> [--threshold 0.1] [--min-pixels 10] [--out <dir>]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

/**
 * How far apart two colours must be to count a pixel as changed, on pixelmatch's scale of 0 to 1
 * (its perceptual YIQ distance). 0.1 is pixelmatch's own default: a shade a person can see is caught,
 * while the tiny differences of colour blending between two runs are not.
 */
export const THRESHOLD = 0.1;
/**
 * Below this many changed pixels a picture counts as the same. Antialiasing is already ignored, so
 * what is left under 10 pixels is a stray pixel or two of font hinting or a gradient's dithering.
 * A changed word or letter in body text is well over 10 pixels; a lone full stop may be under it.
 */
export const MIN_PIXELS = 10;

export type Kind = "same" | "changed" | "new" | "gone";

export interface Entry {
  name: string;
  kind: Kind;
  /** The share of pixels changed, 0 to 1; 1 for a new or gone picture. */
  share: number;
  pixels: number;
  /** For a changed size: "1280×900 to 1280×1012". */
  size?: string;
  /** The diff picture's file name in the diff folder, for a changed picture. */
  diff?: string;
}

export interface Comparison {
  entries: Entry[];
  counts: Record<Kind, number>;
}

export interface Options {
  threshold?: number | undefined;
  minPixels?: number | undefined;
  /** Only these picture names (the committed baselines); every .png when left out. */
  names?: readonly string[] | undefined;
  /** Where the diff pictures are written; none when left out. */
  diffDir?: string | undefined;
}

const ORDER: Record<Kind, number> = { changed: 0, new: 1, gone: 2, same: 3 };

function pictures(dir: string, names?: readonly string[]): Set<string> {
  const found = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".png")) : [];
  return new Set(names ? found.filter((f) => names.includes(f)) : found);
}

/** Pads a picture with transparent pixels to a larger size, so pictures of two sizes can be compared. */
function padded(png: PNG, width: number, height: number): Buffer {
  if (png.width === width && png.height === height) return png.data;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < png.height; y++)
    png.data.copy(out, y * width * 4, y * png.width * 4, (y + 1) * png.width * 4);
  return out;
}

/** Compares the pictures in two folders. A picture whose size changed counts as changed. */
export function compareDirs(before: string, after: string, options: Options = {}): Comparison {
  const threshold = options.threshold ?? THRESHOLD;
  const minPixels = options.minPixels ?? MIN_PIXELS;
  const a = pictures(before, options.names);
  const b = pictures(after, options.names);
  if (options.diffDir) {
    rmSync(options.diffDir, { recursive: true, force: true });
    mkdirSync(options.diffDir, { recursive: true });
  }
  const entries: Entry[] = [];
  for (const name of new Set([...a, ...b])) {
    if (!a.has(name)) {
      entries.push({ name, kind: "new", share: 1, pixels: 0 });
      continue;
    }
    if (!b.has(name)) {
      entries.push({ name, kind: "gone", share: 1, pixels: 0 });
      continue;
    }
    const bytesA = readFileSync(join(before, name));
    const bytesB = readFileSync(join(after, name));
    if (bytesA.equals(bytesB)) {
      entries.push({ name, kind: "same", share: 0, pixels: 0 });
      continue;
    }
    const pa = PNG.sync.read(bytesA);
    const pb = PNG.sync.read(bytesB);
    const width = Math.max(pa.width, pb.width);
    const height = Math.max(pa.height, pb.height);
    const resized = pa.width !== pb.width || pa.height !== pb.height;
    const diff = new PNG({ width, height });
    const pixels = pixelmatch(
      padded(pa, width, height),
      padded(pb, width, height),
      diff.data,
      width,
      height,
      { threshold, includeAA: false },
    );
    const share = pixels / (width * height);
    if (!resized && pixels < minPixels) {
      entries.push({ name, kind: "same", share, pixels });
      continue;
    }
    const entry: Entry = { name, kind: "changed", share, pixels };
    if (resized) entry.size = `${pa.width}×${pa.height} to ${pb.width}×${pb.height}`;
    if (options.diffDir) {
      entry.diff = name;
      writeFileSync(join(options.diffDir, name), PNG.sync.write(diff));
    }
    entries.push(entry);
  }
  entries.sort(
    (x, y) => y.share - x.share || ORDER[x.kind] - ORDER[y.kind] || x.name.localeCompare(y.name),
  );
  const counts = { same: 0, changed: 0, new: 0, gone: 0 };
  for (const e of entries) counts[e.kind]++;
  return { entries, counts };
}

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A file's address relative to the page, each part encoded, ready for an attribute. */
function href(page: string, file: string): string {
  const rel = relative(dirname(page), file).split(sep).map(encodeURIComponent).join("/");
  return escapeHtml(rel);
}

export function summary(counts: Record<Kind, number>): string {
  return `${counts.same} same, ${counts.changed} changed, ${counts.new} new, ${counts.gone} gone`;
}

/** The report page: the summary, then only the pictures that are not the same. */
export function reportHtml(
  result: Comparison,
  dirs: { page: string; before: string; after: string; diff: string },
): string {
  const percent = (s: number) => `${s >= 0.001 || s === 0 ? (s * 100).toFixed(1) : "<0.1"}%`;
  const figure = (label: string, file: string | undefined) =>
    file
      ? `<figure><figcaption>${label}</figcaption><a href="${href(dirs.page, file)}"><img src="${href(dirs.page, file)}" alt="${label}" loading="lazy"></a></figure>`
      : `<figure class="none"><figcaption>${label}</figcaption><p>None</p></figure>`;
  const items = result.entries
    .filter((e) => e.kind !== "same")
    .map((e) => {
      const what =
        e.kind === "changed"
          ? `${percent(e.share)} of pixels changed${e.size ? `, size ${escapeHtml(e.size)}` : ""}`
          : e.kind === "new"
            ? "New picture"
            : "Gone";
      return `<section class="${e.kind}"><h2>${escapeHtml(e.name)}</h2><p class="what">${what}</p><div class="row">${figure(
        "Before",
        e.kind === "new" ? undefined : join(dirs.before, e.name),
      )}${figure("After", e.kind === "gone" ? undefined : join(dirs.after, e.name))}${
        e.kind === "changed" ? figure("Diff", e.diff ? join(dirs.diff, e.diff) : undefined) : ""
      }</div></section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Screens compared</title>
<style>
:root { --ground: #F2F3F5; --card: #FFFFFF; --border: #D9DCE3; --ink: #16181D; --muted: #4A5060; --blue: #2F4FD0; }
@media (prefers-color-scheme: dark) {
  :root { --ground: #101216; --card: #181B21; --border: #2D323C; --ink: #E8E6E1; --muted: #9CA2AE; --blue: #8FA4FF; }
}
body { margin: 0; padding: 24px 16px; background: var(--ground); color: var(--ink);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 1400px; margin: 0 auto; }
h1 { font-size: 22px; margin: 0 0 4px; }
.summary { color: var(--muted); margin: 0 0 24px; }
section { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin: 0 0 16px; }
h2 { font-size: 16px; margin: 0; overflow-wrap: anywhere; }
.what { color: var(--muted); margin: 2px 0 12px; }
.row { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; align-items: start; }
figure { margin: 0; }
figcaption { font-size: 13px; color: var(--muted); margin-bottom: 4px; }
img { display: block; max-width: 100%; height: auto; border: 1px solid var(--border); }
.none p { color: var(--muted); border: 1px dashed var(--border); padding: 24px; text-align: center; margin: 0; }
a { color: var(--blue); }
</style>
</head>
<body>
<main>
<h1>Screens compared</h1>
<p class="summary">${escapeHtml(summary(result.counts))}</p>
${items || "<p>Every picture is the same.</p>"}
</main>
</body>
</html>
`;
}

/**
 * Compares two folders and writes compare.html with its diff pictures (in compare-diff/) into
 * `out`, by default a `compare` folder inside the after folder: never beside it, where the after
 * folder's parent may be committed (design/screens/out sits in the baselines' folder). Returns the
 * result and the page's path.
 */
export function compareAndReport(
  before: string,
  after: string,
  options: Omit<Options, "diffDir"> & { out?: string | undefined } = {},
): Comparison & { page: string } {
  const out = resolve(options.out ?? join(resolve(after), "compare"));
  const diff = join(out, "compare-diff");
  const result = compareDirs(before, after, { ...options, diffDir: diff });
  mkdirSync(out, { recursive: true });
  const page = join(out, "compare.html");
  writeFileSync(
    page,
    reportHtml(result, { page, before: resolve(before), after: resolve(after), diff }),
  );
  return { ...result, page };
}

/** Reads the shared options; a value that is not a number stops with a message. */
export function numberOption(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a number of 0 or more`);
  return n;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      threshold: { type: "string" },
      "min-pixels": { type: "string" },
      out: { type: "string" },
    },
  });
  const [before, after] = positionals;
  if (!before || !after || positionals.length > 2) {
    process.stderr.write(
      "Usage: pnpm screens:compare <before-dir> <after-dir> [--threshold 0.1] [--min-pixels 10] [--out <dir>]\n",
    );
    process.exit(2);
  }
  for (const d of [before, after])
    if (!existsSync(d)) {
      process.stderr.write(`No folder at ${d}\n`);
      process.exit(2);
    }
  let threshold: number;
  let minPixels: number;
  try {
    threshold = numberOption(values.threshold, "threshold", THRESHOLD);
    minPixels = numberOption(values["min-pixels"], "min-pixels", MIN_PIXELS);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(2);
  }
  const result = compareAndReport(before, after, { threshold, minPixels, out: values.out });
  process.stdout.write(`${summary(result.counts)}\n`);
}
