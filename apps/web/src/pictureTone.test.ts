// A picture's tone for dark mode (pictureTone.ts): one picture the page may not read (another
// site's, with no leave to read it) never stops later pictures from being read. Drawn, it marks
// the canvas it was drawn on unreadable for good (Gemini's review of Q2, 10 December 2026).
import { afterEach, describe, expect, it, vi } from "vitest";

type Fake = { tainted: boolean; width: number; height: number; getContext: () => unknown };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("a picture's tone", () => {
  it.each([
    ["through createImageBitmap, as browsers do", true],
    ["drawn as it is, where that is missing", false],
  ])(
    "another site's picture is unread, and the next picture of this page is still read: %s",
    async (_, bitmaps) => {
      const bitmap = async (img: { foreign?: boolean }) => ({ foreign: img.foreign, close() {} });
      vi.stubGlobal("createImageBitmap", bitmaps ? bitmap : undefined);
      vi.stubGlobal("document", {
        createElement: () => {
          const c: Fake = {
            tainted: false,
            width: 0,
            height: 0,
            getContext: () => ({
              clearRect() {},
              drawImage(source: { foreign?: boolean }) {
                // As a browser does: a picture the page may not read marks the canvas, for good.
                if (source.foreign) c.tainted = true;
              },
              getImageData(_x: number, _y: number, w: number, h: number) {
                if (c.tainted)
                  throw new DOMException("The canvas has been tainted.", "SecurityError");
                return { data: new Uint8ClampedArray(w * h * 4).fill(255) };
              },
            }),
          };
          return c;
        },
      });
      const { toneOf } = await import("./pictureTone.ts");
      const picture = (foreign: boolean) =>
        ({ naturalWidth: 40, naturalHeight: 30, foreign }) as unknown as HTMLImageElement;
      expect(await toneOf(picture(true))).toBe("unread");
      // A white picture of this page's own, after it: read as white, not "unread".
      expect(await toneOf(picture(false))).toBeCloseTo(1, 5);
    },
  );
});
