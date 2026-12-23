import { readdirSync } from "node:fs";

/**
 * The Guidelines note: the vault's top `AGENTS.md`, in exactly that spelling, the name AI tools read
 * on every system (docs/agent-guidelines-plan.md, section 3). A top `agents.md` is an ordinary note.
 */
export const GUIDELINES_PATH = "AGENTS.md";

/** Whether a vault path is the Guidelines note. */
export const isGuidelines = (path: string): boolean => path === GUIDELINES_PATH;

/**
 * Whether the Guidelines note is at the vault's top, read from the folder's own list of names,
 * never by asking the disk for `AGENTS.md`, which on a Mac answers yes for `agents.md`. `spelled`
 * names another spelling there when it is the only one; `none` when neither is there.
 */
export function guidelinesAtTop(
  root: string,
  /** The folder's files (never its folders), by name. */
  names: (dir: string) => string[] = (dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name),
): "here" | { spelled: string } | "none" {
  let all: string[];
  try {
    all = names(root);
  } catch {
    return "none";
  }
  if (all.includes(GUIDELINES_PATH)) return "here";
  const other = all.find((n) => n.length === 9 && n.toLowerCase() === "agents.md");
  return other === undefined ? "none" : { spelled: other };
}

/** What `note move` and `note rename` say for the Guidelines note (section 4). */
export const GUIDELINES_FIXED =
  "This is your AGENTS note. AI tools look for it by its file name, AGENTS.md, at the top of your vault, so it stays where it is. Change what it says instead.";

/** What `note trash` asks first for the Guidelines note (section 5). */
export const GUIDELINES_TRASH =
  "Agents read this note before they work in your vault. Without it they will not know your conventions. Put it in the Trash?";
