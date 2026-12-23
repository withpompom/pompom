/** Obsidian's final size field, shared by the page and the editor. */
export function pictureSize(text: string | undefined): {
  alt: string;
  width?: number;
  height?: number;
} {
  const written = text ?? "";
  const bar = written.lastIndexOf("|");
  const size = /^(\d{1,5})(?:x(\d{1,5}))?$/.exec(bar < 0 ? written : written.slice(bar + 1));
  if (!size) return { alt: written };
  return {
    alt: bar < 0 ? "" : written.slice(0, bar),
    width: Number(size[1]),
    ...(size[2] ? { height: Number(size[2]) } : {}),
  };
}

/** Words worth setting below a lone picture; the description itself is always kept. */
export function pictureCaption(description: string, path: string): string | null {
  const words = description.trim();
  const writtenName = path.split(/[\\/]/).pop() ?? path;
  if (words.toLocaleLowerCase() === writtenName.toLocaleLowerCase()) return null;
  let decoded = path.split("?")[0] ?? path;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    /* A file name may contain a literal %. */
  }
  const name = decoded.split(/[\\/]/).pop() ?? decoded;
  if (
    !words ||
    words.toLocaleLowerCase() === name.toLocaleLowerCase() ||
    /^(?:\d{1,5}(?:x\d{1,5})?|image|photo|picture|img(?:[_ -]?\d+)?(?:\.[a-z0-9]+)?|dsc[nf]?[_ -]?\d+(?:\.[a-z0-9]+)?|screenshot(?:[ _-].*)?)$/i.test(
      words,
    )
  )
    return null;
  return words;
}

/** Change only the description's final size field, keeping the rest of the Markdown byte for byte. */
export function pictureWidth(source: string, width: number | null): string | null {
  if (width !== null && (!Number.isInteger(width) || width < 1 || width > 99_999)) return null;
  const wiki = /^(!\[\[[^\]|\n]+)(?:\|([^\]\n]*))?(\]\])$/.exec(source);
  const md = /^(!\[)((?:\\.|[^\]\\\n])*)(\]\([\s\S]*\))$/.exec(source);
  const match = wiki ?? md;
  if (!match) return null;
  const written = match[2] ?? "";
  const { alt } = pictureSize(written);
  const sized = width === null ? alt : `${alt || !wiki ? `${alt}|` : ""}${width}`;
  return `${match[1]}${wiki && sized ? "|" : ""}${sized}${match[3]}`;
}

/** Widths snap to tens, bounded by the column and the picture's own pixels. */
export function snappedWidth(width: number, column: number, natural: number): number {
  const limit = Math.max(1, Math.min(99_999, column, natural));
  const max = limit < 10 ? Math.floor(limit) : Math.floor(limit / 10) * 10;
  return Math.max(Math.min(10, max), Math.min(max, Math.round(width / 10) * 10));
}
