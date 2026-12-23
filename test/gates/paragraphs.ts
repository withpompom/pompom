// For gate 1b check 3: a paragraph's text as written in its note, Markdown included, so an
// expected quote is matched exactly, as the plan says.
import { parseNote } from "../../packages/core/src/markdown/parse.ts";

/** The paragraph at `pos` in a note's text, as written: its lines up to the next blank line. */
export function rawParagraph(path: string, text: string, pos: number): string | null {
  const para = parseNote(path, text).paragraphs.find((p) => p.pos === pos);
  // A paragraph with no line of its own in the file (line 0) cannot be matched as written.
  if (!para || para.line < 1) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = para.line - 1; i < lines.length; i++) {
    const l = lines[i] as string;
    if (l.trim() === "" && out.length) break;
    out.push(l);
  }
  return out.join("\n");
}
