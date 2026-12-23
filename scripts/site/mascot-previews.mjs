// pnpm exec node scripts/site/mascot-previews.mjs <folder of original 4 by 4 PNG sheets>
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const sharp = createRequire(join(import.meta.dirname, "../../packages/core/package.json"))("sharp");
const folder = join(import.meta.dirname, "../../site/public/mascot/animations");
const sheets = process.argv[2];
if (!sheets)
  throw new Error("Give the folder containing the PNG sheets, named content.png and so on.");

// These nine sheets were inset in the sticker pack. Each pair gives the centre
// and half-width of the opacity transition, above the haze on that sheet.
const inset = {
  alert: [230, 9],
  gentle: [240, 5],
  sleepy: [165, 10],
  focusing: [155, 54],
  reading: [165, 54],
  searching: [165, 54],
  secret: [231, 12],
  surprised: [175, 8],
  tinkering: [175, 9],
};
const side = 320;
const frames = 16;
const raw = { width: side, height: side * frames, pageHeight: side, channels: 4 };

const moods = readdirSync(folder)
  .sort()
  .flatMap((file) => file.match(/^pompom_(\w+)_v1_1\.gif$/)?.[1] ?? []);
const missing = moods.filter((mood) => !existsSync(join(sheets, `${mood}.png`)));
if (moods.length !== 18 || missing.length)
  throw new Error(
    `Expected 18 GIFs and a sheet for each. Found ${moods.length}, no sheet: ${missing}`,
  );

for (const mood of moods) {
  const file = `pompom_${mood}_v1_1.gif`;
  // Match the sticker maker's rounding on sheets whose sides are not multiples
  // of four. Frame 16 repeats frame 1 to close the loop.
  const crop = "crop=iw/4:ih/4:'mod(mod(n,15),4)*iw/4':'floor(mod(n,15)/4)*ih/4'";
  const resize = inset[mood]
    ? "crop=iw-16:ih-16:8:8,scale=302:302:flags=lanczos,format=rgba,pad=320:320:9:9:color=black@0"
    : "scale=320:320:flags=lanczos,format=rgba";
  const pixels = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-loop",
      "1",
      "-i",
      join(sheets, `${mood}.png`),
      "-vf",
      `trim=end_frame=16,${crop},${resize}`,
      "-frames:v",
      "16",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "pipe:1",
    ],
    { maxBuffer: side * side * frames * 4 + 1024 },
  );
  const [centre, radius] = inset[mood] ?? [128, mood === "celebrating" ? 42 : 54];
  for (let i = 3; i < pixels.length; i += 4) {
    const t = Math.max(0, Math.min(1, 0.5 + (pixels[i] - centre) / (2 * radius)));
    pixels[i] = Math.round(255 * t * t * (3 - 2 * t));
  }
  // Smooth the silhouette by less than a pixel, leaving the drawing sharp.
  const alpha = await sharp(pixels, { raw }).extractChannel(3).blur(0.63).raw().toBuffer();
  for (let i = 0; i < alpha.length; i++) pixels[4 * i + 3] = alpha[i];
  // The GIF provides only the delays. All pixels come from the original sheet.
  const { delay } = await sharp(join(folder, file), { animated: true }).metadata();
  if (delay?.length !== frames) throw new Error(`Unexpected frame count for ${mood}`);
  await sharp(pixels, { raw })
    .webp({ quality: 90, alphaQuality: 100, loop: 0, delay })
    .toFile(join(folder, file.replace(".gif", ".webp")));
}
