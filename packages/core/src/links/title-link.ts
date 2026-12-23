// A link written from a fetched title (docs/link-titles-plan.md, section 4.4). Pompom's code holds
// about fifteen patterns that read a link as words without a `]` and an address without a `)`, so
// what is written here always fits them, and an ordinary title needs no backslashes. The title is
// untrusted: nothing in it may make a task, tag, property, embed or second link.

/** A title as a link's words: square brackets turned round, and the rest escaped only if it acts. */
export function linkWords(title: string): string {
  return (
    title
      .replaceAll("\\", "\\\\")
      .replaceAll("[", "(")
      .replaceAll("]", ")")
      .replace(/[`<$]/g, "\\$&")
      .replaceAll("==", "\\=\\=")
      // One tilde is enough for the parser's strikethrough (Codex review).
      .replaceAll("~", "\\~")
      .replaceAll("%%", "\\%\\%")
      .replace(/&(?=#?[\p{L}\p{N}]+;)/gu, "\\&")
      .replace(/(^|\s)#(?=[\p{L}\p{N}_/-])/gu, "$1\\#")
      .replace(/\*(?=\S)|(?<=\S)\*/g, "\\*")
      // A lookbehind, so a run of underscores keeps every one (ultrareview: "__init__").
      .replace(/(?<=^|[\s\p{P}\p{S}])_|_(?=$|[\s\p{P}\p{S}])/gu, "\\_")
      .replace(/\b(https?):\/\//gi, "$1\\://")
      .replace(/\bwww\./gi, "www\\.")
      // A leading caret would make the words a footnote's mark where the note has that footnote.
      .replace(/^\^/, "\\^")
      // Task and reminder readers read the words decoded, so a reminder's bracket is broken apart
      // rather than escaped: "(@2026-11-11)" in a title can never set a reminder. Only a bracket
      // shaped like one changes, so "(@me)" stays as it was (Codex review and recheck).
      .replace(/\(@(?=\d{4}-\d{2}-\d{2})/g, "( @")
  );
}

/** An address as a link's destination: what would end it encoded, the rest as it was pasted. */
export function linkAddress(url: string): string {
  return url
    .replace(/[()<> ]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/&(?=#?[\p{L}\p{N}]+;)/gu, "\\&");
}

/** Whether Pompom can write this address as a link and read the same address back. */
export const writableAddress = (url: string) => !url.includes("\\") && !/[\n\r\t]/.test(url);

export const titleLink = (title: string, url: string) =>
  `[${linkWords(title)}](${linkAddress(url)})`;
