// The private strings scan (docs/release-workflow.md): none of the strings kept outside the
// repository in a bundle's archive, in its entries' names or contents, in any of the ways a build
// writes text (UTF-8, escaped in code, UTF-16, base64, compressed). The friends' check
// (scripts/friends/check.ts) uses the same reading of the strings and the same views of a file.
//
//   node scripts/release/private-strings.ts [--strings <file>] [--record <file>] [--names] <archive>...
//
// The strings come from --strings, or else from the PRIVATE_STRINGS environment variable (the
// release's way: the secret is given to that one step and never written to a file). Findings never
// show the matched text or a name holding it: each says its rule's number (the nth line of the
// strings that is not blank or a comment), how many entries it matched, and a hash of each entry's
// name keyed by the strings themselves, so only someone holding them can tell which file it was.
// --names, refused on GitHub's runners, shows the names too, on the Mac alone.
//
// Self-contained on purpose: Node's own modules only and no other file of the repository's, so the
// release runs it on a runner where nothing is installed and no dependency's code has run.
import { createHash, createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { constants, crc32, gunzipSync, inflateRawSync, inflateSync } from "node:zlib";

export interface Needle {
  /** The line as the strings file holds it. */
  label: string;
  /** Its number: the nth line that is not blank or a comment. */
  rule: number;
  /** Looked for in Pompom's own files only: a word that third-party code may hold for itself. */
  ownOnly: boolean;
  /** Tested against each view of the text, every byte one character. */
  test: (latin1: string) => boolean;
}

/**
 * The private strings: one a line; "re:" starts a regular expression, "i:" a string matched in any
 * case, and "own:" before either keeps it to Pompom's own files; "#" a comment. Each string is also
 * looked for as UTF-16, as some files hold text that way. A regular expression that does not parse
 * is refused by its number alone, since the error would show it.
 */
export function readStrings(text: string): Needle[] {
  return text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l && !l.startsWith("#"))
    .map((line, i): Needle => {
      const rule = i + 1;
      const ownOnly = line.startsWith("own:");
      const l = ownOnly ? line.slice(4) : line;
      if (l.startsWith("re:")) {
        let re: RegExp;
        try {
          re = new RegExp(l.slice(3));
        } catch {
          throw new Error(`Private string ${rule} is not a regular expression that parses.`);
        }
        return { label: line, rule, ownOnly, test: (s) => re.test(s) };
      }
      const any = l.startsWith("i:");
      const s = any ? l.slice(2) : l;
      const forms = [
        Buffer.from(s, "utf8"),
        Buffer.from(s, "utf16le"),
        Buffer.from(s, "utf16le").swap16(),
      ].map((b) => b.toString("latin1"));
      // As base64 too, however it falls against the groups of three: the part that does not
      // depend on its neighbours.
      if (!any)
        for (const pad of ["", "\0", "\0\0"]) {
          const b64 = Buffer.from(pad + s, "utf8")
            .toString("base64")
            .replace(/=+$/, "");
          const skip = pad.length === 0 ? 0 : pad.length === 1 ? 2 : 3;
          const keep = b64.slice(skip, b64.length - 2);
          if (keep.length >= 6) forms.push(keep);
        }
      if (!any)
        return { label: line, rule, ownOnly, test: (t) => forms.some((f) => t.includes(f)) };
      const lower = forms.map((f) => f.toLowerCase());
      return {
        label: line,
        rule,
        ownOnly,
        test: (t) => lower.some((f) => t.toLowerCase().includes(f)),
      };
    });
}

/** The text a minifier escapes, written out again: `中`, `\x41`, `\u{1F600}`. */
export function unescaped(latin1: string): string | undefined {
  if (!/\\[ux]/.test(latin1)) return undefined;
  const utf8 = Buffer.from(latin1, "latin1").toString("utf8");
  const plain = utf8.replace(
    /\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g,
    (all, a: string, b: string, c: string) => {
      const n = Number.parseInt(a ?? b ?? c, 16);
      return n <= 0x10ffff ? String.fromCodePoint(n) : all;
    },
  );
  return Buffer.from(plain, "utf8").toString("latin1");
}

/** A gzip or zlib stream's contents, or undefined if it is not one. */
export function open(b: Buffer): Buffer | undefined {
  try {
    if (b[0] === 0x1f && b[1] === 0x8b) return gunzipSync(b);
    if (b[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(b[1] as number)) return inflateSync(b);
  } catch {
    // Not compressed after all.
  }
  return undefined;
}

const GZIP = Buffer.from([0x1f, 0x8b, 0x08]);

/** gzip streams anywhere inside a file (a payload tucked into a binary), opened. */
export function gzipsInside(b: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let at = b.indexOf(GZIP, 1); at !== -1 && out.length < 64; at = b.indexOf(GZIP, at + 1)) {
    // The deflate data after the header, its optional parts read past (Codex: a stream naming its
    // file was skipped): extra field, file name, comment, header checksum.
    const flags = b[at + 3] ?? 0;
    if (flags & 0xe0) continue;
    let start = at + 10;
    if (flags & 4) start += 2 + ((b[start] ?? 0) | ((b[start + 1] ?? 0) << 8));
    if (flags & 8) start = b.indexOf(0, start) + 1;
    if (flags & 16) start = b.indexOf(0, start) + 1;
    if (flags & 2) start += 2;
    if (start <= at || start >= b.length) continue;
    try {
      const data = inflateRawSync(b.subarray(start), { finishFlush: constants.Z_SYNC_FLUSH });
      if (data.length) out.push(data);
    } catch {
      // Not a stream after all.
    }
  }
  return out;
}

/** Every run of base64 long enough to hold something, decoded, and opened if compressed. */
export function decodedRuns(latin1: string): { at: number; bytes: Buffer }[] {
  const out: { at: number; bytes: Buffer }[] = [];
  for (const m of latin1.matchAll(/[A-Za-z0-9+/]{32,}={0,2}/g)) {
    const bytes = Buffer.from(m[0], "base64");
    out.push({ at: m.index, bytes });
    const opened = open(bytes);
    if (opened) out.push({ at: m.index, bytes: opened });
  }
  return out;
}

/** A file's bytes in every way a build may have written text into them, each a latin1 string. */
export function textViews(bytes: Buffer): {
  views: string[];
  raw: string;
  runs: { at: number; bytes: Buffer }[];
  opened: Buffer[];
} {
  const raw = bytes.toString("latin1");
  const views = [raw];
  const plain = unescaped(raw);
  if (plain) views.push(plain);
  // Text written as UTF-16, either way round, read back as text.
  if (bytes.length >= 2) {
    // Whole pairs only: Node 24.21.0 can write a byte past its own memory when it decodes an odd
    // number of bytes that begin at an odd address, as a file stored whole in a zip can.
    const pairs = bytes.subarray(0, bytes.length - (bytes.length % 2));
    views.push(Buffer.from(pairs.toString("utf16le"), "utf8").toString("latin1"));
    const even = Buffer.from(pairs);
    views.push(Buffer.from(even.swap16().toString("utf16le"), "utf8").toString("latin1"));
  }
  const runs = decodedRuns(raw);
  const opened = [open(bytes), ...gzipsInside(bytes)].filter((b): b is Buffer => !!b);
  for (const b of opened) views.push(b.toString("latin1"));
  for (const r of runs) views.push(r.bytes.toString("latin1"));
  return { views, raw, runs, opened };
}

export interface Entry {
  name: string;
  /** "file", "dir", or the archive type of a link, device or other special file. */
  kind: string;
  data: Buffer;
  /** What else the headers say that a reader may write out: a link's target, owner and group names. */
  meta: string;
}

/** The extended header keys a reader may meet that change no entry's name, size or contents. */
const PAX_METADATA =
  /^(mtime|atime|ctime|uid|gid|uname|gname|comment|charset|hdrcharset|LIBARCHIVE\.creationtime|SCHILY\.(dev|ino|nlink|fflags))$/;
/** The entry types read here: files, folders, links, devices and fifos, and the long-name headers. */
const KNOWN_TYPES = new Set(["0", "\0", "1", "2", "3", "4", "5", "6", "7", "x", "L", "K"]);

const refuse = (why: string): never => {
  throw new Error(
    `The archive ${why}: it is refused, since the scan could not read it as tar does.`,
  );
};

/** An extended (pax) header's records, each "<length> <key>=<value>\n", read by their lengths. */
function paxRecords(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at);
    const digits = space === -1 ? "" : data.subarray(at, space).toString("latin1");
    if (!/^[1-9]\d{0,8}$/.test(digits)) refuse("has an extended header it cannot read");
    const length = Number(digits);
    const record = data.subarray(space + 1, at + length);
    if (at + length > data.length || data[at + length - 1] !== 0x0a)
      refuse("has an extended header it cannot read");
    const text = record.subarray(0, record.length - 1).toString("utf8");
    const eq = text.indexOf("=");
    if (eq <= 0) refuse("has an extended header it cannot read");
    out.set(text.slice(0, eq), text.slice(eq + 1));
    at += length;
  }
  return out;
}

/**
 * A gzipped tar archive's entries, read in memory: nothing is unpacked, so no entry's name or link
 * can reach the disk. It reads what GNU tar and bsdtar write: ustar, GNU's long names and links
 * (L and K) and pax extended headers, whose path, linkpath and size override the ordinary header's,
 * as tar's own reading does. Anything else that could change where an entry's contents lie or what
 * it is named is refused rather than guessed at: a sparse entry, a global or unknown extended
 * header key, an unknown entry type, a size in base-256, a header whose checksum is wrong, data
 * after the end, contents on a link or folder, or a header with no entry after it.
 */
export function readTarGz(gz: Buffer): Entry[] {
  let result: InflateResult;
  try {
    // Gunzip normally consumes concatenated members and can ignore trailing zero padding.
    result = gunzipSync(gz, {
      info: true,
      rejectGarbageAfterEnd: true,
    }) as unknown as InflateResult;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_TRAILING_JUNK_AFTER_STREAM_END")
      return refuse("has data after the gzip member");
    return refuse("has an invalid gzip stream");
  }
  if (result.engine.bytesWritten !== gz.length) refuse("has data after the gzip member");
  const tar = result.buffer;
  const out: Entry[] = [];
  const str = (b: Buffer) => {
    const end = b.indexOf(0);
    return b.subarray(0, end === -1 ? b.length : end).toString("utf8");
  };
  const octal = (b: Buffer, what: string) => {
    if ((b[0] as number) & 0x80) refuse(`gives ${what} in base-256`);
    const s = b
      .toString("latin1")
      .replace(/[\0 ]+$/, "")
      .replace(/^ +/, "");
    if (!/^[0-7]*$/.test(s)) refuse(`gives ${what} it cannot read`);
    return s ? Number.parseInt(s, 8) : 0;
  };
  let pax: Map<string, string> | undefined;
  let longName: string | undefined;
  let longLink: string | undefined;
  let at = 0;
  for (; at + 512 <= tar.length; ) {
    const h = tar.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    // The checksum over the header's bytes, as tar takes them: unsigned, or signed as some write.
    let sum = 0;
    let signed = 0;
    for (let i = 0; i < 512; i++) {
      const b = i >= 148 && i < 156 ? 0x20 : (h[i] as number);
      sum += b;
      signed += b > 127 ? b - 256 : b;
    }
    const given = octal(h.subarray(148, 156), "a checksum");
    if (given !== sum && given !== signed) refuse("has a header whose checksum is wrong");
    const type = String.fromCharCode(h[156] as number);
    if (type === "S") refuse("has a sparse entry");
    if (!KNOWN_TYPES.has(type))
      refuse(`has an entry of a type it does not read (${JSON.stringify(type)})`);
    let size = octal(h.subarray(124, 136), "a size");
    // A pax header's own size is its header's; an entry's comes from its pax header if it has one.
    const own = type !== "x" && type !== "L" && type !== "K" ? pax?.get("size") : undefined;
    if (own !== undefined) {
      if (!/^\d{1,15}$/.test(own)) refuse("gives a size it cannot read");
      size = Number(own);
    }
    const data = tar.subarray(at + 512, at + 512 + size);
    if (data.length !== size) refuse("ends inside an entry");
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x" || type === "L" || type === "K") {
      if (
        (type === "x" && pax) ||
        (type === "L" && longName !== undefined) ||
        (type === "K" && longLink !== undefined)
      )
        refuse("gives one entry two extended headers of a kind");
      if (type === "L") longName = str(data);
      else if (type === "K") longLink = str(data);
      else {
        pax = paxRecords(data);
        for (const key of pax.keys())
          if (!["path", "linkpath", "size"].includes(key) && !PAX_METADATA.test(key))
            refuse(
              /^GNU\.sparse\./.test(key)
                ? "has a sparse entry"
                : "has an extended header key it does not read",
            );
      }
      continue;
    }
    // POSIX ustar keeps a prefix to the name; GNU's own format ("ustar  ") uses that place otherwise.
    // Any other "ustar" variant is refused: tars differ on whether its prefix counts (Codex).
    const magic = h.subarray(257, 265).toString("latin1");
    const posix = magic === "ustar\u000000";
    if (!posix && magic !== "ustar  \u0000" && magic.startsWith("ustar"))
      refuse("has a header of a ustar variant it does not read");
    const prefix = posix ? str(h.subarray(345, 500)) : "";
    // A GNU long name and a pax path for one entry: tars disagree on which wins (Codex).
    if (
      (pax?.has("path") && longName !== undefined) ||
      (pax?.has("linkpath") && longLink !== undefined)
    )
      refuse("gives one entry both a GNU long name and a pax one");
    const short = str(h.subarray(0, 100));
    const name = pax?.get("path") ?? longName ?? (prefix ? `${prefix}/${short}` : short);
    const link = pax?.get("linkpath") ?? longLink ?? str(h.subarray(157, 257));
    const owners = [str(h.subarray(265, 297)), str(h.subarray(297, 329))];
    // Every name the headers hold is looked at too, whichever one a tar would take.
    const meta = [
      link,
      prefix,
      short,
      longName ?? "",
      longLink ?? "",
      ...owners,
      ...[...(pax?.values() ?? [])],
    ]
      .filter(Boolean)
      .join("\n");
    pax = undefined;
    longName = undefined;
    longLink = undefined;
    const kind = type === "0" || type === "\0" ? "file" : type === "5" ? "dir" : type;
    if (kind === "file" && name.endsWith("/")) refuse("has a file named as a folder");
    if (kind !== "file" && kind !== "7" && size !== 0)
      refuse("has contents on a link, a device or a folder");
    out.push({ name: name.replace(/\/$/, ""), kind, data, meta });
  }
  if (pax || longName !== undefined || longLink !== undefined)
    refuse("has a header with no entry after it");
  if (!tar.subarray(at).every((b) => b === 0)) refuse("has data after its end");
  return out;
}

function malformedZip(why: string): never {
  throw new Error(`Malformed archive: ${why}.`);
}

// Node returns both fields when info is set, although its type declaration only gives Buffer.
interface InflateResult {
  buffer: Buffer;
  engine: { bytesWritten: number };
}

// Windows 0.1.0-rc.1: node.exe is the largest entry (93,944,648 bytes);
// all 650 entries total 308,285,878 bytes. Allow room for both to grow.
const ZIP_ENTRY_LIMIT = 192 * 1024 * 1024;
const ZIP_TOTAL_LIMIT = 512 * 1024 * 1024;

function inflateZip(packed: Buffer, maxOutputLength: number): Buffer {
  let result: InflateResult;
  try {
    result = inflateRawSync(packed, {
      info: true,
      maxOutputLength,
    }) as unknown as InflateResult;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ERR_BUFFER_TOO_LARGE")
      return malformedZip("deflate output exceeds the stated size");
    if (code === "Z_BUF_ERROR") return malformedZip("incomplete deflate stream");
    return malformedZip("invalid deflated contents");
  }
  if (result.engine.bytesWritten !== packed.length) malformedZip("unused bytes after deflate");
  return result.buffer;
}

/** The Unix ZIP written by zip -X -D. Local entries and central records each cover their region
 * exactly once, in the order written. All names and sizes must agree before the scan trusts them. */
export function readZip(bytes: Buffer, testLimits?: { entry: number; total: number }): Entry[] {
  const entryLimit = Math.min(ZIP_ENTRY_LIMIT, testLimits?.entry ?? ZIP_ENTRY_LIMIT);
  const totalLimit = Math.min(ZIP_TOTAL_LIMIT, testLimits?.total ?? ZIP_TOTAL_LIMIT);
  const end = bytes.length - 22;
  if (end < 0 || bytes.readUInt32LE(end) !== 0x06054b50) malformedZip("missing ZIP end record");
  if (bytes.readUInt16LE(end + 20) !== 0) malformedZip("archive comment");
  // Libarchive looks here for a Zip64 locator even when the ordinary fields have no Zip64 markers.
  if (end >= 20 && bytes.readUInt32LE(end - 20) === 0x07064b50) malformedZip("Zip64 locator");
  const count = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  const directory = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count)
    malformedZip("the disk numbers or counts disagree");
  if (count === 0xffff || directorySize === 0xffffffff || directory === 0xffffffff)
    malformedZip("Zip64 end record");
  if (directory + directorySize !== end) malformedZip("wrong central directory bounds");

  const entries: Entry[] = [];
  const names = new Set<string>();
  let totalSize = 0;
  let central = directory;
  let local = 0;
  for (let i = 0; i < count; i++) {
    if (central + 46 > end || bytes.readUInt32LE(central) !== 0x02014b50)
      malformedZip("missing central entry");
    const c = bytes.subarray(central, central + 46);
    if (c[5] !== 3 || c.readUInt16LE(34) !== 0) malformedZip("entry is not Unix on disk zero");
    if (c.readUInt16LE(30) !== 0) malformedZip("central extra field");
    if (c.readUInt16LE(32) !== 0) malformedZip("entry comment");
    const method = c.readUInt16LE(10);
    if (method !== 0 && method !== 8) malformedZip("unsupported compression method");
    // Bits 1 and 2 give the deflate compression level. The writer needs no other flags.
    const flags = c.readUInt16LE(8);
    if (flags & ~(method === 8 ? 6 : 0)) malformedZip("unsupported entry flags");
    const needed = c.readUInt16LE(6);
    // On this Mac zip -X -D writes 1.0 for stored and 2.0 for deflate in both headers.
    // The local header must match these central fields byte for byte below.
    if (needed !== (method === 0 ? 10 : 20))
      malformedZip("version needed does not match the compression method");
    const packedSize = c.readUInt32LE(20);
    const size = c.readUInt32LE(24);
    if (packedSize === 0xffffffff || size === 0xffffffff || c.readUInt32LE(42) === 0xffffffff)
      malformedZip("Zip64 entry");
    const length = c.readUInt16LE(28);
    if (!length || central + 46 + length > end) malformedZip("missing entry name");
    const rawName = bytes.subarray(central + 46, central + 46 + length);
    if (rawName.some((b) => b < 0x20 || b > 0x7e)) malformedZip("name outside printable ASCII");
    const name = rawName.toString("ascii");
    const type = c.readUInt16LE(40) & 0xf000;
    if (name.endsWith("/") || type === 0x4000 || c.readUInt32LE(38) & 0x10)
      malformedZip("folder entry");
    const parts = name.split("/");
    if (/[\\:]/.test(name) || parts.some((p) => /^\.{0,2}$/.test(p)))
      malformedZip("name that unpackers place differently");
    if (/[<>"|?*]/.test(name)) malformedZip("Windows-reserved character");
    for (const part of parts) {
      if (/[. ]$/.test(part)) malformedZip("name part ending in a dot or space");
      if (/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]) *(?:\.|$)/i.test(part))
        malformedZip("Windows device name");
    }
    const folded = `${name.toLowerCase()}/`;
    if (names.has(folded)) malformedZip("duplicate entry name");
    names.add(folded);

    if (
      c.readUInt32LE(42) !== local ||
      local + 30 > directory ||
      bytes.readUInt32LE(local) !== 0x04034b50
    )
      malformedZip("local entries do not cover the archive in order");
    // These fields have the same layout in both headers, from version through name length.
    if (!bytes.subarray(local + 4, local + 28).equals(c.subarray(6, 30)))
      malformedZip("local header disagrees with the central entry");
    if (bytes.readUInt16LE(local + 28) !== 0) malformedZip("local extra field");
    const start = local + 30 + length;
    if (start + packedSize > directory) malformedZip("entry extends into the central directory");
    if (!bytes.subarray(local + 30, start).equals(rawName))
      malformedZip("local name disagrees with the central name");

    if (size > entryLimit) malformedZip("inflated entry size exceeds the entry limit");
    totalSize += size;
    if (totalSize > totalLimit) malformedZip("inflated archive size exceeds the cumulative limit");
    const packed = bytes.subarray(start, start + packedSize);
    // Keep a smaller claim binding too. zlib requires a positive limit even for an empty file.
    const data =
      method === 0 ? packed : inflateZip(packed, Math.min(entryLimit, Math.max(1, size)));
    if (data.length !== size || crc32(data) !== c.readUInt32LE(16))
      malformedZip("wrong content size or CRC");
    const kind = type === 0x8000 ? "file" : type.toString(8);
    entries.push({ name, kind, data, meta: type === 0xa000 ? data.toString("utf8") : "" });
    local = start + packedSize;
    central += 46 + length;
  }
  if (local !== directory || central !== end) malformedZip("unused bytes or wrong entry count");
  // The trailing slash makes a file sort directly before its descendants, even with siblings
  // such as a.txt. Check adjacent names without retaining a string for every possible prefix.
  let previous: string | undefined;
  for (const name of [...names].sort()) {
    if (previous && name.startsWith(previous)) malformedZip("file name also used as a folder");
    previous = name;
  }
  return entries;
}

/** Made by others and copied in whole: the strings marked own: are not looked for in them. */
const UPSTREAM = /^(libexec\/node|lib\/node_modules\/.+)$/;
const WINDOWS_ZIP = /^pompom-\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-win32-x64\.zip$/;

export interface Hit {
  /** The rule's number, or 0 for an entry that is neither a file nor a folder. */
  rule: number;
  /** The entry's name in the archive. */
  name: string;
}

/** Every rule an archive's entries match, by name or by content, once per entry and rule. */
export function scanArchive(
  bytes: Buffer,
  strings: Needle[],
  filename: string,
): { hits: Hit[]; entries: number } {
  let entries: Entry[];
  if (filename.endsWith(".zip")) entries = readZip(bytes);
  else if (filename.endsWith(".tar.gz")) entries = readTarGz(bytes);
  else throw new Error("Unsupported archive suffix. Expected .zip or .tar.gz.");
  const archiveName = basename(filename);
  const windowsNode = WINDOWS_ZIP.test(archiveName)
    ? `${basename(archiveName, ".zip")}/libexec/node.exe`
    : undefined;
  const hits: Hit[] = [];
  for (const e of entries) {
    const found = new Set<number>();
    // Its name, and what else its headers say: a link's target, its owner's names.
    const name = Buffer.from(e.name, "utf8").toString("latin1");
    const meta = Buffer.from(e.meta, "utf8").toString("latin1");
    for (const s of strings) if (s.test(name) || (meta && s.test(meta))) found.add(s.rule);
    if (e.kind !== "file" && e.kind !== "dir") hits.push({ rule: 0, name: e.name });
    if (e.kind === "file") {
      const own = e.name !== windowsNode && !UPSTREAM.test(e.name.slice(e.name.indexOf("/") + 1));
      const { views } = textViews(e.data);
      for (const s of strings)
        if (!found.has(s.rule) && (own || !s.ownOnly) && views.some((v) => s.test(v)))
          found.add(s.rule);
    }
    for (const rule of [...found].sort((a, b) => a - b)) hits.push({ rule, name: e.name });
  }
  return { hits, entries: entries.length };
}

/** A name's hash, keyed by the strings: telling which file it was needs the strings themselves. */
export const nameHash = (stringsText: string, name: string) =>
  createHmac("sha256", createHash("sha256").update(stringsText).digest())
    .update(name)
    .digest("hex")
    .slice(0, 16);

/** What a scan says: one line a rule, with its count and the hashes of the names, never the text. */
export function report(hits: Hit[], stringsText: string, o: { names?: boolean } = {}): string[] {
  const byRule = new Map<number, string[]>();
  for (const h of hits) byRule.set(h.rule, [...(byRule.get(h.rule) ?? []), h.name]);
  return [...byRule.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rule, names]) => {
      const what = rule === 0 ? "entries neither a file nor a folder" : `rule ${rule}`;
      const shown = names.map((n) =>
        o.names ? `${nameHash(stringsText, n)} ${n}` : nameHash(stringsText, n),
      );
      return `  ${what}: ${names.length} matched: ${shown.join(", ")}`;
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      strings: { type: "string" },
      record: { type: "string" },
      names: { type: "boolean", default: false },
    },
  });
  try {
    if (values.names && process.env.GITHUB_ACTIONS)
      throw new Error("--names shows the names a string matched: never on GitHub's runners.");
    const text = values.strings
      ? readFileSync(values.strings, "utf8")
      : (process.env.PRIVATE_STRINGS ?? "");
    const strings = readStrings(text);
    if (strings.length < 5)
      throw new Error(
        `Only ${strings.length} private strings: the secret or file is empty or cut short (docs/release-workflow.md).`,
      );
    if (!positionals.length) throw new Error("Give the archives to scan.");
    const record: string[] = [];
    let failed = 0;
    for (const archive of positionals) {
      const bytes = readFileSync(archive);
      const sum = createHash("sha256").update(bytes).digest("hex");
      const { hits, entries } = scanArchive(bytes, strings, archive);
      if (hits.length) {
        failed++;
        console.log(`${basename(archive)}: not passed, ${hits.length} matches.`);
        for (const line of report(hits, text, { names: values.names })) console.log(line);
      } else {
        console.log(
          `${basename(archive)}: none of ${strings.length} private strings in ${entries} entries.`,
        );
        record.push(`${sum}  ${basename(archive)}`);
      }
    }
    if (failed) throw new Error(`${failed} archives hold private strings.`);
    if (values.record) writeFileSync(values.record, `${record.join("\n")}\n`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
