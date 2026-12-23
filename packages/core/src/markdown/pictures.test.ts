import { describe, expect, test } from "vitest";
import { pictureCaption, pictureSize, pictureWidth, snappedWidth } from "./pictures.ts";

describe("picture descriptions and widths", () => {
  test("only the last size field is read, with bounded work on long descriptions", () => {
    expect(pictureSize("A gull|300x200")).toEqual({ alt: "A gull", width: 300, height: 200 });
    expect(pictureSize("300")).toEqual({ alt: "", width: 300 });
    const long = `${"9".repeat(80_000)}!`;
    expect(pictureSize(long)).toEqual({ alt: long });
  });
  test("camera and tool labels, file names and sizes are not captions", () => {
    for (const words of [
      "",
      "  ",
      "gull.jpg",
      "image",
      "PHOTO",
      "IMG_1234",
      "IMG_1234.JPG",
      "DSC_0123",
      "Screenshot 2026-10-24 at 12.00",
      "300x200",
    ])
      expect(pictureCaption(words, "Attachments/gull.jpg"), words).toBeNull();
    for (const words of [
      "A gull over the harbour",
      "海港上的海鸥",
      "Image of a gull",
      "<b>Harbour</b>",
    ])
      expect(pictureCaption(words, "gull.jpg")).toBe(words);
  });
  test("rewrites both spellings, keeps descriptions and destinations, and removes a height", () => {
    const cases = [
      ["![[chart.png]]", "![[chart.png|300]]", "![[chart.png]]"],
      ["![[gull.jpg|A gull|120x80]]", "![[gull.jpg|A gull|300]]", "![[gull.jpg|A gull]]"],
      [
        '![A gull|120x80](gull.jpg "Title")',
        '![A gull|300](gull.jpg "Title")',
        '![A gull](gull.jpg "Title")',
      ],
      ["![](folder/x%20y.png)", "![|300](folder/x%20y.png)", "![](folder/x%20y.png)"],
      [
        '![A gull](<folder/gull (2).jpg> "A title (kept)")',
        '![A gull|300](<folder/gull (2).jpg> "A title (kept)")',
        '![A gull](<folder/gull (2).jpg> "A title (kept)")',
      ],
      ["![A \\] gull](gull.jpg)", "![A \\] gull|300](gull.jpg)", "![A \\] gull](gull.jpg)"],
    ];
    for (const [source, sized, plain] of cases) {
      expect(pictureWidth(source as string, 300)).toBe(sized);
      expect(pictureWidth(sized as string, null)).toBe(plain);
    }
    expect(pictureWidth("words", 300)).toBeNull();
    expect(pictureWidth("![[x.png]]", 0)).toBeNull();
  });
  test("width limits never enlarge a picture or exceed the column", () => {
    expect(snappedWidth(326, 640, 1000)).toBe(330);
    expect(snappedWidth(900, 635, 1000)).toBe(630);
    expect(snappedWidth(900, 635, 243)).toBe(240);
    expect(snappedWidth(-90, 635, 243)).toBe(10);
    expect(snappedWidth(20, 635, 1)).toBe(1);
  });
});
