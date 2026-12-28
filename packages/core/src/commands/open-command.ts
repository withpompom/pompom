import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { localNameFirst } from "../https/local-name.ts";
import { moveToHttps } from "../https/move.ts";
import { httpsTraces } from "../https/state.ts";
import { moveOptionsFor, serverHttps } from "../https/terminal.ts";
import { type KeyWait, keyWaitWords } from "../https/waiting.ts";
import { otherProgramMessage } from "../opened/choose.ts";
import { grantById, isGrantId } from "../opened/grants.ts";
import { isThere, openPath, ownPlaces, vaultIdOf } from "../opened/open.ts";
import {
  type GrantedBy,
  inPackage,
  isGuarded,
  PACKAGE_REFUSED,
  type PlaceReason,
  placeFor,
} from "../opened/places.ts";
import type { Landing, Place } from "../opened/show.ts";
import {
  BROWSER_NAMES,
  type BrowserFound,
  type BrowserName,
  browserNamed,
} from "../platform/browsers.ts";
import { damagedWords, lastDamagedStart } from "../platform/damaged-database.ts";
import { plainName } from "../platform/dialog-text.ts";
import { openSignInPage, type Spawner } from "../platform/open-sign-in.ts";
import { platform } from "../platform/platform.ts";
import { recordedPortTaken, takenWords } from "../service/port.ts";
import { type LockWaiting, lockHolder } from "../write/lock.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { openedLine, openedResult, openedRow } from "./opened-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";
import { askServer, processExists, recordedServer, type ServerRecord } from "./server-file.ts";
import { landingOf, showNow } from "./show-command.ts";

/** Open's paths in one request, at most (docs/markdown-reader-step3-plan.md, section 4). */
const MOST_PATHS = 50;
/** The most paths a file manager's launch may name; past the first 50, they are counted, not opened. */
const MOST_LAUNCHED = 10_000;

export const open = defineCommand({
  name: "open",
  noNoteData: true,
  summary: "Open Pompom in the browser",
  input: z.object({
    path: z
      .string()
      .optional()
      .describe("A Markdown file or folder outside the vault, opened where it is"),
    in: z
      .string()
      .optional()
      .describe(
        `The browser to open it in, by name (${BROWSER_NAMES.join(", ")}); without it, the default browser`,
      ),
    from: z
      .enum(["finder", "other"])
      .optional()
      .describe("For Pompom's Open app only: who sent the files"),
    paths: z
      .array(z.string().max(4096))
      .max(MOST_LAUNCHED)
      .optional()
      .describe("For Pompom's Open app, or with --launched: the files sent together"),
    more: z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .optional()
      .describe("For Pompom's Open app only: how many more files it was given than it sent"),
    launched: z
      .boolean()
      .optional()
      .describe(
        "Started by the system's file manager or menu, with no terminal (Linux and Windows): each word a path, and errors said in a dialog",
      ),
    today: z.boolean().optional().describe("Open Today"),
    new: z.boolean().optional().describe("Open a new note, made only once you type in it"),
    grant: z
      .string()
      .refine(isGrantId, { message: "not a grant's id" })
      .optional()
      .describe("For Pompom's own Dock menu only: a file opened before, by its grant's id"),
  }),
  output: z.object({
    url: z.string().optional(),
    browser: z.string().optional(),
    /** The browser was named with --in: only then do the words name it (11 November 2026). */
    named: z.literal(true).optional(),
    opened: openedResult.optional(),
    /** Shown in Pompom's tab, or in a new one. */
    shown: z.enum(["tab", "new tab"]).optional(),
    /** Pompom installed as an app: its window was brought forward. */
    app: z.literal(true).optional(),
    /** Pompom's window came forward, but without the place: its page had not connected (3.1). */
    placed: z.literal(false).optional(),
  }),
  positional: ["path"],
  variadic: { field: "paths", when: "launched" },
  dialogWhen: "launched",
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "control"],
  local: true,
  needsVault: true,
  async run(ctx, input) {
    // A launch from the system is the terminal's own request, for the pompom command alone.
    if (input.launched) {
      if ((ctx.options.client ?? "cli") !== "cli")
        throw new CommandError("refused", "--launched is for the pompom command alone.");
      return launchedOpen(ctx, input);
    }
    // The control client is answered through its own closed rule (controlAnswer), never this output.
    if (ctx.options.client === "control") return (await openForControl(ctx, input)) as never;
    if (
      input.from !== undefined ||
      input.paths !== undefined ||
      input.more !== undefined ||
      input.grant !== undefined
    )
      throw new CommandError(
        "usage",
        "--from, --paths, --more and --grant are for Pompom's Open app only (or --paths with --launched).",
      );
    const land = landingOf(input);
    if (land && input.path !== undefined)
      throw new CommandError("usage", "Open a file, or Today, or a new note: one at a time.");
    // A path first: the grant is made at the terminal whether or not the browser can be opened.
    let opened: z.infer<typeof openedResult> | undefined;
    if (input.path !== undefined) {
      if (!(ctx.options.features ?? featuresAtStart())["opened-files"])
        throw new CommandError("refused", SWITCHED_OFF);
      const r = openPath(ctx, input.path, "cli");
      opened = "note" in r ? { note: r.note } : { grant: openedRow(r.grant), made: r.made };
    }
    const shell = ctx.options.shell;
    if (
      opened &&
      (!shell || !platform().hasDesktop(process.env) || !recordedServer(ctx.cacheDir()))
    )
      return { opened };
    if (!shell) throw new PlainError("refused", "Only the pompom command can open the browser.");
    if (!platform().hasDesktop(process.env)) throw new PlainError("refused", NO_DESKTOP);
    // The browser is found before anything else happens, so a name mistyped changes nothing.
    let browser: BrowserFound | undefined;
    if (input.in !== undefined) {
      const named = browserNamed(input.in, ctx.options.browsers?.() ?? platform().browsers());
      if ("error" in named) throw new CommandError("usage", named.error);
      browser = named.browser;
    }
    let record = await runningServer(ctx);
    if (!record)
      throw new CommandError("not_found", (await keyWaitSaid(ctx)) ?? (await notRunning(ctx)));
    record = await movedFirst(ctx, record, false, browser?.name);
    const address = record.url ?? `http://127.0.0.1:${record.port}`;
    // The server shows it: in the tab used last, or a new one signed in, landing there
    // (docs/markdown-reader-step3-plan.md). A server from before this answers 404: then a new
    // browser signed in, as before.
    const place =
      opened === undefined
        ? undefined
        : "note" in opened
          ? { note: opened.note }
          : { grant: opened.grant.id };
    const shown = await showThrough(record, place, browser, land);
    if (shown !== "older server") {
      return shownResult(address, shown, browser, opened);
    }
    // The server opens the browser with a one-time link; the link never comes back here, since
    // any program of this user can ask the server too (docs/signin-plan.md).
    const signedIn = await openSignedIn(record, browser, ctx.options.spawnBrowser);
    return {
      url: signedIn.address ?? address,
      // Kept as data, as before; the words name it only when the user named it with --in (11 November 2026: "always say your browser").
      ...(signedIn.browser ? { browser: signedIn.browser } : {}),
      ...(browser ? { named: true as const } : {}),
      ...(opened ? { opened } : {}),
    };
  },
  format: (o) =>
    [o.opened ? openedLine(o.opened) : undefined, whereShown(o)].filter(Boolean).join("\n"),
});

/**
 * Open's answer once the server has shown Pompom: one shape for the terminal's open and a system's
 * launch (Codex: the launch once carried the server's answer whole, which the output refused).
 */
export function shownResult(
  url: string,
  shown: { shown: "tab" | "new tab"; app?: true; placed?: false },
  browser: { label: string } | undefined,
  opened: z.infer<typeof openedResult> | undefined,
) {
  return {
    url,
    shown: shown.shown,
    ...(shown.app
      ? { app: true as const, ...(shown.placed === false ? { placed: false as const } : {}) }
      : browser
        ? { browser: browser.label, named: true as const }
        : {}),
    ...(opened ? { opened } : {}),
  };
}

/**
 * Where Pompom was shown, as a whole sentence (11 November 2026: "Shown in Pompom's tab." alone
 * read as a fragment). Always "your browser" (the same day), unless the user named one with
 * --in; Pompom's own window when it is installed as an app. An address ends the line, with no
 * brackets or full stop, so it copies cleanly (11 November 2026).
 */
export function whereShown(o: {
  url?: string | undefined;
  browser?: string | undefined;
  named?: true | undefined;
  opened?: unknown;
  shown?: "tab" | "new tab" | undefined;
  app?: true | undefined;
  placed?: false | undefined;
}): string | undefined {
  const browser = (o.named && o.browser) || "your browser";
  if (o.shown === "tab" && o.app && o.placed === false)
    return o.opened
      ? "Brought Pompom's window forward, but it was not ready to show this: open it again in a moment."
      : "Brought Pompom's window forward.";
  if (o.shown === "tab" && o.app)
    return o.opened
      ? "Showing it in Pompom's window."
      : "Pompom is open: brought its window forward.";
  // Pompom's app window opened again, with none open (11 November 2026).
  if (o.app && o.shown === "new tab")
    return o.opened ? "Showing it in Pompom's window." : "Opened Pompom's window.";
  if (o.shown === "tab")
    return o.opened
      ? `Showing it in Pompom's tab in ${browser}.`
      : `Pompom is open: switched to its tab in ${browser}.`;
  if (!o.url) return undefined;
  return o.opened
    ? `Showing it in ${browser} at ${o.url}`
    : `Opened Pompom in ${browser} at ${o.url}`;
}

const SWITCHED_OFF =
  "Opening files from outside the vault is switched off on this Mac. pompom features on opened-files turns it on.";

/**
 * The server recorded did not answer. One that has ended meanwhile is most often restarting (an
 * update, a move to HTTPS), so it is not called stuck; one still there is.
 */
export function noAnswer(record: Pick<ServerRecord, "pid">, exists = processExists): PlainError {
  return new PlainError(
    "refused",
    exists(record.pid)
      ? `The server for this vault (process ${record.pid}) does not answer. Stop it and start it again.`
      : "Pompom stopped just then, perhaps to update or restart. Run pompom open again in a moment.",
  );
}

/**
 * Ask the server to show a place through the control socket's `show`. "older server" when the
 * server has no `show` yet; an error in plain words when it could not.
 */
async function showThrough(
  record: ServerRecord,
  place: { grant: string } | { note: string } | undefined,
  browser: BrowserFound | undefined,
  land?: Landing,
): Promise<{ shown: "tab" | "new tab"; app?: true } | "older server"> {
  let answer: { status: number; json: unknown };
  try {
    answer = await askServer(
      record.socket,
      "POST",
      "/control/run/show",
      {
        ...(place ?? {}),
        ...(browser ? { in: browser.name } : {}),
        ...(land ? { [land]: true } : {}),
      },
      // Long enough for Pompom's app window, opened again, to connect signed in (up to 12 seconds)
      // and the browser's sign-in after it when it does not, for the Dock app's window signing in
      // and showing first (up to 16 seconds, dock-step2-plan 2.5), and for a show just before
      // (shows run one at a time, waited for 15 seconds at most): about 53 in all.
      60_000,
    );
  } catch {
    throw noAnswer(record);
  }
  if (answer.status === 404) return "older server";
  const a = (answer.json ?? {}) as {
    shown?: unknown;
    reason?: unknown;
    app?: unknown;
    placed?: unknown;
  };
  if (answer.status === 200 && (a.shown === "tab" || a.shown === "new tab"))
    return {
      shown: a.shown,
      ...(a.app === true ? { app: true as const } : {}),
      ...(a.placed === false ? { placed: false as const } : {}),
    };
  throw new PlainError(
    "refused",
    a.reason === "busy"
      ? "A browser is opening already. Try again in a moment."
      : a.reason === "screen"
        ? "Pompom cannot reach this computer's screen to open a browser. Run pompom open at the computer itself."
        : "The server would not open the browser.",
  );
}

const NOT_GUARDED_OPEN = "Not opened: a guarded place another program asked for.";
/** Past the panel limits: refused, and the tab told, never a window over the user's work. */
const LIMITED = "Not opened: past the limits on windows other programs ask for.";

/**
 * A guarded place (Documents, Desktop, Downloads…) that another program asked for: never granted on
 * its word, only through macOS's own panel shown at that file, with the server's fixed message and
 * within the panel limits. Undefined when the place is not guarded; an error when not opened.
 */
async function guardedThroughPanel(ctx: Context, path: string, by: GrantedBy) {
  // Guarded places are the Mac's alone, so nothing else is asked of the disk here.
  if (by !== "cli" || platform().system !== "darwin" || !existsSync(path)) return undefined;
  const real = realpathSync.native(path);
  if (!isGuarded(real, ownPlaces(ctx).home)) return undefined;
  // Judged as any place is first: a file Pompom would not open, or a note of the vault, never
  // costs a panel or shows one.
  const st = statSync(real);
  const kind = st.isDirectory() ? "folder" : st.isFile() ? "file" : undefined;
  if (!kind) throw new CommandError("refused", "Pompom opens files and folders only.");
  const place = placeFor(real, kind, ownPlaces(ctx), "panel");
  if (!place.ok) {
    if ("note" in place) return { note: place.note };
    throw new CommandError("refused", place.message, { reason: place.reason });
  }
  if (inPackage(real, kind, isThere))
    throw new CommandError("refused", PACKAGE_REFUSED.message, { reason: PACKAGE_REFUSED.reason });
  const chooser = ctx.options.chooser;
  if (!chooser) throw new CommandError("refused", NOT_GUARDED_OPEN);
  if (!(ctx.options.panelLimits?.take(real) ?? false)) throw new CommandError("refused", LIMITED);
  let chosen: string | undefined;
  try {
    chosen = await chooser({ at: real, message: otherProgramMessage(real), ifFree: true });
  } catch {
    // A panel is open already (own, or another): refused, never queued over his work.
    throw new CommandError("refused", "Not opened: a window was open already.");
  }
  if (chosen === undefined) {
    ctx.options.panelLimits?.cancelled(real);
    throw new CommandError("refused", "Not opened: the window was cancelled.");
  }
  return openPath(ctx, chosen, "panel");
}

/** With the switch off: the note a vault file is, or refused, never a grant. */
function noteAt(ctx: Context, path: string): { note: string } {
  const real = realpathSync.native(path);
  const st = statSync(real);
  const answer = placeFor(real, st.isDirectory() ? "folder" : "file", ownPlaces(ctx), "cli");
  if (!answer.ok && "note" in answer) return { note: answer.note };
  throw new PlainError("refused", SWITCHED_OFF);
}

/**
 * `open` from the control socket: Open's files from Finder or another program
 * (docs/markdown-reader-step3-plan.md, section 4). Each is judged as the terminal's request until the
 * peer check can say the genuine Open sent it from Finder; the first opened is shown, and the asker
 * is told only counts.
 */
async function openForControl(
  ctx: Context,
  input: {
    path?: string | undefined;
    paths?: string[] | undefined;
    from?: "finder" | "other" | undefined;
    more?: number | undefined;
    today?: boolean | undefined;
    new?: boolean | undefined;
    grant?: string | undefined;
  },
) {
  // Finder's only when the genuine Open said so; anything else is judged as the terminal's.
  const by = input.from === "finder" && ctx.options.fromOpen === true ? "finder" : "cli";
  const paths = input.paths ?? (input.path !== undefined ? [input.path] : []);
  if (paths.length > MOST_PATHS)
    throw new CommandError("usage", `Open sends at most ${MOST_PATHS} files at once.`);
  // Today and a new note are taken from any caller (the Dock menu with no channel, 5.3).
  const land = landingOf(input);
  if (land && (paths.length > 0 || input.grant !== undefined))
    throw new CommandError("usage", "Open files, or Today, or a new note: one at a time.");
  // A file opened before, by its grant's id: only the Dock menu's own choice, passed in-process
  // from the window copy's channel, never anything on a socket (5.3).
  if (input.grant !== undefined) {
    if (ctx.options.fromOpen !== true)
      throw new CommandError(
        "refused",
        "A grant is opened by its id from Pompom's Dock menu only.",
      );
    if (paths.length > 0) throw new CommandError("usage", "Open files, or a grant: one at a time.");
    if ((ctx.options.features ?? featuresAtStart())["opened-files"] !== true)
      throw new PlainError("refused", SWITCHED_OFF);
    const g = grantById(vaultIdOf(ctx), input.grant);
    if (!g) throw new CommandError("not_found", "That file is not opened in Pompom any more.");
    const r = await showNow(ctx, { grant: g.id }, { name: basename(g.path) });
    return r.shown === false
      ? { shown: false, reason: r.reason }
      : {
          shown: r.shown,
          ...(r.app ? { app: true as const } : {}),
          ...(r.placed === false ? { placed: false as const } : {}),
        };
  }
  if (paths.length === 0) {
    const r = await showNow(ctx, undefined, land ? { land } : {});
    return r.shown === false
      ? { shown: false, reason: r.reason }
      : {
          shown: r.shown,
          ...(r.app ? { app: true as const } : {}),
          ...(r.placed === false ? { placed: false as const } : {}),
        };
  }
  // Switched off, a file inside the vault still opens as its note; nothing else is opened.
  const on = (ctx.options.features ?? featuresAtStart())["opened-files"] === true;
  let first: Place | undefined;
  let name: string | undefined;
  let opened = 0;
  let limited = false;
  // Why the first file or folder Finder sent was refused, by a reason from the fixed list: the user's own
  // act deserves an answer, never silence (markdown-reader-plan, "Finding and choosing files", 3).
  let why: PlaceReason | undefined;
  for (const p of paths) {
    // Only a full path: the server's own folder means nothing to the sender.
    if (!isAbsolute(p)) continue;
    try {
      const r = on
        ? ((await guardedThroughPanel(ctx, p, by)) ?? openPath(ctx, p, by))
        : noteAt(ctx, p);
      opened++;
      if (first === undefined) {
        first = "note" in r ? { note: r.note } : { grant: r.grant.id };
        name = basename("note" in r ? r.note : r.grant.path);
      }
    } catch (error) {
      // Counted, never named: the asker is told how many, not which or why.
      if ((error as Error).message === LIMITED) limited = true;
      const reason = error instanceof CommandError ? error.data?.reason : undefined;
      if (by === "finder" && why === undefined && reason !== undefined) why = reason as PlaceReason;
    }
  }
  const refused = paths.length - opened;
  if (!on && opened === 0) throw new PlainError("refused", SWITCHED_OFF);
  // The tab is told in a quiet line, after what was opened is shown: a request refused past the
  // limits, and files left out past the most Open sends at once.
  const tell = () => {
    if (limited) ctx.options.tell?.({ kind: "refused" });
    // Only the genuine Open is believed about files it did not send.
    if (input.more && ctx.options.fromOpen === true)
      ctx.options.tell?.({ kind: "left out", count: input.more });
  };
  if (!first && why === undefined) {
    tell();
    return { opened, refused };
  }
  // The reason is kept before Pompom comes forward, for a tab that opens from now on (a new tab
  // may connect before its launch is answered); a tab already open and raised is told it at once.
  const reason = why !== undefined ? ({ kind: "why", reason: why } as const) : undefined;
  if (reason) ctx.options.tell?.(reason, { next: true });
  // Nothing opened but a reason to give: Pompom itself comes forward to say it.
  const r = first
    ? await showNow(ctx, first, name !== undefined ? { name } : {})
    : await showNow(ctx, undefined).catch(() => undefined);
  if (reason && r?.shown === "tab") ctx.options.tell?.(reason);
  tell();
  return {
    opened,
    refused,
    ...(r === undefined
      ? {}
      : r.shown === false
        ? { shown: false, reason: r.reason }
        : {
            shown: r.shown,
            ...(r.app ? { app: true as const } : {}),
            ...(r.placed === false ? { placed: false as const } : {}),
          }),
  };
}

/** Said under --launched when no vault is set up yet. */
export const NO_NOTEBOOK = "Pompom has no notebook yet. Run pompom init in a terminal.";
/** Said under --launched when nothing would start the server. */
export const NOT_INSTALLED =
  "Pompom is not running, and its login service is not installed. Run pompom start in a terminal.";
/** How `open` says Pompom is simply not started, which `pompom` alone answers by starting it. */
export const NOT_STARTED = "Pompom is not running.";
/** Said under --launched when the login service is installed but would not start. */
export const COULD_NOT_START =
  "Pompom's login service could not start it. Run pompom doctor in a terminal to see why.";
/**
 * Said when the login service's server runs but does not answer yet: still starting on a busy or
 * slow computer (17 November 2026). Never "not running", which `pompom` alone answers with a
 * start, and never a reason to restart it.
 */
export const STILL_STARTING_OPEN =
  "Pompom is still starting. This computer is busy, so it is taking longer than usual. Try again in a minute; if it still does not open, run pompom doctor in a terminal to see why.";
/** Said under --launched when the login service did not start the server in time. */
export const DID_NOT_START =
  "Pompom's login service did not start it within 20 seconds. Run pompom doctor in a terminal to see why.";

/**
 * `open --launched <path>…`: the desktop entry's or Windows file type's launch, started by the system
 * for the user with no terminal to read (docs/markdown-reader-step4-plan.md, part 2). Each path is judged
 * and granted as the terminal's request, at most 50; the server is found, started by its login
 * service if that is installed and stopped, and shows the first. Every error it ends with is said in
 * the system's dialog by the CLI (`dialogWhen`). Refused on a Mac, where Finder goes through Open.
 */
async function launchedOpen(
  ctx: Context,
  input: {
    path?: string | undefined;
    paths?: string[] | undefined;
    in?: string | undefined;
    today?: boolean | undefined;
    new?: boolean | undefined;
  } & {
    from?: unknown;
    more?: unknown;
    grant?: unknown;
  },
) {
  if (platform().system === "darwin")
    throw new CommandError("refused", "On a Mac, Finder opens files through Pompom's Open app.");
  if (
    input.from !== undefined ||
    input.more !== undefined ||
    input.path !== undefined ||
    input.grant !== undefined
  )
    throw new CommandError("usage", "With --launched, the paths are given as words, one each.");
  // The desktop entry's New note and Today (card 9): no paths with them.
  const land = landingOf(input);
  if (land && (input.paths?.length ?? 0) > 0)
    throw new CommandError("usage", "Open files, or Today, or a new note: one at a time.");
  const all = input.paths ?? [];
  const paths = all.slice(0, MOST_PATHS);
  let opened: z.infer<typeof openedResult> | undefined;
  let refused = 0;
  // The first refusal, in words made plain for the dialog: the user's own act deserves an answer.
  let why: string | undefined;
  if (paths.length > 0 && !(ctx.options.features ?? featuresAtStart())["opened-files"])
    throw new CommandError("refused", SWITCHED_OFF);
  for (const p of paths) {
    try {
      const r = openPath(ctx, p, "cli");
      opened ??= "note" in r ? { note: r.note } : { grant: openedRow(r.grant), made: r.made };
    } catch (error) {
      refused++;
      why ??= `“${plainName(basename(p)) || "That file"}” was not opened. ${
        !(error instanceof CommandError)
          ? "Something went wrong."
          : error.code === "not_found"
            ? "It is not there any more."
            : error.message
      }`;
    }
  }
  const unsaid = [
    why,
    refused > 1 ? `${refused - 1} more ${refused === 2 ? "was" : "were"} not opened either.` : "",
    all.length > MOST_PATHS
      ? `Pompom opens at most ${MOST_PATHS} files at once, so ${all.length - MOST_PATHS} ${all.length - MOST_PATHS === 1 ? "was" : "were"} left out.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  // Nothing opened and something to say: said without bringing Pompom forward.
  if (paths.length > 0 && opened === undefined) throw new CommandError("refused", unsaid);
  if (!ctx.options.shell)
    throw new PlainError("refused", "Only the pompom command can open the browser.");
  if (!platform().hasDesktop(process.env)) throw new PlainError("refused", NO_DESKTOP);
  let record = recordedServer(ctx.cacheDir());
  if (!record) {
    // One deadline over starting the service and the server coming up: a user manager that does
    // not answer is said within it, never after systemctl's own two minutes (Codex review).
    const end = Date.now() + 20_000;
    const started = await beforeEnd(startedByService(ctx), end);
    if (started === "late")
      throw new CommandError(
        "not_found",
        (await serviceRunning(ctx)) ? STILL_STARTING_OPEN : DID_NOT_START,
      );
    // Not asked to start because its server already runs, still starting: waited for below, never
    // said as a failure (Codex review).
    if (!started && !(await serviceRunning(ctx)))
      throw new CommandError(
        "not_found",
        (await keyWaitSaid(ctx)) ??
          (await damagedSaid(ctx)) ??
          ((await serviceInstalled(ctx)) ? COULD_NOT_START : NOT_INSTALLED),
      );
    record = await waitForServer(ctx, end);
    if (!record)
      throw new CommandError(
        "not_found",
        (await keyWaitSaid(ctx)) ??
          ((await serviceRunning(ctx))
            ? STILL_STARTING_OPEN
            : ((await damagedSaid(ctx)) ?? DID_NOT_START)),
      );
  }
  record = await movedFirst(ctx, record, false, undefined, true);
  const place =
    opened === undefined
      ? undefined
      : "note" in opened
        ? { note: opened.note }
        : { grant: opened.grant.id };
  const shown = await showThrough(record, place, undefined, land);
  const address = record.url ?? `http://127.0.0.1:${record.port}`;
  const result =
    shown !== "older server"
      ? shownResult(address, shown, undefined, opened)
      : {
          url: (await openSignedIn(record, undefined, ctx.options.spawnBrowser)).address ?? address,
          ...(opened ? { opened } : {}),
        };
  // What was opened is shown first; then what was not, in the dialog.
  if (unsaid) throw new CommandError("refused", unsaid);
  return result;
}

/** The server's record, waited for up to 20 seconds once its login service was asked to start it. */
async function waitForServer(ctx: Context, end: number): Promise<ServerRecord | undefined> {
  let record = recordedServer(ctx.cacheDir());
  while (!record && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 250));
    record = recordedServer(ctx.cacheDir());
  }
  return record;
}

/**
 * HTTPS per user (docs/https-plan.md, section 4): moved here, at the terminal, before the browser
 * opens, and the server waited for once it starts again serving HTTPS. Once moved, a server still
 * on plain HTTP is never opened. Tests take part only when they give stand-ins.
 */
export async function movedFirst(
  ctx: Context,
  record: ServerRecord,
  firstSetup = false,
  /** The browser named for this open (`--in`), so a running Firefox is asked to restart. */
  browser?: BrowserName,
  /** A file opened from the desktop: no terminal shows what the move says. */
  unread = false,
): Promise<ServerRecord> {
  if (process.env.VITEST && !ctx.options.https) return record;
  // Before the move, so a move that fails does not skip it (docs/local-name-plan.md).
  await localNameFirst(ctx, browser);
  const r = await moveToHttps({
    ...moveOptionsFor(ctx, browser ? { browser } : {}),
    firstSetup,
    unread,
  });
  if (r.state !== "moved") return record;
  if (r.untrusted)
    throw new PlainError(
      "refused",
      "This computer does not trust Pompom's new certificate yet, so the browser would warn. Run pompom doctor --fix to trust it.",
    );
  const end = Date.now() + (r.restarted === "restarted" ? 30_000 : 0);
  for (;;) {
    const now = recordedServer(ctx.cacheDir());
    if (now && (await serverHttps(ctx))?.https) return now;
    if (Date.now() >= end) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new PlainError(
    "refused",
    r.restarted === "restarted"
      ? "Pompom did not start again serving HTTPS. pompom doctor says why."
      : r.restarted === "by hand"
        ? "Pompom is still serving plain HTTP. Start pompom serve again (it stops by itself once moved), then run pompom open."
        : "Pompom is not serving HTTPS yet. pompom doctor says why.",
  );
}

/**
 * Why Pompom is not running: this person's port taken by someone else (the service, which would
 * hold it, does not), else that it is not started.
 */
export async function notRunning(ctx: Context): Promise<string> {
  const taken = await recordedPortTaken(
    ctx.vault().root,
    ctx.options.service ?? {},
    ctx.options.ports,
  );
  if (taken !== null) return takenWords(taken);
  // Its server runs but has not answered yet: still starting, never "not running", which would
  // have `pompom` alone restart it.
  if (await serviceRunning(ctx)) return STILL_STARTING_OPEN;
  // A damaged database of Pompom's own stops every start: said, rather than "start it".
  const damaged = await damagedSaid(ctx);
  if (damaged) return damaged;
  return `${NOT_STARTED} Start it with pompom start, which also starts it whenever you turn on your computer.`;
}

/**
 * Pompom's plain sentence for the damaged database the last start stopped on, if it did: said where
 * Pompom was opened with no terminal, so the person learns which file and that the notes are kept as
 * their own files. Read from what that start recorded, never from a scan, which cannot tell which file stopped it
 * (a leftover file a start never opens) and could write beside a database (Codex review).
 */
async function damagedSaid(ctx: Context): Promise<string | undefined> {
  try {
    const last = lastDamagedStart(ctx.cacheDir());
    return last ? damagedWords(last.name, last.place) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether this vault's login service has its server process running now, or Windows could not say
 * (a busy computer): then it may be starting, so never "not running", which `pompom` alone answers
 * with a start (Codex review). False if the service cannot be read at all.
 */
async function serviceRunning(ctx: Context): Promise<boolean> {
  try {
    const s = await platform().service.status({
      vault: ctx.vault().root,
      ...(ctx.options.service ?? {}),
    });
    return s.running || s.unsure === true;
  } catch {
    return false;
  }
}

/**
 * What this vault's server, running but not serving, waits for: an HTTPS key that is lost or wrong
 * (`key`), or a secrets store that is locked or does not answer (`unanswered`). As the server
 * itself says it beside the vault's lock, and never worked out here: it may read what this terminal
 * cannot, and the other way round. Undefined when no server runs, or it waits for nothing.
 */
export async function waitingForKey(ctx: Context): Promise<KeyWait | undefined> {
  if (process.env.VITEST && !ctx.options.https) return undefined;
  try {
    const said = lockHolder(ctx.vault().root)?.waiting;
    return said && saidWait(said, httpsTraces(machineDir()));
  } catch {
    return undefined;
  }
}

/** A server's own word for what it waits for. With no keyring, doctor --fix helps only where no
 * certificate says this user may have moved. */
export const saidWait = (said: LockWaiting, traces: boolean): KeyWait | undefined =>
  said === "https-move"
    ? undefined
    : said === "secrets-locked" || (said === "secrets-store" && traces)
      ? "unanswered"
      : "key";

/** What the server waits for, in words, if it waits for its key or the secrets store. */
async function keyWaitSaid(ctx: Context): Promise<string | undefined> {
  const wait = await waitingForKey(ctx);
  return wait && keyWaitWords(wait);
}

/** Why the browser is not opened from a terminal that is not at this computer's own screen. */
export const NO_DESKTOP =
  "This terminal is not at this computer's own screen (it is reached over SSH, or there is no screen), so a browser opened from here would not reach you. Run pompom open at the computer itself.";

/**
 * The server for this vault, started by its login service if that is installed and the server is
 * stopped (the service holds the port, so nothing else can start it). Undefined when none runs.
 */
export async function runningServer(ctx: Context): Promise<ServerRecord | undefined> {
  const record = recordedServer(ctx.cacheDir());
  if (!record && (await startedByService(ctx))) return waitForServer(ctx, Date.now() + 20_000);
  return record;
}

/**
 * Ask the server to open a browser signed in, the one named or the default. Returns the address and
 * the browser's name as people know it.
 */
export async function openSignedIn(
  record: ServerRecord,
  browser?: BrowserFound,
  spawn?: Spawner,
): Promise<{ address?: string; browser?: string }> {
  let answer: { status: number; json: unknown };
  try {
    answer = await askServer(
      record.socket,
      "POST",
      "/control/sign-in",
      browser ? { browser: browser.name } : {},
      5000,
    );
  } catch {
    throw noAnswer(record);
  }
  const a = (answer.json ?? {}) as Record<string, unknown>;
  if (answer.status === 200 && a.opened === true)
    return {
      ...(typeof a.address === "string" ? { address: a.address } : {}),
      ...(typeof a.browser === "string" ? { browser: a.browser } : {}),
    };
  if (answer.status === 200 && a.opened === false && typeof a.why === "string")
    throw new CommandError("refused", a.why);
  // A server from before this change answers with the link itself. It gives that link to any
  // program that asks, so opening it here as before loses nothing, and Pompom still opens while a
  // version switch is half done.
  if (answer.status === 200 && typeof a.url === "string" && a.url.includes("/signin?code=")) {
    await openSignInPage(a.url, {
      dir: join(machineDir(), "run"),
      ...(browser ? { browser } : {}),
      ...(spawn ? { spawn } : {}),
    });
    return {
      address: a.url.slice(0, a.url.indexOf("/signin")),
      ...(browser ? { browser: browser.label } : {}),
    };
  }
  throw new CommandError("failed", "The server would not open the browser.");
}

/** Ask the login service to start the server, if it is installed here. */
/** What `work` gives, or "late" once `end` passes first; the clock's timer cleared either way. */
async function beforeEnd<T>(work: Promise<T>, end: number): Promise<T | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((r) => {
    timer = setTimeout(() => r("late"), Math.max(0, end - Date.now()));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether this vault's login service is installed, so a start that failed is not said as none. */
async function serviceInstalled(ctx: Context): Promise<boolean> {
  try {
    // By real path: a service names its vault as it was given, maybe through a link.
    const real = (p: string) => {
      try {
        return realpathSync.native(p);
      } catch {
        return resolve(p);
      }
    };
    const root = real(ctx.vault().root);
    const vaults = await platform().service.vaults({ ...(ctx.options.service ?? {}) });
    return vaults.some((v) => real(v) === root);
  } catch {
    return false;
  }
}

async function startedByService(ctx: Context): Promise<boolean> {
  try {
    return await platform().service.start({
      vault: ctx.vault().root,
      ...(ctx.options.service ?? {}),
    });
  } catch {
    return false;
  }
}
