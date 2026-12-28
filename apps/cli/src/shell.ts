import { existsSync } from "node:fs";
import { isAbsolute, resolve, win32 } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  appPaths,
  installedOpenCode,
  isBundle,
  JobRoute,
  machineDir,
  openParts,
  PlainError,
  platform,
  refreshAppAfterUpdate,
  refreshLinuxDesktop,
  refreshWindowsHere,
  SERVICE_VARIABLE,
  type ShellPowers,
  shipped,
  takeListenSockets,
  withOpenParts,
} from "@pompom/core";
import { startServer } from "@pompom/server";
import { dockPreview } from "./dock-preview.ts";

/**
 * The installed command's stable path: the one it was started by (scripts/bundle/build.ts), taken
 * once. Started by a version's own folder in Homebrew's Cellar, Homebrew's `opt` link for it
 * instead, which leads to each new version in turn.
 */
const STARTED_AS = stablePath(process.env.POMPOM_STARTED_AS);
delete process.env.POMPOM_STARTED_AS;
/** Started by Windows' login service, which starts Pompom again after it stops (windows-run.ts). */
const BY_SERVICE = process.env[SERVICE_VARIABLE] === "1";
delete process.env[SERVICE_VARIABLE];
/** Installed on Windows: the install's `current` folder's own Node and code. */
const STABLE = isBundle ? platform().stableCommand(process.execPath) : null;

export function stablePath(started: string | undefined): string | undefined {
  // The install script's versions (Linux's pompom folder, the Mac's Pompom): its `current` link,
  // as Homebrew's opt link.
  const version = started && /^(.*\/[Pp]ompom)\/versions\/[^/]+\/(bin\/pompom)$/.exec(started);
  if (version) {
    const current = `${version[1]}/current/${version[2]}`;
    return existsSync(current) ? current : started;
  }
  const cellar = started && /^(.*)\/Cellar\/([^/]+)\/[^/]+\/(.+)$/.exec(started);
  if (!cellar) return started;
  const opt = `${cellar[1]}/opt/${cellar[2]}/${cellar[3]}`;
  return existsSync(opt) ? opt : started;
}

/** The built browser view: in the repository, or in the installed bundle. */
const WEB_ROOT = shipped("apps/web/dist");

/** What Return alone answers, shown as the install script shows it: [Y/n], [y/N], or the answer. */
function hint(fallback: string): string {
  if (fallback === "yes") return "[Y/n] ";
  if (fallback === "no") return "[y/N] ";
  return fallback === "" ? "" : `(Return for ${fallback}) `;
}

/**
 * Words broken between them, never inside, to fit a window `columns` wide (a terminal breaks
 * anywhere). A line to copy stays whole: set in by two spaces, with a quotation mark, an option, sudo or a path
 * (which may hold a space); pompom and its command stay together.
 * No width, no window: as it is.
 */
export function wrapWords(text: string, columns: number | undefined): string {
  if (!columns || columns < 20) return text;
  return text
    .split("\n")
    .flatMap((line) => {
      if (line.length <= columns || /^ {2}|"| --|(^| )sudo |(^| )(~?\/|[A-Za-z]:\\)/.test(line))
        return [line];
      const lines: string[] = [];
      let now = "";
      for (const word of line.split(/ +/)) {
        if (now === "") now = word;
        else if (/(^| )pompom$/.test(now) || now.length + 1 + word.length <= columns)
          now += ` ${word}`;
        else {
          lines.push(now);
          now = word;
        }
      }
      return [...lines, now];
    })
    .join("\n");
}

/**
 * Ask at the terminal, on standard error so the answer never mixes with a command's result. Null
 * when standard input is not a terminal. Ctrl-C or Ctrl-D stops, before anything asked about is done.
 */
export async function askTerminal(
  question: string,
  fallback: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  rl.on("SIGINT", () => {
    rl.close();
    process.stderr.write("\n");
    process.exit(130);
  });
  try {
    return await answered(
      () =>
        rl.question(
          `${wrapWords(`${question} ${hint(fallback)}`.trimEnd(), process.stderr.columns)} `,
          signal ? { signal } : {},
        ),
      fallback,
      signal,
    );
  } finally {
    rl.close();
  }
}

/** The answer to a question: null once the caller's limit passed, a stop on Ctrl-D. */
export async function answered(
  question: () => Promise<string>,
  fallback: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const answer = (await question()).trim();
    return answer === "" ? fallback : answer;
  } catch (error) {
    // The caller's limit passed: unanswered, as with no terminal.
    if (signal?.aborted) return null;
    // Input ended (Ctrl-D) before an answer: a stop, as Ctrl-C is.
    if ((error as Error).name === "AbortError") throw new PlainError("refused", "Stopped.");
    throw error;
  }
}

/** What the CLI can do that core cannot: start the server, open the browser, wait for Ctrl-C. */
export const SHELL: ShellPowers = {
  // The sockets the login service holds for Pompom, if it started this process (launcher.ts).
  startServer: (o) => {
    const listen = takeListenSockets(process.env);
    // Installed on a Mac: an update that changed the app's sources rebuilds it in the background,
    // signed with the same certificate, so macOS keeps its permissions (macapp/app.ts).
    // The Dock app's window copy waits for it, so it never starts from the old program.
    const appReady = isBundle ? refreshAppAfterUpdate() : undefined;
    // Installed on Linux: the desktop entry and icons written where missing or naming an older
    // command, so an install that only updates gets Open With too (step 4, part 3).
    if (isBundle) void refreshLinuxDesktop();
    // Installed on Windows: the Markdown file type, launcher and Start menu shortcut (part 4).
    if (isBundle) void refreshWindowsHere();
    // One way to the Dock app's window copy, for the server and Open's parts alike (2.3).
    const jobRoute = new JobRoute();
    const preview = dockPreview({ log: o.log });
    return startServer(
      withOpenParts(
        {
          ...o,
          jobRoute,
          // Its login service starts it again after an error: held sockets (macOS, Linux) or Windows' keeper.
          byService: listen.port !== undefined || BY_SERVICE,
          webRoot: WEB_ROOT,
          // Installed, an update may delete this version's files while it runs.
          webInMemory: isBundle,
          name: "pompom.localhost",
          listen,
          // The Dock app's window copy is Open's program in the app on this Mac (docs/dock-step2-plan.md,
          // 2.2). The source checkout's preview alone can stand in for the two constants.
          ...(platform().system === "darwin"
            ? {
                // Pompom Capture, holding the key for capturing the screen (capture-step5-plan, C.2).
                screenCapture: {
                  program: appPaths().disclaim,
                  dir: appPaths().screenCaptures,
                  ...(appReady ? { appReady } : {}),
                },
                windowCopy: {
                  program: appPaths().open,
                  machine: machineDir(),
                  // A copy from before an update is told apart by its code's hash (6.2).
                  installedCode: () => installedOpenCode(),
                  ...(appReady ? { appReady } : {}),
                },
              }
            : {}),
          ...(preview ? { windowBuilt: true, webkitGatePassed: true } : {}),
          // Installed, a new version is noticed; started by the login service, which holds the port and
          // starts Pompom again, it is moved to when safe.
          ...(isBundle && (STABLE?.[0] ?? STARTED_AS)
            ? {
                update: {
                  program: (STABLE?.[0] ?? STARTED_AS) as string,
                  restart: listen.port !== undefined || BY_SERVICE,
                },
              }
            : {}),
        },
        // Open's panel, its default-app jobs and the check of who sent a Finder request, found once
        // the Pompom app is built on this Mac, even after this server started (macapp/open.ts); the
        // panel and the default app's jobs go to the window copy while it is attached (2.3).
        undefined,
        undefined,
        (paths) => openParts(paths, jobRoute),
      ),
    );
  },
  // Installed: the path the command was started by, which the package manager keeps across
  // versions (Homebrew's bin link), never this version's own folder. While developing: this same
  // program again, with absolute paths: Node, its loader flags, and the CLI's own file.
  selfCommand: () =>
    STABLE
      ? STABLE
      : isBundle && STARTED_AS
        ? [STARTED_AS]
        : [
            process.execPath,
            ...process.execArgv.map((a) =>
              a.startsWith("--") || a.startsWith("file:") || isAbsolute(a) ? a : resolve(a),
            ),
            resolve(process.argv[1] as string),
          ],
  // The stable `current` path is resolved by the login service alone: an MCP client gets the
  // running version's own Node and code.
  ...(STABLE
    ? {
        externalCommand: () => [
          process.execPath,
          win32.join(win32.dirname(process.execPath), "..", "lib", "main.js"),
        ],
      }
    : {}),
  untilStopped: () =>
    new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
      // Ctrl-Break in a Windows console.
      process.once("SIGBREAK", resolve);
    }),
};
