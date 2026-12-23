import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";

/** A real-sized local picture, so widths can be checked without loading anything from the web. */
export function writePictures(vault: string) {
  const image = new PNG({ width: 960, height: 640 });
  for (let y = 0; y < 640; y++)
    for (let x = 0; x < 960; x++) {
      const i = (y * 960 + x) * 4;
      image.data[i] = x < 480 ? 76 : 168;
      image.data[i + 1] = y < 320 ? 132 : 188;
      image.data[i + 2] = 192;
      image.data[i + 3] = 255;
    }
  writeFileSync(join(vault, "Pictures.png"), PNG.sync.write(image));
}

export const PICTURES = [
  "Before the pictures.",
  "",
  "![[Pictures.png|A gull over the harbour|220]]",
  "",
  "![海港上的海鸥|220](Pictures.png)",
  "",
  "![[Pictures.png|First view|220]] ![Second view|220](Pictures.png)",
  "",
  "- ![A gull in a list|180](Pictures.png)",
  "",
  "> ![A gull in a quote|180](Pictures.png)",
  "",
  "Words ![Among words|90](Pictures.png) stay together.",
  "",
  "![IMG_1234|160](Pictures.png)",
  "",
  "Words before the picture's line.\n![On its own line|180](Pictures.png)\nWords after its line.",
  "",
  "After the pictures.",
  "",
].join("\n");

/** The real-size test pictures (docs/hand-checks-plan.md, section 3): name, width, height. */
export const TEST_PICTURES = [
  { name: "Wide.png", width: 1600, height: 900 },
  { name: "Tall.png", width: 900, height: 1600 },
  { name: "Small.png", width: 120, height: 80 },
  { name: "Square.png", width: 800, height: 800 },
] as const;

/**
 * Writes the test pictures into a folder: each in four quarters of mid tones, never black or white,
 * so a ring or a line drawn over it differs from the picture's inside and from the page in light
 * and dark, and a picture drawn at its size from the first frame never waits on a real photo.
 */
export function writeTestPictures(dir: string): void {
  const tones = [
    [118, 152, 196],
    [168, 188, 140],
    [196, 160, 132],
    [150, 140, 182],
  ];
  for (const { name, width, height } of TEST_PICTURES) {
    const image = new PNG({ width, height });
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const tone = tones[(x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2)] as number[];
        const i = (y * width + x) * 4;
        image.data[i] = tone[0] as number;
        image.data[i + 1] = tone[1] as number;
        image.data[i + 2] = tone[2] as number;
        image.data[i + 3] = 255;
      }
    writeFileSync(join(dir, name), PNG.sync.write(image));
  }
}
