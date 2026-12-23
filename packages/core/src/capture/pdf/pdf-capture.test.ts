import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { FrameError, FrameReader, frame, resourceDir } from "./frames.ts";
import { garbled, type Item, type Line, linesOf, paragraphsOf, runningHeads } from "./lines.ts";
import {
  notReadWords,
  pagesInWords,
  pdfFactsOf,
  pdfName,
  pdfOutcome,
  rangesOf,
  sensibleTitle,
} from "./pdf-capture.ts";
import { linesFrom, type PdfPage, type PdfRead, pngShape, sandboxProfile } from "./pdf-reader.ts";

const item = (str: string, x: number, y: number, o: { h?: number; eol?: boolean } = {}): Item => ({
  str,
  transform: [1, 0, 0, 1, x, y],
  height: o.h ?? 10,
  ...(o.eol ? { hasEOL: true } : {}),
});
const line = (text: string, y: number): Line => ({ text, y, size: 10 });

describe("Frames", () => {
  test("a frame round-trips, split across chunks anywhere", () => {
    const bytes = Buffer.concat([frame({ k: "doc", pages: 3 }), frame({ k: "end" })]);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const r = new FrameReader(1024, 4096);
      const got = [...r.push(bytes.subarray(0, cut)), ...r.push(bytes.subarray(cut))];
      expect(got).toEqual([{ k: "doc", pages: 3 }, { k: "end" }]);
      expect(r.unfinished).toBe(false);
    }
  });

  test("a frame longer than its limit is refused from its header, before its bytes come", () => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(2_000_000, 0);
    expect(() => new FrameReader(1024 * 1024, 60 * 1024 * 1024).push(head)).toThrow(FrameError);
  });

  test("pdf.js's folder as a file path: spaces and other letters as they are", () => {
    const dir =
      process.platform === "win32"
        ? "C:\\Program Files\\Pompom 中\\"
        : "/Users/a b/Application Support/Pompom 中/";
    const url = pathToFileURL(`${dir}node_modules/pdfjs-dist/legacy/build/pdf.mjs`).href;
    expect(url).toContain("%20");
    expect(resourceDir(url)).toBe(join(dir, "node_modules", "pdfjs-dist") + sep);
  });

  test("a page frame's lines: any that are not lines make the page not read, never empty and read", () => {
    expect(linesFrom([{ text: "a", y: 1, size: 2 }])).toEqual([{ text: "a", y: 1, size: 2 }]);
    expect(linesFrom([])).toEqual([]);
    expect(linesFrom("invalid")).toBeNull();
    expect(linesFrom(undefined)).toBeNull();
    expect(
      linesFrom([
        { text: "a", y: 1, size: 2 },
        { text: 3, y: 1, size: 2 },
      ]),
    ).toBeNull();
    expect(
      linesFrom(Array.from({ length: 5_001 }, () => ({ text: "a", y: 1, size: 2 }))),
    ).toBeNull();
  });

  test("frames past the running total are refused", () => {
    const r = new FrameReader(1024, 40);
    r.push(frame("x".repeat(20)));
    expect(() => r.push(frame("y".repeat(20)))).toThrow(FrameError);
  });

  test("a frame that is not JSON is refused, and an unfinished one is seen", () => {
    const body = Buffer.from("{nope");
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length, 0);
    expect(() => new FrameReader(1024, 4096).push(Buffer.concat([head, body]))).toThrow(FrameError);
    const r = new FrameReader(1024, 4096);
    r.push(frame({ k: "end" }).subarray(0, 6));
    expect(r.unfinished).toBe(true);
  });
});

describe("A page's lines", () => {
  test("items on one baseline join, with a space only between words that are not CJK", () => {
    const lines = linesOf([
      item("Grasp", 0, 700),
      item("success", 40, 700, { eol: true }),
      item("机器", 0, 680),
      item("人", 30, 680, { eol: true }),
      item("Robot", 0, 660),
      item("手", 40, 660),
    ]);
    expect(lines.map((l) => l.text)).toEqual(["Grasp success", "机器人", "Robot手"]);
  });

  test("ligatures are written out, full-width punctuation kept", () => {
    expect(linesOf([item("ﬁnd the ﬂow，好。", 0, 700)])[0]?.text).toBe("find the flow，好。");
  });

  test("a hyphen at a line's end joins a lower-case start; paragraphs from the gaps", () => {
    const paras = paragraphsOf([
      line("The robot's grip-", 700),
      line("ping was steady.", 688),
      line("It held.", 676),
      line("A new paragraph.", 640),
      line("Well-", 628),
      line("Known stays.", 616),
    ]);
    expect(paras).toEqual([
      "The robot's gripping was steady. It held.",
      "A new paragraph. Well- Known stays.",
    ]);
  });

  test("a short page's paragraphs: the smaller of two gaps is the usual one", () => {
    // Three lines, a paragraph's gap then a line's: the upper median took the paragraph's gap
    // for the usual one and joined them.
    expect(
      paragraphsOf([
        line("We timed each trial.", 691),
        line("第 2 组实验。", 665),
        line("表 2。", 649),
      ]),
    ).toEqual(["We timed each trial.", "第 2 组实验。表 2。"]);
  });

  test("a Latin sentence's end before Chinese on the next line keeps a space; Chinese runs on", () => {
    expect(
      paragraphsOf([
        line("held 41 of 50 (82%).", 700),
        line("分块越长，", 688),
        line("动作越平滑。", 676),
      ]),
    ).toEqual(["held 41 of 50 (82%). 分块越长，动作越平滑。"]);
    expect(paragraphsOf([line("使用 GPU", 700), line("加速。", 688)])).toEqual(["使用 GPU加速。"]);
  });

  test("running heads: repeated at the edge of most pages, page numbers too", () => {
    const pages = [1, 2, 3, 4, 5].map((n) => [
      line("Journal of Robots", 780),
      line(`Body of page ${n}, all different ${"x".repeat(n)}`, 700),
      line(`${n}`, 40),
    ]);
    const heads = runningHeads(pages);
    for (const h of heads) expect([...h].sort()).toEqual([0, 2]);
    expect(runningHeads(pages.slice(0, 3)).every((h) => h.size === 0)).toBe(true);
  });

  test("garbled: mostly replacement or private-use characters", () => {
    expect(garbled(" ab")).toBe(true);
    expect(garbled("A plain sentence with one � in it")).toBe(false);
    expect(garbled("")).toBe(false);
  });
});

const page = (n: number, state: PdfPage["state"], texts: string[] = [], check = ""): PdfPage => ({
  n,
  lines: texts.map((t, i) => line(t, 700 - i * 12)),
  check,
  state,
});
const readOf = (o: Partial<PdfRead>): PdfRead => ({
  pages: 0,
  title: "",
  check: "",
  embedded: false,
  xfa: false,
  read: [],
  unreached: [],
  ...o,
});

describe("What the checker makes of a PDF", () => {
  test("a PDF read whole: full, its text by page, its name from its title", () => {
    const o = pdfOutcome(
      readOf({
        pages: 2,
        title: "Grasp success by chunk length",
        check: "Author: Me",
        read: [page(1, "read", ["We study grasping."]), page(2, "read", ["More."], "a comment")],
      }),
      "paper.pdf",
    );
    expect(o.full).toBe(true);
    expect(o.title).toBe("Grasp success by chunk length");
    expect(o.pages).toEqual([
      { n: 1, text: "We study grasping.", state: "read" },
      { n: 2, text: "More.", state: "read" },
    ]);
    expect(o.check).toContain("Author: Me");
    expect(o.check).toContain("a comment");
    expect(o.facts).toEqual({ pages: 2, notRead: [] });
  });

  test("running heads leave the note's text but stay in the check", () => {
    const pages = [1, 2, 3, 4].map((n) =>
      page(n, "read", ["CONFIDENTIAL REPORT", `Page body ${n} ${"y".repeat(n)}`]),
    );
    const o = pdfOutcome(readOf({ pages: 4, read: pages }), "r.pdf");
    expect(o.pages.every((p) => !p.text.includes("CONFIDENTIAL"))).toBe(true);
    expect(o.check).toContain("CONFIDENTIAL REPORT");
  });

  test("each reason a PDF is not read in full, in words", () => {
    const o = pdfOutcome(
      readOf({
        pages: 600,
        embedded: true,
        xfa: true,
        read: [
          page(1, "scanned"),
          page(2, "read", ["Text."]),
          page(3, "garbled"),
          page(4, "failed"),
          page(5, "failed"),
        ],
        unreached: [6, 7, 8],
      }),
      "scan.pdf",
    );
    expect(o.full).toBe(false);
    expect(notReadWords(o.facts)).toEqual([
      "Page 1 is scanned and not read yet",
      "Page 3's text could not be read",
      "Pages 4 to 5 could not be read",
      "Pages 6 to 8 were not read in time",
      "Only the first 500 pages were read",
      "It holds files Pompom does not read",
      "It holds a form Pompom does not read",
    ]);
  });

  test("a locked PDF: not read, named by its file", () => {
    const o = pdfOutcome(readOf({ failed: "locked" }), "Statement.pdf");
    expect(o.full).toBe(false);
    expect(o.title).toBe("Statement");
    expect(notReadWords(o.facts)).toEqual(["The PDF is locked with a password"]);
  });

  test("a blank page is read: nothing on it", () => {
    const o = pdfOutcome(readOf({ pages: 1, read: [page(1, "read")] }), "blank.pdf");
    expect(o.full).toBe(true);
  });

  test("the name: a sensible title, else the first line with words, else the file's name", () => {
    const first = [line("12", 780), line("Grasp success", 700)];
    expect(pdfName("A real title", first, "x.pdf")).toBe("A real title");
    for (const junk of [
      "",
      "draft3.docx",
      "Microsoft Word - report.doc",
      "Untitled",
      "untitled document",
      "123-45.",
      "x".repeat(200),
    ]) {
      expect(sensibleTitle(junk)).toBeNull();
      expect(pdfName(junk, first, "x.pdf")).toBe("Grasp success");
    }
    expect(pdfName("", [], "Bank statement.PDF")).toBe("Bank statement");
    expect(sensibleTitle("机器人抓取研究")).toBe("机器人抓取研究");
  });

  test("the picture is carried, with its size", () => {
    const png = Buffer.from([1, 2, 3]);
    const o = pdfOutcome(
      readOf({ pages: 1, read: [page(1, "read", ["x"])], picture: { png, width: 4, height: 5 } }),
      "a.pdf",
    );
    expect(o.picture?.width).toBe(4);
    expect(Buffer.from(o.picture?.png ?? []).equals(png)).toBe(true);
  });
});

describe("Pages in words", () => {
  test("ranges", () => {
    expect(rangesOf([7, 1, 2, 3, 3])).toEqual([
      [1, 3],
      [7, 7],
    ]);
    const many = rangesOf(
      Array.from({ length: 100 }, (_, i) => i * 2 + 1),
      5,
    );
    expect(many).toHaveLength(5);
    expect(many.at(-1)).toEqual([9, 199]);
  });

  test("words", () => {
    expect(pagesInWords([[3, 3]]).words).toBe("Page 3");
    expect(pagesInWords([[3, 5]]).words).toBe("Pages 3 to 5");
    expect(
      pagesInWords([
        [1, 1],
        [3, 3],
        [5, 7],
      ]).words,
    ).toBe("Pages 1, 3 and 5 to 7");
  });

  test("facts read back from a row are checked", () => {
    const good = { pages: 3, notRead: [{ why: "scanned", pages: [[1, 1]] }, { why: "xfa" }] };
    expect(pdfFactsOf(good)).toEqual(good);
    expect(pdfFactsOf({ pages: 3, notRead: [{ why: "rm -rf" }] })).toBeUndefined();
    expect(
      pdfFactsOf({ pages: 3, notRead: [{ why: "scanned", pages: [[0, 1]] }] }),
    ).toBeUndefined();
    expect(pdfFactsOf({ pages: -1, notRead: [] })).toBeUndefined();
    expect(pdfFactsOf(null)).toBeUndefined();
  });
});

/** A PNG's bytes with a header of the size given and one IEND chunk. */
function pngOf(width: number, height: number, o: { lieLength?: boolean } = {}): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(o.lieLength && type === "IHDR" ? 9999 : data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("The first page's picture, judged by its structure", () => {
  test("a PNG's size from its header", () => {
    expect(pngShape(pngOf(1440, 1863))).toEqual({ width: 1440, height: 1863 });
  });

  test("refused: past 40 megapixels, a lying chunk length, bytes after the end, not a PNG", () => {
    expect(pngShape(pngOf(10_000, 5_000))).toBeNull();
    expect(pngShape(pngOf(10, 10, { lieLength: true }))).toBeNull();
    expect(pngShape(Buffer.concat([pngOf(10, 10), Buffer.from([0])]))).toBeNull();
    expect(pngShape(Buffer.from("%PDF-1.7 not a picture at all, no, not at all"))).toBeNull();
    expect(pngShape(pngOf(0, 10))).toBeNull();
  });
});

describe("The macOS sandbox profile", () => {
  test("no network, no writes, reads only the places given, quoted", () => {
    const p = sandboxProfile(['/Users/a "b"/x.pdf']);
    expect(p).toContain("(deny network*)");
    expect(p).toContain("(deny file-write*");
    expect(p).toContain('(subpath "/Users/a \\"b\\"/x.pdf")');
    expect(p.startsWith("(version 1)\n(allow default)")).toBe(true);
    // The folders above may be looked at, one by one, never read through (Node walks them to find
    // its script's real path, and stops at the first it cannot).
    expect(p).toContain(
      '(allow file-read-metadata (literal "/Users/a \\"b\\"") (literal "/Users"))',
    );
    expect(p).not.toContain('(subpath "/Users")\n(allow');
    // Reads refused everywhere first, then the system's own files and the places given; no forks.
    expect(p).toContain('(deny file-read*)\n(allow file-read* (literal "/") (subpath "/System")');
    expect(p).toContain("(deny process-fork)");
  });
});
