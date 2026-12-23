// Hand-written PDFs for the PDF reader's tests (docs/capture-step4-plan.md, section 5): the shapes
// Chromium's page.pdf() cannot make (locked, scanned, hidden letters, forms, comments, outlines,
// custom metadata, alternative text, page labels, embedded files, XFA, JavaScript, lies, bombs).
// Each is made in memory from a few objects, so no one's document is in the repository. A token
// given is put in the one place the fixture hides text, for the check to find.
import { createHash } from "node:crypto";
import { createDeflate, deflateSync } from "node:zlib";

/** A PDF's objects, numbered from 1, written with a cross-reference table. */
export class PdfBuilder {
  readonly #objects: (Buffer | null)[] = [];

  /** Reserve an object's number, to fill in later (for objects that refer to each other). */
  reserve(): number {
    this.#objects.push(null);
    return this.#objects.length;
  }

  set(n: number, body: string | Buffer): number {
    this.#objects[n - 1] = typeof body === "string" ? Buffer.from(body, "latin1") : body;
    return n;
  }

  add(body: string | Buffer): number {
    return this.set(this.reserve(), body);
  }

  /** A stream object's body: its dictionary with its length, and its bytes. */
  static stream(dict: string, data: Buffer, o: { flate?: boolean } = {}): Buffer {
    const bytes = o.flate ? deflateSync(data) : data;
    const filter = o.flate ? " /Filter /FlateDecode" : "";
    return Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${bytes.length}${filter} >>\nstream\n`, "latin1"),
      bytes,
      Buffer.from("\nendstream", "latin1"),
    ]);
  }

  build(trailer: string, o: { transform?: (n: number, body: Buffer) => Buffer } = {}): Buffer {
    const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    let at = chunks[0]?.length ?? 0;
    const offsets: number[] = [];
    this.#objects.forEach((body, i) => {
      const n = i + 1;
      const b = o.transform
        ? o.transform(n, body ?? Buffer.from("null"))
        : (body ?? Buffer.from("null"));
      const obj = Buffer.concat([
        Buffer.from(`${n} 0 obj\n`, "latin1"),
        b,
        Buffer.from("\nendobj\n", "latin1"),
      ]);
      offsets.push(at);
      chunks.push(obj);
      at += obj.length;
    });
    const xref = [
      "xref",
      `0 ${this.#objects.length + 1}`,
      "0000000000 65535 f ",
      ...offsets.map((off) => `${String(off).padStart(10, "0")} 00000 n `),
      "trailer",
      `<< /Size ${this.#objects.length + 1} ${trailer} >>`,
      "startxref",
      String(at),
      "%%EOF\n",
    ].join("\n");
    chunks.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(chunks);
  }
}

/** A PDF string literal, escaped. Latin-1 only: the fixtures' text is plain ASCII. */
export const pdfString = (s: string) =>
  `(${s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)")})`;

/** A page's content showing lines of text in Helvetica, from the top down. */
function textContent(lines: string[], o: { size?: number; top?: number } = {}): string {
  const size = o.size ?? 12;
  const out = ["BT", `/F1 ${size} Tf`, `${size * 1.2} TL`, `72 ${o.top ?? 720} Td`];
  for (const l of lines) out.push(`${pdfString(l)} Tj T*`);
  out.push("ET");
  return out.join("\n");
}

/**
 * A page's content showing lines in a font that takes any character (a CID font, two bytes a
 * character, each its own Unicode point), so Chinese and mixed lines are read back as written.
 */
function unicodeContent(lines: string[], o: { size?: number; top?: number } = {}): string {
  const size = o.size ?? 12;
  const out = ["BT", `/F2 ${size} Tf`, `${size * 1.3} TL`, `72 ${o.top ?? 720} Td`];
  for (const l of lines) {
    const hex = [...l]
      .map((c) => ((c.codePointAt(0) ?? 0x3f) > 0xffff ? 0x3f : (c.codePointAt(0) as number)))
      .map((n) => n.toString(16).padStart(4, "0"))
      .join("");
    out.push(`<${hex}> Tj T*`);
  }
  out.push("ET");
  return out.join("\n");
}

/** The CMap reading each two-byte code as its own Unicode point (Basic Multilingual Plane). */
function identityToUnicode(): string {
  const ranges = Array.from({ length: 256 }, (_, hi) => {
    const h = hi.toString(16).padStart(2, "0");
    return `<${h}00> <${h}ff> <${h}00>`;
  });
  const blocks: string[] = [];
  for (let i = 0; i < ranges.length; i += 100) {
    const part = ranges.slice(i, i + 100);
    blocks.push(`${part.length} beginbfrange`, ...part, "endbfrange");
  }
  return [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
    "1 begincodespacerange <0000> <ffff> endcodespacerange",
    ...blocks,
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
}

export interface PdfPageSpec {
  /** Lines of text, top down. */
  lines?: string[];
  /** Lines in a font that takes any character: Chinese, mixed, accented. */
  unicode?: string[];
  /** The text's size in points (12 by default): a tiny one fits thousands of lines on the page. */
  size?: number;
  /** Content drawn as it is, after the text (paths, pictures). */
  raw?: string;
  /** Extra entries in the page's dictionary (its annotations, its structure parent). */
  extra?: string;
  /** Use the font whose letters are mapped to private-use characters. */
  hidden?: boolean;
  /** A one-pixel grey picture drawn at this size: a scan, or a receipt on a page. */
  picture?: { width: number; height: number };
  /** A picture that says it is 8,000 by 6,000 pixels (48 million), drawn over the page as /Big. */
  huge?: boolean;
}

export interface PdfSpec {
  pages: PdfPageSpec[];
  /** The document's information, as `/Key (value)` pairs. */
  info?: Record<string, string>;
  /** Extra entries in the catalogue, given the page objects' numbers. */
  catalog?: (pages: number[], b: PdfBuilder) => string;
  /** The page tree's /Count, when it should lie. */
  count?: number;
  /** Encrypt with the standard handler (RC4, 40 bits): a user password locks it. */
  encrypt?: { user: string; owner: string };
}

/** The font for `unicode` lines: a CID font named, not embedded, with its CMap to Unicode. */
function addUnicodeFont(b: PdfBuilder): number {
  const uniMap = b.add(PdfBuilder.stream("", Buffer.from(identityToUnicode(), "latin1")));
  const cidFont = b.add(
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /CIDToGIDMap /Identity /DW 1000 /W [32 126 500] >>",
  );
  return b.add(
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /Identity-H /DescendantFonts [${cidFont} 0 R] /ToUnicode ${uniMap} 0 R >>`,
  );
}

/** A PDF made from a spec. */
export function makePdf(spec: PdfSpec): Buffer {
  const b = new PdfBuilder();
  const catalog = b.reserve();
  const tree = b.reserve();
  const font = b.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const cmap = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CMapName /Hidden def /CMapType 2 def",
    "1 begincodespacerange <00> <FF> endcodespacerange",
    "1 beginbfrange <20> <7E> <E020> endbfrange",
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  const toUnicode = b.add(PdfBuilder.stream("", Buffer.from(cmap, "latin1")));
  const hiddenFont = b.add(
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode ${toUnicode} 0 R >>`,
  );
  // Only a PDF with such lines has the font, so every other fixture's bytes stay as they were.
  const uniFont = spec.pages.some((p) => p.unicode?.length) ? addUnicodeFont(b) : null;
  const image = b.add(
    PdfBuilder.stream(
      "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8",
      Buffer.from([0x80]),
    ),
  );
  // Only a PDF with such a page has it, so every other fixture's bytes stay as they were.
  const big = spec.pages.some((p) => p.huge)
    ? b.add(
        PdfBuilder.stream(
          "/Type /XObject /Subtype /Image /Width 8000 /Height 6000 /ColorSpace /DeviceGray /BitsPerComponent 8",
          Buffer.from([0x80]),
        ),
      )
    : null;
  const pageNs: number[] = [];
  for (const p of spec.pages) {
    const parts = [
      p.lines?.length ? textContent(p.lines, p.size ? { size: p.size } : {}) : "",
      p.unicode?.length
        ? unicodeContent(p.unicode, {
            ...(p.size ? { size: p.size } : {}),
            top: 720 - (p.lines?.length ?? 0) * (p.size ?? 12) * 1.2 - 12,
          })
        : "",
      p.raw ?? "",
    ];
    if (p.picture) parts.push(`q ${p.picture.width} 0 0 ${p.picture.height} 72 72 cm /Im1 Do Q`);
    if (p.huge) parts.push("q 612 0 0 792 0 0 cm /Big Do Q");
    const content = b.add(PdfBuilder.stream("", Buffer.from(parts.join("\n"), "latin1")));
    const n = b.reserve();
    pageNs.push(n);
    b.set(
      n,
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${p.hidden ? hiddenFont : font} 0 R${uniFont ? ` /F2 ${uniFont} 0 R` : ""} >> /XObject << /Im1 ${image} 0 R${p.huge && big ? ` /Big ${big} 0 R` : ""} >> >> ${p.extra ?? ""} >>`,
    );
  }
  b.set(
    tree,
    `<< /Type /Pages /Kids [${pageNs.map((n) => `${n} 0 R`).join(" ")}] /Count ${spec.count ?? pageNs.length} >>`,
  );
  b.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R ${spec.catalog?.(pageNs, b) ?? ""} >>`);
  const info = spec.info
    ? b.add(
        `<< ${Object.entries(spec.info)
          .map(([k, v]) => `/${k} ${pdfString(v)}`)
          .join(" ")} >>`,
      )
    : null;
  const id = createHash("md5").update(JSON.stringify(spec.pages)).digest();
  const idHex = id.toString("hex");
  let trailer = `/Root ${catalog} 0 R${info ? ` /Info ${info} 0 R` : ""} /ID [<${idHex}> <${idHex}>]`;
  if (!spec.encrypt) return b.build(trailer);
  const { key, o, u, p } = standardSecurity(spec.encrypt.user, spec.encrypt.owner, id);
  const encrypt = b.add(
    `<< /Filter /Standard /V 1 /R 2 /O <${o.toString("hex")}> /U <${u.toString("hex")}> /P ${p} >>`,
  );
  trailer += ` /Encrypt ${encrypt} 0 R`;
  return b.build(trailer, {
    transform: (n, body) => (n === encrypt ? body : encryptStream(body, objectKey(key, n))),
  });
}

/** The 32 bytes every password is padded with (PDF 1.7, 7.6.3.3). */
const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
const padded = (pw: string) => Buffer.concat([Buffer.from(pw, "latin1"), PAD]).subarray(0, 32);
const md5 = (...parts: Buffer[]) => {
  const h = createHash("md5");
  for (const p of parts) h.update(p);
  return h.digest();
};

/** RC4, written out: Node's OpenSSL may not offer it. */
export function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] as number) + (key[i % key.length] as number)) & 255;
    [s[i], s[j]] = [s[j] as number, s[i] as number];
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + (s[i] as number)) & 255;
    [s[i], s[j]] = [s[j] as number, s[i] as number];
    out[k] = (data[k] as number) ^ (s[((s[i] as number) + (s[j] as number)) & 255] as number);
  }
  return out;
}

/** The standard security handler, revision 2 (algorithms 2 to 4): the file key, O and U. */
function standardSecurity(user: string, owner: string, id: Buffer) {
  const p = -44;
  const o = rc4(md5(padded(owner || user)).subarray(0, 5), padded(user));
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(p, 0);
  const key = md5(padded(user), o, pBytes, id).subarray(0, 5);
  const u = rc4(key, PAD);
  return { key, o, u, p };
}

const objectKey = (key: Buffer, n: number) =>
  md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 10);

/** A stream object's bytes encrypted; any other object as it is (the fixtures keep no strings). */
function encryptStream(body: Buffer, key: Buffer): Buffer {
  const start = body.indexOf("stream\n");
  const end = body.lastIndexOf("\nendstream");
  if (start < 0 || end < 0) return body;
  const data = body.subarray(start + 7, end);
  return Buffer.concat([body.subarray(0, start + 7), rc4(key, data), body.subarray(end)]);
}

const lorem = (n: number) =>
  `Page ${n} says the robot held the cup for ${n * 3} seconds before it let go.`;

/** The hand-written fixtures, by name; `token` goes where each hides text. */
export function handPdfs(token: string): Record<string, Buffer> {
  const plain = (n: number) => ({ lines: [lorem(n), "A second line of plain words."] });
  return {
    text: makePdf({ pages: [plain(1), plain(2)], info: { Title: "Grasp success" } }),
    blank: makePdf({ pages: [{}] }),
    locked: makePdf({ pages: [plain(1)], encrypt: { user: "secret", owner: "owner" } }),
    "owner-only": makePdf({ pages: [plain(1)], encrypt: { user: "", owner: "owner" } }),
    scanned: makePdf({ pages: [{ picture: { width: 468, height: 648 } }, plain(2)] }),
    receipt: makePdf({ pages: [{ picture: { width: 90, height: 160 } }] }),
    outlines: makePdf({ pages: [{ raw: "0 0 m 100 0 l 100 20 l 0 20 l h f" }] }),
    hidden: makePdf({ pages: [{ lines: ["abcdefghijklmnopqrstuvwxyz"], hidden: true }] }),
    form: makePdf({
      pages: [plain(1)],
      catalog: (pages, b) => {
        const field = b.add(
          `<< /Type /Annot /Subtype /Widget /FT /Tx /T (card) /V ${pdfString(token)} /Rect [72 600 300 620] /P ${pages[0]} 0 R >>`,
        );
        return `/AcroForm << /Fields [${field} 0 R] >>`;
      },
    }),
    comment: makePdf({
      pages: [
        {
          ...plain(1),
          extra: `/Annots [<< /Type /Annot /Subtype /Text /Rect [72 600 92 620] /Contents ${pdfString(token)} >>]`,
        },
      ],
    }),
    outline: makePdf({
      pages: [plain(1)],
      catalog: (pages, b) => {
        const root = b.reserve();
        const item = b.add(
          `<< /Title ${pdfString(token)} /Parent ${root} 0 R /Dest [${pages[0]} 0 R /Fit] >>`,
        );
        b.set(root, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
        return `/Outlines ${root} 0 R`;
      },
    }),
    metadata: makePdf({ pages: [plain(1)], info: { Title: "Report", Reference: token } }),
    "alt-text": makePdf({
      pages: [
        {
          raw: "/Figure << /MCID 0 >> BDC 0 0 m 100 0 l 100 20 l h f EMC",
          lines: ["Words beside the figure."],
          extra: "/StructParents 0",
        },
      ],
      catalog: (pages, b) => {
        const root = b.reserve();
        const elem = b.add(
          `<< /Type /StructElem /S /Figure /P ${root} 0 R /Pg ${pages[0]} 0 R /K 0 /Alt ${pdfString(token)} >>`,
        );
        b.set(
          root,
          `<< /Type /StructTreeRoot /K [${elem} 0 R] /ParentTree << /Nums [0 [${elem} 0 R]] >> >>`,
        );
        return `/MarkInfo << /Marked true >> /StructTreeRoot ${root} 0 R`;
      },
    }),
    "page-label": makePdf({
      pages: [plain(1)],
      catalog: () => `/PageLabels << /Nums [0 << /P ${pdfString(token)} >>] >>`,
    }),
    embedded: makePdf({
      pages: [plain(1)],
      catalog: (_, b) => {
        const file = b.add(PdfBuilder.stream("/Type /EmbeddedFile", Buffer.from("inside")));
        const spec = b.add(
          `<< /Type /Filespec /F (notes.txt) /UF (notes.txt) /Desc ${pdfString(token)} /EF << /F ${file} 0 R >> >>`,
        );
        return `/Names << /EmbeddedFiles << /Names [(notes.txt) ${spec} 0 R] >> >>`;
      },
    }),
    xfa: makePdf({
      pages: [plain(1)],
      catalog: (_, b) => {
        const xfa = b.add(
          PdfBuilder.stream(
            "",
            Buffer.from('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/></xdp:xdp>'),
          ),
        );
        return `/AcroForm << /Fields [] /XFA ${xfa} 0 R >>`;
      },
    }),
    javascript: makePdf({
      pages: [plain(1)],
      catalog: () => `/OpenAction << /S /JavaScript /JS ${pdfString(`var k = "${token}";`)} >>`,
    }),
    // A choice list's own options (shown when it is opened), not its chosen value.
    choices: makePdf({
      pages: [plain(1)],
      catalog: (pages, b) => {
        const field = b.add(
          `<< /Type /Annot /Subtype /Widget /FT /Ch /Ff 131072 /T (pick) /Opt [(None) ${pdfString(token)}] /V (None) /Rect [72 600 300 620] /P ${pages[0]} 0 R >>`,
        );
        return `/AcroForm << /Fields [${field} 0 R] >>`;
      },
    }),
    // A script that runs when a page opens, not the document.
    "page-script": makePdf({
      pages: [
        {
          ...plain(1),
          extra: `/AA << /O << /S /JavaScript /JS ${pdfString(`var k = "${token}";`)} >> >>`,
        },
      ],
    }),
    // A file attached to a comment on the page, its description holding the text.
    "attached-comment": makePdf({
      pages: [
        {
          ...plain(1),
          extra: `/Annots [<< /Type /Annot /Subtype /FileAttachment /Rect [72 600 92 620] /FS << /Type /Filespec /F (notes.txt) /UF (notes.txt) /Desc ${pdfString(token)} >> >>]`,
        },
      ],
    }),
    "lying-count": makePdf({ pages: [plain(1)], count: 1000 }),
    truncated: (() => {
      const whole = makePdf({ pages: [plain(1), plain(2), plain(3)] });
      return whole.subarray(0, Math.floor(whole.length / 2));
    })(),
    malformed: Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R\nnot a pdf at all"),
  };
}

/** A PDF of `n` pages of plain text, for limits and the lane. */
export function textPdf(n: number): Buffer {
  return makePdf({
    pages: Array.from({ length: n }, (_, i) => ({ lines: [lorem(i + 1)] })),
  });
}

/** Bytes of a stream deflated as they are made, never all held at once. */
function deflated(chunks: () => Iterable<Buffer>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const z = createDeflate({ level: 9 });
    const out: Buffer[] = [];
    z.on("data", (c: Buffer) => out.push(c));
    z.on("end", () => resolve(Buffer.concat(out)));
    z.on("error", reject);
    (async () => {
      for (const c of chunks()) if (!z.write(c)) await new Promise((r) => z.once("drain", r));
      z.end();
    })().catch(reject);
  });
}

/**
 * A page whose content inflates to `mb` megabytes: a decompression bomb past the reader's memory
 * limit when large, and a page that takes long to read when made of many operators.
 */
export async function bombPdf(o: { mb: number; slow?: boolean }): Promise<Buffer> {
  const piece = o.slow
    ? Buffer.from("0 0 m 1 1 l S\n".repeat(Math.floor((16 * 1024 * 1024) / 14)), "latin1")
    : Buffer.alloc(16 * 1024 * 1024, 0x20);
  const data = await deflated(function* () {
    for (let at = 0; at < o.mb; at += 16) yield piece;
  });
  const b = new PdfBuilder();
  const catalog = b.reserve();
  const tree = b.reserve();
  const content = b.add(
    Buffer.concat([
      Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      data,
      Buffer.from("\nendstream", "latin1"),
    ]),
  );
  const page = b.add(
    `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R >>`,
  );
  b.set(tree, `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
  b.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
  return b.build(`/Root ${catalog} 0 R`);
}

/**
 * A 24-page paper in Chinese, English and mixed lines, with a figure on page 1: the PDF the
 * rendering set keeps (scripts/rendering-pdf-note.ts), as a person would capture one.
 */
export function paperPdf(): Buffer {
  const body = (n: number): PdfPageSpec => {
    if (n === 1)
      return {
        lines: ["Grasp success by chunk length", "A short study of action chunks on a real arm."],
        unicode: [
          "摘要：我们研究动作分块（action chunk）的长度如何影响抓取成功率。",
          "With chunks of 8 steps the arm held the cup in 41 of 50 trials (82%).",
          "分块越长，动作越平滑，但对物体位置的变化反应更慢。",
        ],
        picture: { width: 300, height: 160 },
      };
    // A running head and a page number, as a paper has (the reader leaves both out), and between
    // them sentences that differ in shape from page to page.
    const en = [
      `Trial set ${n} ran on a table with one cup, moved ${2 + (n % 4)} cm from where it was before.`,
      n % 3 === 0
        ? "Shorter chunks reacted sooner when the cup moved, but the arm shook more."
        : n % 3 === 1
          ? `The arm replanned in ${n % 5} of the trials, each time after the gripper slipped.`
          : "We timed each trial from the first command to the cup resting in the gripper.",
    ];
    const zh = [
      n % 2 === 0
        ? `第 ${n} 组实验：杯子的位置随机偏移，机械臂需要重新规划的次数明显减少。`
        : `在第 ${n} 组里，较长的分块让动作更平滑，但遇到意外时反应更慢。`,
      `表 ${n}：chunk = ${4 << (n % 4)} 时成功率为 ${60 + (n % 30)}%，平均用时 ${(3 + (n % 7) / 10).toFixed(1)} s。`,
    ];
    return {
      lines: ["Grasp success by chunk length", ...en],
      unicode: n % 2 === 0 ? [...zh, String(n)] : [zh[1] as string, zh[0] as string, String(n)],
    };
  };
  return makePdf({
    pages: Array.from({ length: 24 }, (_, i) => body(i + 1)),
    info: { Title: "Grasp success by chunk length" },
  });
}
