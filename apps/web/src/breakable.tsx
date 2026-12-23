// A long name with no spaces (a file name joined by underscores) breaks after an underscore at the
// edge, as a reader would break it, before it breaks inside a word (2 November 2026). The text
// itself is unchanged: <wbr> only marks where a line may end, and copying gives the name as it is.
import { Fragment, type ReactNode } from "react";

/** The name in pieces, each ending after an underscore run, for <wbr> between them. */
export function namePieces(name: string): string[] {
  return name.match(/[^_]*_+|[^_]+$/g) ?? [name];
}

export function Breakable({ text }: { text: string }): ReactNode {
  if (!text.includes("_")) return text;
  return namePieces(text).map((piece, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one name, in order, never reordered
    <Fragment key={i}>
      {i > 0 ? <wbr /> : null}
      {piece}
    </Fragment>
  ));
}
