// scripts/vault-shape.mjs: the SHAPE of a vault, counted read-only, to tune `gen-vault --messy` so the
// test vaults look like a real one (30 November 2026, through Desk: a one-off read-only count).
// It only reads: no file in the vault is written, moved or opened for writing, and Pompom's server and
// index are not used. It prints counts and distributions only, never words, titles, file or folder
// names, property values, tag names or paths. The Private folder (and any folder named Private at any
// depth) is counted as totals only: notes and bytes.
// Usage: node scripts/vault-shape.mjs <vault folder> > out.json
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { extname, join } from "node:path";

const IMAGE = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".heic",
  ".svg",
  ".bmp",
  ".tif",
  ".tiff",
]);
const KNOWN_EXT = new Set([
  ".md",
  ".pdf",
  ".txt",
  ".html",
  ".htm",
  ".csv",
  ".json",
  ".canvas",
  ".mp4",
  ".mov",
  ".mp3",
  ".m4a",
  ".wav",
  ".docx",
  ".xlsx",
  ".pptx",
  ".zip",
  ".excalidraw",
  ...IMAGE,
]);

/** p10, p50, p90, p99 and max of a list of numbers, with its count and sum. */
export function spread(xs) {
  if (!xs.length) return { n: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return {
    n: s.length,
    sum: s.reduce((a, b) => a + b, 0),
    p10: at(0.1),
    p50: at(0.5),
    p90: at(0.9),
    p99: at(0.99),
    max: s[s.length - 1],
  };
}

/** A count of each value (small whole numbers), as { value: count }. */
function histogram(xs) {
  const h = {};
  for (const x of xs) h[x] = (h[x] ?? 0) + 1;
  return h;
}

/** A picture's width and height from its first bytes (PNG, JPEG, GIF, WebP), else null. */
export function pictureSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47)
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.length > 10 && b.toString("latin1", 0, 3) === "GIF")
    return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (
    b.length > 30 &&
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  ) {
    const kind = b.toString("latin1", 12, 16);
    if (kind === "VP8X") return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === "VP8L") {
      const v = b.readUInt32LE(21);
      return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)];
    }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
        return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + len;
    }
  }
  return null;
}

function head(path, n) {
  const fd = openSync(path, "r");
  try {
    const b = Buffer.alloc(n);
    const got = readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

const CJK = /[㐀-鿿豈-﫿　-〿＀-￯]/gu;
const LATIN = /[A-Za-z]/g;

/** One note's counts: numbers only. */
export function noteShape(text) {
  const bom = text.charCodeAt(0) === 0xfeff;
  if (bom) text = text.slice(1);
  const crlf = text.includes("\r\n");
  const lines = text.split(/\r?\n/);
  const out = {
    bytes: Buffer.byteLength(text),
    lines: lines.length,
    longestLine: 0,
    bom,
    crlf,
    finalNewline: /\n$/.test(text),
    properties: 0,
    cjk: (text.match(CJK) ?? []).length,
    latin: (text.match(LATIN) ?? []).length,
    headings: 0,
    listItems: 0,
    tasks: 0,
    quotes: 0,
    callouts: 0,
    codeBlocks: 0,
    codeLines: 0,
    maths: 0,
    tables: [], // [rows, columns] each
    wikilinks: 0,
    embeds: 0,
    pictureEmbeds: 0,
    urlLinks: 0,
    tags: 0,
    html: 0,
    footnotes: 0,
    blankRuns: 0,
  };
  let i = 0;
  if (lines[0] === "---") {
    for (i = 1; i < lines.length && lines[i] !== "---" && lines[i] !== "..."; i++)
      if (/^[^\s#-][^:]*:/.test(lines[i])) out.properties++;
    i++;
  }
  let fence = null;
  let table = null;
  let blank = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    out.longestLine = Math.max(out.longestLine, [...l].length);
    if (fence) {
      if (l.trimStart().startsWith(fence)) fence = null;
      else out.codeLines++;
      continue;
    }
    const f = /^\s*(```+|~~~+)/.exec(l);
    if (f) {
      fence = f[1];
      out.codeBlocks++;
      continue;
    }
    if (!l.trim()) {
      blank++;
      if (blank === 2) out.blankRuns++;
    } else blank = 0;
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const cols = l.trim().slice(1, -1).split("|").length;
      if (!table) {
        table = [0, cols];
        out.tables.push(table);
      }
      if (!/^\s*\|[\s:|-]+\|\s*$/.test(l)) table[0]++;
      table[1] = Math.max(table[1], cols);
    } else table = null;
    if (/^#{1,6}\s/.test(l)) out.headings++;
    if (/^\s*([-*+]|\d+[.)])\s/.test(l)) out.listItems++;
    if (/^\s*[-*+]\s\[.\]\s/.test(l)) out.tasks++;
    if (/^\s*>/.test(l)) {
      if (/^\s*>\s*\[!/.test(l)) out.callouts++;
      else out.quotes++;
    }
    if (/^\s*\$\$/.test(l)) out.maths++;
    if (/^\[\^[^\]]+\]:/.test(l)) out.footnotes++;
    if (/<\/?[a-zA-Z][^>]*>/.test(l)) out.html++;
    for (const m of l.matchAll(/(!?)\[\[([^\]]+)\]\]/g)) {
      if (m[1]) {
        out.embeds++;
        if (IMAGE.has(extname(m[2].split("|")[0]).toLowerCase())) out.pictureEmbeds++;
      } else out.wikilinks++;
    }
    for (const m of l.matchAll(/(!?)\[[^\]]*\]\(([^)]+)\)/g)) {
      if (m[1]) {
        out.embeds++;
        out.pictureEmbeds++;
      } else if (/^https?:/.test(m[2])) out.urlLinks++;
    }
    out.tags += (l.match(/(^|\s)#[^\s#\d][^\s#]*/gu) ?? []).length;
  }
  return out;
}

/** The whole vault's shape. Names and words never leave this function: only numbers do. */
export function vaultShape(root) {
  const notes = [];
  const depthOfNotes = [];
  const notesPerFolder = [];
  const pictures = { bytes: [], pixels: [], width: [], height: [], unread: 0 };
  const ext = {};
  const priv = { notes: 0, bytes: 0, files: 0 };
  const hidden = { folders: 0, files: 0 };
  const dayNotes = { n: 0, wikilinks: [] };
  let folders = 0;
  let links = 0;
  const walk = (dir, depth, inPrivate) => {
    let here = 0;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.name.startsWith(".")) {
        if (e.isDirectory()) hidden.folders++;
        else hidden.files++;
        continue;
      }
      if (e.isSymbolicLink()) {
        links++;
        continue;
      }
      if (e.isDirectory()) {
        folders++;
        walk(full, depth + 1, inPrivate || e.name.toLowerCase() === "private");
        continue;
      }
      if (!e.isFile()) continue;
      const x = extname(e.name).toLowerCase();
      const size = lstatSync(full).size;
      if (inPrivate) {
        priv.files++;
        if (x === ".md") {
          priv.notes++;
          priv.bytes += size;
        }
        continue;
      }
      ext[KNOWN_EXT.has(x) ? x : "other"] = (ext[KNOWN_EXT.has(x) ? x : "other"] ?? 0) + 1;
      if (x === ".md") {
        here++;
        depthOfNotes.push(depth);
        const s = noteShape(readFileSync(full, "utf8"));
        notes.push(s);
        if (/^\d{4}-\d{2}-\d{2}\.md$/.test(e.name)) {
          dayNotes.n++;
          dayNotes.wikilinks.push(s.wikilinks);
        }
      } else if (IMAGE.has(x)) {
        pictures.bytes.push(size);
        const wh = x === ".svg" ? null : pictureSize(head(full, 65536));
        if (wh) {
          pictures.width.push(wh[0]);
          pictures.height.push(wh[1]);
          pictures.pixels.push(wh[0] * wh[1]);
        } else pictures.unread++;
      }
    }
    if (!inPrivate) notesPerFolder.push(here);
  };
  walk(root, 0, false);
  const of = (k) => spread(notes.map((n) => n[k]));
  const share = (k) => notes.filter((n) => n[k]).length;
  const lang = { chinese: 0, english: 0, mixed: 0, neither: 0 };
  for (const n of notes) {
    const all = n.cjk + n.latin;
    if (all < 20) lang.neither++;
    else if (n.cjk / all > 0.8) lang.chinese++;
    else if (n.cjk / all < 0.05) lang.english++;
    else lang.mixed++;
  }
  const tables = notes.flatMap((n) => n.tables);
  return {
    counted: new Date().toISOString().slice(0, 10),
    notes: notes.length,
    folders,
    symbolicLinks: links,
    hidden,
    private: priv,
    filesByExtension: ext,
    notesByFolderDepth: histogram(depthOfNotes),
    notesPerFolder: spread(notesPerFolder),
    emptyOfNotesFolders: notesPerFolder.filter((n) => n === 0).length,
    noteBytes: of("bytes"),
    noteLines: of("lines"),
    longestLine: of("longestLine"),
    untidy: {
      bom: share("bom"),
      crlf: share("crlf"),
      noFinalNewline: notes.length - share("finalNewline"),
    },
    language: lang,
    characters: { cjk: of("cjk").sum ?? 0, latin: of("latin").sum ?? 0 },
    perNote: {
      properties: of("properties"),
      headings: of("headings"),
      listItems: of("listItems"),
      tasks: of("tasks"),
      quotes: of("quotes"),
      callouts: of("callouts"),
      codeBlocks: of("codeBlocks"),
      codeLines: of("codeLines"),
      maths: of("maths"),
      tables: spread(notes.map((n) => n.tables.length)),
      wikilinks: of("wikilinks"),
      embeds: of("embeds"),
      pictureEmbeds: of("pictureEmbeds"),
      urlLinks: of("urlLinks"),
      tags: of("tags"),
      htmlLines: of("html"),
      footnotes: of("footnotes"),
      blankRuns: of("blankRuns"),
    },
    notesWith: {
      properties: notes.filter((n) => n.properties).length,
      tables: notes.filter((n) => n.tables.length).length,
      code: share("codeBlocks"),
      callouts: share("callouts"),
      pictures: share("pictureEmbeds"),
      html: share("html"),
      maths: share("maths"),
      tasks: share("tasks"),
    },
    tableRows: spread(tables.map((t) => t[0])),
    tableColumns: spread(tables.map((t) => t[1])),
    pictures: {
      bytes: spread(pictures.bytes),
      width: spread(pictures.width),
      height: spread(pictures.height),
      megapixels: spread(pictures.pixels.map((p) => Math.round(p / 1e5) / 10)),
      sizeUnread: pictures.unread,
    },
    dayNotes: { n: dayNotes.n, wikilinks: spread(dayNotes.wikilinks) },
  };
}

if (process.argv[1]?.endsWith("vault-shape.mjs")) {
  const root = process.argv[2];
  if (!root) {
    console.error("usage: node scripts/vault-shape.mjs <vault folder>");
    process.exit(2);
  }
  console.log(JSON.stringify(vaultShape(root), null, 2));
}
