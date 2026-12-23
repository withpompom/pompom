// The AGENTS note on Pompom's screens (docs/agent-guidelines-plan.md). Plain data, no imports.

/** The AGENTS note's file, the top's `AGENTS.md` in exactly that spelling (core's GUIDELINES_PATH). */
export const GUIDELINES_FILE = "AGENTS.md";

/** Whether a vault path is the AGENTS note. */
export const isGuidelines = (path: string): boolean => path === GUIDELINES_FILE;

/** The line under the AGENTS note's title (section 2). */
export const GUIDELINES_LINE =
  "Every agent reads this before it works in your vault. Write your conventions here.";

/** The second line under Move and Rename in its menus (section 4). */
export const GUIDELINES_STAYS = "Stays at the top, where AI tools look";

/** Why it cannot be moved or renamed, as core says it (`guidelines_fixed`, section 4). */
export const GUIDELINES_FIXED =
  "This is your AGENTS note. AI tools look for it by its file name, AGENTS.md, at the top of your vault, so it stays where it is. Change what it says instead.";

/** Said after a move of several picked notes that included the AGENTS note (section 4). */
export const GUIDELINES_STAYED = "AGENTS stayed at the top, where AI tools look for it.";

/** What a trash with the AGENTS note among it asks first, as core says it (`guidelines_trash`, section 5). */
export const GUIDELINES_TRASH =
  "Agents read this note before they work in your vault. Without it they will not know your conventions. Put it in the Trash?";
