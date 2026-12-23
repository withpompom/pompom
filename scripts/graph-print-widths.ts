// Reads IBM Plex Sans's advance widths, letter by letter, from the font files Pompom ships, and
// writes them as a table in core, so the Graph's printout can place names without a browser
// (graph print plan, section 2). Run again only when the font changes:
//   pnpm exec tsx scripts/graph-print-widths.ts
// Kerning is left out on purpose: it only ever brings letters closer, so a name measured without it
// is as wide as drawn or a little wider, never narrower.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";

const require = createRequire(join(process.cwd(), "apps/web/package.json"));
const files = join(dirname(require.resolve("@fontsource/ibm-plex-sans/package.json")), "files");

/** The tables of a WOFF 1.0 file, uncompressed. */
function tables(buf: Buffer): Map<string, Buffer> {
  if (buf.toString("latin1", 0, 4) !== "wOFF") throw new Error("not a WOFF file");
  const count = buf.readUInt16BE(12);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const at = 44 + i * 20;
    const tag = buf.toString("latin1", at, at + 4);
    const offset = buf.readUInt32BE(at + 4);
    const comp = buf.readUInt32BE(at + 8);
    const orig = buf.readUInt32BE(at + 12);
    const raw = buf.subarray(offset, offset + comp);
    out.set(tag, comp < orig ? inflateSync(raw) : Buffer.from(raw));
  }
  return out;
}

/** Code point to glyph, from a format 4 or 12 cmap subtable. */
function cmap(t: Buffer): Map<number, number> {
  const n = t.readUInt16BE(2);
  const map = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const off = t.readUInt32BE(4 + i * 8 + 4);
    const format = t.readUInt16BE(off);
    if (format === 12) {
      const groups = t.readUInt32BE(off + 12);
      for (let g = 0; g < groups; g++) {
        const at = off + 16 + g * 12;
        const start = t.readUInt32BE(at);
        const end = t.readUInt32BE(at + 4);
        const glyph = t.readUInt32BE(at + 8);
        for (let c = start; c <= end; c++) map.set(c, glyph + c - start);
      }
    } else if (format === 4) {
      const segs = t.readUInt16BE(off + 6) / 2;
      const ends = off + 14;
      const starts = ends + segs * 2 + 2;
      const deltas = starts + segs * 2;
      const ranges = deltas + segs * 2;
      for (let s = 0; s < segs; s++) {
        const end = t.readUInt16BE(ends + s * 2);
        const start = t.readUInt16BE(starts + s * 2);
        const delta = t.readInt16BE(deltas + s * 2);
        const range = t.readUInt16BE(ranges + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g: number;
          if (range === 0) g = (c + delta) & 0xffff;
          else {
            const at = ranges + s * 2 + range + (c - start) * 2;
            g = t.readUInt16BE(at);
            if (g !== 0) g = (g + delta) & 0xffff;
          }
          if (g !== 0) map.set(c, g);
        }
      }
    }
  }
  return map;
}

function widths(file: string): Map<number, number> {
  const t = tables(readFileSync(join(files, file)));
  const head = t.get("head") as Buffer;
  const hhea = t.get("hhea") as Buffer;
  const hmtx = t.get("hmtx") as Buffer;
  const em = head.readUInt16BE(18);
  const metrics = hhea.readUInt16BE(34);
  const advance = (g: number) => hmtx.readUInt16BE(Math.min(g, metrics - 1) * 4);
  const out = new Map<number, number>();
  for (const [c, g] of cmap(t.get("cmap") as Buffer))
    out.set(c, Math.ceil((advance(g) * 1000) / em));
  return out;
}

function weight(w: 400 | 600): [number, number][] {
  const all = new Map<number, number>();
  for (const subset of ["latin", "latin-ext"])
    for (const [c, v] of widths(`ibm-plex-sans-${subset}-${w}-normal.woff`))
      all.set(c, Math.max(v, all.get(c) ?? 0));
  return [...all].sort((a, b) => a[0] - b[0]);
}

/** Runs of code points that share a width, as [first, last, width], to keep the file small. */
function runs(pairs: [number, number][]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const [c, w] of pairs) {
    const last = out[out.length - 1];
    if (last && last[1] === c - 1 && last[2] === w) last[1] = c;
    else out.push([c, c, w]);
  }
  return out;
}

const body = (pairs: [number, number][]) =>
  JSON.stringify(runs(pairs))
    .replace(/\],\[/g, "],\n  [")
    .replace(/^\[\[/, "[\n  [")
    .replace(/\]\]$/, "],\n]");

const out = `// IBM Plex Sans advance widths in thousandths of an em, as [first, last, width] runs of code
// points, read from the font files by scripts/graph-print-widths.ts. Do not edit by hand.
// IBM Plex Sans: Copyright IBM Corp., under the SIL Open Font License 1.1.

export const REGULAR: readonly (readonly [number, number, number])[] = ${body(weight(400))};

export const SEMIBOLD: readonly (readonly [number, number, number])[] = ${body(weight(600))};
`;
writeFileSync("packages/core/src/graph/print/widths-table.ts", out);
console.log("wrote packages/core/src/graph/print/widths-table.ts");

// The two weights the printout carries inside it, with the ranges each file draws, as fontsource's
// own stylesheets give them, so the Latin widths hold in any browser the page is opened in.
const css = readFileSync(join(files, "..", "400.css"), "utf8");
const rangeOf = (subset: string) => {
  const m = new RegExp(`ibm-plex-sans-${subset}-400-normal \\*/[^}]*unicode-range: ([^;]+);`).exec(
    css,
  );
  if (!m) throw new Error(`no unicode-range for ${subset}`);
  return (m[1] as string).trim();
};
const faces = (["latin", "latin-ext"] as const).flatMap((subset) =>
  ([400, 600] as const).map((w) => ({
    weight: w,
    range: rangeOf(subset),
    data: readFileSync(join(files, `ibm-plex-sans-${subset}-${w}-normal.woff2`)).toString("base64"),
  })),
);
const license = readFileSync(join(files, "..", "LICENSE"), "utf8");
writeFileSync(
  "packages/core/src/graph/print/fonts-data.ts",
  `// IBM Plex Sans, regular and semibold, Latin and Latin Extended, as the printout of the Graph
// carries them inside it. Written by scripts/graph-print-widths.ts from @fontsource/ibm-plex-sans.
// Do not edit by hand.

export const FONT_LICENSE = ${JSON.stringify(license)};

export const FACES: readonly { weight: 400 | 600; range: string; data: string }[] = ${JSON.stringify(faces, null, 2)};
`,
);
console.log("wrote packages/core/src/graph/print/fonts-data.ts");
