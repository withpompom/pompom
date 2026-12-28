// The agent guide on the web (docs/agent-guide-plan.md, section 3.5, Part 2): withpompom.com/llms.txt,
// a short index, and llms-full.txt, the whole guide with its terminal part in full. Made from the
// registry with the release's default switches (`readFeatures({})`), never this Mac's, and with no
// version number, so neither changes with a version bump or a piece switched off here.
//
//   pnpm exec tsx --conditions=source scripts/site/llms.ts --check site/public   (deploy.sh: refuse on a difference)
//   pnpm exec tsx --conditions=source scripts/site/llms.ts --write site/public   (only once they are to be deployed)
//
// The files are written into site/public/ only once they are to be deployed (the plan's decision 6):
// any site deploy publishes all of site/public/, so files put there early would go out with another
// change. Until then --check passes when both are absent, and refuses a copy that differs or only one of them.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { commandsOn, guideMarkdown, readFeatures } from "../../packages/core/src/index.ts";

const SITE = "https://withpompom.com";

/** The two files, by name, as the release's defaults make them. */
export function llmsFiles(): Record<"llms.txt" | "llms-full.txt", string> {
  const commands = commandsOn(readFeatures({}));
  const index = [
    "# Pompom",
    "",
    "> Memory, learning, and experience, in one notebook. Pompom is a local web app with its own vault of plain Markdown files, where AI agents work as co-authors and every change they make is visible and reversible.",
    "",
    "Notes are plain `.md` files with YAML properties, [[wikilinks]] and tags, with their history in git. Agents reach Pompom over MCP, with a grant the person gives each connection, or through the `pompom` command in the person's terminal. Agents propose; the person decides. Private notes are shown to an agent only with a grant.",
    "",
    "This guide describes the current release.",
    "",
    "## Guide for agents",
    "",
    `- [The whole guide](${SITE}/llms-full.txt): the rules of the house, every MCP tool with its arguments and an example, and every terminal command in full`,
    "- In a session: run `pompom guide` for the guide as this install has it, or call the `guide` tool over MCP for the tools your connection may use",
    "",
    "## Pompom",
    "",
    `- [withpompom.com](${SITE}/): what Pompom is, with pictures`,
    `- [Mascot](${SITE}/mascot/): Pompom emoji, stickers, animations and 3D print files`,
    `- [Privacy](${SITE}/privacy/): what leaves your computer, and when`,
    "",
  ].join("\n");
  return { "llms.txt": index, "llms-full.txt": guideMarkdown(commands, { full: true }) };
}

/** Each file in `dir` that differs from what the generator makes; absent files are listed apart. */
export function compare(dir: string): { differ: string[]; absent: string[] } {
  const differ: string[] = [];
  const absent: string[] = [];
  for (const [name, text] of Object.entries(llmsFiles())) {
    const at = join(dir, name);
    if (!existsSync(at)) absent.push(name);
    else if (readFileSync(at, "utf8") !== text) differ.push(name);
  }
  return { differ, absent };
}

/** True when this file is the script being run (a path with spaces or a symlink included), so the check never passes by doing nothing. */
function isMain(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(arg)).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const [mode, dir] = process.argv.slice(2);
  if ((mode !== "--check" && mode !== "--write") || !dir) {
    console.error("Usage: llms.ts --check <dir> | --write <dir>");
    process.exit(2);
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`${dir} is not a folder.`);
    process.exit(2);
  }
  if (mode === "--write") {
    for (const [name, text] of Object.entries(llmsFiles())) writeFileSync(join(dir, name), text);
    console.log(`Wrote llms.txt and llms-full.txt into ${dir}.`);
  } else {
    const { differ, absent } = compare(dir);
    if (absent.length === 1) {
      console.error(
        `Only one of llms.txt and llms-full.txt is in ${dir}: the two go up together. Run scripts/site/llms.ts --write ${dir} and commit both.`,
      );
      process.exit(1);
    }
    if (differ.length) {
      console.error(
        `${differ.join(" and ")} in ${dir} differ from what the generator makes: run scripts/site/llms.ts --write ${dir} and commit them.`,
      );
      process.exit(1);
    }
    console.log(
      absent.length === 2
        ? "llms.txt and llms-full.txt are not in the site yet (they go in when they are to be deployed)."
        : "llms files match the generator.",
    );
  }
}
