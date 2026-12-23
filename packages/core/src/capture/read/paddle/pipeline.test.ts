// The whole reading against the real models, when they are present (POMPOM_PADDLE_MODELS, a folder
// with the four files of models.ts; the reader's own development copy, never in git), on the
// pictures of Stream D's check, each expected line found (docs/picture-reader-plan.md, section 5).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { boxesFromMap } from "./geometry.ts";
import { loadModels } from "./models.ts";
import {
  cutOut,
  detectMap,
  detectScale,
  type Models,
  READ_DEFAULTS,
  readBytes,
  readPicture,
} from "./pipeline.ts";

const dir = process.env.POMPOM_PADDLE_MODELS ?? "";
const pictures = process.env.POMPOM_PADDLE_PICTURES ?? dir;
const have = dir !== "" && existsSync(join(dir, "ppocrv5-mobile-rec.onnx"));

describe("cutOut", () => {
  it("straightens a rotated quad into an upright strip", () => {
    const src = createCanvas(100, 100);
    const g = src.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 100, 100);
    g.fillStyle = "#000";
    // a black square at the strip's left end, whose quad leans 45 degrees
    g.beginPath();
    g.moveTo(20, 50);
    g.lineTo(30, 40);
    g.lineTo(40, 50);
    g.lineTo(30, 60);
    g.fill();
    const quad = [
      { x: 20, y: 50 },
      { x: 50, y: 20 },
      { x: 60, y: 30 },
      { x: 30, y: 60 },
    ] as const;
    const out = cutOut(src, [...quad] as never, 60, 20, { createCanvas });
    const px = (x: number, y: number) => out.getImageData(x, y, 1, 1).data[0];
    expect(px(5, 10)).toBeLessThan(80); // the square, now at the left
    expect(px(50, 10)).toBeGreaterThan(200); // white further along
  });
});

describe("readBytes", () => {
  // Models that find no text: a detector map of zeros.
  const blank: Models = {
    det: async (_d, dims) => ({
      data: new Float32Array((dims[2] as number) * (dims[3] as number)),
      dims: [1, 1, dims[2] as number, dims[3] as number],
    }),
    cls: async () => ({ data: new Float32Array(0), dims: [0, 2] }),
    rec: async () => ({ data: new Float32Array(0), dims: [0, 1, 1] }),
    names: [],
  };

  it("never decodes what the checks refuse", async () => {
    let decoded = 0;
    const kit = {
      createCanvas,
      loadImage: async (b: Buffer) => {
        decoded++;
        return loadImage(b);
      },
    };
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    expect(await readBytes(svg, blank, kit)).toEqual({
      ok: false,
      reason: "not-a-picture",
      format: "svg",
    });
    const huge = Buffer.from(createCanvas(4, 4).toBuffer("image/png"));
    huge.writeUInt32BE(9000, 16);
    huge.writeUInt32BE(9000, 20);
    expect(await readBytes(huge, blank, kit)).toEqual({ ok: false, reason: "too-large" });
    expect(decoded).toBe(0);
  });

  it("hostile files: a huge claim, a bomb under a small header, a cut JPEG, an SVG named .png", async () => {
    const kit = { createCanvas, loadImage };
    const png = Buffer.from(createCanvas(4, 4).toBuffer("image/png"));
    const claim = Buffer.from(png);
    claim.writeUInt32BE(100_000, 16);
    claim.writeUInt32BE(100_000, 20);
    expect(await readBytes(claim, blank, kit)).toEqual({ ok: false, reason: "too-large" });
    // A 64 by 64 header over an IDAT that inflates to 200 MB of zeros: the decoder reads only
    // what the header promises, so the reading is of a 64 by 64 picture, quickly.
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(64, 0);
    ihdr.writeUInt32BE(64, 4);
    ihdr[8] = 8; // 8 bits
    ihdr[9] = 2; // RGB
    const chunk = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, "latin1");
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, "latin1"), body])), 0);
      return Buffer.concat([head, body, crc]);
    };
    const bomb = Buffer.concat([
      png.subarray(0, 8),
      chunk("IHDR", ihdr),
      chunk("IDAT", zlib.deflateSync(Buffer.alloc(200 * 1024 * 1024), { level: 9 })),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const started = performance.now();
    const read = await readBytes(bomb, blank, kit);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(read).toMatchObject({ width: 64, height: 64 });
    // a JPEG cut before its scan is refused by the checks; one that does not decode, by the decoder
    const jpeg = Buffer.from(createCanvas(200, 100).toBuffer("image/jpeg"));
    expect(await readBytes(jpeg.subarray(0, 200), blank, kit)).toEqual({
      ok: false,
      reason: "not-a-picture",
    });
    const broken = {
      createCanvas,
      loadImage: async () => {
        throw new Error("decode failed");
      },
    };
    expect(await readBytes(jpeg, blank, broken)).toEqual({ ok: false, reason: "not-a-picture" });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
    expect(await readBytes(svg, blank, kit)).toMatchObject({ ok: false, format: "svg" });
  }, 30_000);

  it("refuses a picture whose decoder's shape is not its header's", async () => {
    const png = Buffer.from(createCanvas(30, 20).toBuffer("image/png"));
    // The header claims another shape than the decoder will see.
    const lying = {
      createCanvas,
      loadImage: async () => loadImage(createCanvas(31, 20).toBuffer("image/png")),
    };
    expect(await readBytes(png, blank, lying)).toEqual({ ok: false, reason: "not-a-picture" });
  });

  it("a dictionary that is not the model's stops the reading, never reads wrongly", async () => {
    const c = createCanvas(300, 60);
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 300, 60);
    g.fillStyle = "#000";
    g.fillRect(20, 20, 200, 20);
    const sees: Models = {
      det: async (data, dims) => {
        const h = dims[2] as number;
        const w = dims[3] as number;
        const out = new Float32Array(w * h);
        for (let i = 0; i < w * h; i++) out[i] = 1 - ((data[i] as number) * 0.229 + 0.485);
        return { data: out, dims: [1, 1, h, w] };
      },
      cls: async (_d, dims) => ({
        data: new Float32Array((dims[0] as number) * 2),
        dims: [dims[0] as number, 2],
      }),
      rec: async (_d, dims) => ({
        data: new Float32Array((dims[0] as number) * 10 * 5),
        dims: [dims[0] as number, 10, 5],
      }),
      names: ["", "a", " "],
    };
    await expect(
      readBytes(c.toBuffer("image/png"), sees, { createCanvas, loadImage }),
    ).rejects.toThrow(/5 classes; its dictionary 3/);
  });

  it("reads a still picture's shape and one frame", async () => {
    const png = createCanvas(30, 20).toBuffer("image/png");
    expect(await readBytes(png, blank, { createCanvas, loadImage })).toEqual({
      ok: true,
      lines: [],
      codes: [],
      complete: true,
      width: 30,
      height: 20,
      frames: 1,
    });
  });
});

describe("detectMap", () => {
  // A detector that sees ink: its map is how dark each pixel is (the tensor's normalised blue).
  const inputs: number[][] = [];
  const ink: Models = {
    det: async (data, dims) => {
      inputs.push(dims);
      const h = dims[2] as number;
      const w = dims[3] as number;
      const out = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) out[i] = 1 - ((data[i] as number) * 0.229 + 0.485);
      return { data: out, dims: [1, 1, h, w] };
    },
    cls: async () => ({ data: new Float32Array(0), dims: [0, 2] }),
    rec: async () => ({ data: new Float32Array(0), dims: [0, 1, 1] }),
    names: [],
  };
  const picture = (w: number, h: number, bars: [number, number, number, number][]) => {
    const c = createCanvas(w, h);
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#000";
    for (const [x, y, bw, bh] of bars) g.fillRect(x, y, bw, bh);
    return c;
  };

  it("sees a screen whole at its own size", async () => {
    inputs.length = 0;
    const d = await detectMap(picture(1280, 790, []) as never, ink, { createCanvas });
    expect(d.tiles).toBe(1);
    expect(inputs).toEqual([[1, 3, 800, 1280]]); // padded to a multiple of 32
    expect([d.mw, d.mh]).toEqual([1280, 790]);
  });

  it("sees a picture within six megapixels, and never below half size", () => {
    expect(detectScale(2560, 1600, READ_DEFAULTS)).toBe(1);
    expect(detectScale(6000, 4000, READ_DEFAULTS)).toBe(0.5);
    expect(detectScale(8000, 5000, READ_DEFAULTS)).toBe(0.5);
    expect(detectScale(3000, 3000, READ_DEFAULTS)).toBeCloseTo(Math.sqrt(6 / 9));
  });

  it("sees a larger picture in overlapping tiles, a line across a border whole", async () => {
    inputs.length = 0;
    // 8000 by 1500 is 12 megapixels, seen at 0.71 (5657 by 1061): four tiles across, starting at
    // 0, 1792, 3584 and 3737; a bar from x 1000 to 6800 (707 to 4808 seen) is longer than any
    // tile, so only the joined map holds it whole.
    const d = await detectMap(
      picture(8000, 1500, [
        [1000, 500, 5800, 40],
        [200, 100, 300, 30],
      ]) as never,
      ink,
      { createCanvas },
    );
    expect(d.tiles).toBe(4);
    expect([d.mw, d.mh]).toEqual([5657, 1061]);
    for (const dims of inputs) {
      expect((dims[2] as number) % 32).toBe(0);
      expect((dims[3] as number) % 32).toBe(0);
      expect(Math.max(dims[2] as number, dims[3] as number)).toBeLessThanOrEqual(1920);
    }
    const boxes = boxesFromMap(d.map, d.mw, d.mh, 8000, 1500, {
      ...READ_DEFAULTS.detect,
      unclipRatio: 0,
    });
    const xs = boxes.map((b) => {
      const ps = b.quad.map((p) => p.x);
      return [Math.round(Math.min(...ps) / 100), Math.round(Math.max(...ps) / 100)];
    });
    expect(xs).toContainEqual([10, 68]); // one region, not pieces
    expect(boxes).toHaveLength(2);
  });
});

describe.skipIf(!have)("readPicture with PP-OCRv5 mobile", () => {
  const expected: Record<string, string[]> = {
    en: [
      "World models let an agent imagine futures before it acts.",
      "Meeting moved to Thursday 14:30, room 4B. Bring the draft.",
      "The quick brown fox jumps over the lazy dog 0123456789.",
    ],
    zh: [
      "读书会笔记：用学习到的模拟器做规划。",
      "今天天气很好，我们去公园散步，顺便买了一些水果。",
    ],
    mixed: [
      "Pompom 的搜索要支持中文和 English 混排的笔记。",
      "下周三 Wednesday 3pm 和 Joe 讨论 0.1 preview 的发布。",
    ],
  };
  const squash = (s: string) => s.replace(/\s+/g, "");
  for (const [name, lines] of Object.entries(expected))
    it(`reads ${name}`, async () => {
      const models = await loadModels(dir);
      const img = await loadImage(readFileSync(join(pictures, `${name}.png`)));
      const read = await readPicture(img, models, { createCanvas });
      const got = read.map((l) => squash(l.text));
      for (const line of lines) expect(got).toContain(squash(line));
    }, 30_000);

  it("reads small text in a large picture through tiles", async () => {
    // en.png at half size in a 7000 by 4000 picture: seen whole in 1,920, it would be scaled
    // down 3.6 times and this line is lost (checked); in tiles, only twice, and it is read.
    const models = await loadModels(dir);
    const src = await loadImage(readFileSync(join(pictures, "en.png")));
    const c = createCanvas(7000, 4000);
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 7000, 4000);
    g.drawImage(src, 4500, 3000, 640, 400);
    const img = await loadImage(c.toBuffer("image/png"));
    const got = (await readPicture(img, models, { createCanvas })).map((l) => squash(l.text));
    expect(got).toContain(squash("Meeting moved to Thursday 14:30, room 4B. Bring the draft."));
  }, 60_000);
});
