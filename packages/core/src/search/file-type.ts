// What a file is, from its extension alone: a leaf with no imports, so the web app's own copy
// (apps/web/src/fileKind.ts, which draws each kind) can be checked against it in a test.

/** The extensions of each kind of file that is not a note; anything else is "other". */
export const FILE_EXTENSIONS = {
  picture: ["png", "jpg", "jpeg", "gif", "webp", "heic", "avif", "bmp", "tif", "tiff", "svg"],
  pdf: ["pdf"],
  audio: ["mp3", "m4a", "wav", "flac", "ogg", "aac"],
  video: ["mp4", "mov", "m4v", "webm", "mkv"],
} as const;

/** What a file is, for grouping "4 pictures, 1 PDF". Notes are "note". */
export function fileType(path: string): string {
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  if (ext === "md") return "note";
  for (const [kind, exts] of Object.entries(FILE_EXTENSIONS))
    if ((exts as readonly string[]).includes(ext)) return kind;
  return "other";
}

/**
 * Whether a file is a PDF or a picture, by everything Pompom draws as one, so it never leaves
 * Pompom's own screens in 0.1, whichever notes show it: not its words, name, size or count (12 December 2026, docs/decisions.md). The one switch: every way out asks it, through
 * `attachmentLeaving` (search/store.ts) or in SQL as `pompom_stays_here`. A named client with the
 * Private grant, and what the user sends themselves, are outside it.
 */
export const staysHere = (path: string): boolean =>
  ["pdf", "picture"].includes(fileType(path)) || /\.(heif|jfif)$/i.test(path);
