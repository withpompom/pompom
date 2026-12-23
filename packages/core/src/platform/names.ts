// One set of names per system (docs/markdown-reader-step4-plan.md, part 5): what Pompom calls the
// computer's own parts in its words, so Settings, the opened file's lines, the command bar and the
// terminal say the same thing on each system. Pure: the web app reads it too, by the browser's
// platform (the browser and the server are on the same computer).

/** The three systems, as Pompom's words tell them apart. */
export type Here = "mac" | "linux" | "windows";

/** By Node's name for the system. */
export const hereOf = (system: string): Here =>
  system === "darwin" ? "mac" : system === "win32" ? "windows" : "linux";

/** By the browser's `navigator.platform` ("MacIntel", "Win32", "Linux x86_64"). */
export const hereFromBrowser = (platform: string): Here =>
  /Mac|iPhone|iPad/.test(platform) ? "mac" : /Win/.test(platform) ? "windows" : "linux";

export interface SystemNames {
  here: Here;
  /** The file manager in a sentence: "Finder", "your file manager", "File Explorer". */
  fileManager: string;
  /**
   * Show a file there, one wording per system (2 November 2026): on Linux "folder", true of every
   * desktop's file manager (Files, Dolphin, Thunar), not "Files", which only GNOME's is called.
   */
  showIn: string;
  /** How to choose the app for Markdown files by hand, to follow "To choose another, ". */
  chooseApp: string;
  /** The terminal, in a sentence. */
  terminal: string;
  /** The command bar's row for opening a file, as a sentence names it. */
  openRow: string;
  /** The key held for shortcuts. */
  mod: "Cmd" | "Ctrl";
  /** Where an installed app is opened from, in a sentence. */
  appsPlace: string;
}

const NAMES: Record<Here, SystemNames> = {
  mac: {
    here: "mac",
    fileManager: "Finder",
    showIn: "Show in Finder",
    chooseApp: "use Get Info on a Markdown file in Finder",
    terminal: "Terminal",
    openRow: "Open a file or folder…",
    mod: "Cmd",
    appsPlace: "Spotlight or your Applications folder",
  },
  linux: {
    here: "linux",
    fileManager: "your file manager",
    showIn: "Show in folder",
    chooseApp: "use Open With on a Markdown file in your file manager",
    terminal: "a terminal",
    openRow: "Open a file…",
    mod: "Ctrl",
    appsPlace: "your applications",
  },
  windows: {
    here: "windows",
    fileManager: "File Explorer",
    showIn: "Show in File Explorer",
    chooseApp: "choose it in Windows' Settings, under Default apps",
    terminal: "a terminal",
    openRow: "Open a file…",
    mod: "Ctrl",
    appsPlace: "the Start menu",
  },
};

export const namesFor = (here: Here): SystemNames => NAMES[here];

/**
 * What is said once Windows has been asked for its Settings, the only place a default app is chosen
 * there. It never says Settings is open, since Windows taking the request does not show that the
 * window came, and it gives the way there by hand (11 December 2026).
 */
export const openingWindowsSettings = (choose: "Pompom" | "another app"): string =>
  `Opening Windows Settings: choose ${choose} for Markdown files there. It may open behind this window, so check the taskbar. If it isn't there, open Settings, then Apps, then Default apps.`;

/** What is said when Windows is known not to have taken the request. */
export const NO_WINDOWS_SETTINGS =
  "Pompom could not open Windows Settings. Open Settings, then Apps, then Default apps, and choose the app for Markdown files there.";
