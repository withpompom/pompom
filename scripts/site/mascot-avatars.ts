// TSX_TSCONFIG_PATH=apps/web/tsconfig.json pnpm exec node --import tsx scripts/site/mascot-avatars.ts
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Mascot, MOODS, type Mood } from "../../apps/web/src/mascot/Mascot.tsx";

const root = join(import.meta.dirname, "../..");
const sharp = createRequire(join(root, "packages/core/package.json"))("sharp");
const web = createRequire(join(root, "apps/web/package.json"));
const { renderToStaticMarkup } = web("react-dom/server");
const { cloneElement, createElement } = web("react");
const folder = join(root, "site/public/mascot/avatars");

const blue = "#CFE0F5",
  green = "#D9EBD3",
  cream = "#F8E7C4",
  pink = "#F9D5DC";
const lilac = "#DDD6F1",
  mint = "#CBE9E4",
  peach = "#F8DAC7",
  sky = "#CCE6F3";
const colours: Record<Mood, string> = {
  content: blue,
  writing: peach,
  reading: green,
  studying: sky,
  curious: lilac,
  celebrating: pink,
  happy: mint,
  gentle: pink,
  tea: cream,
  sleepy: blue,
  secret: lilac,
  surprised: peach,
  worried: sky,
  searching: cream,
  exploring: mint,
  tinkering: green,
  alert: peach,
  focusing: blue,
};

// The app has room above the ears right into the corners. Bring the floating
// marks in separately so the hamster can stay the same size in every circle.
const marks: Partial<Record<Mood, string>> = {
  curious: "translate(-19 0) scale(.85)",
  sleepy: "translate(-4 7) scale(.76)",
  surprised: "translate(-42 2)",
  tinkering: "translate(-39 -1)",
  alert: "translate(-41 0)",
  celebrating: "translate(8 1) scale(.9)",
  happy: "translate(4 4) scale(.95)",
};

function drawing(mood: Mood) {
  const svg = Mascot({ mood });
  const children = [...svg.props.children];
  const transform = marks[mood];
  if (transform) {
    // Mascot draws the floating mark last, after the feet.
    const mark = children.pop();
    if (!mark) throw new Error(`Missing mark for ${mood}`);
    children.push(createElement("g", { transform }, mark));
  }
  // 200 drawing units at 94% of the square, with a little more room under the feet.
  const square = { viewBox: "-26.5 -20.5 213 213", width: 1024, height: 1024 };
  return Buffer.from(renderToStaticMarkup(cloneElement(svg, square, ...children)));
}

mkdirSync(folder, { recursive: true });
for (const mood of MOODS) {
  const base = join(folder, `pompom_${mood}`);
  const png = sharp(drawing(mood)).png({ compressionLevel: 9 });
  await png.clone().toFile(`${base}_transparent_v1_0.png`);
  await png.flatten({ background: colours[mood] }).toFile(`${base}_v1_0.png`);
}
