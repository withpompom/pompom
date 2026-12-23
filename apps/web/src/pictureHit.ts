// Opening a search hit in a picture (docs/capture-step5-plan.md, part B item 3): in the note that
// shows the picture, scrolled to it with the lines holding the words outlined; a picture no note
// shows opens large in the picture viewer, outlined there.
import { fileHref, type SearchResult } from "./api.ts";
import { showPictures } from "./ImageViewer.tsx";
import { outlineBoxes } from "./live/pictureOutline.ts";
import { noteHref } from "./route.ts";

/** Whether a result is a hit in a picture's words, its own or folded into a note's. */
export const inPicture = (r: SearchResult) => r.kind === "picture" || r.picture !== undefined;

/**
 * The address a picture hit opens at: the note that shows the picture, at the picture's line, with
 * the words to mark and outline. Undefined for a picture no note shows, or any other hit.
 */
export function pictureHitHref(r: SearchResult, words: string[]): string | undefined {
  if (r.kind === "picture")
    return r.shownIn ? noteHref(r.shownIn.path, atLine(r.shownIn.line), words, r.path) : undefined;
  if (r.picture) return noteHref(r.path, atLine(r.picture.line), words, r.picture.path);
  return undefined;
}

/** A picture no note shows: opened large, its matching lines outlined. */
export async function openPictureAlone(path: string, words: string[]): Promise<void> {
  const [src, outline] = await Promise.all([fileHref(path), outlineBoxes(path, words)]);
  showPictures([{ src, name: path.slice(path.lastIndexOf("/") + 1), outline }], 0);
}

const atLine = (line: number) => (line > 0 ? `L${line}` : undefined);
