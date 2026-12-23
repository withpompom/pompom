// The macOS side of the platform layer: the Keychain, launchd, Finder, Notification Centre through
// AppleScript, and git from Apple's developer tools. This is what Pompom always did on a Mac.
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Keychain } from "../secrets/keychain.ts";
import {
  definedPort,
  definedProgram,
  installedVaults,
  installService,
  refreshMacKeeper,
  removeService,
  restartService,
  serviceStatus,
  startService,
} from "../service/launchd.ts";
import { appSettingsFor } from "./app-paths.ts";
import { browsersOn } from "./browsers.ts";
import { macMachineDir } from "./machine-dir.ts";
import { APP_NAME } from "./name.ts";
import { macTrust } from "./trust.ts";
import { overSsh, type Platform } from "./types.ts";

const SCRIPT = [
  "on run argv",
  "display notification (item 2 of argv) with title (item 1 of argv)",
  "end run",
];

/**
 * The exact program and arguments for one notification (decision 15): a fixed AppleScript that
 * takes the title and the text as data, run without a shell, so no text can become part of a
 * script. Tests check them; nothing builds a script.
 */
export function osascriptArgs(title: string, body: string): [string, string[]] {
  return ["/usr/bin/osascript", [...SCRIPT.flatMap((l) => ["-e", l]), title, body]];
}

let found: string | undefined;

/**
 * The system's git. On a Mac, /usr/bin/git is a stand-in that asks `xcrun` for the real program on
 * every call, which triples the cost of each one; the real program is found once, the same way,
 * and used only if it is inside Apple's own developer tools.
 */
function appleGit(): string {
  if (found) return found;
  found = "/usr/bin/git";
  try {
    const real = execFileSync("/usr/bin/xcrun", ["--find", "git"], {
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir() },
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (
      /^(\/Library\/Developer\/CommandLineTools|\/Applications\/Xcode[^/]*\.app\/Contents\/Developer)\/usr\/bin\/git$/.test(
        real,
      ) &&
      existsSync(real)
    )
      found = real;
  } catch {
    // The stand-in still works, only more slowly.
  }
  return found;
}

/** Launch Services' answer for a web address: the browser set as default in System Settings. */
const DEFAULT_BROWSER_SCRIPT = `ObjC.import("AppKit");
const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://pompom.localhost/"));
app.isNil() ? "" : app.path.js`;

/** The default browser's app on this Mac, or null when it cannot be told (then `open` decides). */
export function defaultBrowserApp(): string | null {
  // Under the test runner nothing of the system's runs: the page goes to `open` as it is.
  if (process.env.VITEST) return null;
  try {
    const out = execFileSync(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", DEFAULT_BROWSER_SCRIPT],
      {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    return /^\/.+\.app$/.test(out) && existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

export const macos: Platform = {
  system: "darwin",
  appSettings: (app, home, env) => appSettingsFor("darwin", app, home, env),
  installedMcpCommand: (home, env) => [
    join(macos.machineDir(home, env), "current", "bin", "pompom"),
  ],
  machineDir: (home) => macMachineDir(home),
  socketPath: (dir, key) => join(dir, "run", `${key}.sock`),
  cliOverLoopback: false,
  syncedFolders: () => [
    { folder: join("Library", "Mobile Documents"), by: "iCloud Drive" },
    { folder: join("Library", "CloudStorage"), by: "a cloud storage app" },
    { folder: "Dropbox", by: "Dropbox" },
    { folder: "Google Drive", by: "Google Drive" },
    { folder: "OneDrive", by: "OneDrive" },
    { folder: "Desktop", by: "iCloud Drive", when: "Desktop and Documents Folders is on" },
    { folder: "Documents", by: "iCloud Drive", when: "Desktop and Documents Folders is on" },
  ],
  hasDesktop: (env) => !overSsh(env),
  secrets: (forTests) => new Keychain(forTests === undefined ? {} : { keychain: forTests }),
  service: {
    status: (o) => serviceStatus(o),
    // The launcher inside the Pompom app (loaded only here, so other systems never load it).
    install: async (o) =>
      installService({ launcher: (await import("../macapp/app.ts")).appLauncher, ...o }),
    remove: (o) => removeService(o),
    start: (o) => startService(o),
    restart: (o) => restartService(o),
    refreshKeeper: (o) => refreshMacKeeper(o),
    vaults: (o) => installedVaults(o),
    definedPort: (o) => definedPort(o),
    definedProgram: (o) => definedProgram(o),
  },
  trust: macTrust,
  chooseSource: (choice) =>
    new Promise((resolve, reject) => {
      // Test runs and the screenshot script stand in for the system's dialog; one they did not
      // stand in for is refused, never shown on the Mac's screen (1 November 2026: a screenshot
      // run's chooser appeared in front of the user).
      if (process.env.VITEST || process.env.POMPOM_NO_DIALOGS === "1")
        return reject(
          new Error("The system's dialogs are off in this run: never the system's own here."),
        );
      const { kind, prompt } = choice;
      // The prompt goes as an argument, never into the script's text.
      const script =
        kind === "folder"
          ? "on run argv\nPOSIX path of (choose folder with prompt (item 1 of argv))\nend run"
          : kind === "zip"
            ? 'on run argv\nPOSIX path of (choose file with prompt (item 1 of argv) of type {"public.zip-archive"})\nend run'
            : // The kinds of file follow the prompt as arguments too, never in the script's text.
              "on run argv\nPOSIX path of (choose file with prompt (item 1 of argv) of type (items 2 thru -1 of argv))\nend run";
      execFile(
        "/usr/bin/osascript",
        ["-e", script, prompt, ...(choice.kind === "file" ? choice.extensions : [])],
        { timeout: 10 * 60_000 },
        (error, out, err) => {
          // Cancelled: osascript says so with error -128.
          if (error) return /-128/.test(String(err)) ? resolve(null) : reject(error);
          const path = String(out).trim();
          resolve(path ? path.replace(/\/$/, "") : null);
        },
      );
    }),
  // `open <folder>` would launch a .app, .pkg or .workflow folder; -R only shows it in Finder.
  stableCommand: () => null,
  reveal: (real) => ["open", ["-R", real]],
  open: (file, browser) => {
    if (browser) return [browser.program, [...browser.args, file]];
    const app = defaultBrowserApp();
    return app ? ["/usr/bin/open", ["-a", app, file]] : ["/usr/bin/open", [file]];
  },
  browsers: () => browsersOn("darwin"),
  othersAllowed: (path) => allowedByAccessList(path, userInfo().username),
  othersMayChange: (path) => allowedByAccessList(path, userInfo().username, true),
  watchEachFolder: false,
  watchStartsDeaf: true,
  folderChangeIsNoise: false,
  secretsName: "the Keychain",
  executableBits: true,
  flushesFolders: true,
  heldCodes: [],
  watchLimit: () => null,
  notify(title, body) {
    const [program, args] = osascriptArgs(title, body);
    return new Promise((resolve, reject) => {
      execFile(program, args, { timeout: 10_000, windowsHide: true }, (error) =>
        error ? reject(new Error("The notification could not be shown.")) : resolve(),
      );
    });
  },
  git: {
    program: appleGit,
    nullFile: "/dev/null",
    nullInCache: false,
    settings: [],
    env: () => ({}),
    install: "xcode-select --install",
  },
};

/**
 * Who a file's access list lets in besides `me`, as `ls -lde` shows it (` 0: group:staff allow
 * read`), or null. Entries that deny are no access. With `change`, only entries that let someone
 * change the folder's entries or its access count: reading, listing and searching do not.
 */
export function allowedByAccessList(path: string, me: string, change = false): string | null {
  const out = execFileSync("/bin/ls", ["-lde", path], { encoding: "utf8", timeout: 10_000 });
  return parseAccessList(out, me, change);
}

/**
 * The rights in a Mac access list that change a folder or file: what is in it (adding, removing,
 * renaming), its contents, its attributes, its access list or its owner.
 */
const CHANGES = new Set([
  "write",
  "append",
  "add_file",
  "add_subdirectory",
  "delete",
  "delete_child",
  "writeattr",
  "writeextattr",
  "writesecurity",
  "chown",
]);

export function parseAccessList(listing: string, me: string, change = false): string | null {
  for (const line of listing.split("\n").slice(1)) {
    // The name may hold spaces (group:Domain Users), and `ls` does not escape them (Codex).
    const m = /^\s*\d+: (.+?) (?:inherited )?allow (\S*)/.exec(line);
    if (!m || m[1] === `user:${me}`) continue;
    // A right not known is taken as one that changes something.
    if (!change || (m[2] ?? "").split(",").some((r) => CHANGES.has(r) || !KNOWN.has(r)))
      return m[1] as string;
  }
  return null;
}

/** Rights that only read, and the flags that say how an entry is inherited. */
const KNOWN = new Set([
  ...CHANGES,
  "read",
  "execute",
  "list",
  "search",
  "readattr",
  "readextattr",
  "readsecurity",
  "file_inherit",
  "directory_inherit",
  "limit_inherit",
  "only_inherit",
]);
