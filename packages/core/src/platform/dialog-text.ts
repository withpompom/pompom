// Text for the system's own dialogs off a Mac (docs/markdown-reader-step4-plan.md, part 2): a name
// that came from a file manager or a browser is made plain first, so a crafted name cannot make a
// dialog say what it likes.

/** Control characters, line and paragraph separators, and the characters that change direction. */
const NOT_PLAIN = /[\p{Cc}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** The most characters of a name a dialog shows. */
export const NAME_MOST = 80;
/** The most characters of a whole message a dialog shows. */
export const TEXT_MOST = 400;

/** Plain text: what changes direction or breaks a line removed, runs of spaces made one. */
export function plainText(text: string, most = TEXT_MOST): string {
  const plain = text.replace(NOT_PLAIN, " ").replace(/\s+/g, " ").trim();
  const chars = [...plain];
  return chars.length <= most ? plain : `${chars.slice(0, most - 1).join("")}…`;
}

/**
 * A file's or folder's name, made plain and at most 80 characters, its quotation marks made
 * straight single ones: a dialog quotes a name in “ ”, so a name cannot close the quotation and go
 * on in Pompom's voice (Codex review; as the Mac's panel does, opened/choose.ts).
 */
export function plainName(name: string): string {
  return plainText(name.replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb"]/g, "'"), NAME_MOST);
}

/** The text escaped for Qt's rich text, which kdialog would otherwise guess at. */
export function kdialogText(text: string): string {
  const escaped = text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
  // Marked as rich text, so the escapes always read as the characters they stand for.
  return `<qt>${escaped}</qt>`;
}

/**
 * The program and arguments for an error dialog on Linux: kdialog on KDE, zenity elsewhere, either
 * where only one is there; null where neither is. The text is one argument, never a command line.
 */
export function errorDialogArgs(
  text: string,
  found: { zenity: string | null; kdialog: string | null },
  desktop = "",
): [string, string[]] | null {
  const plain = plainText(text);
  const zenity = (): [string, string[]] | null =>
    found.zenity
      ? // zenity reads `\n`, `\t` and octal escapes in a message's text (g_strcompress), which
        // `--no-markup` does not stop: each backslash doubled, so a name spelling a line break or a
        // direction character in escapes shows as typed (Claude review).
        [
          found.zenity,
          ["--error", "--no-markup", "--title=Pompom", `--text=${plain.replace(/\\/g, "\\\\")}`],
        ]
      : null;
  const kdialog = (): [string, string[]] | null =>
    found.kdialog ? [found.kdialog, ["--title", "Pompom", "--error", kdialogText(plain)]] : null;
  return /KDE/i.test(desktop) ? (kdialog() ?? zenity()) : (zenity() ?? kdialog());
}
