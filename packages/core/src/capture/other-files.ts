// Files that are not pictures or PDFs (docs/capture-step4-plan.md, part D): a kind Pompom does not
// read, said in words from its bytes where a few bytes say it plainly, and for kinds built on ZIP
// from its name's extension only, never by unzipping it (the name is a hint, shown, never
// trusted); and text files other than Markdown, kept as their file with their first lines shown.

/** Kinds built on ZIP, known by their extension. */
const ZIP_KINDS = new Set([
  "docx",
  "xlsx",
  "pptx",
  "pages",
  "numbers",
  "key",
  "odt",
  "ods",
  "odp",
  "epub",
  "jar",
  "apk",
]);

/** The extension of a given name, lower case, when it is a plain one. */
export function extensionOfName(name: string | undefined): string | null {
  const m = name ? /\.([A-Za-z0-9]{1,8})$/.exec(name) : null;
  return m?.[1]?.toLowerCase() ?? null;
}

const ascii = (b: Uint8Array, at: number, s: string) =>
  [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** A file's kind in words, for the card and its note: "a .docx file", "a video", "a ZIP archive". */
export function kindInWords(bytes: Uint8Array, name: string | undefined): string {
  const ext = extensionOfName(name);
  const b = bytes;
  if (ascii(b, 0, "PK\u0003\u0004") || ascii(b, 0, "PK\u0005\u0006")) {
    if (ext && ZIP_KINDS.has(ext)) return `a .${ext} file`;
    return "a ZIP archive";
  }
  if (b[0] === 0x1f && b[1] === 0x8b) return "a compressed file";
  if (ascii(b, 0, "7z¼¯'\u001c") || ascii(b, 0, "Rar!")) return "an archive";
  if (ascii(b, 0, "ID3") || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0))
    return "an audio file";
  if (ascii(b, 0, "fLaC") || ascii(b, 0, "OggS")) return "an audio file";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return "an audio file";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "AVI ")) return "a video";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "a video";
  if (ascii(b, 4, "ftyp")) {
    const brand = String.fromCharCode(...b.subarray(8, 12));
    if (/^M4A |^M4B /.test(brand)) return "an audio file";
    return "a video";
  }
  return ext ? `a .${ext} file` : "a file";
}

/** A size in words, as a note says it: "2.1 MB", "340 KB", "12 bytes". */
export function sizeInWords(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** The most a text file may be to become a note's body. */
export const TEXT_BODY_MOST = 60 * 1024;

/**
 * Whether a text file is kept as the note's body: Markdown as now, a `.txt` or a file with no
 * extension under 60 KB. Anything else (a CSV, JSON, code, a large `.txt`) is kept as its file.
 */
export function textAsBody(name: string | undefined, size: number): boolean {
  const ext = extensionOfName(name);
  if (ext === "md" || ext === "markdown") return true;
  return (ext === null || ext === "txt") && size <= TEXT_BODY_MOST;
}

/** A text file's first 40 lines, at most 4 KB, fenced so none of it becomes Markdown. */
export function firstLinesFenced(text: string): string {
  // 4 KB is never more than 4,096 characters: a 20 MB line is never split whole.
  const lines = text.slice(0, 4097).replace(/\r\n?/g, "\n").split("\n").slice(0, 40);
  let shown = "";
  for (const [i, line] of lines.entries()) {
    const sep = i === 0 ? "" : "\n";
    const next = shown + sep + line;
    if (Buffer.byteLength(next) <= 4096) {
      shown = next;
      continue;
    }
    // A line past the limit is cut at a character, never in the middle of one.
    let cut = shown + sep;
    for (const ch of line) {
      if (Buffer.byteLength(cut + ch) > 4096) break;
      cut += ch;
    }
    shown = cut;
    break;
  }
  const ticks = "`".repeat(Math.max(3, ...[...shown.matchAll(/`+/g)].map((r) => r[0].length + 1)));
  return `${ticks}\n${shown.trimEnd()}\n${ticks}`;
}
