// Renders the example pictures from their SVG sources, and a check sheet that
// shows each on Pompom's light and dark note grounds.
//
//   pnpm exec node packages/core/examples/pictures-source/make.mjs
//
// The pictures go to ../Examples/Pictures; run scripts/examples-list.ts after, since their hashes change.
//
// Sizes are fixed here, never taken from the screen. Nothing is downloaded.

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// sharp as packages/core has it.
const require = createRequire(join(here, "../../package.json"));
const sharp = require("sharp");
const out = join(here, "../Examples/Pictures");

// name -> [width, height]; the SVG's viewBox has the same shape.
const sizes = JSON.parse(readFileSync(join(here, "sizes.json"), "utf8"));

const made = [];
for (const [name, [w, h]] of Object.entries(sizes)) {
  const svg = readFileSync(join(here, `${name}.svg`));
  const file = join(out, `${name}.png`);
  // Full-colour PNG: a palette dithers the soft glows into rings, and flat shapes stay small anyway.
  await sharp(svg, { density: 144 })
    .resize(w, h, { fit: "fill" })
    .removeAlpha() // every picture fills its frame, so no see-through edge can meet a dark ground
    .png({ compressionLevel: 9 })
    .toFile(file);
  made.push({ name, file, w, h, bytes: statSync(file).size });
}

// The check sheet: every picture on the light ground, and on the dark ground
// as the app shows it there (brightness 0.88 and a 1px line).
const LIGHT = "#f2f3f5";
const DARK = "#101216";
const LINE = "#2d323c";
const TH = 300;
const PAD = 28;
const tiles = [];
for (const m of made) {
  const tw = Math.round((m.w / m.h) * TH);
  const light = await sharp(m.file).resize(tw, TH).png().toBuffer();
  const dark = await sharp(m.file).resize(tw, TH).modulate({ brightness: 0.88 }).png().toBuffer();
  tiles.push({ tw, light, dark });
}
const rowW = tiles.reduce((s, t) => s + t.tw + PAD, PAD);
const sheetH = 2 * (TH + 2 * PAD);
const comps = [
  {
    input: { create: { width: rowW, height: TH + 2 * PAD, channels: 3, background: DARK } },
    left: 0,
    top: TH + 2 * PAD,
  },
];
let x = PAD;
for (const t of tiles) {
  comps.push({ input: t.light, left: x, top: PAD });
  comps.push({
    input: { create: { width: t.tw + 2, height: TH + 2, channels: 3, background: LINE } },
    left: x - 1,
    top: TH + 3 * PAD - 1,
  });
  comps.push({ input: t.dark, left: x, top: TH + 3 * PAD });
  x += t.tw + PAD;
}
const sheet = join(here, "check-light-dark.png");
await sharp({ create: { width: rowW, height: sheetH, channels: 3, background: LIGHT } })
  .composite(comps)
  .png()
  .toFile(sheet);

// Brightness facts, so "never glares" is a number as well as a look.
const facts = [];
for (const m of made) {
  const { data, info } = await sharp(m.file)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  let bright = 0;
  const n = info.width * info.height;
  for (let i = 0; i < data.length; i += 3) {
    const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    sum += l;
    if (l > 230) bright++;
  }
  facts.push({
    name: `${m.name}.png`,
    size: `${m.w}x${m.h}`,
    kb: Math.round(m.bytes / 1024),
    meanLuma: Math.round(sum / n),
    shareOver230: `${((100 * bright) / n).toFixed(2)}%`,
  });
}
console.table(facts);
console.log("total KB", Math.round(made.reduce((s, m) => s + m.bytes, 0) / 1024));
writeFileSync(join(here, "facts.json"), `${JSON.stringify(facts, null, 2)}\n`);
