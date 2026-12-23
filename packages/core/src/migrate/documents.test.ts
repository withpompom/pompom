import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { migrate, migrateApply, migrateUndo } from "../commands/migrate-commands.ts";
import { parseNote } from "../markdown/parse.ts";

import { readXml } from "./document-xml.ts";
import { readDocument } from "./documents.ts";
import { makeZip, type TestEntry } from "./make-zip.ts";
import { listFolder, readListed } from "./source.ts";

const FIXTURE = join(import.meta.dirname, "../../../../fixtures/migrate/documents");
let dir: string;
const home = process.env.HOME;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-documents-"));
  process.env.HOME = dir;
});
afterEach(() => {
  process.env.HOME = home;
  rmSync(dir, { recursive: true, force: true });
});

it("reports a document without writing, applies only the report, and undoes while keeping later edits", async () => {
  expect(migrate.input.safeParse({ path: "page.html", from: "document" }).success).toBe(true);
  expect(
    migrateApply.input.safeParse({ path: "page.html", from: "document", token: "x" }).success,
  ).toBe(true);
  const path = join(dir, "page.html");
  cpSync(join(FIXTURE, "page.html"), path);
  const original = readFileSync(path);
  const vault = join(dir, "Notes");
  const c = new Context({ cacheDir: join(dir, "cache") });
  await init.run(c, init.input.parse({ path: vault, service: false }));
  c.close();
  const ctx = new Context({ vault, cacheDir: join(dir, "cache") });
  try {
    const input = { path, from: "document" } as const;
    const report = await migrate.run(ctx, migrate.input.parse(input));
    expect(report.from).toBe("document");
    expect(report.counts.private).toBe(3);
    expect(report.counts).toMatchObject({ notes: 1, files: 2, daily: 0 });
    expect(existsSync(join(vault, "Private/A small garden.md"))).toBe(false);
    expect(migrate.format?.(report)).toContain("original");
    await expect(
      migrateApply.run(ctx, migrateApply.input.parse({ ...input, token: "wrong" })),
    ).rejects.toThrow(/changed/);
    const done = await migrateApply.run(
      ctx,
      migrateApply.input.parse({ ...input, token: report.token }),
    );
    expect(done.summary).toBe("Imported from Document.md");
    expect(readFileSync(join(vault, done.summary), "utf8")).toContain("from a document");
    expect(readFileSync(join(vault, "Private/page.html"))).toEqual(original);
    const note = join(vault, "Private/A small garden.md");
    expect(readFileSync(note, "utf8")).toContain("source:");
    writeFileSync(note, `${readFileSync(note, "utf8")}\nMy later words.\n`);
    const undo = await migrateUndo.run(ctx, { id: done.id });
    expect(undo.kept).toContain("Private/A small garden.md");
    const trash = readdirSync(join(vault, ".trash"));
    expect(trash).toHaveLength(1);
    expect(
      readFileSync(join(vault, ".trash", trash[0] as string, "manifest.yaml"), "utf8"),
    ).toContain("path: Imported from Document");
    expect(existsSync(join(vault, "Private/page.html"))).toBe(false);
    expect(readFileSync(path)).toEqual(original);
  } finally {
    ctx.close();
  }
});

function packed(format: "epub" | "docx", change: (entries: TestEntry[]) => TestEntry[] = (x) => x) {
  const root = join(FIXTURE, format);
  const entries = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({
      name: relative(root, join(e.parentPath, e.name)).split(sep).join("/"),
      data: readFileSync(join(e.parentPath, e.name)),
    }));
  const path = join(dir, `sample.${format}`);
  writeFileSync(path, makeZip(change(entries)));
  return path;
}

const notes = (doc: ReturnType<typeof readDocument>) =>
  doc.listing.files
    .filter((f) => f.path.endsWith(".md"))
    .map((f) => ({ path: f.path, text: doc.read(f).toString("utf8") }));

it("converts saved HTML to clean Markdown with nested tasks, tables, metadata and a local picture", () => {
  const doc = readDocument(join(FIXTURE, "page.html"));
  const [note] = notes(doc);
  expect(note?.path).toBe("A small garden.md");
  expect(note?.text).toContain("# A small garden\n");
  expect(note?.text).toContain("English and 中文, with **care** & patience.");
  expect(note?.text).toContain("- [x] Water plants\n- [ ] Plant seeds\n    - Keep warm");
  expect(note?.text).toContain("| Plant | Count |\n| --- | --- |\n| Rose \\| 玫瑰 | 2 |");
  expect(note?.text).toContain("![Two flowers](<page%20picture%201.png>)");
  expect(note?.text).toContain(
    'created: "2026-10-01"\nmodified: "2026-10-02"\ntags: ["garden","中文"]',
  );
  expect(note?.text).toContain("Literal \\[\\[AGENTS\\]\\] and \\#private are data.");
  expect(note?.text).not.toMatch(/<script|<iframe|onclick|javascript:|steal\(\)/);
  expect(doc.refused.map((r) => r.why).join("\n")).toMatch(/script/);
  expect(doc.refused.map((r) => r.why).join("\n")).toMatch(/secret.png/);
  expect(doc.refused.map((r) => r.why).join("\n")).toMatch(/track.png/);
  expect(doc.listing.files.filter((f) => f.path.endsWith(".png"))).toHaveLength(1);
});

it("reads EPUB chapters in spine order and keeps the book and pictures beside its note", () => {
  const path = packed("epub");
  const doc = readDocument(path);
  const [note] = notes(doc);
  expect(note?.path).toBe("A little book.md");
  expect(note?.text.indexOf("# Beginning")).toBeLessThan(note?.text.indexOf("# Ending") ?? 0);
  expect(note?.text).toContain("First, 中文.");
  expect(note?.text).toContain("Last page.");
  expect(note?.text).toContain("![Flower](<sample%20picture%201.png>)");
  expect(doc.listing.files.map((f) => f.path)).toContain("sample.epub");
  expect(doc.read(doc.listing.files.find((f) => f.path === "sample.epub") as never)).toEqual(
    readFileSync(path),
  );
});

it("splits a long EPUB by chapter with properties and the original linked from every note", () => {
  const doc = readDocument(
    packed("epub", (entries) =>
      entries.map((e) =>
        e.name === "Book/z.xhtml"
          ? {
              ...e,
              data: `<html><body><h1>Beginning</h1><p>${"Long 中文 paragraph. ".repeat(7_000)}</p></body></html>`,
            }
          : e,
      ),
    ),
  );
  expect(notes(doc)).toHaveLength(2);
  for (const n of notes(doc)) {
    expect(n.text).toContain('source: "document"');
    expect(n.text).toContain("Original: [sample.epub](<sample.epub>)");
    expect(n.text).toContain('tags: ["books"]');
  }
});

it("reads Word headings, nested lists, tables, pictures and footnotes directly from XML", () => {
  const doc = readDocument(packed("docx"));
  const [note] = notes(doc);
  expect(note?.path).toBe("A Word garden.md");
  expect(note?.text).toContain("# A Word garden");
  expect(note?.text).toContain("English and 中文 with **care**[^foot-2]");
  expect(note?.text).toContain("- Water plants\n\n    - Keep warm");
  expect(note?.text).toContain("| Plant | Count |\n| --- | --- |\n| Rose | 2 |");
  expect(note?.text).toContain("![](<sample%20picture%201.png>)");
  expect(note?.text).toContain("[^foot-2]: A small footnote.");
  expect(note?.text).toContain("[A link](<https://example.com/article>)");
  expect(note?.text).toContain('modified: "2026-10-02"');
});

it.each(["epub", "docx"] as const)(
  "refuses unsafe %s archive entries and duplicate names",
  (format) => {
    for (const extra of [
      { name: "../escape", data: "escape" },
      { name: "link", data: "target", link: true },
      { name: "locked", data: "locked", encrypted: true },
      { name: "DUPLICATE", data: "one" },
    ]) {
      const path = packed(format, (entries) => [
        ...entries,
        extra,
        ...(extra.name === "DUPLICATE" ? [{ name: "duplicate", data: "two" }] : []),
      ]);
      expect(() => readDocument(path)).toThrow(/unsafe|duplicate/);
    }
  },
);

it("refuses XML entities, broken XML, deep XML and escaping EPUB resources", () => {
  for (const xml of [
    '<!DOCTYPE container [<!ENTITY steal SYSTEM "file:///secret">]><container>&steal;</container>',
    '<container><rootfile full-path="../outside.opf"/></container>',
    "<container><rootfiles></container>",
    `${"<x>".repeat(70)}${"</x>".repeat(70)}`,
  ]) {
    const path = packed("epub", (entries) =>
      entries.map((e) => (e.name === "META-INF/container.xml" ? { ...e, data: xml } : e)),
    );
    expect(() => readDocument(path)).toThrow(/entities|outside|mismatched|deeply/);
  }
});

it("refuses encrypted books, tracked Word changes and oversized archive parts", () => {
  expect(() =>
    readDocument(
      packed("epub", (entries) => [
        ...entries,
        { name: "META-INF/encryption.xml", data: "<encryption/>" },
      ]),
    ),
  ).toThrow(/Encrypted/);
  expect(() =>
    readDocument(
      packed("docx", (entries) =>
        entries.map((e) =>
          e.name === "word/document.xml"
            ? {
                ...e,
                data: "<w:document><w:body><w:ins><w:p><w:r><w:t>Change</w:t></w:r></w:p></w:ins></w:body></w:document>",
              }
            : e,
        ),
      ),
    ),
  ).toThrow(/tracked changes/);
  expect(() =>
    readDocument(
      packed("epub", (entries) =>
        entries.map((e) =>
          e.name === "Book/z.xhtml" ? { ...e, data: "x".repeat(8 * 1024 ** 2 + 1), claim: 1 } : e,
        ),
      ),
    ),
  ).toThrow(/too large/);
});

it("never reads neighbouring HTML assets and refuses document symlinks and unsupported formats", () => {
  const path = join(dir, "page.html");
  writeFileSync(path, '<h1>Safe</h1><img src="secret.txt"><a href="file:///secret">Secret</a>');
  writeFileSync(join(dir, "secret.txt"), "PERSONAL TEXT");
  const doc = readDocument(path);
  expect(notes(doc)[0]?.text).not.toContain("PERSONAL TEXT");
  expect(doc.listing.files).toHaveLength(2);
  symlinkSync(path, join(dir, "linked.html"));
  expect(() => readDocument(join(dir, "linked.html"))).toThrow(/not a link/);
  writeFileSync(join(dir, "sheet.xlsx"), "not a document");
  expect(() => readDocument(join(dir, "sheet.xlsx"))).toThrow(/Choose saved HTML/);
});

it("bounds a source read even if the file grew after it was listed", () => {
  const path = join(dir, "growing.html");
  writeFileSync(path, "small");
  const listing = listFolder(dir);
  writeFileSync(path, "too much content");
  expect(() => readListed(listing, listing.files[0] as never, 10)).toThrow(/too large/);
});

it("handles many literal backticks without overflowing the converter's stack", () => {
  const path = join(dir, "code.html");
  writeFileSync(path, `<pre>${"`x".repeat(150_000)}</pre>`);
  expect(notes(readDocument(path))[0]?.text).toContain(`\n\n\`\`\`\n${"`x".repeat(5)}`);
});

it("refuses unknown XML entities rather than looking them up on an object's prototype", () => {
  expect(() => readXml("<root>&constructor;</root>")).toThrow(/unsupported XML entity/);
});

it("caps both picture counts and declared raster dimensions", () => {
  const path = join(dir, "pictures.html");
  const png = readFileSync(join(FIXTURE, "epub/Book/flower.png"));
  png.writeUInt32BE(50_000, 16);
  png.writeUInt32BE(50_000, 20);
  writeFileSync(path, `<img src="data:image/png;base64,${png.toString("base64")}">`);
  expect(() => readDocument(path)).toThrow(/25 megapixels/);
  const small = readFileSync(join(FIXTURE, "epub/Book/flower.png")).toString("base64");
  writeFileSync(
    path,
    Array.from(
      { length: 501 },
      (_, i) => `<img src="data:image/png;base64,${small}${"=".repeat(i)}">`,
    ).join(""),
  );
  expect(() => readDocument(path)).toThrow(/too many pictures/);
});

it("refuses a changed document even when its size and modification time are restored", async () => {
  const path = join(dir, "source.html");
  writeFileSync(path, "<h1>First</h1><p>Original words.</p>");
  const original = readFileSync(path);
  const stat = statSync(path);
  const vault = join(dir, "Notes");
  const c = new Context({ cacheDir: join(dir, "cache") });
  await init.run(c, init.input.parse({ path: vault, service: false }));
  c.close();
  const ctx = new Context({ vault, cacheDir: join(dir, "cache") });
  try {
    const input = { path, from: "document" } as const;
    const report = await migrate.run(ctx, migrate.input.parse(input));
    writeFileSync(path, original.toString().replace("Original", "Changed!"));
    utimesSync(path, stat.atime, stat.mtime);
    await expect(
      migrateApply.run(ctx, migrateApply.input.parse({ ...input, token: report.token })),
    ).rejects.toThrow(/changed/);
    expect(existsSync(join(vault, "First.md"))).toBe(false);
    const browser = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser" });
    try {
      await expect(migrate.run(browser, migrate.input.parse(input))).rejects.toThrow(/dialog/);
    } finally {
      browser.close();
    }
  } finally {
    ctx.close();
  }
});

it("keeps HTML and EPUB anchors working in the converted Markdown", () => {
  const path = join(dir, "anchors.html");
  writeFileSync(
    path,
    '<h1 id="top">Top</h1><p id="detail">Detail</p><p><a href="#top">Top</a> <a href="#detail">Detail</a></p>',
  );
  const html = notes(readDocument(path))[0]?.text ?? "";
  expect(html).toContain("[Top](<#^document-1>)");
  expect(html).toContain("[Detail](<#^document-2>)");
  expect(parseNote("anchors.md", html).blockIds).toEqual(["document-1", "document-2"]);
  const book = notes(readDocument(packed("epub")))[0]?.text ?? "";
  expect(book).toContain("[Read the end](<A%20little%20book.md#^epub-2-1>)");
  expect(parseNote("book.md", book).blockIds).toContain("epub-2-1");
});

it("decodes saved HTML's charset and Word's UTF-16 XML without damaging the words", () => {
  const path = join(dir, "legacy.html");
  writeFileSync(path, Buffer.from('<meta charset="windows-1252"><h1>Caf\xe9</h1>', "latin1"));
  expect(notes(readDocument(path))[0]?.text).toContain("Café");
  const doc = readDocument(
    packed("docx", (entries) =>
      entries.map((e) =>
        e.name === "word/document.xml"
          ? {
              ...e,
              data: Buffer.concat([
                Buffer.from([0xff, 0xfe]),
                Buffer.from(
                  "<w:document><w:body><w:p><w:r><w:t>中文</w:t></w:r></w:p></w:body></w:document>",
                  "utf16le",
                ),
              ]),
            }
          : e,
      ),
    ),
  );
  expect(notes(doc)[0]?.text).toContain("中文");
});

it("keeps long mixed-language titles within a portable filename's byte limit", () => {
  const path = join(dir, "long-title.html");
  writeFileSync(path, `<title>${"中文 garden ".repeat(100)}</title><h1>Long title</h1>`);
  const doc = readDocument(path);
  for (const file of doc.listing.files)
    expect(Buffer.byteLength(file.path)).toBeLessThanOrEqual(200);
});

it("keeps spaces outside Word emphasis and turns checkbox controls into tasks", () => {
  const doc = readDocument(
    packed("docx", (entries) =>
      entries.map((e) =>
        e.name === "word/document.xml"
          ? {
              ...e,
              data: Buffer.from(e.data as Buffer)
                .toString("utf8")
                .replace("<w:t>care</w:t>", '<w:t xml:space="preserve"> care </w:t>')
                .replace(
                  "</w:body>",
                  '<w:p><w:sdt><w:sdtPr><w14:checkbox xmlns:w14="word14"><w14:checked w14:val="1"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>Buy seeds</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body>',
                ),
            }
          : e,
      ),
    ),
  );
  const text = notes(doc)[0]?.text;
  expect(text).toContain(" **care** [^foot-2]");
  expect(text).toContain("- [x] Buy seeds");
});

it("reads EPUB named anchors that have no link destination", () => {
  const doc = readDocument(
    packed("epub", (entries) =>
      entries.map((e) =>
        e.name === "Book/a.xhtml"
          ? {
              ...e,
              data: '<html><body><a id="end"></a><h1>Ending</h1><p>Last page.</p></body></html>',
            }
          : e,
      ),
    ),
  );
  expect(notes(doc)[0]?.text).toContain("Last page.");
});

it("preserves blank lines and trailing spaces inside HTML code blocks", () => {
  const path = join(dir, "code-spacing.html");
  writeFileSync(path, "<pre><code>alpha  \n\n\nbeta\n</code></pre>");
  expect(notes(readDocument(path))[0]?.text).toContain("```\nalpha  \n\n\nbeta\n```");
});
