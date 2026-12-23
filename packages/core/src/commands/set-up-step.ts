// The step that sets up what opens Markdown files from the system (Pompom's app for Finder on a Mac,
// its desktop entry on Linux, its launcher on Windows), said wherever Pompom says it is not set up
// yet, so the line always shows a way forward (rule 12; found with a Settings row that did not, 23
// November 2026). On a Mac the app is built with Apple's command-line tools, the usual reason it is
// missing, so the line names them first when they are not installed.
import { toolsPresent } from "../macapp/app.ts";
import { settingUp } from "../macapp/set-up.ts";
import { hereOf, namesFor } from "../platform/names.ts";
import { platform } from "../platform/platform.ts";

/** How long a "not installed" answer is kept: Settings asks on every load and every focus. */
export const TOOLS_ASKED_EVERY_MS = 60_000;

// Asking runs xcode-select, a process the server waits for (Claude review): a yes is kept for good
// (the tools are not taken away while Pompom runs), a no for a minute, so installing them shows soon.
let toolsHere = false;
let noUntil = 0;
function toolsKnown(now: number): boolean {
  if (toolsHere) return true;
  if (now < noUntil) return false;
  toolsHere = toolsPresent();
  if (!toolsHere) noUntil = now + TOOLS_ASKED_EVERY_MS;
  return toolsHere;
}

/**
 * The words of the one step, in this system's terms. `tools` says whether Apple's tools are here.
 * `to` is who reads them: on a Mac, Pompom's own page is never sent to the terminal (bug 3, 25
 * November 2026), while the terminal keeps its doctor.
 */
export function setUpStep(
  system: string = platform().system,
  tools: () => boolean = () => toolsKnown(Date.now()),
  to: "page" | "terminal" = "page",
): string {
  const terminal = namesFor(hereOf(system)).terminal;
  if (system !== "darwin") return `To set it up, run pompom doctor --fix in ${terminal}.`;
  if (to === "terminal")
    return tools()
      ? `To set it up, run pompom doctor --fix in ${terminal}.`
      : `To set it up, install Apple's command-line tools (run xcode-select --install in ${terminal}), then run pompom doctor --fix.`;
  // The server builds the app as it starts, and Desk's open button sets it up at once
  // (macapp/set-up.ts).
  if (settingUp()) return "Pompom is setting it up now; try again in a minute or two.";
  return tools()
    ? `To set it up, choose ${OPEN_ON_DESK}.`
    : `It needs Apple's free command-line tools: choose ${OPEN_ON_DESK}, and Pompom asks macOS to show their installer.`;
}

/** Desk's button that sets the app up, by its words. */
export const OPEN_ON_DESK = "Open a file or folder on this Mac… under Opened before on Desk";
