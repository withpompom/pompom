// The system's own file dialog for a Markdown file or a folder, off a Mac
// (docs/markdown-reader-step4-plan.md, part 2, "The dialog"): its arguments for zenity and kdialog,
// the environment it is shown with, and how its answer is read.
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { plainText } from "./dialog-text.ts";
import { SCREEN_VARIABLES } from "./screen-env.ts";
import type { MarkdownChoice } from "./types.ts";

/** The words on the rows where no dialog can be shown. */
export const NO_FILE_DIALOG =
  "Pompom cannot show a file dialog here. In a terminal: pompom open <file or folder>.";

/** What a Linux dialog is given of an environment: the screen's, the desktop's name, the locale. */
const DIALOG_VARIABLES = [...SCREEN_VARIABLES, "XDG_CURRENT_DESKTOP", "LANG", "LC_ALL"] as const;

/** A value as systemd prints it unquoted, and short: anything else is left out, never unpicked. */
const PLAIN_VALUE = /^[A-Za-z0-9_.:/=,@+-]{1,256}$/;

/** What `dialogEnv` asks of the disk: whose a path is, undefined where nothing is there. */
export interface ScreenProbe {
  uid: number;
  ownerOf(path: string): number | undefined;
}

const realProbe = (): ScreenProbe => ({
  uid: process.getuid?.() ?? -1,
  ownerOf: (path) => {
    try {
      return statSync(path).uid;
    } catch {
      return undefined;
    }
  },
});

/** Only this computer's own X server (`:0`, `:1.0`): a `host:0` would show the dialog elsewhere. */
const LOCAL_DISPLAY = /^:(\d{1,4})(?:\.\d{1,4})?$/;

/**
 * The environment a Linux file dialog is shown with. A server started by its login service
 * (systemd's `INVOCATION_ID`) may have started before the desktop, so the screen's variables are
 * read from the user manager as it is now, at each dialog; a server started at a terminal uses its
 * own. Only those, with the server's own `PATH` and `HOME`, are passed: never from whoever asks.
 * From the user manager, a screen is taken only while it is there and this person's (Codex
 * review): the runtime folder and the Wayland socket owned by them, the X server's socket present;
 * a stale or another's is left out, and with no screen left no dialog is shown.
 */
export function dialogEnv(
  own: NodeJS.ProcessEnv,
  read: () => string,
  probe: ScreenProbe = realProbe(),
): NodeJS.ProcessEnv {
  const source: NodeJS.ProcessEnv = {};
  const manager = Boolean(own.INVOCATION_ID);
  if (manager)
    for (const line of read().split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) source[line.slice(0, eq)] = line.slice(eq + 1);
    }
  else Object.assign(source, own);
  const env: NodeJS.ProcessEnv = {};
  if (own.PATH) env.PATH = own.PATH;
  if (own.HOME) env.HOME = own.HOME;
  // Over SSH a dialog would not reach the user, whatever the user manager says.
  for (const k of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) if (own[k]) env[k] = own[k];
  for (const k of DIALOG_VARIABLES) {
    const v = source[k];
    if (v !== undefined && PLAIN_VALUE.test(v)) env[k] = v;
  }
  if (env.DISPLAY !== undefined && !LOCAL_DISPLAY.test(env.DISPLAY)) delete env.DISPLAY;
  if (manager) {
    const mine = (path: string) => probe.ownerOf(path) === probe.uid;
    const runtime = env.XDG_RUNTIME_DIR;
    if (runtime !== undefined && !(isAbsolute(runtime) && mine(runtime))) {
      // Another's or gone: nothing that lives in it is used either.
      delete env.XDG_RUNTIME_DIR;
      delete env.DBUS_SESSION_BUS_ADDRESS;
    }
    const wayland = env.WAYLAND_DISPLAY;
    if (wayland !== undefined) {
      const socket = isAbsolute(wayland)
        ? wayland
        : env.XDG_RUNTIME_DIR !== undefined && !wayland.includes("/")
          ? join(env.XDG_RUNTIME_DIR, wayland)
          : undefined;
      if (socket === undefined || !mine(socket)) delete env.WAYLAND_DISPLAY;
    }
    // An authority file named but not this person's: their X server is not reached by any other
    // (Codex recheck); with none named, X reads ~/.Xauthority as usual.
    if (env.XAUTHORITY !== undefined && !mine(env.XAUTHORITY)) {
      delete env.XAUTHORITY;
      delete env.DISPLAY;
    }
    const x = env.DISPLAY !== undefined ? LOCAL_DISPLAY.exec(env.DISPLAY) : null;
    if (x && probe.ownerOf(`/tmp/.X11-unix/X${x[1]}`) === undefined) delete env.DISPLAY;
  }
  return env;
}

/** The Markdown filter, in zenity's and kdialog's own forms. */
/** As opened/default-app.ts names them; kept here so the platform layer imports no Pompom module. */
const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd"];
const GLOBS = MARKDOWN_EXTENSIONS.map((e) => `*.${e}`).join(" ");

/**
 * The program and arguments for the dialog: kdialog on KDE, zenity elsewhere, either where only
 * one is there; null where neither is. Each value is one argument, never part of a command line.
 */
export function markdownDialogArgs(
  o: MarkdownChoice,
  found: { zenity: string | null; kdialog: string | null },
  desktop: string,
  home: string,
): [string, string[]] | null {
  const title = plainText(o.message);
  const at = o.at ?? home;
  const zenity = (): [string, string[]] | null =>
    found.zenity
      ? [
          found.zenity,
          [
            "--file-selection",
            `--title=${title}`,
            // A folder named with a final slash: zenity starts inside it.
            `--filename=${at.endsWith("/") ? at : `${at}/`}`,
            ...(o.kind === "folder" ? ["--directory"] : [`--file-filter=Markdown | ${GLOBS}`]),
          ],
        ]
      : null;
  const kdialog = (): [string, string[]] | null =>
    found.kdialog
      ? [
          found.kdialog,
          o.kind === "folder"
            ? ["--title", title, "--getexistingdirectory", at]
            : ["--title", title, "--getopenfilename", at, `${GLOBS}|Markdown`],
        ]
      : null;
  return /KDE/i.test(desktop) ? (kdialog() ?? zenity()) : (zenity() ?? kdialog());
}

/**
 * A dialog's answer read as one path: the whole of its output less one final line break, never
 * split. Undefined for nothing chosen; null for an answer that is not one full path (another line
 * break, a control character, or a relative path), which is refused.
 */
export function oneAnswer(out: string, isFull: (p: string) => boolean): string | undefined | null {
  const path = out.endsWith("\r\n")
    ? out.slice(0, -2)
    : out.endsWith("\n")
      ? out.slice(0, -1)
      : out;
  if (path === "") return undefined;
  if (/[\p{Cc}\u2028\u2029]/u.test(path) || !isFull(path)) return null;
  return path;
}
