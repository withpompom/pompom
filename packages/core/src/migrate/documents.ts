// Single local documents adapted to the same read-only listing as notebook imports. Originals
// stay beside their notes; archive parts are never extracted to disk and never load resources from elsewhere.
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, extname, posix, resolve, sep } from "node:path";
import { HEAD_BYTES, shapeOf } from "../markdown/picture-shape.ts";
import { clashKey } from "../vault/paths.ts";
import { convertHtml, markdownText } from "./document-html.ts";
import { convertWord } from "./document-word.ts";
import { documentText, elements, readXml, xmlText } from "./document-xml.ts";
import { shortName } from "./names.ts";
import {
  checkOutput,
  hashOf,
  type ImportRead,
  LIMITS,
  listedChunks,
  readListed,
  type SourceFile,
  type SourceListing,
} from "./source.ts";
import { Spool } from "./spool.ts";
import { Budget, ENTRY_LIMIT, Zip, type ZipEntry, ZipError } from "./zip.ts";

const BOOK_NOTE_LIMIT = 100 * 1024;
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif)$/i;

export interface DocumentSource extends ImportRead {}

/** Only a relative reference within the supplied archive, never a URL or a host file. */
export function documentPath(base: string, href: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(href.split("#")[0] as string);
  } catch {
    throw new ZipError("The document has a broken resource path.");
  }
  if (!decoded || /[:\\\p{Cc}?#]/u.test(decoded) || decoded.startsWith("/"))
    throw new ZipError("The document refers outside its archive.");
  const path = posix.normalize(posix.join(posix.dirname(base), decoded));
  if (path === ".." || path.startsWith("../"))
    throw new ZipError("The document refers outside its archive.");
  return path;
}

export interface DocumentArchive {
  entries: Map<string, ZipEntry>;
  read: (path: string) => Buffer;
  xml: (path: string) => ReturnType<typeof readXml>;
}

function archive(zip: Zip): DocumentArchive {
  const entries = new Map<string, ZipEntry>();
  const seen = new Set<string>();
  if (zip.oddNames.length) throw new ZipError("The document has archive names that are not UTF-8.");
  for (const entry of zip.entries) {
    if (entry.refused)
      throw new ZipError(`The document contains an unsafe archive entry (${entry.refused}).`);
    const key = clashKey(entry.name.normalize("NFC").replace(/\/$/, ""));
    if (seen.has(key)) throw new ZipError("The document has duplicate archive names.");
    seen.add(key);
    if (!entry.folder) entries.set(entry.name, entry);
  }
  const read = (path: string) => {
    const entry = entries.get(path);
    if (!entry) throw new ZipError(`A document part is missing: ${path}.`);
    return zip.read(entry, LIMITS.part);
  };
  return { entries, read, xml: (path) => readXml(documentText(read(path))) };
}

export function readDocument(path: string): DocumentSource {
  const spool = new Spool();
  const archives: Zip[] = [];
  try {
    return convert(path, spool, archives);
  } catch (error) {
    spool.close();
    throw error;
  } finally {
    for (const zip of archives) zip.close();
  }
}

function convert(path: string, content: Spool, archives: Zip[]): DocumentSource {
  const selected = resolve(path);
  const stat = lstatSync(selected);
  const full = realpathSync(selected);
  if (!stat.isFile())
    throw new ZipError("Choose an ordinary document file, not a link or a folder.");
  if (stat.size > ENTRY_LIMIT || (stat.size > 0 && stat.blocks === 0 && sep !== "\\"))
    throw new ZipError("The document is over 2 GiB or is not downloaded yet.");
  const ext = extname(full).toLowerCase();
  if (![".html", ".htm", ".epub", ".docx"].includes(ext))
    throw new ZipError("Choose saved HTML, an EPUB book or a Word .docx document.");
  const original: SourceFile = {
    path: basename(full),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ino: stat.ino,
    dev: stat.dev,
  };
  const source: SourceListing = {
    root: realpathSync(dirname(full)),
    files: [original],
    skipped: [],
    notDownloaded: [],
    leftOut: [],
  };
  const digest = createHash("sha256");
  for (const bytes of listedChunks(source, original)) digest.update(bytes);
  const sourceHash = digest.digest("hex");
  const raw =
    ext === ".html" || ext === ".htm" ? readListed(source, original, LIMITS.part) : Buffer.alloc(0);
  const openArchive = () => {
    const zip = Zip.open(full, new Budget(Infinity, LIMITS.files));
    archives.push(zip);
    return archive(zip);
  };
  if ((ext === ".html" || ext === ".htm") && raw.length > LIMITS.part)
    throw new ZipError("The HTML part is larger than 8 MB.");
  const originalName = `${shortName(basename(full, extname(full))) || "Original"}${extname(full)}`;

  const origin = new Map<string, string>([[originalName, basename(full)]]);
  const refused: DocumentSource["refused"] = [];
  const taken = new Set([clashKey(originalName)]);
  const claim = (wanted: string) => {
    const ext = posix.extname(wanted);
    const base = wanted.slice(0, wanted.length - ext.length);
    let name = wanted;
    for (let n = 2; taken.has(clashKey(name)); n++) name = `${base} ${n}${ext}`;
    taken.add(clashKey(name));
    return name;
  };
  const fallback = shortName(basename(full, extname(full)), 120) || "Untitled";
  let pictureCount = 0;
  let pictureBytes = 0;
  let partPictures = 0;
  const assets = new Map<string, string>();
  const picture = (href: string, book?: DocumentArchive, base = ""): string | null => {
    const key = `${base}\0${href}`;
    if (assets.has(key)) return assets.get(key) as string;
    let bytes: Buffer;
    let extension: string;
    const data = href.match(PICTURE);
    if (data) {
      bytes = Buffer.from(data[2] as string, "base64");
      extension = data[1]?.toLowerCase() === "jpeg" ? ".jpg" : `.${data[1]?.toLowerCase()}`;
    } else if (book && IMAGE_EXT.test(href)) {
      const target = documentPath(base, href);
      bytes = book.read(target);
      extension = posix.extname(target).toLowerCase();
    } else return null;
    const shape = shapeOf(bytes.subarray(0, HEAD_BYTES));
    if (shape && shape.width * shape.height > LIMITS.picturePixels)
      throw new ZipError("A document picture is larger than 25 megapixels.");
    pictureCount++;
    partPictures++;
    pictureBytes += bytes.length;
    if (
      !bytes.length ||
      bytes.length > LIMITS.part ||
      partPictures > LIMITS.pictures ||
      pictureBytes > LIMITS.pictureBytes
    )
      throw new ZipError("The document has too many pictures or too much picture data.");
    const name = claim(`${fallback} picture ${pictureCount}${extension}`);
    content.set(name, bytes);
    origin.set(name, `${basename(full)}#${data ? `picture-${pictureCount}` : href}`);
    assets.set(key, name);
    return name;
  };
  const warn = (where: string, reasons: string[]) => {
    for (const why of reasons) refused.push({ path: where, why });
  };
  const note = (
    name: string,
    body: string,
    properties: Record<string, string | string[]>,
    inputs: string[],
  ) => {
    const target = claim(`${shortName(name) || fallback}.md`);
    const props = {
      created: new Date(stat.birthtimeMs || stat.mtimeMs).toISOString(),
      modified: new Date(stat.mtimeMs).toISOString(),
      tags: [] as string[],
      ...properties,
      source: "document",
      source_path: basename(full),
    };
    const front = Object.entries(props)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join("\n");
    const text = `---\n${front}\n---\n\n${body.trim()}\n\nOriginal: [${markdownText(basename(full))}](<${encodeURI(originalName)}>)\n`;
    if (Buffer.byteLength(text) > LIMITS.part)
      throw new ZipError("The converted note is larger than 8 MB.");
    content.set(target, Buffer.from(text));
    origin.set(target, inputs.join("; "));
    return target;
  };
  if (ext === ".html" || ext === ".htm") {
    const html = convertHtml(documentText(raw, true), (href) => picture(href));
    note(html.title || fallback, html.markdown, html.properties, [basename(full)]);
    warn(basename(full), html.dropped);
  } else if (ext === ".epub") {
    const book = openArchive();
    if (book.entries.has("META-INF/encryption.xml"))
      throw new ZipError("Encrypted EPUB content cannot be imported.");
    const root = elements(book.xml("META-INF/container.xml"), "rootfile")[0]?.attrs["full-path"];
    if (!root) throw new ZipError("The EPUB has no package document.");
    const opf = documentPath("container.xml", root);
    const packageXml = book.xml(opf);
    const manifest = new Map<string, { path: string; type: string }>();
    for (const item of elements(packageXml, "item")) {
      const id = item.attrs.id;
      if (!id || manifest.has(id))
        throw new ZipError("The EPUB has duplicate or missing manifest ids.");
      // Remote resources are not followed; if the spine needs one, the book is refused.
      if (/^[a-z]+:|^\/\//i.test(item.attrs.href ?? "")) {
        warn(opf, ["External EPUB resource not copied"]);
        continue;
      }
      manifest.set(id, {
        path: documentPath(opf, item.attrs.href ?? ""),
        type: item.attrs["media-type"] ?? "",
      });
    }
    const title = elements(packageXml, "title").map(xmlText)[0] || fallback;
    const properties: Record<string, string | string[]> = {
      tags: elements(packageXml, "subject").map(xmlText),
    };
    const date = elements(packageXml, "date").map(xmlText)[0];
    if (date) properties.created = date;
    for (const meta of elements(packageXml, "meta")) {
      if (meta.attrs.property === "dcterms:modified") properties.modified = xmlText(meta);
      if (/layout|orientation|writing-mode/.test(meta.attrs.property ?? ""))
        warn(opf, ["EPUB layout is flattened into reading order; see the original"]);
    }
    const spine = elements(packageXml, "itemref")
      .filter((n) => n.attrs.linear !== "no")
      .map((item) => {
        const entry = manifest.get(item.attrs.idref ?? "");
        if (!entry || !["application/xhtml+xml", "text/html"].includes(entry.type))
          throw new ZipError("The EPUB spine has a missing or unsupported chapter.");
        return entry;
      });
    const references: { token: string; chapter: number; fragment: string }[] = [];
    const prefix = `epub-${sourceHash.slice(0, 12)}`;
    const chapters = spine.map((entry, i) => {
      pictureBytes = 0;
      partPictures = 0;
      const html = convertHtml(
        documentText(book.read(entry.path)),
        (href) => picture(href, book, entry.path),
        (href) => {
          if (/^(https?:|mailto:)/i.test(href)) return href;
          const destination = href.startsWith("#") ? entry.path : documentPath(entry.path, href);
          const chapter = spine.findIndex((c) => c.path === destination);
          if (chapter < 0) return null;
          const token = `${prefix}-link-${references.length}`;
          let fragment = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
          try {
            fragment = decodeURIComponent(fragment);
          } catch {
            throw new ZipError("The EPUB has a broken anchor.");
          }
          references.push({ token, chapter, fragment });
          return token;
        },
        `epub-${i + 1}`,
      );
      warn(entry.path, html.dropped);
      const heading = html.markdown.match(/^#\s+(.+)$/m)?.[1] || html.title || `Chapter ${i + 1}`;
      const body = /^#\s/m.test(html.markdown)
        ? html.markdown
        : `# ${markdownText(heading)}\n\n${html.markdown}`;
      const anchor = html.firstHeading ?? `epub-chapter-${i + 1}`;
      const anchored = html.firstHeading
        ? body
        : body.replace(/^(# [^\n]+)\n/m, `$1\n\n^${anchor}\n`);
      const key = `chapter-${i}`;
      content.set(key, Buffer.from(anchored));
      return {
        path: entry.path,
        heading,
        key,
        size: Buffer.byteLength(anchored),
        anchors: html.anchors,
        anchor,
      };
    });
    if (!chapters.length) throw new ZipError("The EPUB has no readable chapters.");
    const size = chapters.reduce((sum, c) => sum + c.size + 1, 0);
    const targets: string[] = [];
    if (size <= BOOK_NOTE_LIMIT) {
      const target = note(
        title,
        chapters.map((c) => content.get(c.key)?.toString()).join("\n"),
        properties,
        chapters.map((c) => `${basename(full)}#${c.path}`),
      );
      targets.push(...chapters.map(() => target));
    } else {
      for (const [i, c] of chapters.entries())
        targets.push(
          note(
            `${title} ${i + 1} ${c.heading}`,
            (content.get(c.key) as Buffer).toString(),
            properties,
            [`${basename(full)}#${c.path}`],
          ),
        );
      warn(basename(full), ["Long book split into one note per chapter"]);
    }
    for (const c of chapters) content.delete(c.key);
    const destinations = new Map<string, string>();
    for (const ref of references) {
      const anchor = ref.fragment ? chapters[ref.chapter]?.anchors.get(ref.fragment) : undefined;
      if (ref.fragment && !anchor)
        warn(basename(full), ["An EPUB fragment links to its chapter heading; see the original"]);
      destinations.set(
        ref.token,
        `${encodeURI(targets[ref.chapter] as string)}#^${anchor ?? chapters[ref.chapter]?.anchor}`,
      );
    }
    const placeholder = new RegExp(`\\(<(${prefix}-link-[0-9]+)>\\)`, "g");
    for (const path of new Set(targets)) {
      const text = (content.get(path) as Buffer)
        .toString("utf8")
        .replace(placeholder, (_, token: string) => `(<${destinations.get(token)}>)`);
      if (Buffer.byteLength(text) > LIMITS.part)
        throw new ZipError("The converted note is larger than 8 MB.");
      content.set(path, Buffer.from(text));
    }
  } else {
    const wordArchive = openArchive();
    const word = convertWord(wordArchive, (href) =>
      picture(href, wordArchive, "word/document.xml"),
    );
    note(word.title || fallback, word.markdown, word.properties, [basename(full)]);
    warn(basename(full), word.dropped);
  }
  const files = [...content.files]
    .map(([path, bytes], i) => ({
      path,
      size: bytes.size,
      mtimeMs: stat.mtimeMs,
      ino: i + 1,
      dev: 0,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  files.push({ ...original, path: originalName });
  checkOutput(files, true);
  return {
    listing: { ...source, root: full, files },
    read: (file) => {
      if (file.path === originalName) {
        const current = readListed(source, original, ENTRY_LIMIT);
        if (hashOf(current) !== sourceHash)
          throw new ZipError("The document changed while it was being read. Make a new report.");
        return current;
      }
      const bytes = content.get(file.path);
      if (!bytes) throw new ZipError("That file is not part of the document.");
      return bytes;
    },
    origin,
    refused,
    close: () => content.close(),
  };
}
