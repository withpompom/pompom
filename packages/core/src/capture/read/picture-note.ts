// A kept picture's text in its note (docs/capture-step5-plan.md, part A item 7): a folded callout
// under the picture, its lines as plain words (rule 9: nothing read from a picture becomes a link,
// a tag, a heading or a task), at most 60 KB with the rest of the note, then one line for the rest.
import { asPlainWords, NOTE_MOST } from "../pdf/pdf-note.ts";

export const CALLOUT_TITLE = "Text in the picture";
export const REST_LINE = "The rest of the text is in the picture.";

/** The folded callout holding a picture's words; empty when it has none. `around`: the note's other bytes. */
export function pictureCallout(words: string, around = 0): string {
  const lines = asPlainWords(words)
    .split("\n")
    .filter((l) => l.trim());
  if (lines.length === 0) return "";
  const head = `> [!quote]- ${CALLOUT_TITLE}`;
  const room = Math.max(1024, NOTE_MOST - around);
  const out = [head];
  let size = Buffer.byteLength(head) + Buffer.byteLength(REST_LINE) + 8;
  let cut = false;
  for (const l of lines) {
    const line = `> ${l}`;
    const n = Buffer.byteLength(line) + 1;
    if (size + n > room) {
      cut = true;
      break;
    }
    out.push(line);
    size += n;
  }
  if (cut) out.push(">", `> ${REST_LINE}`);
  return out.join("\n");
}
