// Known differences that one system shows and the others do not, added to test/consistency.known.ts's
// list on that system alone. The shared list is a Mac's, as scripts/consistency-known.ts writes it on
// one; an entry here is the system's own type at work (another Chinese face, glyphs rounded to whole
// pixels), with the run that showed it. Re-check an entry when that system's run no longer shows it.
import type { Variant } from "./consistency.known.ts";

type List = Partial<Record<Variant, Record<string, Record<string, [number, number]>>>>;

export const KNOWN_ON: Partial<Record<NodeJS.Platform, List>> = {
  linux: {
    // A Linux run of 27 November 2026, Chinese at 17 px.
    "1280 light": {
      // BUG (server). The Mac no longer shows it at 17 px; Linux's bundled Chinese cut breaks the
      // line one place earlier in the server's render.
      // The line break itself is gone at 80ch (a Linux run of 4 December 2026).
      "Rendering/Grasp success by chunk length.md": {
        "L18 paragraph: width": [1, 24],
      },
    },
    "390 light": {
      // BUG (server). On a Mac too since Songti came back at 18 px (in the shared list at 18 px
      // wide, 1 December 2026); Linux's bundled Chinese cut draws it a pixel wider.
      "Rendering/中文笔记.md": {
        "L35 paragraph: line breaks": [1, 1],
        "L35 paragraph: width": [1, 19],
      },
      // The Mac's shared entries Linux does not show: its glyphs wrap these lines alike in both.
      "Rendering/Long essay.md": {
        "L45 quote paragraph: line breaks": [0, 0],
        "L9 paragraph: line breaks": [0, 0],
      },
      "Daily/2026-10-09.md": {
        "L7 task: line breaks": [0, 0],
        "L7 task: width": [1, 28],
      },
    },
  },
};

/** The known list for a variant on this system: the shared list with this system's entries added. */
export function knownOn(
  shared: List,
  variant: Variant,
  platform: NodeJS.Platform = process.platform,
): Record<string, Record<string, [number, number]>> {
  const own = KNOWN_ON[platform]?.[variant] ?? {};
  const base = shared[variant] ?? {};
  const out: Record<string, Record<string, [number, number]>> = {};
  for (const note of new Set([...Object.keys(base), ...Object.keys(own)]))
    out[note] = { ...base[note], ...own[note] };
  return out;
}
