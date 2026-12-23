// The Linux side of the platform layer (release plan, stage 4): XDG folders, the Secret Service
// through libsecret's D-Bus interface, a systemd user service with a socket unit holding the port,
// notifications through the desktop's notification service, and the desktop's own dialog (zenity
// or kdialog) for choosing a notebook. docs/linux-build.md says what was chosen and why.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { providerKeyFromEnvironment, SecretService } from "../secrets/secret-service.ts";
import {
  definedPort,
  installedVaults,
  installService,
  refreshKeeper,
  removeService,
  restartService,
  serviceStatus,
  startService,
} from "../service/systemd.ts";
import { appSettingsFor } from "./app-paths.ts";
import { browsersOn } from "./browsers.ts";
import { errorDialogArgs } from "./dialog-text.ts";
import { linuxMachineDir } from "./machine-dir.ts";
import { dialogEnv, markdownDialogArgs, oneAnswer } from "./markdown-dialog.ts";
import { APP_NAME } from "./name.ts";
import { userManagerEnv } from "./screen-env.ts";
import { linuxTrust } from "./trust.ts";
import {
  type MarkdownChoice,
  NoDialog,
  overSsh,
  type Platform,
  type SourceChoice,
} from "./types.ts";

/**
 * Where a system program is looked for: fixed places only, never a variable, so nothing in the
 * environment can choose which program Pompom runs. Tests give their own folders.
 */
export const PROGRAM_DIRS = ["/usr/bin", "/bin", "/usr/local/bin"];

/** The first of these folders holding the program, or null. */
export function findProgram(name: string, dirs = PROGRAM_DIRS): string | null {
  for (const d of dirs) if (existsSync(join(d, name))) return join(d, name);
  return null;
}

/** Under the test runner, the system's own programs are never run: a test gives its own folder. */
function ownPrograms(dirs: string[] | undefined): void {
  if (process.env.VITEST && !dirs)
    throw new Error("Tests must give their own programs, never the system's.");
}

/**
 * The user's applications folder's `mimeinfo.cache` rebuilt by desktop-file-utils' own
 * `update-desktop-database`, found in the fixed folders, so GLib's Open With sees Pompom's entry
 * (markdown-reader-step4-plan, part 3). In the background, never waited for; without the program,
 * nothing (the default app does not need the cache). `folder` is a full path, never an option.
 */
export function updateDesktopCache(folder: string, dirs?: string[]): void {
  ownPrograms(dirs);
  const program = findProgram("update-desktop-database", dirs);
  if (!program || !folder.startsWith("/")) return;
  execFile(program, [folder], { timeout: 10_000 }, () => {});
}

/**
 * The exact program and arguments for one notification: `notify-send`, run without a shell, the
 * title and text after `--` so neither can be read as an option. What is shown has passed the
 * boundary (rule 8), as on the Mac.
 */
export function notifySendArgs(program: string, title: string, body: string): [string, string[]] {
  return [program, [`--app-name=${APP_NAME}`, "--", title, body]];
}

/** What notify-send says when nothing on this session can show a notification. */
const NO_SERVICE = /ServiceUnknown|not provided by any|Cannot autolaunch|Could not connect/i;

/**
 * Show a notification. Where this session has no notification service (a server, SSH), there is
 * nothing to show it on: Pompom's tabs have it already, so that is not an error, or the check
 * would try again for ever.
 */
export async function notifyLinux(
  title: string,
  body: string,
  o: { dirs?: string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  ownPrograms(o.dirs);
  const env = o.env ?? process.env;
  const program = findProgram("notify-send", o.dirs);
  if (!program || !(env.DBUS_SESSION_BUS_ADDRESS || env.XDG_RUNTIME_DIR)) return;
  const [file, args] = notifySendArgs(program, title, body);
  await new Promise<void>((resolve, reject) => {
    // Its output is never logged: it could echo the text.
    execFile(file, args, { timeout: 10_000, env }, (error, _out, err) => {
      if (!error || NO_SERVICE.test(String(err))) return resolve();
      reject(new Error("The notification could not be shown."));
    });
  });
}

/**
 * The program and arguments for the desktop's own dialog: kdialog on KDE, zenity elsewhere, either
 * where only one is there. The prompt is one argument, never part of a command line.
 */
/** A file dialog's filter, in each program's own form. */
function filter(o: SourceChoice): { zenity: string; kdialog: string } {
  const [label, exts] = o.kind === "file" ? [o.label, o.extensions] : ["Zip", ["zip"]];
  const globs = exts.map((e) => `*.${e}`).join(" ");
  return { zenity: `${label} | ${globs}`, kdialog: `${globs}|${label}` };
}

export function dialogArgs(
  o: SourceChoice,
  found: { zenity: string | null; kdialog: string | null },
  desktop = "",
  home = homedir(),
): [string, string[]] | null {
  const zenity = (): [string, string[]] | null =>
    found.zenity
      ? [
          found.zenity,
          o.kind === "folder"
            ? ["--file-selection", "--directory", `--title=${o.prompt}`]
            : ["--file-selection", `--title=${o.prompt}`, `--file-filter=${filter(o).zenity}`],
        ]
      : null;
  const kdialog = (): [string, string[]] | null =>
    found.kdialog
      ? [
          found.kdialog,
          o.kind === "folder"
            ? ["--title", o.prompt, "--getexistingdirectory", home]
            : ["--title", o.prompt, "--getopenfilename", home, filter(o).kdialog],
        ]
      : null;
  return /KDE/i.test(desktop) ? (kdialog() ?? zenity()) : (zenity() ?? kdialog());
}

/** Said when no dialog can be shown here. */
export const NO_DIALOG =
  "This computer has no dialog for choosing a folder here (zenity or kdialog, on a screen of its own). In a terminal, give the notebook's path instead: pompom import <folder or .zip>.";

export async function chooseLinux(
  o: SourceChoice,
  x: { dirs?: string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<string | null> {
  ownPrograms(x.dirs);
  const env = x.env ?? process.env;
  const command = hasDesktop(env)
    ? dialogArgs(
        o,
        { zenity: findProgram("zenity", x.dirs), kdialog: findProgram("kdialog", x.dirs) },
        env.XDG_CURRENT_DESKTOP ?? "",
      )
    : null;
  if (!command) throw new CommandError("usage", NO_DIALOG);
  const [program, args] = command;
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: 10 * 60_000, env }, (error, out) => {
      // Cancelled: both say so by ending with 1.
      if (error) return (error as { code?: number }).code === 1 ? resolve(null) : reject(error);
      const path = String(out).replace(/\n$/, "");
      resolve(path ? path.replace(/(.)\/$/, "$1") : null);
    });
  });
}

/**
 * The desktop's own error dialog (zenity or kdialog), for a launch from the file manager. False
 * when none can be shown: no program for it, or no screen to show it on.
 */
export async function showErrorLinux(
  text: string,
  x: { dirs?: string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  ownPrograms(x.dirs);
  const env = x.env ?? process.env;
  if (!hasDesktop(env)) return false;
  const command = errorDialogArgs(
    text,
    { zenity: findProgram("zenity", x.dirs), kdialog: findProgram("kdialog", x.dirs) },
    env.XDG_CURRENT_DESKTOP ?? "",
  );
  if (!command) return false;
  const [program, args] = command;
  return new Promise((resolve) => {
    // Closing it is the answer: both end with 0 or 1 then. Anything else was not shown.
    execFile(program, args, { timeout: 10 * 60_000, env }, (error) =>
      resolve(!error || (error as { code?: unknown }).code === 1),
    );
  });
}

/**
 * The desktop's own file dialog for a Markdown file or a folder, shown by the server for the user's own
 * act, with the screen's variables as they are now (dialogEnv). The path chosen, undefined if
 * cancelled; NoDialog where none can be shown; refused for an answer that is not one full path.
 */
export async function chooseMarkdownLinux(
  o: MarkdownChoice,
  x: { dirs?: string[]; env?: NodeJS.ProcessEnv; read?: () => string; home?: string } = {},
): Promise<string | undefined> {
  ownPrograms(x.dirs);
  const env = dialogEnv(x.env ?? process.env, x.read ?? userManagerEnv);
  if (!hasDesktop(env)) throw new NoDialog("No screen to show a dialog on.");
  const command = markdownDialogArgs(
    o,
    { zenity: findProgram("zenity", x.dirs), kdialog: findProgram("kdialog", x.dirs) },
    env.XDG_CURRENT_DESKTOP ?? "",
    x.home ?? homedir(),
  );
  if (!command) throw new NoDialog("Neither zenity nor kdialog is here.");
  const [program, args] = command;
  const out = await new Promise<string | undefined>((resolve, reject) => {
    execFile(program, args, { timeout: 60 * 60_000, env }, (error, stdout) => {
      // Cancelled: both say so by ending with 1.
      if (error)
        return (error as { code?: number }).code === 1 ? resolve(undefined) : reject(error);
      resolve(String(stdout));
    });
  });
  if (out === undefined) return undefined;
  const path = oneAnswer(out, (p) => p.startsWith("/"));
  if (path === null)
    throw new CommandError("refused", "The dialog's answer was not one full path.");
  return path === undefined ? undefined : path.replace(/(.)\/$/, "$1");
}

/** A screen of its own, and not WSL, whose browser is Windows' (stage 4 looks at that). */
function hasDesktop(env: NodeJS.ProcessEnv): boolean {
  return !overSsh(env) && !!(env.DISPLAY || env.WAYLAND_DISPLAY) && !env.WSL_DISTRO_NAME;
}

/** git from the system's packages first, then a few other trusted places; never from a variable. */
export const GIT_DIRS = ["/usr/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"];

export const linux: Platform = {
  system: "linux",
  appSettings: (app, home, env) => appSettingsFor("linux", app, home, env),
  installedMcpCommand: (home, env) => [
    join(linux.machineDir(home, env), "current", "bin", "pompom"),
  ],
  machineDir: (home, env) => linuxMachineDir(home, env),
  socketPath: (dir, key) => join(dir, "run", `${key}.sock`),
  cliOverLoopback: false,
  syncedFolders: () => [
    { folder: "Dropbox", by: "Dropbox" },
    { folder: "Google Drive", by: "Google Drive" },
    { folder: "OneDrive", by: "OneDrive" },
    { folder: "pCloudDrive", by: "pCloud" },
    { folder: "Nextcloud", by: "Nextcloud" },
  ],
  chooseSource: (o) => chooseLinux(o),
  showError: (text) => showErrorLinux(text),
  chooseMarkdown: (o) => chooseMarkdownLinux(o),
  hasDesktop,
  secrets: (_forTests, o) =>
    new SecretService({ providerKey: providerKeyFromEnvironment, background: !!o?.background }),
  service: {
    status: (o) => serviceStatus(o),
    install: (o) => installService(o),
    remove: (o) => removeService(o),
    start: (o) => startService(o),
    restart: (o) => restartService(o),
    refreshKeeper: (o) => refreshKeeper(o),
    vaults: (o) => installedVaults(o),
    definedPort: (o) => definedPort(o),
  },
  trust: linuxTrust,
  stableCommand: () => null,
  reveal: (real, isDir) => ["xdg-open", [isDir ? real : dirname(real)]],
  // xdg-open gives a page to the app set for web pages, which setting the default browser sets.
  open: (file, browser) =>
    browser ? [browser.program, [...browser.args, file]] : ["xdg-open", [file]],
  browsers: () => browsersOn("linux"),
  // The group bits are an access list's mask, so closing them closes its entries too. A folder
  // above Pompom's that its group can change is accepted only with no list at all (own-group.ts).
  othersAllowed: () => null,
  othersMayChange: () => null,
  watchEachFolder: true,
  watchStartsDeaf: false,
  folderChangeIsNoise: false,
  secretsName: "the keyring",
  executableBits: true,
  flushesFolders: true,
  heldCodes: [],
  watchLimit: () => {
    try {
      const n = Number(readFileSync("/proc/sys/fs/inotify/max_user_watches", "utf8").trim());
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  },
  notify: (title, body) => notifyLinux(title, body),
  git: {
    program: () => findProgram("git", GIT_DIRS) ?? "/usr/bin/git",
    nullFile: "/dev/null",
    nullInCache: false,
    settings: [],
    env: () => ({}),
    install:
      "sudo apt install git on Ubuntu (on 22.04, from git's own PPA: sudo add-apt-repository ppa:git-core/ppa first), sudo dnf install git on Fedora",
  },
};
