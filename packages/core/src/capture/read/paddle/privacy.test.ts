// The privacy acceptance test of the picture reader (docs/picture-reader-plan.md, section 5): a
// screenshot holding a known private passage, small and low-contrast text among them, Chinese and
// mixed, and a large picture read in tiles, is read so that the quotation check, on the picture's
// words as `pictureWords()` gives them, refuses a question that copies the passage, as on a Mac.
// The pictures are in fixtures/reader/ (made by its make.py); the models when POMPOM_PADDLE_MODELS
// names them, skipped otherwise. The whole path through the store and the job comes with step 5.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { windows } from "../../../privacy/quotes.ts";
import { pictureWords } from "../picture-capture.ts";
import { loadModels } from "./models.ts";
import { readBytes } from "./pipeline.ts";

const dir = process.env.POMPOM_PADDLE_MODELS ?? "";
const have = dir !== "" && existsSync(join(dir, "ppocrv5-mobile-rec.onnx"));
const fixtures = join(import.meta.dirname, "../../../../../../fixtures/reader");

const SECRET = "the board will close the Leeds plant before the summer holidays begin";
const SECRET_ZH = "董事会决定在暑假前关闭利兹工厂的全部生产线";
const MIXED = "周五 board meeting 决定 close the Leeds plant before 暑假 begins";

describe.skipIf(!have)("a private passage in a picture is caught by the quotation check", () => {
  const cases: [string, string][] = [
    ["private-grey-12px", SECRET],
    ["private-dark-13px", SECRET],
    ["private-zh-13px", SECRET_ZH],
    ["private-mixed-13px", MIXED],
    ["private-large-tiles", SECRET],
  ];
  for (const [name, passage] of cases)
    it(name, async () => {
      const models = await loadModels(dir);
      const read = await readBytes(readFileSync(join(fixtures, `${name}.png`)), models, {
        createCanvas,
        loadImage,
      });
      expect(read.ok).toBe(true);
      if (!read.ok) return;
      const corpus = new Set(
        windows(
          pictureWords({ lines: read.lines.map((l) => ({ ...l, box: [0, 0, 0, 0] })), codes: [] }),
        ),
      );
      // Every eight-word run of the passage is one the check holds, so any copy of it is refused.
      const asked = windows(passage);
      expect(asked.length).toBeGreaterThan(0);
      const missed = asked.filter((w) => !corpus.has(w));
      expect(missed, read.lines.map((l) => l.text).join(" | ")).toEqual([]);
    }, 60_000);
});
