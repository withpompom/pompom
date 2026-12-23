import { describe, expect, test } from "vitest";
import {
  firstLinesFenced,
  kindInWords,
  sizeInWords,
  TEXT_BODY_MOST,
  textAsBody,
} from "./other-files.ts";

const zip = Buffer.from("PK\u0003\u0004rest of a zip", "latin1");

describe("Other files (capture step 4, part D)", () => {
  test("the kind from its bytes, and for kinds built on ZIP from the extension only", () => {
    expect(kindInWords(zip, "Report.docx")).toBe("a .docx file");
    expect(kindInWords(zip, "Budget.XLSX")).toBe("a .xlsx file");
    // The name says Word, the bytes are not a ZIP: the name is never trusted for that.
    expect(kindInWords(Buffer.from("plain bytes \u0000"), "Report.docx")).toBe("a .docx file");
    expect(kindInWords(zip, "photos.zip")).toBe("a ZIP archive");
    expect(kindInWords(zip, "no-extension")).toBe("a ZIP archive");
    expect(kindInWords(Buffer.from("ID3\u0004rest", "latin1"), "song.bin")).toBe("an audio file");
    expect(kindInWords(Buffer.from("\u0000\u0000\u0000\u0018ftypisom", "latin1"), "x")).toBe(
      "a video",
    );
    expect(kindInWords(Buffer.from([0x1f, 0x8b, 8, 0]), "a.gz")).toBe("a compressed file");
    expect(kindInWords(Buffer.from([0, 1, 2]), undefined)).toBe("a file");
  });

  test("sizes in words", () => {
    expect(sizeInWords(12)).toBe("12 bytes");
    expect(sizeInWords(340 * 1024)).toBe("340 KB");
    expect(sizeInWords(2.1 * 1024 * 1024)).toBe("2.1 MB");
    expect(sizeInWords(3 * 1024 * 1024)).toBe("3 MB");
  });

  test("a .txt or no extension under 60 KB is the body; anything else is kept as its file", () => {
    expect(textAsBody("notes.txt", 100)).toBe(true);
    expect(textAsBody("README", 100)).toBe(true);
    expect(textAsBody("notes.md", 5_000_000)).toBe(true);
    expect(textAsBody("notes.txt", TEXT_BODY_MOST + 1)).toBe(false);
    expect(textAsBody("data.csv", 100)).toBe(false);
    expect(textAsBody("script.py", 100)).toBe(false);
  });

  test("the first 40 lines, at most 4 KB, fenced longer than any run of backticks", () => {
    const csv = Array.from({ length: 100 }, (_, i) => `${i},a,b`).join("\n");
    const shown = firstLinesFenced(csv);
    expect(shown.split("\n")).toHaveLength(42);
    expect(firstLinesFenced("a ```` b")).toBe("`````\na ```` b\n`````");
    const huge = firstLinesFenced("x".repeat(20 * 1024 * 1024));
    expect(Buffer.byteLength(huge)).toBeLessThanOrEqual(4096 + 8);
    // Never cut inside a character.
    const chinese = firstLinesFenced("机".repeat(5000));
    expect(chinese).not.toContain("�");
    expect(Buffer.byteLength(chinese)).toBeLessThanOrEqual(4096 + 8);
  });
});
