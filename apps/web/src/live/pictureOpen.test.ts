import { describe, expect, it } from "vitest";
import { openedAmong } from "./livePreview.ts";

const list = () => [
  { from: 10, path: "a/One.png", alt: "" },
  { from: 40, path: "a/Two.png", alt: "" },
];

describe("a picture opens large as itself, among the note's pictures", () => {
  it("is found by where its source starts", () => {
    const pictures = list();
    expect(openedAmong(pictures, 40, 12, "a/Two.png", "")).toBe(1);
    expect(pictures).toHaveLength(2);
  });
  it("goes in at its place when the note's links do not know it yet", () => {
    const pictures = list();
    expect(openedAmong(pictures, 25, 12, "a/New.png", "")).toBe(1);
    expect(pictures.map((p) => p.path)).toEqual(["a/One.png", "a/New.png", "a/Two.png"]);
  });
  it("replaces the stale entry of an embed inside what is drawn, never shows it beside it", () => {
    const pictures = list();
    expect(openedAmong(pictures, 38, 14, "b/Two.png", "")).toBe(1);
    expect(pictures.map((p) => p.path)).toEqual(["a/One.png", "b/Two.png"]);
  });
  it("opens the file drawn, when the links name another for the same place (stale links)", () => {
    const pictures = list();
    const here = openedAmong(pictures, 40, 12, "b/Two.png", "Drawn");
    expect(here).toBe(1);
    expect(pictures[here]).toEqual({ from: 40, path: "b/Two.png", alt: "Drawn" });
  });
});
