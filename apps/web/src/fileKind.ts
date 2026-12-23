// What kind of file a row shows, from its extension alone, to draw it (docs/icons-plan.md,
// section 5): the same lists as core's `fileType` (packages/core/src/search/file-type.ts), which a
// test checks, so a row's drawing and core's "4 pictures, 1 PDF" always agree.

export type FileKind = "picture" | "pdf" | "audio" | "video" | "other";

export const LISTS: [FileKind, string[]][] = [
  ["picture", ["png", "jpg", "jpeg", "gif", "webp", "heic", "avif", "bmp", "tif", "tiff", "svg"]],
  ["pdf", ["pdf"]],
  ["audio", ["mp3", "m4a", "wav", "flac", "ogg", "aac"]],
  ["video", ["mp4", "mov", "m4v", "webm", "mkv"]],
];
const KINDS = new Map(LISTS.flatMap(([kind, exts]) => exts.map((e) => [e, kind] as const)));

/** The kind of a file that is not a note: picture, PDF, audio, video, or other. */
export function fileKind(path: string): FileKind {
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  return KINDS.get(ext) ?? "other";
}
