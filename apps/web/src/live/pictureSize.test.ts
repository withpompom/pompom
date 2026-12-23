import { describe, expect, it } from "vitest";
import { pictureSize } from "./livePreview.ts";

describe("a picture's size, as Obsidian writes it", () => {
  it("reads a width, or a width and height, after a bar", () => {
    expect(pictureSize("300")).toEqual({ alt: "", width: 300 });
    expect(pictureSize("300x200")).toEqual({ alt: "", width: 300, height: 200 });
    expect(pictureSize("A chart|300")).toEqual({ alt: "A chart", width: 300 });
  });
  it("leaves words, and numbers inside words, as the picture's description", () => {
    expect(pictureSize("A chart")).toEqual({ alt: "A chart" });
    expect(pictureSize("chart300")).toEqual({ alt: "chart300" });
    expect(pictureSize(undefined)).toEqual({ alt: "" });
  });
  it("stays quick on long text that is nearly a size", () => {
    const long = `${"9".repeat(80_000)}!`;
    const t = performance.now();
    expect(pictureSize(long)).toEqual({ alt: long });
    expect(pictureSize(`a|${long}`)).toEqual({ alt: `a|${long}` });
    expect(performance.now() - t).toBeLessThan(50);
  });
});
