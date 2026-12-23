// A note's icon before its title in a list (docs/emoji-plan.md, section 6, "Where it shows"): the
// emoji in the emoji fonts, at the title's own size, a small gap after. Drawn only while the emoji
// piece is on; the icon itself comes with the title from core, which carries it only where the title
// may go (the Private rule).
import type { ReactNode } from "react";
import { usePiece } from "./usePiece.ts";

/** The icon as drawn: one character without its emoji selector (❤ as written) gets it here. */
export function drawnIcon(icon: string): string {
  return [...icon].length === 1 && !/\p{Emoji_Presentation}/u.test(icon) ? `${icon}️` : icon;
}

export function RowIcon({
  icon,
  or = null,
}: {
  icon?: string | null | undefined;
  /** What the row draws in the icon's place when there is none, so every title starts at one x. */
  or?: ReactNode;
}) {
  const on = usePiece("emoji");
  if (!on || !icon) return or;
  return (
    <span className="row-icon pp-emoji" aria-hidden="true">
      {drawnIcon(icon)}
    </span>
  );
}
