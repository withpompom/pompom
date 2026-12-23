// Where a picture's caption is written in its source, for the picture menu's Caption: the
// description's words selected, or, when it has none, the place they go. A caption is the
// picture's description (docs/code-and-pictures-plan.md, part 2), so nothing new is invented: a
// wiki embed with no description gets the "|" that starts one, and a written size keeps its place
// after the words.

import { pictureSize } from "../../../../packages/core/src/markdown/pictures.ts";

export interface CaptionPlace {
  /** The words to select, as offsets into the source once any bar is written; equal when there
   * are none yet. */
  from: number;
  to: number;
  /** A "|" to write first, at this offset of the source as it is, so a description can start. */
  bar?: number;
}

export function captionPlace(source: string): CaptionPlace | null {
  const wiki = /^(!\[\[[^\]|\n]+)(?:\|([^\]\n]*))?\]\]$/.exec(source);
  const md = /^!\[((?:\\.|[^\]\\\n])*)\]\([\s\S]*\)$/.exec(source);
  if (!wiki && !md) return null;
  const start = wiki ? (wiki[1] as string).length + 1 : 2;
  const written = wiki ? wiki[2] : md?.[1];
  // `![[x.png]]`: the bar that starts a description, the cursor after it.
  if (written === undefined) return { from: start, to: start, bar: start - 1 };
  const { alt, width } = pictureSize(written);
  // Only a size written (`![[x.png|300]]`): a bar before it, the cursor before that bar.
  if (!alt && width !== undefined && !written.includes("|"))
    return { from: start, to: start, bar: start };
  return { from: start, to: start + alt.length };
}
