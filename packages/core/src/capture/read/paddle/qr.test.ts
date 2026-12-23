// QR codes read as the Mac's reader returns them (docs/picture-reader-plan.md, section 2, item 1):
// payloads as text, several codes in one picture, bounded in count and length.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import QRCode from "qrcode";
import { describe, expect, it } from "vitest";
import { readCodes } from "./pipeline.ts";
import { findCodes, QR_MOST_CHARS } from "./qr.ts";

/** A white picture with each payload's code drawn at the given place and module size. */
async function picture(
  w: number,
  h: number,
  codes: { text: string; x: number; y: number; scale: number }[],
) {
  const c = createCanvas(w, h);
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  for (const code of codes) {
    const png = await QRCode.toBuffer(code.text, { scale: code.scale, margin: 2 });
    g.drawImage(await loadImage(png), code.x, code.y);
  }
  return c;
}

describe("QR codes", () => {
  it("reads two codes in one picture, each with its place", async () => {
    const c = await picture(900, 400, [
      { text: "https://example.com/a", x: 40, y: 60, scale: 6 },
      { text: "WIFI:S:home;T:WPA;P:secret;;", x: 520, y: 80, scale: 6 },
    ]);
    const img = await loadImage(c.toBuffer("image/png"));
    const { codes, complete } = await readCodes(img, { createCanvas });
    expect(complete).toBe(true);
    expect(codes.map((k) => k.text).sort()).toEqual([
      "WIFI:S:home;T:WPA;P:secret;;",
      "https://example.com/a",
    ]);
    const a = codes.find((k) => k.text.startsWith("https")) as (typeof codes)[number];
    expect(a.left).toBeGreaterThanOrEqual(40);
    expect(a.right).toBeLessThan(450);
  });

  it("finds a code in a picture larger than it looks at, its place in picture pixels", async () => {
    // 4000 by 2500 is 10 megapixels, so it is looked at smaller and the place scaled back
    const c = await picture(4000, 2500, [{ text: "far corner", x: 3400, y: 2000, scale: 10 }]);
    const img = await loadImage(c.toBuffer("image/png"));
    const {
      codes: [code],
    } = await readCodes(img, { createCanvas });
    expect(code?.text).toBe("far corner");
    expect(code?.left).toBeGreaterThan(3350);
  });

  it("stops after the most codes, and cuts a long payload", async () => {
    const long = "1".repeat(QR_MOST_CHARS + 50); // digits: only numeric mode holds this many
    const c = await picture(1400, 500, [
      { text: long, x: 20, y: 20, scale: 2 },
      { text: "two", x: 500, y: 40, scale: 6 },
      { text: "three", x: 800, y: 40, scale: 6 },
      { text: "four", x: 1100, y: 40, scale: 6 },
    ]);
    const g = c.getContext("2d");
    const all = await findCodes(g.getImageData(0, 0, 1400, 500).data, 1400, 500);
    expect(all.codes).toHaveLength(4);
    expect(all.codes.find((k) => k.text.startsWith("1"))?.text).toHaveLength(QR_MOST_CHARS);
    expect(all.complete).toBe(false); // a payload cut is not a whole reading
    const some = await findCodes(g.getImageData(0, 0, 1400, 500).data, 1400, 500, 2);
    expect(some.codes).toHaveLength(2);
    expect(some.complete).toBe(false); // more codes than taken
    const three = await findCodes(g.getImageData(0, 0, 1400, 500).data, 1400, 500, 3);
    expect(three.complete).toBe(false);
  });

  it("a picture with no code gives none", async () => {
    const img = await loadImage((await picture(200, 200, [])).toBuffer("image/png"));
    expect(await readCodes(img, { createCanvas })).toEqual({ codes: [], complete: true });
  });
});
