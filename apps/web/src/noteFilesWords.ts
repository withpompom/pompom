// The words of the note's files piece in the line under its title (docs/note-files-plan.md,
// section 3): "2 pictures, 1 PDF", or "6 files" at phone width or with more than two kinds.

export type NoteFileKind = "picture" | "pdf" | "audio" | "video" | "other";

/** One of the note's files, as `note files` gives it. */
export interface NoteFileT {
  path: string;
  name: string;
  kind: NoteFileKind;
  size: number;
  how: "embedded" | "linked";
  line: number | null;
  inText: boolean;
  others: number;
  link: string;
  /** The other notes using it, by name: Pompom's own screens only (core's `note files`). */
  usedIn?: { path: string; title: string }[];
}

const ORDER: NoteFileKind[] = ["picture", "pdf", "audio", "video", "other"];
const WORDS: Record<NoteFileKind, [string, string]> = {
  picture: ["picture", "pictures"],
  pdf: ["PDF", "PDFs"],
  audio: ["recording", "recordings"],
  video: ["video", "videos"],
  other: ["file", "files"],
};

/** A number as the user reads it: "10,000". */
export const numberWords = (n: number) => n.toLocaleString("en-GB");

const count = (n: number, [one, many]: [string, string]) =>
  `${numberWords(n)} ${n === 1 ? one : many}`;

/** The piece's words; "" for none, which the piece shows only while its row is open. */
export function filesWords(files: readonly { kind: NoteFileKind }[], short: boolean): string {
  const by = new Map<NoteFileKind, number>();
  for (const f of files) by.set(f.kind, (by.get(f.kind) ?? 0) + 1);
  return countsWords(by, short);
}

/** A file type as `files list` names it ("picture", "pdf", "note", "other"), as a tile's kind. */
export const kindOfType = (type: string): NoteFileKind =>
  (ORDER as string[]).includes(type) ? (type as NoteFileKind) : "other";

/**
 * The same words from counts by type, as a folder's summary gives them (section 13.1): "128
 * pictures, 3 PDFs", or "131 files".
 */
export function groupsWords(groups: readonly { type: string; count: number }[], short: boolean) {
  const by = new Map<NoteFileKind, number>();
  for (const g of groups) {
    const k = kindOfType(g.type);
    by.set(k, (by.get(k) ?? 0) + g.count);
  }
  return countsWords(by, short);
}

function countsWords(by: Map<NoteFileKind, number>, short: boolean): string {
  let all = 0;
  for (const n of by.values()) all += n;
  if (all === 0) return "";
  if (short || by.size > 2) return count(all, WORDS.other);
  return ORDER.filter((k) => by.has(k))
    .map((k) => count(by.get(k) ?? 0, WORDS[k]))
    .join(", ");
}

/** The kind in a tile's name: "picture", "PDF", "recording". */
export const kindWord = (kind: NoteFileKind) => WORDS[kind][0];

/** A size in plain words: "2.4 MB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
