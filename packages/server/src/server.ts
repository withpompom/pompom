import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  chmodSync,
  closeSync,
  constants,
  createReadStream,
  existsSync,
  read as fsRead,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import {
  type AddressInfo,
  createServer as createNetServer,
  type Server as NetServer,
  type Socket,
} from "node:net";
import { dirname, extname, join } from "node:path";
import { type Duplex, Readable } from "node:stream";
import { promisify } from "node:util";
import { getRequestListener } from "@hono/node-server";
import { anthropicTransport } from "@pompom/ai";
import {
  type AnswerAction,
  APP_TOKEN_RULE,
  type AskProgress,
  type Attachment,
  AUTHOR,
  activateStaged,
  allows,
  answerReminder,
  applyCancelling,
  BGE_M3,
  type BrowserFound,
  backupsDone,
  CaptureChecker,
  CaptureHelper,
  type Chooser,
  type Client,
  COMMANDS,
  type Command,
  CommandError,
  Context,
  cacheDirFor,
  cancelClientsBeforeHttps,
  cancellingHeld,
  capturePicture,
  capturePictureCopies,
  carryOut,
  checkCacheOutsideVault,
  checkDueAt,
  checkForUpdate,
  checkPrivateTree,
  checkReminders,
  clearStarting,
  clientByToken,
  closeTrashIndexAt,
  commandsOn,
  copyRecordsChecked,
  copyRecordsOrSay,
  DamagedDatabase,
  DEFAULT_PORT,
  type DefaultApps,
  DROPPED_EVENT,
  dailyTopicRunIfDue,
  diagnostic,
  dockAdmission,
  dockLineReason,
  dockMenuPlaces,
  EarlierSaves,
  emptyOldTrash,
  ensureVaultId,
  eventFor,
  type FindSpawn,
  FoundIds,
  featuresAtStart,
  fetchAsked,
  finishGoingBack,
  forgetAnswers,
  GuardedFolders,
  type GuardedOptions,
  HTTPS_HOST,
  holdCancelling,
  httpsFile,
  inside,
  installHere,
  isCancelling,
  isHeic,
  isWanted,
  type JobRoute,
  journalOf,
  keeperRefreshAfter,
  kindDatedName,
  type Landing,
  type LockWaiting,
  linuxWebApp,
  looksOnline,
  MACHINE_MONTHS,
  MAX_ATTACHMENT,
  type ModelTransport,
  macDefaultBrowser,
  machineDir,
  macWebApp,
  makeBackup,
  makePrivateDir,
  markFetchAsked,
  mayAttach,
  mayServeFile,
  modelStateOf,
  NoServerKey,
  type Notice,
  NotPrivate,
  newProofKey,
  noPeer,
  notifierProgram,
  notTheVersion,
  OpenedWatcher,
  onlyOn,
  onPictureReaderChange,
  openOpenedFile,
  openQueue,
  outOfService,
  ownPlacesFor,
  PAGE_PROTOCOL,
  PageLimits,
  PanelLimits,
  PathError,
  type PeerCheck,
  PhraseHolder,
  PictureCopies,
  type Piece,
  type Place,
  PlainError,
  PROTOCOL,
  PROVEN_AFTER_MS,
  pendingDue,
  pictureReading,
  pieceState,
  platform,
  pompomVersion,
  portForServe,
  portInUse,
  proofGuard,
  proveTrial,
  pruneIcons,
  pruneOutbound,
  queueRoot,
  type ReaderEvent,
  RequestFailed,
  readHttps,
  readHttpsAtStart,
  readHttpsFile,
  readIconNamed,
  readMachineConfig,
  readMachineConfigToChange,
  readSettings,
  readUpdateState,
  refreshPast,
  refuseAppAtBrowser,
  repointApps,
  runAttached,
  runForClient,
  SERVER_PURPOSE,
  SESSION_IDLE_MS,
  type SecretStore,
  type ServerTls,
  type Show,
  type Shown,
  type SignInAnswer,
  type Spawner,
  SpotlightFinder,
  STAGE_ASK_EVENT,
  STAGE_DROPPED_EVENT,
  STAGED_EVENT,
  screenEnv,
  screenKey,
  screenSettingName,
  serverTls,
  setAsideUnreadableClients,
  signInOpener,
  socketPathFor,
  spawnDetached,
  statusFor,
  sweepScreenFiles,
  systemTitle,
  type TabNotice,
  type Tell,
  takeScreenFile,
  textHasOutsideLink,
  timeCloseStep,
  tokenHash,
  touchClient,
  useScriptGrantsDir,
  VAULT_MONTHS,
  Vault,
  VaultHistory,
  VaultWriter,
  type WebAppLaunch,
  type WindowChannel,
  WorkerExitScope,
  waitingCount,
  wayInText,
  windowsWebApp,
  windowTitle,
  withPdfStore,
  writePrivateFile,
} from "@pompom/core";
import type { Context as HonoContext } from "hono";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { WebSocket, WebSocketServer } from "ws";
import { type CodeFor, cookie, Sessions, SHOW_MARK } from "./auth.ts";
import { DOCK_MENU_WATCH_KEEP_MS, DockMenu, type MenuChoice } from "./dock-menu.ts";
import { DockTaken, readSmall } from "./dock-taken.ts";
import {
  type FrontCounts,
  LIMITS,
  type Limits,
  MOVED_JSON,
  movedHandler,
  refuseUpgrade,
  splitFront,
} from "./https-front.ts";
import { HttpsRestartGate } from "./https-restart.ts";
import { IndexHost } from "./index-host.ts";
import { MeaningHost } from "./meaning-host.ts";
import { Needs } from "./needs.ts";
import { CARRIED_OUT, MacHelper, notifyMac } from "./notify.ts";
import { PAGE_SIGN_IN_MAX, pageSignIn } from "./page-sign-in.ts";
import { PdfJobHost } from "./pdf-job-host.ts";
import { PersonQuit } from "./person-quit.ts";
import { PhraseCounterHost } from "./phrase-host.ts";
import { PowerSource } from "./power.ts";
import { ReadersTurns } from "./readers-turns.ts";
import { RelatedHost } from "./related-host.ts";
import { Tabs } from "./tabs.ts";
import { type UpdateWatch, watchForUpdate } from "./update.ts";
import { ChangeScheduler, OUTSIDE_JOB_MS, type WatchOptions, watchVault } from "./watcher.ts";
import { AttachTokens } from "./window-attach.ts";
import {
  REOPEN_ATTACH_MS,
  RETURN_WAIT_MS,
  type Spawn,
  WEBKIT_GATE_PASSED,
  WINDOW_BUILT,
  WindowCopy,
} from "./window-copy.ts";
import { RetiringRecord } from "./window-retiring.ts";
import { STAGING_FOLDER, WindowStaging } from "./window-staging.ts";
import { WindowTitles } from "./window-titles.ts";

/** One answer for every token that does not work, whatever the reason. */
const NO_TOKEN_ANSWER = {
  error: {
    code: "signed_out",
    message: "This token does not work yet, or no longer. Check Pompom's settings.",
  },
};

/** Bound guest bodies before authentication or JSON parsing, on TCP and the terminal socket. */
export const guestBodyLimit: MiddlewareHandler = (c, next) => {
  const name = c.req.path.slice("/guest/".length).split("/").join(" ");
  // A capture is admitted by its own route, before its body is read (captureAdmission); reached
  // any other way (a path spelled with %20), it is not served at all.
  if (name === SUBMIT)
    return c.get(ADMITTED as never)
      ? next()
      : Promise.resolve(c.json({ error: { code: "not_found", message: "No such command" } }, 404));
  const command = COMMANDS.find((cmd) => cmd.name === name);
  return (command?.guest === "connect" || !command ? connectLimit : callLimit)(c, next);
};
const SUBMIT = "capture submit";
/** Set by captureAdmission on the request it admitted. */
const ADMITTED = "captureAdmitted";
/**
 * The Dock app's window signed in again by itself after its page was signed out under it: at most
 * this many times in SIGN_IN_AGAIN_MS; then only when its Sign in asks, at most every
 * SIGN_IN_ASKED_GAP_MS (docs/dock-step3-plan.md, 3.9).
 */
export const SIGN_IN_AGAIN_MOST = 3;
export const SIGN_IN_AGAIN_MS = 10 * 60_000;
export const SIGN_IN_ASKED_GAP_MS = 3_000;
/** How long a sign-in again waits for the fresh copy after retiring an adopted one: its grace. */
export const SIGN_IN_AGAIN_FRESH_MS = 40_000;

/** A program's submissions under way at once (docs/capture-plan.md section 7). */
export const SUBMITS_AT_ONCE = 2;
/** A program's capture on the wire: 25 MB of content as base64, with room for the JSON around it. */
export const SUBMIT_BODY = 34 * 1024 * 1024;
const TOO_LARGE = {
  error: { code: "refused", message: "That is too large to capture: the limit is 25 MB." },
};

/**
 * A capture's body read through a counter that stops at 34 MB whatever the request says its length
 * is, a stated length or none: a stated length over the limit is refused at once, and the bytes
 * themselves are counted either way. What passes is given to the handler as a body read whole.
 */
const submitLimit: MiddlewareHandler = async (c, next) => {
  const stated = Number(c.req.header("content-length"));
  if (Number.isFinite(stated) && stated > SUBMIT_BODY) return c.json(TOO_LARGE, 413);
  const chunks: Uint8Array[] = [];
  let n = 0;
  const reader = c.req.raw.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > SUBMIT_BODY) {
        await reader.cancel().catch(() => {});
        return c.json(TOO_LARGE, 413);
      }
      chunks.push(value);
    }
  }
  const whole = Buffer.concat(chunks);
  const headers = new Headers(c.req.raw.headers);
  headers.set("content-length", String(whole.length));
  c.req.raw = new Request(c.req.raw.url, { method: "POST", headers, body: whole });
  await next();
};

/**
 * A program's capture admitted before any of its body is read (docs/capture-step2-plan.md part B):
 * its token found and its append right checked from the headers, one of its two slots taken, and
 * only then the body counted, stopping at 34 MB whatever the request says its length is. The slot
 * is given back when the request ends, however it ends. `who` finds the approved client a token
 * names; `refuse` answers and audits a refusal. `busy` is shared by every listener (TCP and the
 * terminal socket), so a program has two slots in all, not two on each.
 */
export function captureAdmission(
  who: (c: HonoContext) => { id: string; scope: string } | null,
  refuse: (c: HonoContext, status: 401 | 429, outcome: string, id: string | null) => Response,
  busy: Map<string, number> = new Map(),
): [MiddlewareHandler, MiddlewareHandler] {
  const admit: MiddlewareHandler = async (c, next) => {
    const found = who(c);
    if (!found || found.scope !== "append")
      return refuse(c, 401, found ? "not append" : "no client", found?.id ?? null);
    const n = busy.get(found.id) ?? 0;
    if (n >= SUBMITS_AT_ONCE) return refuse(c, 429, "refused: busy", found.id);
    busy.set(found.id, n + 1);
    c.set(ADMITTED as never, true as never);
    try {
      await next();
    } finally {
      const left = (busy.get(found.id) ?? 1) - 1;
      if (left <= 0) busy.delete(found.id);
      else busy.set(found.id, left);
    }
  };
  return [admit, submitLimit];
}
/**
 * Where Pompom's own page asks which key captures the screen: a route of its own, outside the
 * registry and outside `/api/`, so nothing generates a twin of it. It starts nothing.
 */
export const SCREEN_CAPTURE_PATH = "/page/capture-screen";
/** How long the page's tray waits for Capture to say which key it holds before leaving it unsaid. */
const SCREEN_STATUS_WAIT_MS = 1_000;
/** How often the default notebook's server looks whether this Mac's key was changed elsewhere. */
const SCREEN_KEY_LOOK_MS = 2_000;
/** The notification that macOS refused the capture key. */
const CAPTURE_REFUSED_KEY = "pompom-capture-permission";
const connectLimit = bodyLimit({
  maxSize: 16 * 1024,
  onError: (c) => c.json({ error: { code: "usage", message: "Too large" } }, 413),
});
/** A sign-in request names a browser at most. */
const signInLimit = bodyLimit({
  maxSize: 1024,
  onError: (c) =>
    c.json({ opened: false, why: "That is not a request to open Pompom.", reason: "request" }, 413),
});
/** The signed-out page's request names a browser at most. */
const pageSignInLimit = bodyLimit({
  maxSize: PAGE_SIGN_IN_MAX,
  onError: (c) =>
    c.json({ opened: false, reason: "request", why: "That is not a request Pompom takes." }, 413),
});
const callLimit = bodyLimit({
  maxSize: 16 * 1024 * 1024,
  onError: (c) => c.json({ error: { code: "usage", message: "Too large" } }, 413),
});
/**
 * The largest request Pompom's own page or the terminal sends: a file attached, up to 50 MB, as
 * base64 in JSON (a third larger), with room for its name and folder. A capture's file (25 MB) and
 * a note's words fit well inside it (a note past about 66 MB is refused here, far beyond what the
 * editor holds). Refused before the body is parsed: a stated length past it at once, a chunked or
 * slow body as it comes, at the byte past it. A stated length within it is held to that length by
 * Node's own framing, which ends the body there. It bounds each body, not their sum: one person's
 * own page on the loopback sends them one or two at a time.
 */
export const OWN_BODY_MAX = Math.ceil(MAX_ATTACHMENT / 3) * 4 + 64 * 1024;
/** The HTTPS restart's hold and release carry a token at most. */
const tokenLimit = bodyLimit({
  maxSize: 4096,
  onError: (c) => c.json({ error: { code: "usage", message: "Too large" } }, 413),
});
export const ownBodyLimit = bodyLimit({
  maxSize: OWN_BODY_MAX,
  onError: (c) =>
    c.json(
      {
        error: {
          code: "usage",
          message:
            "That is too large to send to Pompom: the limit is 50 MB for a file, about 66 MB for anything else.",
        },
      },
      413,
    ),
});

/** Every file under a folder, by its `/`-separated path, read now. Hidden files are left out. */
function readTree(root: string): Map<string, Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const rel = `${prefix}${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}/`);
      else if (e.isFile()) files.set(rel, new Uint8Array(readFileSync(join(dir, e.name))));
    }
  };
  if (existsSync(root)) walk(root, "");
  return files;
}

export interface ServerOptions {
  vault: string;
  cacheDir?: string;
  /** 0 picks a free port. */
  port?: number;
  /**
   * The CLI comes in over a loopback port with proofs (Windows), not a Unix socket; tests set it
   * to check that way on any system.
   */
  cliOverLoopback?: boolean;
  /** The built web app. */
  webRoot?: string;
  /**
   * A script's own grants folder (`pnpm screens`), set here so it reaches the very core this
   * server reads its grants through; never set by a real Pompom process (grants.ts).
   */
  scriptGrantsDir?: string;
  /** The installed program's stable path, watched for a new version (update.ts). */
  update?: UpdateWatch;
  /**
   * Started by a login service that starts it again after it ends with an error (the Mac's and
   * Linux's held sockets, Windows' keeper): only then may the CLI ask it to restart (`/control/restart`).
   */
  byService?: boolean;
  /** How long nothing must have been written before moving to a new version; tests shorten it. */
  updateQuietMs?: number;
  /** Whether this computer looks online for the daily update check; tests stand in for it. */
  updateOnline?: () => boolean;
  /** How often to see whether the daily update check is due; tests shorten it. */
  updateEveryMs?: number;
  /** How long the server must have served before it rewrites an older keeper; tests shorten it. */
  keeperAfterMs?: number;
  /**
   * Read the whole web app into memory at start, so the server keeps serving it after an update
   * deletes this version's files (the installed bundle). Otherwise it is read as asked for.
   */
  webInMemory?: boolean;
  /**
   * A friendlier name for this server in the browser, such as `pompom.localhost`: accepted as a
   * host, and used for the address Pompom opens (sign-in, notifications) when this computer
   * resolves it to itself only. A `.localhost` name never leaves the computer. Unset in tests.
   */
  name?: string;
  /** How model calls reach the model; tests give a fake. */
  transport?: ModelTransport;
  /** How a notification reaches the Mac (step 19); tests give a stand-in. */
  notifyMac?: (title: string, body: string) => Promise<void>;
  /** The clock reminders are checked by; tests give their own. */
  now?: () => number;
  /** Pompom Notifier's program; tests give a stand-in. Otherwise the one installed on this Mac. */
  notifierProgram?: string;
  /**
   * Pompom Capture, on a Mac (docs/capture-step5-plan.md, C.2): pompom-disclaim, which becomes it,
   * and the folder its pictures are left in. Started only by the default vault's server (one key
   * a Mac), with the `capture` piece on, once the app's rebuild after an update is done; tests give
   * a stand-in and say whether this vault counts as the default.
   */
  screenCapture?: {
    program: string;
    dir: string;
    appReady?: Promise<unknown>;
    defaultVault?: boolean;
  };
  /** How often reminders are looked for, ms (30 seconds); tests make it shorter. */
  remindEvery?: number;
  /** Tests only: runs at the start of each indexing job, and may hold it or throw (docs/save-wait-plan.md). */
  indexJobHook?: (job: string[] | "all") => Promise<void>;
  /** For tests: how long a slice of a whole check reads (0: one note a slice; Part D). */
  indexSliceMs?: number;
  /** For tests: how long an outside job should take, ms (OUTSIDE_JOB_MS; 0: every job of 200, Part C3). */
  outsideJobMs?: number;
  /** Tests only: captures wait unchecked until this settles (the card's "Keeping when checked"). */
  holdCaptureChecks?: Promise<unknown>;
  /** Tests: how long a page's Save given while checking is left for it to carry out (30 s). */
  tabCarriesMs?: number;
  /** Tests only: each index job waits for this first, so the index stays busy while a test asks. */
  holdIndex?: () => Promise<unknown>;
  /** For tests: the commands and the pieces on, in place of every command and this machine's pieces. */
  commands?: Command[];
  features?: Record<Piece, boolean>;
  /** Tests only: related notes read with a small fake model, and never fetch the real one. */
  testRelated?: boolean;
  /** Tests only: search by meaning with the small fake model, never fetching the real one. */
  testMeaning?: boolean;
  /** How often the Graph's daily look at its topics is checked for, and how long nobody must have
   * used Pompom first, ms (ten minutes each); tests make them shorter. */
  topicsCheckMs?: number;
  topicsQuietMs?: number;
  /** How long between the Graph's daily looks, ms (about a day); tests make it shorter. */
  topicsEveryMs?: number;
  log?: (message: string) => void;
  /** Where secrets are kept: the system's store (the Keychain on a Mac) unless a test gives another. */
  keychain?: SecretStore;
  /** How often the hourly backup runs; tests shorten it. */
  backupEveryMs?: number;
  /** How often the vault folder is checked to be the one the server opened; tests shorten it. */
  vaultCheckMs?: number;
  /**
   * Sockets already listening that the login service holds for Pompom (launchd's, through the
   * launcher), by file descriptor: Pompom serves on them instead of taking the port itself.
   */
  listen?: { four?: number; six?: number; port?: number };
  /** How often a server whose HTTPS key cannot be read tries again, ms (a minute); tests shorten it. */
  keyRetryMs?: number;
  /** The first-byte split's limits under HTTPS; tests make them small. */
  frontLimits?: Partial<Limits>;
  /** How often a server on plain HTTP looks whether this user has moved to HTTPS, ms; tests shorten it. */
  httpsCheckMs?: number;
  /** How often the HTTPS certificate is looked at for renewal, ms (12 hours); tests shorten it. */
  renewEveryMs?: number;
  /** How a sign-in browser is started (docs/signin-plan.md); tests give a stand-in. */
  spawnBrowser?: Spawner;
  /** Tests give the file watcher a stand-in `fs.watch` and the probe's times (docs/watcher-start-plan.md). */
  watchOptions?: Pick<WatchOptions, "watch" | "eachFolder" | "probe" | "probeMs" | "onProbe">;
  /**
   * Whether the genuine Open sent a control request (docs/markdown-reader-step3-plan.md); none is
   * until Open's helper is built, and tests give a stand-in.
   */
  peerCheck?: PeerCheck;
  /**
   * The Dock app's window copy (docs/dock-step2-plan.md, 2.2): Open's program, found by the CLI
   * from the app on this Mac; tests give a stand-in, its arguments and whether this vault counts as
   * the default. Started only while `windowBuilt` holds, the `dock-app` piece is on and this is the
   * default vault's server.
   */
  windowCopy?: {
    program: string;
    args?: string[];
    defaultVault?: boolean;
    spawn?: Spawn;
    /** The machine folder for window state; the CLI supplies it, tests use a temporary folder. */
    machine?: string;
    /** Settled once the app's rebuild after an update is done (WindowCopyOptions.appReady). */
    appReady?: Promise<unknown>;
    /** The installed Open's code hash (WindowCopyOptions.installedCode, 6.2). */
    installedCode?: () => Promise<string | undefined>;
  };
  /**
   * Open's jobs' way to the window copy (2.3): the CLI gives Open's parts the same route, so the
   * panel and the default app's jobs go to the copy while it is attached, to job copies otherwise.
   */
  jobRoute?: JobRoute;
  /** Tests only, in place of WINDOW_BUILT; never set by the CLI (no flag or variable reaches it). */
  windowBuilt?: boolean;
  /** Tests only, in place of WEBKIT_GATE_PASSED; never set by the CLI, as `windowBuilt`. */
  webkitGatePassed?: boolean;
  /** The default browser, for a tab signed in without one named; the Mac's own by default. */
  defaultBrowser?: () => Promise<string | undefined>;
  /** macOS's open panel through Open (`opened choose`); none until Open is built, tests give one. */
  chooser?: Chooser;
  /** How Spotlight is asked for On this Mac (`opened find`): `/usr/bin/mdfind`; tests give a stand-in. */
  spotlight?: FindSpawn;
  /**
   * On this Mac's guarded folders: where they are, the state file, how a folder is read (which
   * makes macOS ask) and how System Settings opens. The real ones by default; tests give stand-ins.
   */
  guardedFolders?: Partial<Omit<GuardedOptions, "spawn">>;
  /** Open's default-app jobs (`default-app`); none until Open is built, tests give one. */
  defaultApps?: DefaultApps;
  /** The browsers on this computer a sign-in may name; tests give their own. */
  browsers?: () => BrowserFound[];
  /** The clock the signed-out page's limits keep: a stand-in for tests. */
  pageSignInNow?: () => number;
  /** Pompom installed as an app from a browser, by bundle id (the Mac's own); tests give one. */
  webApp?: () => Promise<string | undefined>;
  /** Pompom installed as an app on Linux or Windows (`linuxWebApp`); tests give their own. */
  desktopWebApp?: () => Promise<WebAppLaunch | undefined>;
  /** The system Pompom's app window is opened on, for `show`; tests try Linux's and Windows' ways. */
  appSystem?: () => string;
  /** How long `show` waits for Pompom's app window, opened again, to connect signed in; tests give less. */
  appWaitMs?: number;
}

export interface RunningServer {
  url: string;
  /** The address people are given: the friendly name when Pompom holds both loopbacks, else `url`. */
  shown: string;
  port: number;
  host: IndexHost;
  /** The vault's history, for tests in this process that need it held busy. */
  history: VaultHistory;
  /** Settles once history has opened and caught up with the vault at start, for tests. */
  readonly historyReady: Promise<void>;
  /** The Unix socket the CLI uses. */
  socket: string;
  /**
   * A link that signs one browser in, once, within two minutes: for tests and scripts in process.
   * `with_` is what the server's own opener gives a code (a landing place, the browser opened).
   */
  signInUrl(with_?: CodeFor): string;
  /** Open a browser, the one named or the default, signed in by a new link (docs/signin-plan.md). */
  openSignIn(request?: { browser?: string }): Promise<SignInAnswer>;
  /** Show an opened file, a note or Pompom in the tab the user used last, or a new one (`show`). */
  show: Show;
  close(): Promise<void>;
  /** After close, await actual exits; rejection at the hard cap forbids cache removal or reuse. */
  workersExited(): Promise<void>;
  /**
   * Settles, with the reason, if the vault folder is removed or replaced while the server runs.
   * Nothing more is written to it; the server should then be stopped.
   */
  lost: Promise<string>;
  /** Settles when the CLI asks the server to stop cleanly (`/control/stop`). */
  stopAsked: Promise<void>;
  /**
   * Settles when the CLI asks the server to end for a restart (`/control/restart`, the move to
   * HTTPS on Windows): it then ends with exit 75, and its login service starts it again.
   */
  restartAsked: Promise<void>;
  /** Look for reminders now and wait for it: for tests that move the clock. */
  remindNow(): Promise<void>;
  /** Tests only: the indexing jobs' scheduler, to queue a change as the watcher would. */
  changes?: ChangeScheduler;
  /** Whether it serves HTTPS (this user has moved). */
  secure: boolean;
  /** The PDF text job, when Captures is on: for benches that hurry it while typing is timed. */
  pdfJob?: PdfJobHost;
  /** Under HTTPS, how many connections are in each state at the port: for tests. */
  front?: FrontCounts;
  /** Renew the certificate now if it is due, loading it without a restart; true if it was. */
  renewNow(): Promise<boolean>;
}

export { DEFAULT_PORT };

/** A plain notification through the system, for a server that cannot start. */
const notifyPlain = (title: string, body: string) => platform().notify(title, body);

/**
 * The app's own pages may load only from this server; nothing else, ever. Under HTTPS, requests
 * and the change feed go to the one HTTPS origin only, `https:` and `wss:` (docs/https-plan.md).
 */
export const appCsp = (secureOrigin?: string) =>
  [
    "default-src 'self'",
    "script-src 'self'",
    // Inline styles: KaTeX sizes its spans with style attributes, and Mermaid puts a style element in its SVG.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    // data: for the printout of the Graph only: it carries its typeface inside it, and its frame,
    // with no script, inherits this policy (docs/graph-print-plan.md, section 5). A font runs nothing.
    "font-src 'self' data:",
    secureOrigin
      ? `connect-src ${secureOrigin} ${secureOrigin.replace(/^https:/, "wss:")}`
      : "connect-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

/** The app's own pages may load only from this server; nothing else, ever. */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // Inline styles: KaTeX sizes its spans with style attributes, and Mermaid puts a style element in its SVG.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

/** The commands that make or close a grant: the pages listing grants are told. */
const GRANT_CHANGES = new Set(["open", "opened choose", "opened close"]);

/** The commands that may move the Dock menu's places: pushed within a second (5.1). */
const DOCK_MENU_CHANGES = new Set(["recent record", "open", "opened choose", "opened new"]);
/** The commands that may take a title out of the Dock menu: pushed at once and waited for (5.4). */
const DOCK_MENU_AT_ONCE = new Set([
  "recent forget",
  "settings set",
  "opened write",
  "opened restore",
  "opened close",
]);

const STATUS = {
  usage: 400,
  not_found: 404,
  refused: 403,
  conflict: 409,
  privacy_change: 409,
  daily_change: 409,
  name_taken: 409,
  in_trash: 409,
  guidelines_fixed: 403,
  guidelines_trash: 409,
  restart: 503,
  failed: 500,
} as const;
/** Attachments streamed at once; more wait for the browser to retry. */
const MAX_OPEN_FILES = 16;
/** The longest Unix socket path macOS takes, in bytes, leaving room for its ending. */
const SOCKET_PATH_MAX = 103;

const SIGN_IN_FAILED = `<!doctype html><meta charset="utf-8"><title>Pompom</title><body style="font:16px system-ui;margin:3em">
<p>This link has already been used or is too old. <a href="/">Go back to Pompom</a> and choose Open Pompom here, or run <code>pompom open</code> in Terminal.</p>`;

/**
 * Where a sign-in the server opened lands (docs/markdown-reader-step3-plan.md): one of the page's own
 * routes, built here from a grant and file or a note, each part percent-encoded so no name can change
 * the route. Nothing a caller sends becomes a redirect.
 */
export function landingFor(place: Place): string {
  const parts = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  return "note" in place
    ? `#/note/${parts(place.note)}`
    : `#/opened/${encodeURIComponent(place.grant)}${place.file ? `/${parts(place.file)}` : ""}`;
}

/** A tab's own id, as a page gives it on its feed. */
const TAB_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Today's own address, where a show with nothing to open but captures lands (dock-steps4-6, 4.4). */
const TODAY = "#/";
/** A new note's address: the note is made only once the user types in it (5.3, card 9). */
const NEW_NOTE = "#/new";

/**
 * A landing as `landingFor` makes them, Today's or a new note's, and nothing else, checked again
 * before it is written out.
 */
const LANDING = /^#\/(?:new|(?:note|opened)\/[A-Za-z0-9\-_.!~*'()%/]{1,2000})?$/;

/** The page that keeps a new session's two page-held parts, then opens the app. */
const signedInPage = (
  header: string,
  file: string,
  landing?: string,
  mark?: string,
) => `<!doctype html><meta charset="utf-8"><title>Pompom</title>
<meta name="pompom-header" content="${header}"><meta name="pompom-file" content="${file}">${
  landing !== undefined && LANDING.test(landing)
    ? `<meta name="pompom-landing" content="${landing.replace(/'/g, "%27")}">`
    : ""
}${mark !== undefined && SHOW_MARK.test(mark) ? `<meta name="pompom-shown" content="${mark}">` : ""}
<script src="/signin.js"></script><body style="font:16px system-ui;margin:3em">
<p>Opening Pompom. If this page stays, this browser is blocking storage for this site: allow it, then <a href="/">go back to Pompom</a> and choose Open Pompom here, or run <code>pompom open</code> again.</p>`;

const SIGN_IN_SCRIPT = `try {
  const part = (n) => document.querySelector('meta[name="' + n + '"]').content;
  localStorage.setItem("pompom.header", part("pompom-header"));
  localStorage.setItem("pompom.file", part("pompom-file"));
  // The show that opened this tab, said by the page (a reload of it too, for two minutes) so a line
  // meant for it finds it (4.4, Codex's third recheck).
  const shown = document.querySelector('meta[name="pompom-shown"]');
  if (shown) sessionStorage.setItem("pompom.shown", shown.content + " " + Date.now());
  const landing = document.querySelector('meta[name="pompom-landing"]');
  location.replace("/" + (landing ? landing.content : ""));
} catch {}
`;

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>Pompom</title><body style="font:16px system-ui;margin:3em">
<p>The server is running. The browser view is not built yet: run <code>pnpm --filter @pompom/web build</code>.</p>`;

/** Start the local server. It listens on this computer's loopback only: 127.0.0.1, and ::1 when it has a friendly name. */
/** Run macOS's `open` to its end: resolved when it ended with 0 within five seconds, else refused. */
const openToEnd = (program: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<void>((resolve, reject) =>
    execFile(program, args, { env, timeout: 5000 }, (error) => (error ? reject(error) : resolve())),
  );

/** How long a file from the Dock waits for a restart or a move under way before it is left unanswered. */
const RESTART_WAIT_MS = 20_000;

/** Marks an open passed in-process from the window copy's channel; nothing outside can hold it. */
const WINDOW_COPY_MARK = Symbol("window copy");

/** How a drop's open was shown ("tab", "new tab"), and the mark its show gave a tab it opened (4.4). */
type DropShown = { shown: string; mark: string };

/** Whether `root` is this Mac's default vault, by real path. */
function isDefaultVault(root: string): boolean {
  const named = readMachineConfig().defaultVault;
  if (!named) return false;
  try {
    return realpathSync(named) === realpathSync(root);
  } catch {
    return false;
  }
}

/**
 * The body of Open's `open` for what the window copy received: from Finder only with its own-act
 * mark (Swift's check that Finder, the Dock or Spotlight sent it), from another program without
 * it; full paths, at most 50, and a count of more.
 */
export function receivedBody(
  fields: Record<string, unknown>,
): { paths?: string[]; from: "finder" | "other"; more?: number } | undefined {
  if (typeof fields.ownAct !== "boolean") return undefined;
  const paths = fields.paths ?? [];
  if (
    !Array.isArray(paths) ||
    paths.length > 50 ||
    !paths.every((p) => typeof p === "string" && p.startsWith("/") && p.length <= 4096)
  )
    return undefined;
  const more = fields.more ?? 0;
  if (!Number.isSafeInteger(more) || (more as number) < 0) return undefined;
  return {
    ...(paths.length ? { paths: paths as string[] } : {}),
    from: fields.ownAct ? "finder" : "other",
    ...((more as number) > 0 ? { more: more as number } : {}),
  };
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  /** The server's own start: a copy coming back is waited for from here (2.6). */
  const serverStart = Date.now();
  if (options.scriptGrantsDir !== undefined) useScriptGrantsDir(options.scriptGrantsDir);
  const log = options.log ?? (() => {});
  const vault = new Vault(options.vault);
  const cacheDir = checkCacheOutsideVault(options.cacheDir ?? cacheDirFor(vault.root), vault.root);
  /** The PDF text job, once started (further down), for the commands' status and Read again. */
  let pdfJobRef: PdfJobHost | undefined;
  const serverFile = join(cacheDir, "server.json");
  // The CLI's socket path must fit in the 104 bytes macOS allows one, with its ending: checked
  // before anything starts, as listening only fails with EINVAL.
  const loopback = options.cliOverLoopback ?? platform().cliOverLoopback;
  const socketPath = socketPathFor(vault.root, loopback);
  const bytes = Buffer.byteLength(socketPath);
  if (!loopback && bytes > SOCKET_PATH_MAX)
    throw new CommandError(
      "failed",
      `The CLI's socket path is too long (${bytes} bytes; at most ${SOCKET_PATH_MAX}): ${socketPath}. Set POMPOM_HOME to a shorter folder, such as ~/.pompom.`,
    );
  // Pompom's own folders are readable by this user only (release plan, section 4): others' access
  // is taken away at start where it can be, and the records refuse a cache that stays open.
  for (const dir of [machineDir(), cacheDir]) {
    // The cache is usually inside the machine folder, and then already checked.
    if (!existsSync(dir) || (dir === cacheDir && inside(machineDir(), cacheDir))) continue;
    const found = checkPrivateTree(dir);
    if (found.repaired.length)
      log(`Made ${found.repaired.length} of Pompom's own files and folders readable by you only.`);
    for (const f of found.refused) log(`Not private: ${f.path} ${f.why}.`);
    // The folder itself refused (inside one other users can change, or let in by an access list):
    // Pompom does not start, so nothing private is opened or written there; doctor says the same.
    const refused = found.refused.find((f) => f.path === dir);
    if (refused) throw new NotPrivate(refused.path, refused.why);
  }
  // The server is the vault's one writer for as long as it runs: it holds the vault lock, so a
  // second server, or a CLI writing on its own, is refused.
  let writer: VaultWriter;
  try {
    writer = new VaultWriter(vault, cacheDir, { hold: true, purpose: SERVER_PURPOSE });
  } catch (error) {
    // A damaged records file or vault lock keeps its own plain words, naming the file.
    if (error instanceof DamagedDatabase) throw error;
    // The cause kept, so a full disk is still told from the version's own faults (2.1; Codex).
    throw new Error((error as Error).message.replace("is being written by", "is already open in"), {
      cause: error,
    });
  }
  // Everything taken from here on is given back, newest first, if starting fails or on close.
  // Each step is attempted even if one before it fails, and the vault lock goes last.
  const undo: Array<{ name: string; step: () => unknown }> = [];
  const cleanup = (name: string, step: () => unknown) => undo.push({ name, step });
  cleanup("vault writer", () => writer.close());
  // The trash's index this process opened for the cache closes with the server: held open, Windows
  // lets no one delete it (Windows CI 41891811050). Next to last, after every user of it stops.
  cleanup("trash index", () => closeTrashIndexAt(cacheDir));
  const workerExits = new WorkerExitScope();
  let releasing: Promise<void> | undefined;
  const release = () =>
    (releasing ??= workerExits.run(async () => {
      for (const { name, step } of undo.splice(0).reverse()) {
        try {
          await timeCloseStep(name, step);
        } catch (error) {
          log(`While stopping: ${diagnostic(error)}`);
        }
      }
    }));
  /** Still starting: a start that fails stops history at once rather than letting it finish. */
  let starting = true;
  try {
    return await workerExits.run(serveVault);
  } catch (error) {
    await release();
    await workerExits.exited();
    throw error;
  } finally {
    starting = false;
  }

  async function serveVault(): Promise<RunningServer> {
    let vaultId: string | undefined;
    try {
      vaultId = ensureVaultId(writer);
      for (const problem of readSettings(vault).problems) log(`Settings: ${problem}`);
    } catch (error) {
      log(`The vault's settings could not be checked: ${diagnostic(error)}`);
    }
    // Changes a crash interrupted that could not be finished: said at every start until settled
    // (Today offers to finish them or put them back). Their files stay private to outside clients.
    // By number only: what a change did names its note, which may be private, and this is a log.
    try {
      for (const c of writer.needsYou())
        log(
          `Change ${c.id} was interrupted and waits for you: pompom change settle ${c.id} --how finish (or put-back).`,
        );
    } catch (error) {
      log(`Interrupted changes could not be checked: ${diagnostic(error)}`);
    }
    // The vault's git history. Opened and brought up to date in the background, so a large first
    // checkpoint never holds up the first screen; checkpoints wait for it in turn.
    // History gives way while the user is using Pompom: its long work waits for a quiet moment.
    let lastRequest = 0;
    const quiet = async () => {
      while (Date.now() - lastRequest < 300)
        await new Promise((r) => setTimeout(r, 300 - (Date.now() - lastRequest)));
    };
    const history = new VaultHistory(vault.root, cacheDir, writer.records, {
      log,
      quiet,
      // Pages showing a note's history refresh it; no note text goes with the message.
      onCheckpoint: () => {
        broadcast({ type: "history" });
      },
    });
    /** History opened and brought up to date, in the background. */
    let historyStarted: Promise<void> = Promise.resolve();
    /** The first full check of the vault has ended, well or badly. */
    let firstCheckEnded = () => {};
    const firstCheck = new Promise<void>((done) => {
      firstCheckEnded = done;
    });
    cleanup("history", async () => {
      if (starting) history.switchOff("Pompom did not start.");
      // History's work in hand ends before the records close, which would stop it with an error.
      await historyStarted;
      // Whatever is due when the server stops is checkpointed before the records close.
      await history.flushDue();
      // A page's read of history may still be running, its page gone: no git outlives the server.
      await history.close();
    });
    // One keychain for everything this server does: the user's own, unless a test gives another.
    // The server never shows a prompt to unlock the keyring: it may be running with nobody there.
    const keychain = options.keychain ?? platform().secrets(undefined, { background: true });
    // How model calls reach the model: Anthropic's API, or a stand-in a test gives.
    const transport = options.transport ?? anthropicTransport();
    /** Where this server is, for the links a notification opens; known once it listens. */
    let here = "";
    /**
     * Pompom Notifier, when it is installed: this server's own child, spoken to only through its
     * input and output. Under the test runner only when a test gives a program.
     */
    let helper: MacHelper | undefined;
    let startHelper: () => boolean = () => false;
    /** Pompom Capture, on a Mac, while this server holds the key (C.2). */
    let screenHelper: CaptureHelper | undefined;
    /** Whether a capture was tried while this server ran: only then is a missing permission said. */
    let screenTried = false;
    /** The key Capture was last told to hold, by name; null for none. */
    let screenKeyTold: string | null | undefined;
    /** A capture macOS refused: an open tray asks again, and says which setting to change. */
    const screenRefused = () => {
      screenTried = true;
      capturesChanged();
    };
    const helperProgram =
      options.notifierProgram ?? (process.env.VITEST ? undefined : notifierProgram());
    /**
     * Answer a reminder from the helper: the same core function as the commands, then its
     * notification goes, here and in every tab.
     */
    const answerFromHelper = (id: string, action: AnswerAction) => {
      try {
        const r = answerReminder(
          {
            vault,
            index: host.reader,
            records: writer.records,
            writer,
            now: (options.now ?? Date.now)(),
          },
          id,
          action,
        );
        // Only an answer carried out takes the notification back; one that was not opens
        // Pompom at the reminder (the helper does that) and the reminder stays open.
        if (r.key && CARRIED_OUT.includes(r.outcome)) retract([r.key]);
        log(`A reminder was answered from a notification: ${r.outcome}.`);
        return r.outcome;
      } catch (error) {
        log(`A reminder could not be answered: ${diagnostic(error)}`);
        return "open in Pompom";
      }
    };
    /**
     * Notification Centre brought in line with what is open: after the helper starts, and once
     * nothing is waiting, when the missed and held summaries go too.
     */
    const reconcile = () => {
      const open = writer.records.openReminders();
      // A summary stays while something it spoke for is still waiting.
      const keep = open.map((r) => r.key);
      for (const which of writer.records.liveSummaries()) keep.push(`pompom-${which}`);
      // Said once a day, so it stays until dismissed: opening Settings alone would clear it.
      keep.push(CAPTURE_REFUSED_KEY);
      // The morning notice until the check takes it back (core/tasks/reminders.ts).
      const morning = writer.records.meta("morning_notice_up");
      if (morning) keep.push(`pompom-morning-${(JSON.parse(morning) as [string])[0]}`);
      helper?.keep(keep);
    };
    /**
     * Reminders answered or gone: their notifications go, on the Mac and in every tab, and the
     * missed or held summary with the last one it spoke for.
     */
    const retract = (keys: string[]) => {
      if (!keys.length) return;
      helper?.retract(keys);
      reconcile();
      const live = writer.records.liveSummaries();
      const over = (["missed", "held"] as const).filter((w) => !live.includes(w));
      broadcast({
        type: "reminders answered",
        keys: [...keys, ...over.map((w) => `pompom-${w}`)],
      });
    };
    /**
     * A reminder or a fixed notice, as the boundary approved it. Every Pompom tab gets it for its
     * corner card and bell. The Mac gets one alert: through Pompom's notifier when it is there and
     * allowed; the AppleScript when it is not installed, not started or not yet decided, or when
     * macOS refused that one notice. A notifier you turned off in System Settings is not replaced.
     * Throws when the Mac's alert failed, so the check tries it again. Nothing when notifications
     * are off.
     */
    const deliver = async (n: Notice | { title: string; body: string; key?: string }) => {
      const a: Notice = { kind: "test", ...n };
      if (readSettings(vault).settings.notifications === "off") return;
      const key = a.key ?? `pompom-${a.kind}-${Date.now()}`;
      broadcast({
        type: "reminder",
        kind: a.kind,
        key,
        ...(a.actionId ? { id: a.actionId } : {}),
        ...(a.before ? { before: true } : {}),
        ...(a.later ? { later: a.later } : {}),
        ...(a.count ? { count: a.count } : {}),
        title: a.title,
        body: a.body,
      });
      await alertMac({
        key,
        title: a.title,
        body: a.body,
        ...(a.actionId ? { id: a.actionId } : {}),
        ...(a.before ? { before: true } : {}),
        ...(a.later ? { later: a.later } : {}),
      });
    };
    /**
     * The Mac's one alert, no tab told. False when it was not shown because the notifier is turned
     * off in System Settings; throws when it failed.
     */
    const alertMac = async (
      n: Omit<Parameters<MacHelper["show"]>[0], "open">,
    ): Promise<boolean> => {
      const shown = helper ? await helper.show({ ...n, open: here }) : "unavailable";
      if (shown === "shown") return true;
      // The helper did not say: nothing else is tried, so it is never shown twice; a reminder stays
      // waiting and goes again at the next check, a refused capture key at the next refusal, under
      // the same key, replacing itself while the helper runs.
      if (shown === "uncertain") throw new Error("The notifier did not answer in time.");
      if (shown === "unavailable" && helper?.state === "denied") return false;
      // Under the test runner, never the real Mac: a test gives its own stand-in, or none shows.
      const mac = options.notifyMac ?? (process.env.VITEST ? async () => {} : notifyMac);
      await mac(n.title, n.body);
      return true;
    };
    const sessions = new Sessions(writer.records);
    /** Said once, in the log and a plain notification, while the server waits to start. */
    let toldWaiting = false;
    async function tellWaiting(why: string, what: LockWaiting) {
      // Beside the vault lock too, every time, so a terminal refused meanwhile is told the server
      // waits to start, and for what, rather than to try again once it has finished.
      writer.noteWaiting(what);
      if (toldWaiting) return;
      toldWaiting = true;
      log(why);
      const mac = options.notifyMac ?? (process.env.VITEST ? async () => {} : notifyPlain);
      await mac("Pompom cannot start", "Run pompom doctor in Terminal.").catch(() => {});
    }
    /** What the server waits for, as the words a refused terminal and doctor are told. */
    const waitingFor = (now: { unavailable?: string; moving?: true }): LockWaiting =>
      // The store answered, but a move's leftovers say neither plain nor HTTPS (Codex r2).
      now.unavailable === "traces"
        ? "https-traces"
        : now.moving
          ? "https-move"
          : // Only "no keyring" is put right by doctor --fix; a locked or silent store is unlocked
            // (Claude review, round 3).
            now.unavailable === "none"
            ? "secrets-store"
            : "secrets-locked";
    /** Until the secrets store answers, the state is read again, as often as a key is looked for. */
    async function waitForAnswer(): Promise<Awaited<ReturnType<typeof readHttps>>> {
      for (;;) {
        const now = await readHttps(machineDir(), keychain, { record: true });
        if (now.state !== "unknown") {
          if (toldWaiting) log("The system's secrets store answers again.");
          writer.noteWaiting();
          return now;
        }
        await tellWaiting(
          `Pompom cannot tell whether it has moved to HTTPS (${now.why ?? "the system's secrets store did not answer"}). It waits, and tries again; pompom doctor says what to do.`,
          waitingFor(now),
        );
        await new Promise((r) => setTimeout(r, options.keyRetryMs ?? 60_000));
      }
    }
    // HTTPS per user (docs/https-plan.md): once this user has moved, every server serves HTTPS, and
    // a plain-HTTP side only says where Pompom went. Until then, everything is as it always was.
    // Read, and this start recorded beside its way in, under the HTTPS lock (Windows HTTPS plan,
    // "After Codex's recheck"): a terminal's move looking for servers either sees this one, and
    // waits for it to answer, or this one starts after `moved` and serves HTTPS.
    let httpsNow = await readHttpsAtStart({
      machine: machineDir(),
      secrets: keychain,
      socket: socketPath,
      vault: vault.root,
      log,
      waiting: () => writer.noteWaiting("https-move"),
    });
    writer.noteWaiting();
    cleanup("starting marker", () => clearStarting(socketPath));
    // The secrets store did not answer, and no file says: neither plain nor HTTPS until it does.
    if (httpsNow.state === "unknown") httpsNow = await waitForAnswer();
    const secure = httpsNow.state === "moved";
    const secureHost = httpsNow.file?.host ?? HTTPS_HOST;
    if (secure && process.env.VITEST && secureHost === HTTPS_HOST)
      throw new Error("Tests must serve HTTPS under a name of their own, never pompom.localhost.");
    // Before the clients are changed below, which a file that cannot be read refuses.
    if (vaultId)
      try {
        const aside = setAsideUnreadableClients(vaultId);
        if (aside)
          log(
            "The list of connected apps could not be read, so it was set aside beside its place. Connect your apps again in Settings.",
          );
      } catch (error) {
        log(`The list of connected apps can be neither read nor set aside: ${diagnostic(error)}`);
      }
    let tls: ServerTls | undefined;
    if (secure) {
      tls = await waitForKey();
      // Before any request is answered: every session and outside client's token from before the
      // move is cancelled, since one may have been caught over plain HTTP. Done at every start, by
      // time, so a crash part way does it again and anything made since is kept. "Before" is
      // before this vault's first start serving HTTPS (kept with its clients), so whatever a
      // server still on plain HTTP issued after the move was written goes too.
      const movedAt = httpsNow.file?.movedAt ?? Date.now();
      let before = vaultId ? movedAt : Date.now();
      let tokens = 0;
      try {
        if (vaultId) {
          const r = cancelClientsBeforeHttps(vaultId, movedAt, Date.now(), {
            keepApps: httpsNow.file?.keepApps === true,
          });
          before = r.since;
          tokens = r.cancelled;
        }
      } catch (error) {
        throw new PlainError(
          "failed",
          `Outside clients' tokens from before the move to HTTPS could not be cancelled, so Pompom will not start (${diagnostic(error)}).`,
        );
      }
      const signedOut = sessions.cancelBefore(before);
      if (signedOut || tokens)
        log(
          `Moved to HTTPS: ${signedOut} browser sessions and ${tokens} outside clients' tokens from before the move were cancelled.`,
        );
    }
    /**
     * The server's certificate and key. One that cannot be read does not crash the server (under
     * the login service it would restart for ever): it waits, says so once in a notification, and
     * tries again, so pompom doctor --fix puts it right.
     */
    async function waitForKey(): Promise<ServerTls & { renewed: boolean }> {
      let waited = false;
      for (;;) {
        try {
          const t = await serverTls({ machine: machineDir(), secrets: keychain, host: secureHost });
          if (t.renewed) log("Pompom's HTTPS certificate was renewed.");
          if (t.renewFailed)
            log(`The HTTPS certificate could not be renewed yet: ${t.renewFailed}`);
          if (waited) log("Pompom's HTTPS key can be read again.");
          writer.noteWaiting();
          return t;
        } catch (error) {
          if (!(error instanceof NoServerKey)) throw error;
          waited = true;
          // A locked or silent store is unlocked: doctor --fix makes no new key while it is so.
          await tellWaiting(
            `${error.message}${error.unanswered ? " Pompom tries again each minute." : ""}`,
            error.unanswered ? "secrets-locked" : "https-key",
          );
          await new Promise((r) => setTimeout(r, options.keyRetryMs ?? 60_000));
        }
      }
    }
    const host = await IndexHost.start(
      vault,
      cacheDir,
      options.indexSliceMs !== undefined ? { sliceMs: options.indexSliceMs } : {},
    );
    cleanup("index host", () => host.close());
    const allowedHosts = new Set<string>();
    const allowedOrigins = new Set<string>();
    /** Open change feeds, each with the session it signed in with. */
    const sockets = new Map<WebSocket, string>();
    /** Sessions ended now (a window copy's end): their feeds closed at once, not at the next broadcast. */
    const endFeeds = (ids: readonly string[]) => {
      if (ids.length === 0) return;
      const gone = new Set(ids);
      for (const [s, id] of sockets) if (gone.has(id)) s.terminate();
    };
    // The Dock app's window copy (docs/dock-step2-plan.md, 2.2), started by the default vault's
    // server only, while the code's constant and the `dock-app` piece hold.
    const copyProgram = options.windowCopy;
    const copyPlanned =
      (options.windowBuilt ?? WINDOW_BUILT) &&
      (options.features ?? featuresAtStart())["dock-app"] &&
      copyProgram !== undefined &&
      existsSync(copyProgram.program) &&
      (copyProgram.defaultVault ?? isDefaultVault(vault.root));
    /** The hashes of the tokens a copy comes back with after a restart (2.6). */
    const attachTokens = new AttachTokens(join(cacheDir, "window-attach.json"));
    // No copy can come back for a window session left from before, unless a copy may come back with
    // its token: then they are kept while the server waits for it (2.6).
    if (!copyPlanned || !attachTokens.held()) {
      sessions.endWindowSessions();
      if (!attachTokens.clear())
        log("The Dock app's window copy's token could not be cleared from the cache.");
    }
    /** Ask's streams (part L): each bound to the one connection that asked for it, and its session. */
    const askStreams = new Map<string, { ws: WebSocket; session: string }>();
    /** The limits on panels other programs ask for, kept while the server runs. */
    const panelLimits = new PanelLimits();
    /** The limits on what Pompom's page asks (panels, finds), and On this Mac's finder and row ids. */
    const pageLimits = new PageLimits();
    const onThisMac = {
      finder: new SpotlightFinder(options.spotlight ? { spawn: options.spotlight } : {}),
      ids: new FoundIds(),
      // Spotlight leaves out what macOS guards only on a Mac. Under the test runner only when a
      // test gives its own folders: never the real Documents, which a read would make macOS ask
      // about (Claude review).
      ...(platform().system === "darwin" && (options.guardedFolders || !process.env.VITEST)
        ? {
            guarded: new GuardedFolders({
              home: ownPlacesFor(vault.root, cacheDir).home,
              statePath: join(machineDir(), "on-this-mac.json"),
              ...(options.spotlight ? { spawn: options.spotlight } : {}),
              ...options.guardedFolders,
            }),
          }
        : {}),
    };
    // A Spotlight search still running ends with the server (Claude review).
    cleanup("Mac searches", () => {
      onThisMac.finder.stop();
      onThisMac.guarded?.stop();
    });
    /** Each tab's focus and whether it is hidden, so `show` reaches the tab the user used last. */
    const tabs = new Tabs<WebSocket>();
    /** Told each time a tab speaks on its feed: a show waiting for a window's tab (3.1). */
    const tabSpoke = new Set<() => void>();
    /**
     * The feed of a window's tab: the one the copy named, or with no name the window tab used last;
     * waited for up to `ms` when it has not connected yet (a window shown again after its feed
     * dropped, or reloaded after a crash). Only a current window session's (docs/dock-step3-plan.md,
     * 3.1).
     */
    const windowTab = (named: string | undefined, ms: number) => {
      const ok = (s: string) => sessions.current(s) && sessions.isWindow(s);
      const open = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;
      const find = () =>
        named !== undefined ? tabs.named(named, ok, open) : tabs.last(ok, open)?.socket;
      const now = find();
      if (now) return Promise.resolve(now);
      return new Promise<WebSocket | undefined>((resolve) => {
        const spoke = () => {
          const ws = find();
          if (!ws) return;
          tabSpoke.delete(spoke);
          clearTimeout(timer);
          resolve(ws);
        };
        const timer = setTimeout(() => {
          tabSpoke.delete(spoke);
          resolve(undefined);
        }, ms);
        timer.unref();
        tabSpoke.add(spoke);
      });
    };
    /** Sessions whose app window was recorded in this run: written once per run, not per message. */
    const appSeen = new Set<string>();
    /** A place kept for Pompom's app window, opened again with none open, until its minute is up. */
    let showWaiting:
      | {
          event: string | null;
          before: ReadonlySet<string>;
          arrived: () => void;
          mark?: string | undefined;
        }
      | undefined;
    /**
     * The tabs each recent show opened, by the show's mark (the page says it, or the app window took
     * the show's place): `${session}:${tab}` and the tab's own id, newest first. A reload or a copy
     * of the tab says the same mark: each is kept, so closing one leaves the others the line
     * (Codex's fourth recheck). At most 8 tabs a mark, the newest 32 marks. Tabs closed since are
     * let go first, so copies opened and closed never push out a tab still open (Codex's fifth
     * recheck); one reloading says its mark again as it comes back.
     */
    const markedTabs = new Map<string, { key: string; tab: string }[]>();
    const markTab = (mark: string, key: string, tab: string) => {
      const stillOpen = (t: { key: string; tab: string }) =>
        tabs.named(
          t.tab,
          (s) => t.key === `${s}:${t.tab}`,
          (ws) => ws.readyState === WebSocket.OPEN,
        ) !== undefined;
      const was = (markedTabs.get(mark) ?? []).filter((t) => t.key !== key && stillOpen(t));
      markedTabs.delete(mark);
      markedTabs.set(mark, [{ key, tab }, ...was].slice(0, 8));
      while (markedTabs.size > 32) markedTabs.delete(markedTabs.keys().next().value as string);
    };
    /** The show running now: each waits for the one before, so a place kept for the app window
     * is only ever the newest show's, and no other show delivers meanwhile (Codex). */
    const settled: Promise<unknown> = Promise.resolve();
    let showing = settled;
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
    /**
     * Notices kept for the next tab that speaks (`tell`'s `next`, or the window's page not yet
     * connected), each until its minute is up; one of each kind, the newest.
     */
    let noticesWaiting: {
      notice: TabNotice;
      until: number;
      before: ReadonlySet<string>;
      /** For the Dock app's window the show brought, and the tab it named, never another (Codex). */
      to?: { tab: string | undefined };
      /** Only for the tab one of these shows opened (4.4, Codex's second recheck). */
      marks?: readonly string[];
    }[] = [];
    /**
     * The Dock app's window the last show brought forward, by its tab's id when the copy named it,
     * for half a minute: what is told after that show goes to that window, not to the tab used
     * last (docs/dock-steps4-6-plan.md, 4.4).
     */
    let shownWindow: { tab: string | undefined; until: number } | undefined;
    /**
     * Tabs that said they hold words not yet saved, by the tab's own id within its session, kept
     * across a dropped connection (Codex): only the tab saying it saved clears it, or an hour gone
     * without coming back, since a closed tab would otherwise hold every update for ever (its words
     * stay in the tab, and in its own recovery, to be saved when it is back).
     */
    const unsaved = new Map<string, { connected: number; gone?: number }>();
    /**
     * The notes each tab holds unsaved typing in, as it last said (night filing's "not while you
     * write"), with the tab's connections that said so (a tab opens several): once the last of them
     * drops, the claim is kept for 30 seconds, then let go.
     */
    const typing = new Map<string, { notes: string[]; from: Set<WebSocket>; gone?: number }>();
    const typingIn = (paths: string[]) => {
      const now = Date.now();
      const held = new Set<string>();
      for (const [k, t] of typing)
        if (t.gone !== undefined && now - t.gone > 30 * 1000) typing.delete(k);
        else for (const n of t.notes) held.add(n);
      return paths.filter((p) => held.has(p));
    };
    /** Related notes, when the piece is on (made once the index is up, below). */
    let related: RelatedHost | undefined;
    /** Search by meaning, when its piece is on (made with the PDFs' job, below). */
    let meaning: MeaningHost | undefined;
    // Completion's phrases: counted in a worker, held between calls; an answer waits at most
    // 300 ms for a context being counted (docs/completion-plan.md, sections 3 and 11).
    const phraseCounter = new PhraseCounterHost();
    const phrases = new PhraseHolder({ count: phraseCounter.count, deadline: 300 });
    // Started now, in the background, so the first ghost is not lost to the worker's start-up.
    phraseCounter.warm();
    cleanup("phrase host", () => phraseCounter.close());
    /** When a tab last said a key was pressed (at most once in 5 seconds while typing). */
    let lastKey = 0;
    /**
     * The user is writing: a tab holds unsaved words, or a key was pressed in the last 30 seconds. The
     * claim alone is not enough, since it clears each time saving catches up (related notes'
     * reader slows while this is true, docs/related-notes-plan.md, section 5).
     */
    const writingNow = () =>
      Date.now() - lastKey < 30 * 1000 ||
      [...typing.values()].some((t) => t.gone === undefined || Date.now() - t.gone < 30 * 1000);
    const holdsUnsaved = () => {
      for (const [k, t] of unsaved)
        if (t.connected > 0 || Date.now() - (t.gone ?? 0) < 60 * 60 * 1000) return true;
        else unsaved.delete(k);
      return false;
    };
    let needs: Needs | undefined;
    /**
     * How many things the pages have been told, with a mark of this run of the server. Each answer
     * of the API carries it as it was when its request began, and each feed opens with it as it is
     * now, so a page whose first data is older than its feed knows to ask again (api.ts).
     */
    const run = randomBytes(6).toString("hex");
    let toldCount = 0;
    const toldNow = () => `${run}.${toldCount}`;
    const broadcast = (message: unknown) => {
      if (message && typeof message === "object") needs?.changed(message);
      const event = eventFor("browser", message);
      if (event === null) return;
      toldCount++;
      const text = JSON.stringify(event);
      for (const [s, id] of sockets) {
        // A feed whose session has ended hears nothing more about the vault.
        if (!sessions.current(id)) s.terminate();
        else if (s.readyState === WebSocket.OPEN) s.send(text);
      }
    };

    const needsContext = new Context({
      index: host.reader,
      writer,
      history,
      cacheDir,
      client: "browser",
      features: options.features ?? featuresAtStart(),
      ...(options.byService ? { byService: true } : {}),
    });
    const keptNeeds = new Needs(needsContext, () => broadcast({ type: "needs" }));
    needs = keptNeeds;
    cleanup("Needs you", () => {
      keptNeeds.close();
      needsContext.close();
    });
    void keptNeeds.start();

    // The Dock menu's list (docs/dock-steps4-6-plan.md, 5.1, 5.4): judged again with the titles, so
    // a place made Private leaves the menu before the change finishes. Declared before anything
    // that may call it, a request or a watcher's event during the start (Claude's review).
    let dockMenu: DockMenu | undefined;
    // Any Markdown file: the grants Pompom's page uses are watched, so another program's edit is
    // taken in as for a note. Told by grant id alone.
    // Another program's edit judges the Dock menu again too, as a privacy change (5.1): a private
    // tag added there takes the file's title out of the menu at once.
    const openedWatch =
      vaultId && (options.features ?? featuresAtStart())["opened-files"]
        ? new OpenedWatcher(
            vaultId,
            () => ownPlacesFor(vault.root, cacheDir),
            (grant) => {
              broadcast({ type: "opened", grant });
              void dockMenu?.recheck();
            },
            // A watch lost: the Dock menu is built again (within a second), reading its outside
            // files afresh.
            { lost: () => dockMenu?.changed() },
          )
        : undefined;
    if (openedWatch) cleanup("opened files watch", () => openedWatch.stop());

    // A server on plain HTTP stops the moment this user moves to HTTPS, whoever started it (by
    // hand, or a restart that failed): from then on it answers nothing but "moved", issues no
    // session or token, and ends, so the next start serves HTTPS. `https.json` is looked at again
    // whenever it changes, at every request and every second.
    let movedAway = false;
    let saidMoved: ((reason: string) => void) | undefined;
    const moved = new Promise<string>((resolve) => {
      saidMoved = resolve;
    });
    let seenHttps = "";
    /** The plain server's answers under way, so a move can cut off one already being sent. */
    const answering = new Set<ServerResponse>();
    const watchAnswers = (s: NetServer) =>
      s.on("request", (_req: IncomingMessage, res: ServerResponse) => {
        answering.add(res);
        res.once("close", () => answering.delete(res));
      });
    const movedNow = (): boolean => {
      if (secure || movedAway) return movedAway;
      let seen = "";
      try {
        const st = statSync(httpsFile(machineDir()), { throwIfNoEntry: false });
        if (st) seen = `${st.mtimeMs}:${st.size}:${st.ino}`;
      } catch {
        seen = "cannot be looked at";
      }
      if (seen === seenHttps) return false;
      seenHttps = seen;
      const f = readHttpsFile(machineDir());
      if (f === "none" || (f !== "unreadable" && f.state !== "moved")) return false;
      movedAway = true;
      const reason =
        "Pompom moved to HTTPS, so this server, still on plain HTTP, stopped. Start it again: it then serves HTTPS.";
      log(reason);
      for (const ws of sockets.keys()) ws.terminate();
      // An answer already being sent (a large file, say) is cut off; one not yet started gets the
      // moved answer from the check after its handler.
      for (const res of answering) if (res.headersSent) res.destroy();
      saidMoved?.(reason);
      return true;
    };
    if (!secure) {
      const httpsTimer = setInterval(movedNow, options.httpsCheckMs ?? 1000);
      httpsTimer.unref();
      cleanup("HTTPS timer", () => clearInterval(httpsTimer));
    }

    /**
     * Whether a request's Authorization carries a connected app's token: if so, the app is
     * cancelled now. Never fails the request any other way: a store that cannot be read refuses.
     */
    /**
     * Tokens seen at the browser's address whose cancelling could not be written yet (the clients'
     * file locked or unreadable), by hash: refused on every way in, the terminal's included, kept
     * in a file of their own so a restart still refuses them, and written every five seconds until
     * done (Codex's review and recheck).
     */
    let cancelling = vaultId ? cancellingHeld(vaultId) : new Set<string>();
    let cancellingTimer: ReturnType<typeof setInterval> | undefined;
    const cancelAgain = () => {
      if (!vaultId) return;
      try {
        // Those held here too: one whose own file could not be written is known nowhere else.
        applyCancelling(vaultId, cancelling);
        cancelling = new Set();
        clearInterval(cancellingTimer);
        cancellingTimer = undefined;
      } catch {
        // Tried again at the next tick.
      }
    };
    const keepCancelling = () => {
      cancellingTimer ??= setInterval(cancelAgain, 5_000);
      cancellingTimer.unref?.();
    };
    cleanup("token cancellation timer", () => clearInterval(cancellingTimer));
    if (cancelling.size) {
      cancelAgain();
      if (cancelling.size) keepCancelling();
    }
    const appTokenAtBrowser = (authorization: string | undefined): boolean => {
      const token = /^Bearer (pp_[A-Za-z0-9_-]{43})$/.exec(authorization ?? "")?.[1];
      if (!token || !vaultId) return false;
      if (isCancelling(cancelling, token)) return true;
      try {
        if (!refuseAppAtBrowser(vaultId, token)) return false;
      } catch (error) {
        log(
          `A token at the browser's address could not be looked up yet, so it is refused everywhere until it can be: ${diagnostic(error)}`,
        );
        try {
          holdCancelling(vaultId, token);
        } catch (held) {
          log(`It could not be kept for after a restart either: ${diagnostic(held)}`);
        }
        cancelling = new Set([...cancelling, ...cancellingHeld(vaultId)]);
        if (!isCancelling(cancelling, token)) cancelling.add(tokenHash(token));
        keepCancelling();
        return true;
      }
      log("A connected app's token was used at the browser's address: that app was disconnected.");
      return true;
    };
    const app = new Hono();
    /** Look for reminders now; set once reminders are set up. */
    let checkDue: () => void = () => {};
    /** Records an outside client's call; set once the routes for clients are made. */
    let guestAuditOf:
      | ((c: HonoContext, outcome: string, client?: string | null) => void)
      | undefined;
    // A request must name this server as its host, so a web page cannot reach it by DNS rebinding.
    app.use("*", async (c, next) => {
      if (movedNow()) {
        c.header("Cache-Control", "no-store");
        return c.json(JSON.parse(MOVED_JSON), 410);
      }
      if (!allowedHosts.has(c.req.header("host") ?? "")) {
        if (c.req.path.startsWith("/guest/")) guestAuditOf?.(c, "refused: unknown host");
        return c.text("Unknown host", 421);
      }
      // Browsers say where a request came from. Only the app itself, or a person typing the address,
      // may use the API or read files; another site's page is turned away before any work is done.
      const site = c.req.header("sec-fetch-site");
      if (
        site &&
        site !== "same-origin" &&
        site !== "none" &&
        (c.req.path.startsWith("/api/") ||
          c.req.path.startsWith("/file/") ||
          c.req.path.startsWith("/capture/") ||
          c.req.path.startsWith("/site-icon/") ||
          c.req.path.startsWith("/opened-file/") ||
          c.req.path === SCREEN_CAPTURE_PATH ||
          c.req.path.startsWith("/guest/"))
      ) {
        if (c.req.path.startsWith("/guest/")) guestAuditOf?.(c, "refused: from a browser");
        return c.text("Not from this app", 403);
      }
      await next();
      // A request let in before the move and still being answered when it came gives out nothing
      // (Codex's recheck).
      if (movedNow()) {
        // The answer made is dropped whole: its body cancelled, so a file it was reading is let
        // go, and its headers unset, so a length or type of its own never reaches the new one.
        const made = c.res;
        made.body?.cancel().catch(() => {});
        c.res = undefined as unknown as Response;
        c.res = new Response(MOVED_JSON, {
          status: 410,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
        return;
      }
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Referrer-Policy", "no-referrer");
      c.header("Cross-Origin-Resource-Policy", "same-origin");
      // No outside link's host is looked up before it is clicked, and no page of Pompom's asks for
      // the camera, microphone, screen or location: refused here for the Dock app's window, where
      // macOS 14 has no other way to refuse location (docs/dock-step3-plan.md, 3.2).
      c.header("X-DNS-Prefetch-Control", "off");
      c.header(
        "Permissions-Policy",
        "camera=(), microphone=(), display-capture=(), geolocation=()",
      );
    });

    // A run's identity: the CLI checks it before routing a command here.
    const instance = randomBytes(8).toString("hex");
    // Which Pompom this is, so a CLI of another version knows not to half-work with it.
    const about = { protocol: PROTOCOL, version: pompomVersion() };
    /** The served web app's build, once the browser view is set up (below). */
    let webBuild: () => { build?: string } = () => ({});
    // The pieces that are on, as they were when the server started: its commands, and what the
    // screens are told in /api/status for the parts that have no command (features.ts).
    const features = options.features ?? featuresAtStart();
    const ON = options.commands ? onlyOn(options.commands, features) : commandsOn(features);
    // Captures (docs/capture-step2-plan.md part B): checked beside the server's work, a few at a
    // time, each in a worker of its own; at start, what a stop left is finished first.
    const captureVault = vaultId;
    /**
     * A Keep given while checking, carried out here on the main thread with the server's writer
     * once its check ends, or when a round finds one a stop left (part D). Ids only in the log.
     */
    /** How long a page that gave a Save while checking has to carry it out itself, once checked. */
    const TAB_CARRIES_MS = options.tabCarriesMs ?? 30_000;
    const carryTimers = new Set<ReturnType<typeof setTimeout>>();
    const keepOnceChecked = (id: string, force = false) => {
      if (!captureVault) return;
      let queue: ReturnType<typeof openQueue>["queue"] | undefined;
      try {
        queue = openQueue(vault.root, captureVault).queue;
        const q = queue;
        const done = withPdfStore(cacheDir, (pdfStore) =>
          carryOut(q, vault, writer, id, {
            author: AUTHOR,
            force,
            ...(pdfStore ? { pdfStore } : {}),
          }),
        );
        // Carried out here after the page's while: nothing else tells the pages, so the Captures
        // count would stay one too many until the next capture or the hourly round.
        if (force && done !== null) capturesChanged();
        // Left for the page that gave it (Day-first D: it adds it under its open day's hold), or
        // not yet due: carried out here once the page has had its while, whatever it did.
        if (!force && done === null) {
          const later = setTimeout(() => {
            carryTimers.delete(later);
            keepOnceChecked(id, true);
          }, TAB_CARRIES_MS);
          later.unref();
          carryTimers.add(later);
        }
      } catch (error) {
        // The error's kind only: a writer's message can name a note.
        log(
          `Capture ${id} could not be kept once checked (${error instanceof Error ? error.name : "error"}).`,
        );
      } finally {
        queue?.close();
        // A tab's fallback can save, fail or return a destination question after onChecked
        // already fired. Tell the tray then too, so a returned answer is visible at once.
        capturesChanged();
      }
    };
    const captures =
      captureVault && ON.some((c) => c.name === "capture submit")
        ? new CaptureChecker({
            open: () => openQueue(vault.root, captureVault).queue,
            onPending: keepOnceChecked,
            // The tray's count follows each check that lands.
            onChecked: () => capturesChanged(),
            log,
            ...(options.holdCaptureChecks ? { hold: options.holdCaptureChecks } : {}),
          })
        : undefined;
    /**
     * Tell Pompom's own pages how many captures wait (part E): the count only, never a title, so
     * an open tray follows without polling. Only browser sessions hear the change feed.
     */
    const capturesChanged = () => {
      if (!captures || !captureVault) return;
      let queue: ReturnType<typeof openQueue>["queue"] | undefined;
      try {
        queue = openQueue(vault.root, captureVault).queue;
        broadcast({ type: "captures", waiting: waitingCount(queue) });
      } catch {
        // The next change tells it again.
      } finally {
        queue?.close();
      }
    };
    /**
     * At start and every hour: what a stop left finished (partly kept captures settled by the
     * journal), then housekeeping (expiry, the 24-hour purges, stale Keeps, old receipts and
     * damaged copies), and anything left checking checked again.
     */
    const captureRound = (first: boolean) => {
      if (!captures || !captureVault) return;
      try {
        const { queue, recheck } = openQueue(vault.root, captureVault, {
          ...(first ? { check: true } : {}),
          scan: true,
          journal: () => journalOf(writer),
        });
        const due = pendingDue(queue);
        queue.close();
        captures.add(...recheck);
        for (const id of due) keepOnceChecked(id);
        if (!first) capturesChanged();
      } catch (error) {
        log(`The capture queue could not be ${first ? "opened" : "tidied"}: ${diagnostic(error)}`);
      }
    };
    if (captures && captureVault) {
      cleanup("capture queue", () => captures.stop());
      cleanup("capture carry timers", () => {
        for (const t of carryTimers) clearTimeout(t);
        carryTimers.clear();
      });
      captureRound(true);
      const captureTimer = setInterval(() => captureRound(false), 60 * 60 * 1000);
      captureTimer.unref();
      cleanup("capture sweep timer", () => clearInterval(captureTimer));
    }
    /** Runs index updates one batch at a time; made once the server listens. */
    let scheduler: ChangeScheduler | undefined;
    /** The paths each request writes, so a page save's answer hears only of its own (save-wait plan). */
    const requestWrites = new AsyncLocalStorage<Set<string>>();
    /** Whether the last index update failed: then nothing that relies on the index goes ahead. */
    let indexFailed = false;
    let cookieName = "pompom_session";
    /** The pages' Content Security Policy: as it always was, or the HTTPS origin's once moved. */
    let pageCsp = APP_CSP;
    /** The session a request belongs to: the cookie and the page's own second part must match. */
    const sessionOf = (
      cookies: string | undefined,
      second: string | undefined,
      kind: "header" | "file",
      path = "",
    ) => sessions.check(cookie(cookies, cookieName), second, kind, path);

    /** Run one command for one kind of client, from `/api/<words>`. Every shell uses this. */
    /** Commands running now, and when one that writes last ran: so a new version waits for quiet. */
    let running = 0;
    let lastWrite = 0;
    /** Pompom's own writes to the vault so far, so a command is known to have written or not. */
    let vaultWrites = 0;
    /** Set once Pompom is moving to a new version: no new command starts. */
    let stopping = false;
    const httpsBusy = () =>
      stopping ||
      holdsUnsaved() ||
      running > 0 ||
      screenHelper?.crosshairOpen === true ||
      Date.now() - lastWrite < 2 * 60 * 1000;
    const httpsRestart = new HttpsRestartGate(httpsBusy);
    const runCommand = async (c: HonoContext, client: Client, guest?: { id: string }) => {
      if (stopping || httpsRestart.held)
        return c.json(
          {
            error: {
              code: "failed",
              message: "Pompom is restarting. Try again in a moment.",
            },
          },
          503,
        );
      running++;
      try {
        return await runCommandNow(c, client, guest);
      } finally {
        running--;
        // A long command that wrote counts from when it ended.
        if (writes(c)) lastWrite = Date.now();
        // Whatever it did, even refused part way, the tray's count is told again.
        const effects = commandOf(c)?.effects;
        if (effects?.queue === "write" && effects.count !== false) capturesChanged();
      }
    };
    /** The command a request names, if this server runs it. */
    const commandOf = (c: HonoContext) => {
      const name = c.req.path
        .replace(/^\/(api|guest|control\/run)\//, "")
        .split("/")
        .join(" ");
      return ON.find((cmd) => cmd.name === name);
    };
    /** Whether the command a request names changes the vault or Pompom's records. */
    const writes = (c: HonoContext) => {
      const name = c.req.path
        .replace(/^\/(api|guest|control\/run)\//, "")
        .split("/")
        .join(" ");
      const command = ON.find((cmd) => cmd.name === name);
      return (
        command !== undefined &&
        (command.effects.vault === "write" ||
          command.effects.cache === "write" ||
          command.effects.queue === "write" ||
          command.effects.pdfStore === "write")
      );
    };
    const runCommandNow = async (c: HonoContext, client: Client, guest?: { id: string }) => {
      lastRequest = Date.now();
      const writesBefore = vaultWrites;
      const prefix =
        client === "guest" ? "/guest/" : client === "control" ? "/control/run/" : "/api/";
      const name = c.req.path.slice(prefix.length).split("/").join(" ");
      const command: Command | undefined = ON.find((cmd) => cmd.name === name);
      if (!command || !allows(command, client))
        return c.json({ error: { code: "not_found", message: "No such command" } }, 404);
      // JSON only: a page on another site cannot send JSON here without a preflight this server refuses.
      if (!(c.req.header("content-type") ?? "").startsWith("application/json")) {
        return c.json({ error: { code: "usage", message: "Send JSON" } }, 415);
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: { code: "usage", message: "The body is not valid JSON" } }, 400);
      }
      if (command.effects.vault === "write" || command.effects.cache === "write")
        lastWrite = Date.now();
      const input = command.input.safeParse(body);
      if (!input.success) {
        return c.json(
          {
            error: {
              code: "usage",
              message: input.error.issues
                .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
                .join("\n"),
            },
          },
          400,
        );
      }
      // Open from Finder: believed only once the peer check finds the genuine Open at the other end
      // of this connection, which it is while it waits for the answer (docs/markdown-reader-step3-plan.md).
      // Or the window copy's own open, passed in-process from its channel, whose peer was checked
      // when it attached (windowReceived below); no request on a socket can set that.
      const fromOpen =
        client === "control" &&
        command.name === "open" &&
        (input.data as { from?: unknown }).from === "finder" &&
        ((c.env as { windowCopy?: unknown } | undefined)?.windowCopy === WINDOW_COPY_MARK ||
          ((c.env as { incoming?: IncomingMessage } | undefined)?.incoming !== undefined &&
            (await (options.peerCheck ?? noPeer)(
              (c.env as { incoming: IncomingMessage }).incoming.socket as Socket,
            ).catch(() => false))));
      // The user opened Pompom: the terminal's `pompom` and `pompom open` (run in the terminal's
      // own process, they reach the server as the control socket's `show`), or Open given a document
      // or started by an own act (its checked `finder` sends). A Quit of the Dock app's they kept is
      // over, and the copy starts again (6.1), waited for (at most five seconds) so the place shows
      // in its window, not in a tab. Not a boundary: any program of this user can ask the same.
      // Never the window copy's own sends (its received files, its Dock menu), passed in-process
      // with its mark: a send of the copy's still on its way must not undo a Quit said since (Codex).
      const ownCopy =
        (c.env as { windowCopy?: unknown } | undefined)?.windowCopy === WINDOW_COPY_MARK;
      const personOpens =
        !ownCopy &&
        ((command.name === "show" && client === "control") ||
          (command.name === "open" && fromOpen));
      if (personOpens && windowCopy?.reopen()) await windowCopy.nextAttach(REOPEN_ATTACH_MS);
      let errorBody: { status: number; text: string } | undefined;
      try {
        const refuse = () => {
          throw new CommandError(
            "failed",
            "The index could not take in the latest changes, so this was not done. Try again.",
          );
        };
        // Every change seen before the wait began, however many arrive during it, so steady change by
        // other programs cannot hold a request for ever (docs/save-wait-plan.md, step 1). For the
        // terminal and outside clients, the Private rule's gate: also every write Pompom itself makes
        // until the gate lets go, since another request may make a note private meanwhile, and some
        // reads answer from the index without reading the file again.
        const settle = async () => {
          if (!scheduler) return;
          if (!(await scheduler.caughtUp())) refuse();
          if ((client === "cli" || client === "guest") && !(await scheduler.ownIdle())) refuse();
        };
        const ctx = new Context({
          index: host.reader,
          writer,
          client,
          signal: c.req.raw.signal,
          // The pieces this server runs: a command's own parts follow them too (night filing's marks).
          features,
          settle,
          history,
          keychain,
          transport,
          cacheDir,
          ...(related ? { related } : {}),
          ...(meaning ? { meaning } : {}),
          phrases,
          // One clock for commands and reminders, so a Focus session and a reminder agree.
          ...(options.now ? { now: options.now() } : {}),
          notifier: deliver,
          notifierInstalled: () => startHelper(),
          notifierState: () => {
            helper?.status();
            return { state: helper?.state ?? "absent", installed: helper !== undefined };
          },
          retract,
          focusChanged: () => checkDue(),
          iconsChanged: () => broadcast({ type: "site icons" }),
          needs: (ctx) => keptNeeds.get(ctx),
          // Night filing waits while a tab holds unsaved typing in a note it would write.
          typingIn,
          // Only a server its keeper starts again offers the safe address's window (Windows).
          ...(client === "browser" && options.byService ? { byService: true } : {}),
          // Showing in Pompom's tab, for the control socket's `show` and `open` alone.
          ...(client === "control"
            ? {
                show: showFor(c.env),
                tell,
              }
            : {}),
          ...(fromOpen ? { fromOpen } : {}),
          // The open panel, for the user's own choice and for another program's guarded request.
          ...(options.chooser && client !== "guest"
            ? { chooser: options.chooser, panelLimits }
            : {}),
          // Pompom's own page: its session (for On this Mac's row ids), its limits and the finder.
          // Pompom's own page: its limits and the finder; its session (for On this Mac's row ids)
          // looked up only for the two commands that use it.
          ...(client === "browser" ? { pageLimits, onThisMac } : {}),
          ...(client === "browser" &&
          (command.name === "opened find" || command.name === "opened choose")
            ? (() => {
                const pageSession = sessionOf(
                  c.req.header("cookie"),
                  c.req.header("x-pompom-session"),
                  "header",
                );
                return pageSession ? { pageSession } : {};
              })()
            : {}),
          // Ask's answer as it is written (part L), to the asking page's own feeds only: never
          // every tab, and never a guest or the terminal.
          ...(client === "browser" && command.name === "ask"
            ? (() => {
                const pageSession = sessionOf(
                  c.req.header("cookie"),
                  c.req.header("x-pompom-session"),
                  "header",
                );
                if (!pageSession) return {};
                return {
                  askProgress: (stream: string, p: AskProgress) => {
                    const to = askStreams.get(stream);
                    // Only the connection that asked for this stream, of this page's session, and
                    // while that session lasts.
                    if (!to || to.session !== pageSession || !sessions.current(to.session)) return;
                    const event = eventFor("browser", { type: "ask-progress", stream, ...p });
                    if (event === null || to.ws.readyState !== WebSocket.OPEN) return;
                    to.ws.send(JSON.stringify(event));
                  },
                };
              })()
            : {}),
          // The Dock app's copy, for doctor from the terminal and Settings' report (6.3).
          ...(client === "cli" || client === "browser"
            ? {
                dockApp: () => ({
                  copy: windowCopy?.state ?? "off",
                  menuPending: dockMenu?.pending ?? false,
                }),
              }
            : {}),
          // Pompom Capture's key and state, for `capture key` (C.2; never a guest).
          ...(screenHelper && (client === "browser" || client === "cli")
            ? {
                screenCapture: {
                  setKey: (key: Parameters<CaptureHelper["setKey"]>[0]) => {
                    screenKeyTold = key?.name ?? null;
                    return screenHelper ? screenHelper.setKey(key) : Promise.resolve(false);
                  },
                  status: () => screenHelper?.status() ?? Promise.resolve(undefined),
                },
              }
            : {}),
          // Open's default-app jobs, for Settings and the terminal (never a guest).
          ...(options.defaultApps && (client === "browser" || client === "cli")
            ? { defaultApps: options.defaultApps }
            : {}),
          ...(guest ? { guest } : {}),
          ...(captures ? { checkCapture: (id: string) => captures.add(id) } : {}),
          ...(pdfJobRef
            ? {
                pdfJob: {
                  progress: () => pdfJobRef?.progress,
                  readAgain: (path?: string) =>
                    pdfJobRef?.readAgain(path) ?? Promise.resolve(false),
                },
              }
            : {}),
        });
        // The terminal and outside clients read only once the index has Pompom's own latest edits,
        // so a note just made private is never shown from an older index row. Edits by other apps
        // arrive with the watcher, a moment later: the limit written down in the plan.
        if (client === "cli" || client === "guest") await settle();
        // For an outside client, the response body is made inside core's last check, under the
        // lock, in the same step as that check: nothing is decided after it.
        // The terminal's answer and its error too, and an outside client's error: each made into the
        // response inside the check.
        let body: string | undefined;
        // Own changes from here on are this request's writes (or another's made meanwhile): a failure
        // of any of them is told in the page's answer, even if it came before the wait began (Codex).
        const since = scheduler?.mark();
        const wrote = new Set<string>();
        const ran = await requestWrites
          .run(wrote, () =>
            runForClient(
              command,
              ctx,
              input.data,
              client === "guest" || client === "cli"
                ? (out) => {
                    body = JSON.stringify(out);
                  }
                : undefined,
              client === "cli" || client === "guest"
                ? (error) => {
                    if (error instanceof CommandError)
                      errorBody = {
                        status: STATUS[error.code],
                        text: JSON.stringify({
                          error: {
                            code: error.code,
                            message: error.message,
                            ...(error.data ? { data: error.data } : {}),
                          },
                        }),
                      };
                  }
                : undefined,
            ),
          )
          .finally(async () => {
            // Setup may stop at "finish", or just put Today away. Re-read even after a refusal; a
            // failure here never changes the setup's own answer.
            if (command.name === "https setup")
              await keptNeeds.safeAddressChanged().catch(() => {});
          });
        // A command that wrote answers once the index has its changes, so whatever runs next, a
        // search or a rename, sees them.
        // The terminal's commands wait inside runForClient, before their last checks.
        // The page waits only for Pompom's own changes (its write among them), which go before other
        // programs' changes: steady outside change cannot hold a save's answer (step 2). Waits before
        // a write, as a move's, still see every change (settle).
        // Only when it did write: a command that may write but wrote nothing (`table make` working
        // out the change for the editor's own text) has nothing to wait for, and waiting would hold
        // the editor for as long as the index is busy with other work (15 November 2026: / Table
        // took two seconds on a busy vault).
        if (
          command.effects.vault === "write" &&
          client !== "cli" &&
          client !== "guest" &&
          vaultWrites !== writesBefore &&
          scheduler &&
          !(await scheduler.ownCaughtUp(since, wrote.size ? wrote : undefined))
        )
          refuse();
        // The Dock menu follows what you open (5.1). Forget, a setting (the switch, a tag made
        // private) and an outside file written or closed are judged at once, before the answer.
        if (DOCK_MENU_AT_ONCE.has(command.name)) await dockMenu?.recheck();
        else if (DOCK_MENU_CHANGES.has(command.name)) dockMenu?.changed();
        // The page using a grant keeps it watched; a grant closed is watched no more.
        const grantUsed = (input.data as { id?: unknown }).id;
        if (openedWatch && command.name === "opened close") {
          // One or all (--all), from any client (the terminal's too, Claude's review): each closed
          // id is watched no more.
          const ids = (ran.output as { ids?: unknown } | undefined)?.ids;
          for (const one of Array.isArray(ids) ? ids : [])
            if (typeof one === "string") openedWatch.close(one);
        } else if (openedWatch && client === "browser" && command.name.startsWith("opened ")) {
          if (typeof grantUsed === "string") {
            openedWatch.use(grantUsed);
          }
        }
        // A grant made or closed, from any client: every page lists them again (Files, Settings),
        // told by the grant's id alone.
        if (GRANT_CHANGES.has(command.name)) {
          const out = ran.output as { grant?: unknown } | undefined;
          const given = out?.grant as unknown;
          const made =
            typeof given === "string"
              ? given
              : typeof (given as { id?: unknown } | undefined)?.id === "string"
                ? (given as { id: string }).id
                : undefined;
          const closedIds = (ran.output as { ids?: unknown } | undefined)?.ids;
          const grants =
            command.name === "opened close"
              ? (Array.isArray(closedIds) ? closedIds : []).filter(
                  (g): g is string => typeof g === "string",
                )
              : typeof made === "string"
                ? [made]
                : [];
          for (const grant of grants) broadcast({ type: "opened", grant });
        }
        if (ran.leftOut) c.header("x-pompom-left-out", "1");
        if (body !== undefined)
          return c.body(body, 200, { "content-type": "application/json; charset=utf-8" });
        return c.json(ran.output);
      } catch (error) {
        // Made under the check already: sent as it was made.
        if (errorBody)
          return c.body(errorBody.text, errorBody.status as never, {
            "content-type": "application/json; charset=utf-8",
          });
        if (error instanceof CommandError)
          return c.json(
            {
              error: {
                code: error.code,
                message: error.message,
                ...(error.data ? { data: error.data } : {}),
              },
            },
            STATUS[error.code],
          );
        log(`Error in ${command.name}: ${diagnostic(error)}`);
        return c.json(
          {
            error: { code: "failed", message: "Something went wrong. The server log has details." },
          },
          500,
        );
      }
    };
    /**
     * The registry's one server-only way to run a command (docs/dock-steps4-6-plan.md, 4.3): for a
     * file the window copy handed over, run with its bytes attached and its route set here. It needs
     * the window copy's mark, which only this module holds, and no route or socket request reaches
     * it. The command must take the attachment's route and be on; a refusal is thrown as for any
     * caller. Counted as a running command, so a new version waits for it, and the tray told after.
     */
    const runInternal = async (
      name: string,
      attachment: Attachment,
      mark: symbol,
    ): Promise<unknown> => {
      if (mark !== WINDOW_COPY_MARK) throw new CommandError("refused", "Not from the Dock app.");
      const command: Command | undefined = ON.find((cmd) => cmd.name === name);
      if (!command || !mayAttach(command, attachment))
        throw new CommandError("not_found", "No such command");
      // A restart or a move under way is waited for by the caller (dockStaged), never refused
      // here: a refusal would make the copy give the file up (Codex recheck).
      running++;
      lastRequest = Date.now();
      const ctx = new Context({
        index: host.reader,
        writer,
        client: "control",
        features,
        history,
        cacheDir,
        attachment,
        ...(options.now ? { now: options.now() } : {}),
        ...(captures ? { checkCapture: (id: string) => captures.add(id) } : {}),
      });
      let wrote = false;
      try {
        const out = await requestWrites.run(new Set<string>(), () => runAttached(command, ctx));
        wrote = true;
        return out;
      } finally {
        ctx.close();
        running--;
        // As for a request: only a command that did its work counts as a recent write.
        if (wrote) lastWrite = Date.now();
        if (command.effects.queue === "write" && command.effects.count !== false) capturesChanged();
      }
    };

    // Everything that shows the vault needs a signed-in browser. The app's own files carry no vault
    // data, so the sign-in screen can load.
    app.use("/api/*", async (c, next) => {
      if (!sessionOf(c.req.header("cookie"), c.req.header("x-pompom-session"), "header"))
        return c.json(
          {
            error: {
              code: "signed_out",
              message: "Pompom is not open in this browser. Run pompom open.",
            },
          },
          401,
        );
      // Read before the work: a change told while it is under way may not be in its answer.
      const told = toldNow();
      await next();
      c.header("x-pompom-told", told);
    });
    // A picture or PDF an opened file shows (Any Markdown file): keyed for that one file, as an
    // attachment is, under a key path no vault path can have (it starts with "/").
    app.use("/opened-file/*", async (c, next) => {
      let rest = "";
      try {
        rest = c.req.path
          .slice("/opened-file/".length)
          .split("/")
          .map(decodeURIComponent)
          .join("/");
      } catch {
        return c.text("Bad path", 400);
      }
      if (!sessionOf(c.req.header("cookie"), c.req.query("k"), "file", `/opened/${rest}`))
        return c.text("Not open in this browser", 401);
      await next();
    });
    // A capture's picture for the card (capture-step3 plan, part A item 3): keyed for that capture
    // and revision, under a key path no vault path can have (it starts with "/").
    app.use("/capture/*", async (c, next) => {
      const m = /^\/capture\/([0-9a-z]{16})\/([1-9]\d{0,15})$/.exec(c.req.path);
      if (!m) return c.text("Not found", 404);
      if (!sessionOf(c.req.header("cookie"), c.req.query("k"), "file", `/capture/${m[1]}/${m[2]}`))
        return c.text("Not open in this browser", 401);
      await next();
    });
    // A site's icon for a link: keyed for that one icon, under a key path no vault path can have.
    app.use("/site-icon/*", async (c, next) => {
      const m = /^\/site-icon\/((?:[0-9a-f]{2}){1,300})$/.exec(c.req.path);
      if (!m) return c.text("Not found", 404);
      if (!sessionOf(c.req.header("cookie"), c.req.query("k"), "file", `/site-icon/${m[1]}`))
        return c.text("Not open in this browser", 401);
      await next();
    });
    app.use("/file/*", async (c, next) => {
      let path = "";
      try {
        path = c.req.path.slice("/file/".length).split("/").map(decodeURIComponent).join("/");
      } catch {
        return c.text("Bad path", 400);
      }
      // Each address carries a key for that one file.
      if (!sessionOf(c.req.header("cookie"), c.req.query("k"), "file", path))
        return c.text("Not open in this browser", 401);
      await next();
    });

    app.get("/api/status", (c) =>
      c.json(
        statusFor("browser", {
          vault: vault.root,
          instance,
          ...about,
          ...webBuild(),
          // The page's own protocol: a page below it reloads at rest (docs/version-check-plan.md, 4).
          pageProtocol: PAGE_PROTOCOL,
          features,
          ...host.status,
        }),
      ),
    );

    // The key that captures the screen, for the Captures tray. It only says: nothing on the page
    // starts a capture (19 December 2026). Only a signed-in browser session may ask.
    const pageSession = (c: HonoContext) =>
      sessionOf(c.req.header("cookie"), c.req.header("x-pompom-session"), "header") !== undefined;
    const signedOut = (c: HonoContext) =>
      c.json(
        {
          error: {
            code: "signed_out",
            message: "Pompom is not open in this browser. Run pompom open.",
          },
        },
        401,
      );
    app.get(SCREEN_CAPTURE_PATH, async (c) => {
      c.header("Cache-Control", "no-store");
      if (!pageSession(c)) return signedOut(c);
      // Pompom's own key too, so the page can show it (2 December 2026: the
      // key was on but shown nowhere near it): its name, or null when it is off; and whether
      // Capture holds that very key now, as Capture says, so a key it could not take is never
      // shown as working (Codex review and recheck). held is left out when Capture did not answer
      // within a second, so the tray never waits long on it.
      const helperNow = screenHelper;
      if (!helperNow) return c.json({ available: false, key: null });
      let key: ReturnType<typeof screenKey> = null;
      try {
        key = screenKey();
      } catch {
        key = null;
      }
      const status = await helperNow.status(SCREEN_STATUS_WAIT_MS).catch(() => undefined);
      if (!status) return c.json({ available: true, key: key?.name ?? null });
      // Not said before the first try, when macOS has not asked yet. A picture can come without the
      // permission too, of the desktop alone (an Intel Mac, 17 December 2026).
      const allowIn = screenTried && !status.recording ? screenSettingName() : undefined;
      const allow = allowIn ? { allowIn } : {};
      if (!key) return c.json({ available: true, key: null, ...allow });
      const held = status.key?.code === key.code && status.key.mods === key.mods;
      return c.json({ available: true, key: key.name, held, ...allow });
    });
    // The one-time link from pompom serve or pompom open: swapped for a session, then gone. The
    // cookie is set here; the page keeps the other two parts in its own storage, then opens the app.
    app.get("/signin", (c) => {
      c.header("Cache-Control", "no-store");
      c.header("Content-Security-Policy", pageCsp);
      // A window code is never taken from an address: used up and refused here.
      const got = sessions.exchange(c.req.query("code") ?? "");
      if (!got) return c.html(SIGN_IN_FAILED, 403);
      c.header(
        "Set-Cookie",
        // The browser keeps the cookie for 400 days, its limit; the session itself ends after 30
        // days without use, so someone using Pompom every day stays signed in.
        `${cookieName}=${got.cookie}; ${secure ? "Secure; " : ""}HttpOnly; SameSite=Strict; Path=/; Max-Age=${400 * 24 * 60 * 60}`,
      );
      return c.html(signedInPage(got.header, got.file, got.landing, got.mark));
    });
    // The code in a request body (docs/dock-step2-plan.md, 2.5): how the Dock app's window signs in,
    // so its code is never in an address. An Origin that is present must be Pompom's own; `null`
    // is refused. A window session's cookie lives only while the window copy runs (no Max-Age).
    app.post("/signin", bodyLimit({ maxSize: 4096 }), async (c) => {
      c.header("Cache-Control", "no-store");
      c.header("Content-Security-Policy", pageCsp);
      const origin = c.req.header("origin");
      if (origin !== undefined && !allowedOrigins.has(origin)) return c.html(SIGN_IN_FAILED, 403);
      const type = c.req.header("content-type") ?? "";
      let code: unknown;
      try {
        if (type.startsWith("application/json"))
          code = ((await c.req.json()) as { code?: unknown }).code;
        else if (type.startsWith("application/x-www-form-urlencoded"))
          code = new URLSearchParams(await c.req.text()).get("code");
      } catch {
        code = undefined;
      }
      const got = typeof code === "string" ? sessions.exchange(code, { body: true }) : undefined;
      if (!got) return c.html(SIGN_IN_FAILED, 403);
      c.header(
        "Set-Cookie",
        `${cookieName}=${got.cookie}; ${secure ? "Secure; " : ""}HttpOnly; SameSite=Strict; Path=/${
          got.window ? "" : `; Max-Age=${400 * 24 * 60 * 60}`
        }`,
      );
      return c.html(signedInPage(got.header, got.file, got.landing, got.mark));
    });
    // The signed-out page's button (docs/signin-button-plan.md): set once the opener is.
    let askedFromPage: ReturnType<typeof pageSignIn> | undefined;
    /** Whether a copy is running that shows go to (6.4): set with the window copy's part below. */
    let windowShowsNow: (() => boolean) | undefined;
    app.use("/signin/open", async (c, next) => {
      await next();
      // On every answer, the limit's refusal included (Codex).
      c.res.headers.set("Cache-Control", "no-store");
    });
    app.post("/signin/open", pageSignInLimit, async (c) => {
      if (!askedFromPage)
        return c.json({ opened: false, reason: "busy", why: "Try again in a moment." }, 503);
      const { status, answer } = await askedFromPage({
        contentType: c.req.header("content-type"),
        origin: c.req.header("origin"),
        fetchSite: c.req.header("sec-fetch-site"),
        body: await c.req.text(),
      });
      return c.json(answer, status as 200);
    });
    // Whether Safari's signed-out page offers "Open Pompom's own app" (6.4): a copy is running that
    // shows go to. Yes or no only; asking it starts nothing.
    app.get("/signin/app", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ app: windowShowsNow?.() ?? false });
    });
    app.get("/signin.js", (c) => {
      c.header("Content-Type", "text/javascript; charset=utf-8");
      c.header("Cache-Control", "no-store");
      return c.body(SIGN_IN_SCRIPT);
    });

    let openFiles = 0;
    app.post("/api/*", ownBodyLimit, (c) => runCommand(c, "browser"));

    // Outside clients (step 14): programs with a token of their own. A browser always says where a
    // request came from and a program does not, so any Origin, or a Sec-Fetch-Site other than none,
    // is turned away before anything else: a web page cannot call here, or ask to connect. No CORS.
    // Every call is recorded, accepted or not, by the client its token names (if any), the
    // command's registry name or "unknown", and how it ended: never the token, the input or text.
    const tokenOf = (c: HonoContext) =>
      /^Bearer (pp_[A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") ?? "")?.[1];
    const guestAudit = (c: HonoContext, outcome: string, client?: string | null) => {
      const name = c.req.path.slice("/guest/".length).split("/").join(" ");
      const command = ON.find((cmd) => cmd.name === name);
      const known = command && allows(command, "guest") ? command.name : "unknown";
      let id = client;
      if (id === undefined) {
        const token = tokenOf(c);
        id = token && vaultId ? (clientByToken(vaultId, token)?.id ?? null) : null;
      }
      try {
        writer.records.guestCall(Date.now(), id, known, outcome);
      } catch (error) {
        log(`The client call record could not be written: ${diagnostic(error)}`);
      }
    };
    guestAuditOf = guestAudit;
    /** One answer for every token that does not work, whatever the reason. */
    const NO_TOKEN = NO_TOKEN_ANSWER;
    /**
     * The routes for outside clients, the same wherever they are reached: over TCP, and on the
     * terminal's socket for `pompom mcp` (docs/https-plan.md, section 3), each checking the token,
     * the grants and the audit record in the same way, except that asking to connect is the
     * terminal's way in alone (S1). The socket's other routes stay the terminal's.
     */
    /** A program's captures being received, across every listener. */
    const captureBusy = new Map<string, number>();
    const guestRoutes = (a: Hono, door: "port" | "terminal") => {
      a.use("/guest/*", async (c, next) => {
        // A token seen at the browser's address and not yet cancelled on disk is refused here too.
        const held = tokenOf(c);
        if (held && isCancelling(cancelling, held)) {
          guestAudit(c, "refused: being cancelled");
          return c.json(NO_TOKEN, 401);
        }
        const site = c.req.header("sec-fetch-site");
        if (c.req.header("origin") !== undefined || (site !== undefined && site !== "none")) {
          guestAudit(c, "refused: from a browser");
          return c.json({ error: { code: "refused", message: "Not from a browser" } }, 403);
        }
        await next();
        c.header("Cache-Control", "no-store");
      });
      if (ON.some((cmd) => cmd.name === SUBMIT))
        a.post(
          "/guest/capture/submit",
          ...(captureAdmission(
            (c) => {
              const token = tokenOf(c);
              const found = token && vaultId ? clientByToken(vaultId, token) : null;
              return found?.state === "approved" ? { id: found.id, scope: found.scope } : null;
            },
            (c, status, outcome, id) => {
              guestAudit(c, outcome, id);
              return status === 401
                ? c.json(NO_TOKEN, 401)
                : c.json(
                    {
                      error: {
                        code: "refused",
                        message:
                          "Two captures from this program are still being received. Try again when one finishes.",
                      },
                    },
                    429,
                  );
            },
            captureBusy,
          ) as [MiddlewareHandler, MiddlewareHandler]),
        );
      a.post("/guest/*", guestBodyLimit);
      a.post("/guest/*", async (c) => {
        const name = c.req.path.slice("/guest/".length).split("/").join(" ");
        const command = ON.find((cmd) => cmd.name === name);
        const token = tokenOf(c);
        const found = token && vaultId ? clientByToken(vaultId, token) : null;
        if (!command || !allows(command, "guest")) {
          guestAudit(c, "not_found", found?.id ?? null);
          return c.json({ error: { code: "not_found", message: "No such command" } }, 404);
        }
        // Asking to connect is only through the terminal's own way in (`pompom client connect`,
        // `pompom mcp`), which only this account can use: over the port any program of any account
        // on this computer could ask under any name (security card S1, 27 November 2026).
        if (command.guest === "connect" && door === "port") {
          guestAudit(c, "refused: connect over the port", found?.id ?? null);
          return c.json(
            {
              error: {
                code: "refused",
                message:
                  "Ask to connect from this computer's terminal: pompom client connect --name <name>.",
              },
            },
            403,
          );
        }
        let guest: { id: string } | undefined;
        if (command.guest !== "connect") {
          if (found?.state !== "approved") {
            guestAudit(c, found ? `not ${found.state}` : "no client", found?.id ?? null);
            return c.json(NO_TOKEN, 401);
          }
          guest = { id: found.id };
          touchClient(vaultId as string, found.id);
        }
        const res = await runCommand(c, "guest", guest);
        // A connect call is attributed by its token too, if it carries one.
        guestAudit(c, res.status < 400 ? "ok" : `error ${res.status}`, guest?.id);
        return res;
      });
      a.all("/guest/*", (c) => {
        guestAudit(c, "refused: not POST");
        return c.json({ error: { code: "usage", message: "Use POST" } }, 405);
      });
    };
    guestRoutes(app, "port");

    // Attachments, through the vault's path policy. They render in a sandbox: an SVG or HTML file can
    // never run script with this site's access. A large picture asked for at a width (`?w=`) comes
    // as a small preview, and an iPhone picture as a JPEG the browser can draw, both made once into
    // the cache (docs/code-and-pictures-plan.md, section 2, items 8 and 9); the vault is never written.
    const readAt = promisify(fsRead);
    const copies = new PictureCopies(cacheDir, {
      stat: (p) => vault.stat(p),
      // Through the path policy's descriptor, read without holding the server's other work.
      read: async (p, most) => {
        const { fd, size } = vault.open(p);
        try {
          // The size as opened, not as first looked at: a larger file put there meanwhile is refused.
          if (size > most) throw new Error("Too large for a copy");
          const out = Buffer.alloc(size);
          let got = 0;
          while (got < size) {
            const { bytesRead } = await readAt(fd, out, got, size - got, got);
            if (!bytesRead) break;
            got += bytesRead;
          }
          return out.subarray(0, got);
        } finally {
          closeSync(fd);
        }
      },
    });
    /**
     * An opened file's body, counted in openFiles until its stream closes. A HEAD request (which
     * Hono answers through the GET handler, its body thrown away unread, so the stream would never
     * close) gets the headers only and the file closed now.
     */
    const fileBody = (c: HonoContext, fd: number): Response => {
      if (c.req.method === "HEAD") {
        closeSync(fd);
        openFiles--;
        return c.body(null);
      }
      const stream = createReadStream("", { fd, autoClose: true });
      stream.once("close", () => openFiles--);
      return c.body(Readable.toWeb(stream) as unknown as ReadableStream);
    };
    app.get("/opened-file/*", (c) => {
      let grantId: string;
      let rel: string;
      try {
        const parts = c.req.path.slice("/opened-file/".length).split("/").map(decodeURIComponent);
        grantId = parts.shift() ?? "";
        rel = parts.join("/");
      } catch {
        return c.text("Bad path", 400);
      }
      if (!vaultId) return c.text("Not found", 404);
      if (openFiles >= MAX_OPEN_FILES) return c.text("Busy, try again", 503);
      const got = openOpenedFile(vaultId, ownPlacesFor(vault.root, cacheDir), grantId, rel);
      // Fixed words: never where anything is.
      if (!got.ok) return c.text(got.status === 400 ? "Bad path" : "Not found", got.status);
      openFiles++;
      c.header("Content-Type", TYPES[got.ext] ?? "application/octet-stream");
      c.header("Content-Length", String(got.size));
      c.header("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
      c.header("Cache-Control", "no-store");
      return fileBody(c, got.fd);
    });

    // A link's site icon: only a name from the cache's own list, only for Pompom's page.
    app.get("/site-icon/:name", (c) => {
      if (!ON.some((cmd) => cmd.name === "link icon")) return c.text("Not found", 404);
      const got = readIconNamed(cacheDir, c.req.param("name"));
      if (!got) return c.text("Not found", 404);
      c.header("Content-Type", got.type);
      c.header("Content-Length", String(got.bytes.length));
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Content-Security-Policy", "sandbox; default-src 'none'");
      c.header("Cache-Control", "private, max-age=86400");
      return c.body(new Uint8Array(got.bytes));
    });

    /** Picture copies for captures' previews, made once and kept for the server's life. */
    let captureCopies: ReturnType<typeof capturePictureCopies> | undefined;
    app.get("/capture/:id/:revision", async (c) => {
      const id = c.req.param("id");
      const revision = Number(c.req.param("revision"));
      if (!captureVault || !ON.some((cmd) => cmd.name === "capture picture"))
        return c.text("Not found", 404);
      if (openFiles >= MAX_OPEN_FILES) return c.text("Busy, try again", 503);
      // Counted while its copy is made too, as /file's are.
      openFiles++;
      let streaming = false;
      let queue: ReturnType<typeof openQueue>["queue"] | undefined;
      try {
        queue = openQueue(vault.root, captureVault).queue;
        captureCopies ??= capturePictureCopies(queue.root);
        const asked = Number(c.req.query("w") ?? "");
        const got = await capturePicture(queue, captureCopies, {
          id,
          revision,
          width: Number.isInteger(asked) && asked > 0 && asked <= 10_000 ? asked : 960,
        });
        if (got === "busy") return c.text("Busy, try again", 503);
        if (got === null) return c.text("No picture to show", 415);
        c.header("Content-Type", got.type);
        c.header("X-Content-Type-Options", "nosniff");
        c.header("Content-Security-Policy", "sandbox; default-src 'none'");
        c.header("Cache-Control", "no-store");
        if ("bytes" in got) {
          c.header("Content-Length", String(got.bytes.length));
          return c.body(new Uint8Array(got.bytes));
        }
        // Opened without following a link, and only a plain file in the capture's folder.
        const fd = openSync(got.file, constants.O_RDONLY | constants.O_NOFOLLOW);
        const st = fstatSync(fd);
        if (!st.isFile()) {
          closeSync(fd);
          return c.text("No picture to show", 415);
        }
        streaming = true;
        c.header("Content-Length", String(st.size));
        return fileBody(c, fd);
      } catch (error) {
        if (error instanceof CommandError && error.code === "conflict")
          return c.text("That capture has changed", 409);
        return c.text("Not found", 404);
      } finally {
        queue?.close();
        if (!streaming) openFiles--;
      }
    });

    app.get("/file/*", async (c) => {
      const raw = c.req.path.slice("/file/".length);
      let path: string;
      try {
        path = raw.split("/").map(decodeURIComponent).join("/");
      } catch {
        return c.text("Bad path", 400);
      }
      if (!mayServeFile("browser")) return c.text("Not found", 404);
      if (openFiles >= MAX_OPEN_FILES) return c.text("Busy, try again", 503);
      const wide = Number(c.req.query("w") ?? "");
      if (isHeic(path) || wide > 0) {
        // Counted while its copy is made too, so waiting requests keep within the limit.
        openFiles++;
        let streaming = false;
        try {
          const copy = wide > 0 ? await copies.preview(path, wide) : null;
          const shown = copy ?? (isHeic(path) ? await copies.full(path) : null);
          // Opened without following a link, and only a plain file: a copy of Pompom's own making.
          let fd: number | undefined;
          let size: number | undefined;
          if (shown)
            try {
              fd = openSync(shown.file, constants.O_RDONLY | constants.O_NOFOLLOW);
              const st = fstatSync(fd);
              if (st.isFile()) size = st.size;
              else {
                closeSync(fd);
                fd = undefined;
              }
            } catch {
              fd = undefined;
            }
          if (shown && fd !== undefined && size !== undefined) {
            streaming = true;
            c.header("Content-Type", shown.type);
            c.header("Content-Length", String(size));
            c.header("Content-Security-Policy", "sandbox; default-src 'none'");
            c.header("Cache-Control", "no-store");
            return fileBody(c, fd);
          }
          // An iPhone picture this computer cannot convert: the editor shows a quiet card instead.
          if (isHeic(path))
            return c.text(
              copies.busy ? "Busy, try again" : "This computer cannot show iPhone pictures",
              copies.busy ? 503 : 415,
            );
        } finally {
          if (!streaming) openFiles--;
        }
      }
      try {
        // Streamed from a descriptor the path policy checked, never read whole into memory.
        const { fd, size } = vault.open(path);
        openFiles++;
        // An HTML attachment is shown as its text, never as a page (Codex: a page's links can ask
        // the network ahead of time, which the sandbox does not stop).
        const ext = extname(path).toLowerCase();
        c.header(
          "Content-Type",
          ext === ".html" || ext === ".htm"
            ? "text/plain; charset=utf-8"
            : (TYPES[ext] ?? "application/octet-stream"),
        );
        c.header("Content-Length", String(size));
        c.header(
          "Content-Security-Policy",
          "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
        );
        c.header("Cache-Control", "no-store");
        return fileBody(c, fd);
      } catch (error) {
        if (error instanceof PathError) return c.text("Not part of the vault", 403);
        return c.text("Not found", 404);
      }
    });

    // The browser view.
    const web = options.webInMemory && options.webRoot ? readTree(options.webRoot) : undefined;
    // Which build of the web app is served: its page's own digest, so an open page hears of an
    // install that keeps the version (a branch's), and reloads at rest (api.ts). Read again only
    // when the file changes.
    let builtAt = -1;
    let built: string | undefined;
    webBuild = () => {
      try {
        if (web) {
          const page = web.get("index.html");
          if (page && builtAt < 0) {
            built = createHash("sha256").update(page).digest("hex").slice(0, 16);
            builtAt = 0;
          }
        } else if (options.webRoot) {
          const file = join(options.webRoot, "index.html");
          const at = statSync(file).mtimeMs;
          if (at !== builtAt) {
            built = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
            builtAt = at;
          }
        }
      } catch {
        built = undefined;
        builtAt = -1;
      }
      return built ? { build: built } : {};
    };
    app.get("*", (c) => {
      c.header("Content-Security-Policy", pageCsp);
      const root = options.webRoot;
      const rel = c.req.path === "/" ? "index.html" : c.req.path.slice(1);
      // A backslash or a colon is no part of the web app's names, and on Windows a backslash
      // separates folders: `/..%5C..%5Cx` would leave the folder (Hono decodes %5C).
      if (/[\\:]/.test(rel) || rel.split("/").some((p) => p === ".." || p.startsWith(".")))
        return c.text("Not found", 404);
      if (web) {
        const found = web.has(rel) ? rel : "index.html";
        const bytes = web.get(found);
        if (!bytes) return c.html(NOT_BUILT);
        c.header("Content-Type", TYPES[extname(found)] ?? "application/octet-stream");
        return c.body(bytes);
      }
      if (!root || !existsSync(join(root, "index.html"))) return c.html(NOT_BUILT);
      const file = join(root, rel);
      const target = existsSync(file) ? file : join(root, "index.html");
      c.header("Content-Type", TYPES[extname(target)] ?? "application/octet-stream");
      return c.body(new Uint8Array(readFileSync(target)));
    });

    // The web app is only ever served at the browser's address (the HTTPS port, or plain HTTP),
    // never at the terminal's way in, which has its own (`control`, below). A connected app's
    // token is only ever sent over the terminal's way in, so one seen here is refused before
    // anything else runs, and its app cancelled (Windows HTTPS plan, section 7): at the Node
    // listener itself, ahead of the adapter (which turns some requests away before Hono sees
    // them), and for the requests Node answers by itself, CONNECT and an unknown Expect (Codex).
    const refusedAtBrowser = (req: IncomingMessage): boolean => {
      if (!appTokenAtBrowser(req.headers.authorization)) return false;
      const path = (req.url ?? "").split("?")[0] ?? "";
      if (path.startsWith("/guest/")) {
        const name = path.slice("/guest/".length).split("/").join(" ");
        const command = ON.find((cmd) => cmd.name === name);
        try {
          writer.records.guestCall(
            Date.now(),
            null,
            command && allows(command, "guest") ? command.name : "unknown",
            "refused: a connected app's token at the browser's address",
          );
        } catch (error) {
          log(`The client call record could not be written: ${diagnostic(error)}`);
        }
      }
      return true;
    };
    const honoListener = getRequestListener(app.fetch);
    const browserListener: RequestListener = (req, res) => {
      if (!refusedAtBrowser(req)) return void honoListener(req, res);
      req.resume();
      res.writeHead(401, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Connection: "close",
      });
      res.end(JSON.stringify(NO_TOKEN_ANSWER));
    };
    /** The requests Node answers without a request listener, looked at first. */
    const guardBrowser = <S extends Server>(s: S): S => {
      s.on("checkExpectation", (req: IncomingMessage, res: ServerResponse) => {
        refusedAtBrowser(req);
        res.writeHead(417, { Connection: "close" });
        res.end();
      });
      s.on("connect", (req: IncomingMessage, socket: Duplex) => {
        refusedAtBrowser(req);
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
      });
      return s;
    };
    // Under HTTPS, every socket at the port is a front that reads each connection's first byte and
    // hands it to the TLS side or the plain side (https-front.ts).
    let tlsSide: HttpsServer | undefined;
    /** The certificate this server serves now, to know when the one on disk is another. */
    let servedCert = tls?.cert ?? "";
    let front: ReturnType<typeof splitFront> | undefined;
    /** Pompom's HTTPS address, once the port is known; the plain side sends people there. */
    let secureOrigin = "";
    if (tls) {
      const limits: Limits = { ...LIMITS, ...options.frontLimits };
      tlsSide = createHttpsServer(
        {
          cert: tls.cert,
          key: tls.key,
          minVersion: "TLSv1.2",
          handshakeTimeout: limits.handshakeMs,
          headersTimeout: limits.headersMs,
          requestTimeout: limits.requestMs,
          keepAliveTimeout: limits.keepAliveMs,
          // Each request's time looked at every second, not every 30.
          connectionsCheckingInterval: 1_000,
        },
        browserListener,
      );
      guardBrowser(tlsSide);
      const side = tlsSide;
      cleanup("TLS listener", () => void side.close());
      const plainSide = guardBrowser(
        createServer(movedHandler(() => secureOrigin, appTokenAtBrowser)),
      );
      plainSide.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
        appTokenAtBrowser(req.headers.authorization);
        refuseUpgrade(req, socket);
      });
      front = splitFront(tlsSide, plainSide, limits);
    }
    const portServer = (): NetServer =>
      front ? createNetServer(front.onConnection) : guardBrowser(createServer(browserListener));
    // This person's own port unless one is given (service/port.ts).
    const listenPort = options.port ?? portForServe();
    let server: NetServer;
    const held = options.listen?.four;
    const heldPort = options.listen?.port;
    // Started by the login service, which was to hold the port on both loopbacks: without both
    // sockets, binding here would leave the port unheld, or fail because another program has it.
    if (heldPort !== undefined && (held === undefined || options.listen?.six === undefined))
      // Another program's doing, not the version's: not counted against one on trial (2.1).
      throw notTheVersion(
        new PlainError(
          "failed",
          `${systemTitle(platform().system)} could not hold port ${heldPort} for Pompom on both 127.0.0.1 and ::1: another program had it when Pompom's service started. Stop that program, then run pompom restart. pompom doctor shows what it found.`,
        ),
      );
    try {
      server = await new Promise<NetServer>((resolve, reject) => {
        if (held !== undefined) {
          // The socket launchd holds: served as it is, and checked to be the loopback's.
          const s = portServer();
          s.once("error", reject);
          s.listen({ fd: held }, () => resolve(s));
          return;
        }
        if (front) {
          const s = portServer();
          s.once("error", reject);
          s.listen(listenPort, "127.0.0.1", () => resolve(s));
          return;
        }
        const s = portServer() as Server;
        s.once("error", reject);
        s.listen(listenPort, "127.0.0.1", () => resolve(s));
      });
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      // Pompom's own words only: a system message is passed on by its kind.
      // The cause kept, so a port held is not counted against a version on trial (2.1).
      throw Object.assign(
        new PlainError(
          "failed",
          e.code === "EADDRINUSE"
            ? portInUse(listenPort)
            : held !== undefined
              ? `The socket the login service holds could not be used (${diagnostic(error)}).`
              : `The server could not listen (${diagnostic(error)}).`,
        ),
        { cause: error },
      );
    }
    if (held !== undefined) checkLoopback(server, "127.0.0.1", heldPort ?? options.port);
    if (!front) watchAnswers(server);
    cleanup("IPv4 listener", async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      (server as Server).closeAllConnections?.();
      front?.closeAll();
      await closed;
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : listenPort;
    // A friendly name is only a `.localhost` one, which browsers and this computer keep to itself.
    const name =
      options.name && /^[a-z0-9-]+\.localhost$/.test(options.name) ? options.name : undefined;
    if (secure) {
      // The one name the certificate is for, and its HTTPS origin only.
      secureOrigin = `https://${secureHost}:${port}`;
      allowedHosts.add(`${secureHost}:${port}`);
      allowedOrigins.add(secureOrigin);
      pageCsp = appCsp(secureOrigin);
    } else
      for (const h of ["127.0.0.1", "localhost"]) {
        allowedHosts.add(`${h}:${port}`);
        allowedOrigins.add(`http://${h}:${port}`);
      }
    // Cookies are shared by every port on a host, so the name carries this server's port. Under
    // HTTPS, `__Host-` keeps it to this exact origin, sent only over HTTPS.
    cookieName = secure ? `__Host-pompom-${port}` : `pompom_session_${port}`;

    // The change feed. Any web page can open a WebSocket to localhost, so the Origin must be this app.
    // The page sends its second part as a WebSocket subprotocol, `pompom, <part>`, since a browser
    // cannot add headers to a WebSocket.
    const wss = new WebSocketServer({
      noServer: true,
      // A tab only ever says whether it has unsaved words, and in which few notes.
      maxPayload: 4096,
      handleProtocols: (protocols) => (protocols.has("pompom") ? "pompom" : false),
    });
    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      // The feed is the browser's address too: a connected app's token seen here cancels its app,
      // as at every other route (Windows HTTPS plan, section 7), and is refused.
      if (appTokenAtBrowser(req.headers.authorization)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
        .split(",")
        .map((p) => p.trim());
      const id =
        protocols[0] === "pompom"
          ? sessionOf(req.headers.cookie, protocols[1], "header")
          : undefined;
      const ok =
        !movedNow() &&
        req.url === "/ws" &&
        allowedHosts.has(req.headers.host ?? "") &&
        allowedOrigins.has(req.headers.origin ?? "") &&
        id !== undefined;
      if (!ok) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      if (releasing) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        // A malformed frame is that connection's problem, never the server's.
        ws.on("error", () => ws.terminate());
        sockets.set(ws, id as string);
        // Before anything else is told on it: what came before this, the feed never hears. Only to
        // a page that asks: one from before this would take it for a change and read again.
        if (protocols[2] === "told") {
          const opening = eventFor("browser", { type: "feed", told: toldNow() });
          if (opening !== null) ws.send(JSON.stringify(opening));
        }
        // A tab says when it holds words not yet saved, and when it has saved them, so Pompom never
        // moves to a new version under them: {"unsaved": true} or {"unsaved": false}.
        // The tabs this connection spoke for, so a dropped connection is remembered for each.
        const spoke = new Set<string>();
        const anon = randomBytes(8).toString("hex");
        ws.on("message", (data) => {
          try {
            const said = JSON.parse(String(data)) as {
              askStream?: unknown;
              typed?: unknown;
              unsaved?: unknown;
              tab?: unknown;
              notes?: unknown;
              focused?: unknown;
              hidden?: unknown;
              app?: unknown;
              shown?: unknown;
            };
            // One Ask's answer as it is written goes to the one connection that asked for it
            // (part L; Codex: never to the user's other tabs).
            if (
              typeof said.askStream === "string" &&
              /^[A-Za-z0-9_-]{16,64}$/.test(said.askStream)
            ) {
              if (!askStreams.has(said.askStream))
                askStreams.set(said.askStream, { ws, session: id as string });
              return;
            }
            const tab = typeof said.tab === "string" && TAB_ID.test(said.tab) ? said.tab : anon;
            const k = `${id}:${tab}`;
            if (tab !== anon) {
              // A window copy's page is never the Chromium app, whatever it says: its session says
              // what it is, never its page (docs/dock-step3-plan.md, 3.1).
              const app = said.app === true && !sessions.isWindow(id as string);
              tabs.said(ws, id as string, tab, { ...said, app });
              // The show that opened this tab, as its sign-in page left it (4.4).
              if (typeof said.shown === "string" && SHOW_MARK.test(said.shown))
                markTab(said.shown, k, tab);
              for (const spoke of [...tabSpoke]) spoke();
              if (app && !appSeen.has(id as string)) {
                appSeen.add(id as string);
                sessions.sawApp(id as string);
              }
              // A place kept for the app window goes to the first new app tab that speaks.
              const place = showWaiting;
              if (place && app && sessions.current(id as string) && !place.before.has(k)) {
                showWaiting = undefined;
                if (place.mark !== undefined) markTab(place.mark, k, tab);
                place.arrived();
                if (place.event !== null) ws.send(place.event);
              }
              // A kept notice goes to the first tab a notice may go to that speaks within its minute;
              // one kept for the Dock app's window, only to that window's page (Codex).
              if (noticesWaiting.length > 0 && usableTab(id as string)) {
                const now = Date.now();
                const isWindow = sessions.isWindow(id as string);
                const takes = (w: (typeof noticesWaiting)[number]) =>
                  !w.before.has(k) &&
                  (!w.to || (isWindow && (w.to.tab === undefined || w.to.tab === tab))) &&
                  (!w.marks || w.marks.some((m) => markedTabs.get(m)?.some((t) => t.key === k)));
                const due = noticesWaiting.filter(takes);
                noticesWaiting = noticesWaiting.filter((w) => !takes(w) && now < w.until);
                for (const w of due) if (now < w.until) sendNotice(ws, w.notice);
              }
            }
            if (said.typed === true) lastKey = Date.now();
            if (said.unsaved === true) {
              if (!spoke.has(k)) {
                spoke.add(k);
                const t = unsaved.get(k);
                unsaved.set(k, { connected: (t?.connected ?? 0) + 1 });
              }
            } else if (said.unsaved === false) {
              spoke.delete(k);
              unsaved.delete(k);
            }
            // Which notes: only vault paths of notes, a few at most.
            const notes = Array.isArray(said.notes)
              ? said.notes
                  .filter(
                    (n): n is string =>
                      typeof n === "string" && n.length < 1024 && /\.md$/i.test(n),
                  )
                  .slice(0, 8)
              : [];
            if (said.unsaved === true) {
              const from = typing.get(k)?.from ?? new Set<WebSocket>();
              from.add(ws);
              typing.set(k, { notes, from });
            } else if (said.unsaved === false) typing.delete(k);
            // Search by meaning's model pauses at once, not at the next two-second look (rule 15).
            if (said.typed === true || said.unsaved === true) meaning?.writing(true);
          } catch {
            // Not something a tab says: ignored.
          }
        });
        ws.on("close", () => {
          for (const [k, v] of askStreams) if (v.ws === ws) askStreams.delete(k);
          sockets.delete(ws);
          tabs.closed(ws);
          for (const [k, claim] of typing) {
            if (!claim.from.delete(ws) || claim.from.size > 0) continue;
            typing.set(k, { ...claim, gone: Date.now() });
          }
          for (const k of spoke) {
            const t = unsaved.get(k);
            if (!t) continue;
            const connected = t.connected - 1;
            unsaved.set(k, connected > 0 ? { connected } : { connected: 0, gone: Date.now() });
          }
        });
      });
    };
    // Under HTTPS, upgrades are taken on the TLS side only; the plain side refuses them.
    (tlsSide ?? (server as Server)).on("upgrade", onUpgrade);
    // The other loopback, for the friendly name (14 October 2026). Browsers may reach a
    // `.localhost` name over IPv6, so Pompom holds the same port on ::1 too: then no other account
    // on this Mac can listen there in its place (Codex). If it cannot, the name is not used.
    let ownsBoth = false;
    const heldSix = options.listen?.six;
    if (name || heldSix !== undefined || secure) {
      const six = portServer();
      if (!front) watchAnswers(six);
      if (!secure) six.on("upgrade", onUpgrade);
      try {
        await new Promise<void>((resolve, reject) => {
          six.once("error", reject);
          if (heldSix !== undefined) six.listen({ fd: heldSix }, () => resolve());
          else six.listen(port, "::1", () => resolve());
        });
        if (heldSix !== undefined) checkLoopback(six, "::1", port);
      } catch (error) {
        // A socket launchd held that cannot be served leaves ::1 to anyone once Pompom stops.
        if (heldSix !== undefined)
          throw error instanceof PlainError
            ? error
            : new PlainError(
                "failed",
                `The ::1 socket the login service holds could not be used (${diagnostic(error)}).`,
              );
        // Under HTTPS the name leads to both loopbacks: a computer with no IPv6 at all is fine,
        // but ::1 held by someone else stops the start.
        const code = (error as NodeJS.ErrnoException).code;
        if (secure && code !== "EADDRNOTAVAIL" && code !== "EAFNOSUPPORT")
          throw new PlainError(
            "failed",
            `Port ${port} on ::1 is held by another program, and ${secureHost} leads there too, so Pompom will not start. Stop that program, then start Pompom again.`,
          );
        // Not Pompom's door: the name is never accepted, so nothing points at it.
        if (secure) log(`This computer has no IPv6, so Pompom listens on 127.0.0.1 only.`);
        else
          log(
            `Port ${port} on ::1 is not Pompom's (${diagnostic(error)}), so Pompom opens at http://127.0.0.1:${port}${name ? ` instead of http://${name}:${port}` : ""}.`,
          );
        if (six.listening) six.close();
      }
      if (six.listening) {
        cleanup("IPv6 listener", async () => {
          const closed = new Promise<void>((resolve) => six.close(() => resolve()));
          (six as Server).closeAllConnections?.();
          front?.closeAll();
          await closed;
        });
        if (name && !secure) {
          ownsBoth = true;
          // Accepted only now that Pompom holds both doors.
          allowedHosts.add(`${name}:${port}`);
          allowedOrigins.add(`http://${name}:${port}`);
        }
      }
    }

    // Related notes' reader and search by meaning's model take turns, so the two models are never
    // loaded at once (docs/search-by-meaning-plan.md, section 5).
    const readersTurns = new ReadersTurns();
    // Related notes, when the piece is on: a reader and a finder of their own (related-host.ts).
    related = features["related-notes"]
      ? new RelatedHost({
          vaultRoot: vault.root,
          cacheDir,
          modelDir: join(machineDir(), "models", "e5-small-q8"),
          writing: writingNow,
          log,
          turns: readersTurns,
          // Related moves to search's pieces once bge-m3 has read the vault (step 9, part 5).
          meaningOn: () => meaning?.here() ?? false,
          // Search by meaning's model here, being got or asked for: Related waits for its pieces
          // and never offers e5-small meanwhile. Once search by meaning's host is made, as it says
          // (a damaged file or a failed download is not waited for: Related offers its own again,
          // Codex); before, at the start's own check below, from the files.
          meaningComing: () => {
            if (!features["search-meaning"]) return false;
            if (meaning) {
              const m = meaning.status();
              return (
                m.model === "here" ||
                m.model === "getting" ||
                (m.wanted && m.model === "missing" && !m.failed)
              );
            }
            return (
              isWanted(BGE_M3, machineDir()) ||
              modelStateOf(BGE_M3, join(machineDir(), "models", BGE_M3.name)).state !== "missing"
            );
          },
          ...(options.testRelated ? { testModel: true } : {}),
        })
      : undefined;
    if (related) {
      const r = related;
      cleanup("Related host", () => r.close());
      // Switched on by the user, here for the first time: the model is fetched at once, since
      // switching it on was the asking (decision 2). On by a build's default, the rail asks first.
      if (
        pieceState("related-notes").source === "machine" &&
        !fetchAsked() &&
        r.status().model !== "here" &&
        !options.testRelated
      ) {
        markFetchAsked();
        r.get();
      }
    }
    // The vault's PDFs read for search in the background (docs/capture-step4-1b-plan.md, section 3),
    // whether or not Captures are on.
    const power = new PowerSource();
    cleanup("power source", () => power.close());
    const pdfJob: PdfJobHost | undefined = new PdfJobHost({
      index: host.pdfs,
      vaultRoot: vault.root,
      cacheDir,
      writing: writingNow,
      // Scanned pages by Pompom Read, staged under this vault's capture queue (capture step 5).
      pictures: () => (vaultId ? pictureReading(queueRoot(vaultId)) : null),
      // The vault's pictures wait for the mains, except private ones (capture step 5, merge 2).
      onBattery: () => power.onBattery(),
    });
    // Search by meaning, when its piece is on (docs/search-by-meaning-plan.md, section 8): its finder
    // starts once a model is usable; the model wakes for a search or reading. Writing and the
    // battery are passed on as they change, looked at every two seconds, so no model runs while the user
    // writes or the computer is on battery.
    meaning = features["search-meaning"]
      ? new MeaningHost({
          vaultRoot: vault.root,
          cacheDir,
          modelDir: join(machineDir(), "models", BGE_M3.name),
          machineRoot: machineDir(),
          log,
          turns: readersTurns,
          ...(related
            ? {
                related: {
                  event: (e: ReaderEvent) => related?.fromMeaning(e),
                  removed: () => related?.meaningRemoved(),
                  ready: () => related?.meaningReady(),
                },
              }
            : {}),
          ...(options.testMeaning ? { testModel: true } : {}),
          ...(features["filing-meaning"] && features["night-filing"]
            ? { filingMeaning: true }
            : {}),
        })
      : undefined;
    if (meaning) {
      const m = meaning;
      let wasWriting = false;
      let wasBattery = false;
      const look = () => {
        const w = writingNow();
        const b = power.onBattery();
        if (w !== wasWriting) m.writing(w);
        if (b !== wasBattery) m.battery(b);
        wasWriting = w;
        wasBattery = b;
      };
      look();
      const every = setInterval(look, 2000);
      every.unref();
      cleanup("Meaning host", async () => {
        clearInterval(every);
        await m.close();
      });
    }
    if (pdfJob) {
      cleanup("PDF host", () => pdfJob.close());
      pdfJob.start();
      pdfJobRef = pdfJob;
    }
    // The reader came right or went wrong: what it could not read is taken again
    // (docs/picture-reader-plan.md, step 5).
    cleanup(
      "picture reader listener",
      onPictureReaderChange(() => {
        pdfJob?.poke();
      }),
    );
    // The Dock app's window titles (docs/dock-step3-plan.md, 3.3), once its copy is planned: judged
    // again by each indexing job before the change is told, so a note made Private is "Pompom" in
    // the Dock and Window menus before the change finishes.
    let windowTitles: WindowTitles | undefined;
    // Start watching before the first check of the vault, so no change falls between them.
    scheduler = new ChangeScheduler(
      async (job) => {
        try {
          await options.holdIndex?.();
          await options.indexJobHook?.(job);
          if (job === "all") {
            const r = await host.syncAll();
            // After the index's own full check, so edits made while Pompom was stopped are seen.
            related?.changed("all");
            meaning?.changed("all");
            pdfJob?.poke();
            log(
              `Index checked: ${r.added} added, ${r.changed} changed, ${r.removed} removed in ${r.seconds.toFixed(1)} s`,
            );
            // Both judged at once, under one two-second wait (Codex's review of step 5).
            await Promise.all([windowTitles?.recheck(), dockMenu?.recheck()]);
            broadcast({ type: "changed", all: true });
            indexFailed = false;
            return { failed: r.failed };
          }
          // What could not be read this time is read again by the scheduler.
          const { failed } = await host.syncFiles(job);
          related?.changed(job);
          meaning?.changed(job);
          pdfJob?.poke();
          await Promise.all([windowTitles?.recheck(), dockMenu?.recheck()]);
          broadcast({ type: "changed", paths: job });
          indexFailed = false;
          return { failed };
        } catch (error) {
          indexFailed = true;
          log(`Indexing failed: ${diagnostic(error)}`);
          // The scheduler reads the job's paths again and tells the waits it covered.
          throw error;
        } finally {
          if (job === "all") firstCheckEnded();
        }
      },
      {
        known: (p) => host.reader.knows(p),
        exists: (p) => existsSync(join(vault.root, p)),
        // A path through a linked folder is no note of its own, as the index reads it: gone, so
        // a folder moved and linked back is read with its new paths, as one move.
        spelt: (p) => (vault.throughLink(p) ? undefined : vault.statAsSpelt(p)?.path),
        // Outside jobs sized by time, so a save never waits behind a long one (Part C3).
        ...(options.outsideJobMs === 0 ? {} : { jobMs: options.outsideJobMs ?? OUTSIDE_JOB_MS }),
      },
    );
    const closeScheduler = scheduler;
    cleanup("change scheduler", () => closeScheduler.close());
    cleanup("WebSockets", () => {
      for (const s of sockets.keys()) s.close();
      wss.close();
    });
    const changes = scheduler;
    // Pompom's own writes reach the index at once, without waiting for the file watcher.
    writer.onWrite = (paths) => {
      vaultWrites++;
      // The request that wrote, when the write runs in its context: its answer hears only of these.
      const wrote = requestWrites.getStore();
      if (wrote) for (const p of paths) wrote.add(p);
      changes.add(paths, "own");
    };
    cleanup("write listener", () => {
      writer.onWrite = undefined;
    });
    // Another app's edits are checkpointed once it has been quiet for a moment, so an editor saving
    // several times in a row makes one checkpoint. Pompom's own writes wait for their session.
    let outside: Set<string> | "all" = new Set();
    let outsideTimer: NodeJS.Timeout | undefined;
    const noteOutside = (change: string[] | "all") => {
      if (change === "all") outside = "all";
      else if (outside !== "all") for (const p of change) outside.add(p);
      clearTimeout(outsideTimer);
      outsideTimer = setTimeout(() => {
        const batch = outside === "all" ? "all" : [...outside];
        outside = new Set();
        void history.outside(batch);
      }, 2000);
    };
    const watcher = watchVault(
      vault.root,
      (change) => {
        changes.add(change);
        noteOutside(change);
      },
      // A folder named by the watcher costs what changed in it, as the full check would judge it.
      {
        folder: (f, how) => host.reader.changedUnder(f, how),
        fullCheckRunning: () => changes.checkingAll,
        log,
        ...options.watchOptions,
      },
    );
    cleanup("vault watcher", () => {
      watcher.close();
      clearTimeout(outsideTimer);
    });
    changes.add("all");
    // A change across several files is a checkpoint at once; editing sessions end when idle.
    writer.onChange = () => void history.flushChanges();
    // Commits made outside Pompom get their privacy records on the same beat; cheap when none did.
    const sessionsTimer = setInterval(
      () =>
        void history
          .flushDue({ idleMs: SESSION_IDLE_MS, compact: true })
          .then(() => history.recordPrivacy())
          // The Graph's reading of history, kept up with the branch for outside routes.
          .then(() =>
            refreshPast(
              new Context({ index: host.reader, writer, history, cacheDir, client: "browser" }),
            ),
          )
          .catch(() => {}),
      30_000,
    );
    sessionsTimer.unref();
    // Every hour, an encrypted copy of the records and history, if anything changed. Only once the
    // user has made the first copy themselves, which made the key and showed its recovery key.
    const backupTimer = setInterval(
      () => {
        if (!vaultId) return;
        // The vault's id as it is now: a changed id means these copies are not its copies.
        let current: string | undefined;
        try {
          current = readSettings(vault).settings.id;
        } catch {
          current = undefined;
        }
        if (current !== vaultId) {
          log("The vault's id has changed since Pompom started, so hourly backups have stopped.");
          return;
        }
        void makeBackup({
          root: vault.root,
          vaultId,
          cacheDir,
          records: writer.records,
          history,
          keychain,
        }).then(
          (r) => {
            if (r.file) log(`Backed up to ${r.file}`);
          },
          (error: Error) => log(`The hourly backup failed: ${diagnostic(error)}`),
        );
      },
      options.backupEveryMs ?? 60 * 60 * 1000,
    );
    backupTimer.unref();
    cleanup("history and backups", async () => {
      clearInterval(sessionsTimer);
      clearInterval(backupTimer);
      // A copy being made finishes before the records close.
      if (vaultId) await backupsDone(vaultId);
      writer.onChange = undefined;
    });
    // The trash keeps its promise of 30 days (trash plan 4.8): emptied of what history holds, once
    // history has caught up at start, and then once a day. Never while history is off or not
    // ready, and never after the server closes. Counts only go to the log.
    let trashClosed = false;
    let trashRun: Promise<void> = Promise.resolve();
    const emptyTrash = (): Promise<void> => {
      if (trashClosed || history.state.state !== "ready") return trashRun;
      trashRun = trashRun.then(async () => {
        if (trashClosed || history.state.state !== "ready") return;
        const ctx = new Context({
          index: host.reader,
          writer,
          history,
          cacheDir,
          client: "browser",
          ...(options.now ? { now: options.now() } : {}),
        });
        try {
          const r = await emptyOldTrash(ctx);
          if (r.stopped === "clock")
            log("The clock is earlier than the newest deletion, so the trash was not emptied.");
          if (r.removed) log(`Emptied ${r.removed} old deletion(s) from the trash.`);
          if (r.kept.length)
            log(`Kept ${r.kept.length} old file(s) in the trash that history does not hold.`);
          if (r.failed) log(`${r.failed} old deletion(s) in the trash could not be emptied.`);
        } catch (error) {
          log(`The trash could not be emptied: ${diagnostic(error as Error)}`);
        } finally {
          ctx.close();
        }
      });
      return trashRun;
    };
    historyStarted = history.open().then(async (state) => {
      if (state.state === "ready") await history.catchUp();
      else log(`History is off: ${state.reason}`);
      await emptyTrash();
      // The section's old name, once as the server starts, as one change that can be undone. After
      // the first full check: with a new index it is that check that finds the notes to rename.
      await firstCheck;
      if (trashClosed) return; // The server is stopping: the next start renames them.
      const renameCtx = new Context({
        index: host.reader,
        writer,
        history,
        cacheDir,
        keychain,
        typingIn,
      });
      try {
        const rename = COMMANDS.find((c) => c.name === "file rename-sections");
        const r = (await rename?.run(renameCtx, {})) as
          | { renamed: number; left?: number }
          | undefined;
        if (r?.renamed) log(`Renamed the section in ${r.renamed} notes.`);
        if (r?.left)
          log(
            `Left the section in ${r.left} notes as it was: renaming it would have made them public.`,
          );
      } catch (error) {
        log(`The section could not be renamed: ${diagnostic(error)}`);
      } finally {
        renameCtx.close();
      }
    });
    const trashTimer = setInterval(() => void emptyTrash(), 24 * 60 * 60 * 1000);
    trashTimer.unref();
    cleanup("trash sweep", async () => {
      trashClosed = true;
      clearInterval(trashTimer);
      // A run under way finishes before the records close.
      await trashRun;
    });
    // Apps connected on Windows run a version's own Node, which a later update removes: their entries
    // are pointed at the version running now, once, as the server starts (connect-app-commands.ts).
    // Never in a test that brings its own keychain: the apps' settings are this account's own.
    if (platform().system === "win32" && !options.keychain) {
      const appsCtx = new Context({ index: host.reader, writer, history, cacheDir, keychain });
      void repointApps(appsCtx)
        .then((apps) => {
          if (apps.length) log(`Pointed ${apps.join(", ")} at this version of Pompom.`);
        })
        .finally(() => appsCtx.close());
    }
    // Earlier saves of opened files go after seven days even when nothing is saved again: at the
    // start, then every six hours (Codex).
    const prunePast = () => {
      new EarlierSaves(cacheDir).prune();
      // The Call log's old months, gone even if nothing more is ever clipped.
      pruneOutbound(cacheDir, VAULT_MONTHS);
      pruneOutbound(machineDir(), MACHINE_MONTHS);
      // Sites' icons past about three months, likewise (Fable review).
      pruneIcons(cacheDir);
    };
    prunePast();
    const pruneTimer = setInterval(prunePast, 6 * 3600 * 1000);
    pruneTimer.unref();
    // Reminders (step 19): checked one at a time, every 30 seconds, once the index has its first
    // sync and is idle; never while indexing has failed. Not after every change: a check then raced
    // the editor's saves in the browser tests, and a reminder within 30 seconds of its minute is
    // soon enough.
    let reminding: Promise<void> = Promise.resolve();
    let remindersClosed = false;
    checkDue = () => {
      reminding = reminding
        .then(async () => {
          if (remindersClosed || indexFailed || !host.status.lastSync) return;
          // The changes seen so far, not a quiet index: steady change would hold reminders for ever.
          const ok = (await scheduler?.caughtUp()) ?? true;
          if (remindersClosed || !ok) return;
          const r = await checkReminders({
            vault,
            index: host.reader,
            records: writer.records,
            ...(vaultId ? { vaultId } : {}),
            now: (options.now ?? Date.now)(),
            notify: readSettings(vault).settings.notifications === "on",
            deliver,
            retract,
            quietHours: readSettings(vault).settings.quiet_hours,
            morningNotice: readSettings(vault).settings.morning_notice,
            clock: options.now ?? Date.now,
            // An open Today shows what was claimed, notifications on or off.
            claimed: (paths) => broadcast({ type: "changed", paths }),
          });
          if (r.missed) log(`Reminders missed while away: ${r.missed}.`);
          if (r.failed) log(`Notifications that could not be shown: ${r.failed}.`);
        })
        .catch((error) => log(`Reminders could not be checked: ${diagnostic(error)}`));
    };
    /** Start the notifier, or start it again after it was installed anew. */
    startHelper = () => {
      if (!helperProgram || !existsSync(helperProgram)) return false;
      helper?.close();
      helper = new MacHelper(helperProgram, {
        onAnswer: answerFromHelper,
        onState: (st) => log(`Pompom's notifier: ${st}.`),
        log,
        open: () => here,
      });
      helper.onReady = reconcile;
      return true;
    };
    startHelper();
    cleanup("native helper", () => helper?.close());
    /**
     * A picture Capture took (its key, or the Dock menu): read once from its folder and removed,
     * then staged by the registry's `capture submit`, run inside the server with route `screen`,
     * named for the time it was taken ("Screen capture 24 Nov 15.31", plan A.6). A restart under way
     * is waited for, as a Dock drop's is. Once staged, the picture is copied with its id when the
     * user asked (`copied`: the key with Control; Control at the finish is not used, plan item 17) or the vault's
     * "Always copy captures" is on (plan item 17; on unless the vault set it off, 6 December
     * 2026); nothing is copied otherwise.
     */
    const takeScreen = async (file: string, copied = false): Promise<string | undefined> => {
      const dir = options.screenCapture?.dir;
      if (!dir) return undefined;
      let got: ReturnType<typeof takeScreenFile>;
      try {
        got = takeScreenFile(dir, file);
      } catch (error) {
        log(`A screen capture's picture could not be read (${diagnostic(error)}).`);
        return undefined;
      }
      if ("refused" in got) {
        log(`A screen capture's picture could not be taken (${got.refused}).`);
        return undefined;
      }
      const end = Date.now() + RESTART_WAIT_MS;
      while ((stopping || httpsRestart.held) && Date.now() < end) await delay(250);
      try {
        const out = (await runInternal(
          "capture submit",
          {
            route: "screen",
            bytes: got.bytes,
            name: `${kindDatedName("Screen capture", new Date())}.png`,
          },
          WINDOW_COPY_MARK,
        )) as { id?: unknown };
        const id = typeof out.id === "string" ? out.id : undefined;
        // Not waited for: the capture is staged, and its answer never waits on the clipboard.
        if (id && (copied || readSettings(vault).settings.captures_copy === "on"))
          void (screenHelper?.copy(file, id) ?? Promise.resolve({ refused: "gone" as const })).then(
            (done) => {
              if ("refused" in done && done.refused !== "changed")
                log(`A screen capture could not be copied (${done.refused}).`);
            },
          );
        return id;
      } catch (error) {
        log(
          `A screen capture could not be staged (${
            error instanceof CommandError ? error.code : diagnostic(error)
          }).`,
        );
        return undefined;
      }
    };
    // Pompom Capture (docs/capture-step5-plan.md, C.2): the key for capturing the screen, held while
    // this server runs, by the default vault's server alone so one press makes one capture; started
    // once the app's rebuild after an update is done, so it never runs the old program.
    const screenOption = options.screenCapture;
    if (
      screenOption &&
      ON.some((cmd) => cmd.name === "capture submit") &&
      (screenOption.defaultVault ?? isDefaultVault(vault.root))
    ) {
      sweepScreenFiles(screenOption.dir);
      let screenClosed = false;
      // The key belongs to this Mac, so another notebook's server or the terminal may change it
      // where this server is not asked: its file is looked at, and Capture told (Codex review).
      let seen = 0;
      const follow = setInterval(async () => {
        const helper = screenHelper;
        if (!helper) return;
        try {
          const at =
            statSync(join(machineDir(), "config.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
          if (at === seen) return;
          // Read strictly: a file that cannot be read never brings back a key switched off.
          const key = screenKey(readMachineConfigToChange());
          seen = at;
          const name = key?.name ?? null;
          // The same key chosen again, when Capture could not take it, is tried again.
          if (name === screenKeyTold && (!key || (await helper.status())?.held !== false)) return;
          screenKeyTold = name;
          void helper.setKey(key);
        } catch {
          // Looked at again.
        }
      }, SCREEN_KEY_LOOK_MS);
      follow.unref();
      // The key pressed and macOS refusing makes no picture and, with the tray closed, shows nothing:
      // said in a notification, at most once a day, a restart between or not. The Mac alone is told:
      // an open tab's card is for reminders, and the tray says it there. "Pompom", as System Settings
      // lists it, until Pompom Capture has its own entry (8 December 2026).
      const toldFile = join(cacheDir, "capture-refusal-told");
      let toldAt: number | undefined;
      let telling = false;
      const tellKeyRefused = async () => {
        const at = (options.now ?? Date.now)();
        if (toldAt === undefined)
          try {
            toldAt = Number(readFileSync(toldFile, "utf8"));
          } catch {
            // Never said yet.
          }
        if (telling || (toldAt !== undefined && at >= toldAt && at - toldAt < 24 * 60 * 60 * 1000))
          return;
        telling = true;
        try {
          // Not shown is not said: a later refusal, once notifications are on, is told.
          if (readSettings(vault).settings.notifications === "off") return;
          const shown = await alertMac({
            key: CAPTURE_REFUSED_KEY,
            title: "Pompom needs Screen Recording",
            body: "Turn it on in System Settings, then capture again.",
          });
          if (!shown) {
            // The notifier is off in System Settings, as last heard: asked again, for the next refusal.
            helper?.status();
            return;
          }
          // Kept here too, so a cache that cannot be written does not make it said at every press.
          toldAt = at;
          try {
            writePrivateFile(toldFile, String(at));
          } catch (error) {
            log(`That a refused capture was said could not be kept: ${diagnostic(error)}`);
          }
        } catch (error) {
          log(`A refused capture could not be said: ${diagnostic(error)}`);
        } finally {
          telling = false;
        }
      };
      const start = () => {
        if (screenClosed || screenHelper || !existsSync(screenOption.program)) return;
        screenHelper = new CaptureHelper({
          program: screenOption.program,
          key: () => {
            const key = screenKey();
            screenKeyTold = key?.name ?? null;
            return key;
          },
          captured: (file, copied) => {
            screenTried = true;
            void takeScreen(file, copied);
          },
          failed: (reason) => {
            if (reason === "no-permission") {
              screenRefused();
              void tellKeyRefused();
            }
            if (reason !== "cancelled")
              log(`A screen capture from the key made no picture (${reason}).`);
          },
          log,
        });
        dockMenu?.changed();
      };
      void Promise.resolve(screenOption.appReady)
        .catch(() => {})
        .then(start);
      cleanup("screen capture key", () => {
        screenClosed = true;
        clearInterval(follow);
        screenHelper?.close();
        screenHelper = undefined;
        dockMenu?.changed();
      });
    }
    const remindTimer = setInterval(() => checkDue(), options.remindEvery ?? 30_000);
    remindTimer.unref();
    checkDue();
    cleanup("reminders", async () => {
      clearInterval(remindTimer);
      remindersClosed = true;
      await reminding;
    });
    // The Graph's topics, looked at again once a day at a quiet time (docs/graph-plan.md, section
    // 2): checked every ten minutes, run only when nobody has used Pompom for ten minutes, the
    // index has its first sync and nothing waits to be indexed, at most once in about a day.
    let topicsClosed = false;
    let topicsRunning: Promise<void> = Promise.resolve();
    const topicsDue = () => {
      topicsRunning = topicsRunning
        .then(async () => {
          if (topicsClosed || indexFailed || !host.status.lastSync) return;
          if (Date.now() - lastRequest < (options.topicsQuietMs ?? 10 * 60 * 1000)) return;
          await scheduler?.idle();
          if (topicsClosed || indexFailed) return;
          const r = dailyTopicRunIfDue(host.reader, Date.now(), options.topicsEveryMs);
          if (r?.made) log(`The Graph's map was made: ${r.notes} notes.`);
          else if (r && (r.moved || r.created))
            log(`The Graph's daily look: ${r.moved} notes changed topic, ${r.created} new topics.`);
        })
        .catch((error) => log(`The Graph's daily look failed: ${diagnostic(error)}`));
    };
    const topicsTimer = setInterval(topicsDue, options.topicsCheckMs ?? 10 * 60 * 1000);
    topicsTimer.unref();
    cleanup("Graph topics", async () => {
      clearInterval(topicsTimer);
      topicsClosed = true;
      await topicsRunning;
    });
    // Ask's threads last 7 days: the ones past it are erased now, and every hour.
    const sweepThreads = () => {
      try {
        writer.records.threads.sweep(Date.now());
      } catch {
        // The next hour tries again; an expired thread is never shown meanwhile.
      }
    };
    sweepThreads();
    const threadTimer = setInterval(sweepThreads, 60 * 60 * 1000);
    threadTimer.unref();
    cleanup("Ask thread timer", () => clearInterval(threadTimer));
    // Answers kept for saving go when the server stops.
    cleanup("saved answers", () => forgetAnswers(vault.root));
    cleanup("prune timer", async () => {
      clearInterval(pruneTimer);
    });

    const url = secure ? secureOrigin : `http://127.0.0.1:${port}`;
    // What the browser is sent to: the friendly name when this computer answers it with itself
    // alone, else the plain address, which always works.
    let shown = url;
    if (name && ownsBoth && !secure) {
      const found = await lookup(name, { all: true }).catch(() => []);
      // Exactly the two addresses Pompom holds, never another 127.x one (Codex).
      const loopback = (a: string) => a === "::1" || a === "127.0.0.1";
      if (found.length > 0 && found.every((f) => loopback(f.address)))
        shown = `http://${name}:${port}`;
    }
    here = shown;
    const signInUrl = (with_: CodeFor = {}) => `${shown}/signin?code=${sessions.newCode(with_)}`;

    // The CLI's way in: a Unix socket in an owner-only folder, so only this user reaches it and
    // no token is written anywhere. The vault lock makes any socket file left there stale. On
    // Windows a port on 127.0.0.1, which any account may reach and another could hold first: the
    // CLI and the server prove themselves to each other with a key written, with the port, to an
    // owner-only file before anything is read or sent (proofGuard, docs/windows-build.md).
    const control = new Hono();
    control.get("/api/status", (c) =>
      c.json(statusFor("cli", { vault: vault.root, instance, ...about, ...host.status })),
    );
    // Never the link itself: any program of this user can reach the socket, and a link would sign
    // it in as a browser (docs/signin-plan.md). The server opens the browser and says whether.
    const openSignIn = signInOpener({
      link: signInUrl,
      address: () => shown,
      dir: () => join(machineDir(), "run"),
      ...(options.browsers ? { browsers: options.browsers } : {}),
      ...(options.spawnBrowser ? { spawn: options.spawnBrowser } : {}),
    });
    askedFromPage = pageSignIn({
      shown: () => shown,
      accepted: (origin) => allowedOrigins.has(origin),
      open: (request) => openSignIn(request),
      // Safari's "Open Pompom's own app" (6.4): a copy already running is shown Pompom; none is
      // started and the user's kept Quit stays. Only where shows go to the copy at all.
      ...(windowShows()
        ? {
            app: async () => {
              if (!windowCopy?.channel) return "none" as const;
              const r = await show(undefined, { copyOnly: true });
              return r.shown !== false && r.app === true;
            },
          }
        : {}),
      log,
      ...(options.pageSignInNow ? { now: options.pageSignInNow } : {}),
    });
    /**
     * Show a place (docs/markdown-reader-step3-plan.md, "Showing"): the tab the user used last is sent
     * `show`, and its browser raised by the name kept with its session; a hidden tab, or none,
     * gets a new tab signed in, landing there. `name` is the file's name, for the line the page
     * offers while the user writes.
     */
    /** The Dock app's window copy, once started (2.2); shows go to it once the gate passed (2.4). */
    let windowCopy: WindowCopy | undefined;
    /** Whether shows can go to the copy at all: set up, its gate passed, HTTPS on (2.4, 3.1). */
    function windowShows(): boolean {
      return (
        options.windowCopy !== undefined &&
        (options.webkitGatePassed ?? WEBKIT_GATE_PASSED) &&
        secure
      );
    }
    windowShowsNow = () => windowShows() && windowCopy?.channel !== undefined;
    /**
     * A window copy's sign-in that failed lately: for a minute its generation is not asked again
     * and shows go to the tabs, so a pin that keeps failing never puts its wait in front of every
     * show, or brings an empty window forward each time (Opus, 2.5).
     */
    let signInFailed: { generation: number; until: number } | undefined;
    /**
     * A tab a show or a notice may go to: a current session, never the window copy's while step
     * 1's WebKit gate has not passed, when shows do not go to the copy (2.5).
     */
    const usableTab = (session: string) =>
      sessions.current(session) &&
      ((options.webkitGatePassed ?? WEBKIT_GATE_PASSED) || !sessions.isWindow(session));
    const show = (
      place?: Place,
      o: { name?: string; browser?: string; mark?: string; land?: Landing; copyOnly?: true } = {},
    ): Promise<Shown> => {
      // Waited for at most 15 seconds, so one show that never ends cannot hold every later one, and
      // the terminal's 60 seconds cover a wait and this show's own longest: about 22 by the tabs
      // (Codex), and up to 16 more before them for the Dock app's window, signing in (11) then
      // showing (5), so about 53 (Opus, 2.5).
      return inShowQueue((queued) => showOne(place, o, queued));
    };
    /**
     * The show a control request is given: a drop's open passed in-process from the window copy
     * carries the mark its tab will say (4.4); nothing on a socket can set it.
     */
    const showFor = (env: unknown): Show => {
      const e = env as { windowCopy?: unknown; showMark?: unknown } | undefined;
      const mark = e?.showMark;
      if (e?.windowCopy !== WINDOW_COPY_MARK || typeof mark !== "string" || !SHOW_MARK.test(mark))
        return show;
      return (place, o = {}) => show(place, { ...o, mark });
    };
    /** Runs `job` after the shows (and sign-ins again) before it, one at a time. */
    const inShowQueue = <T>(job: (queued: boolean) => Promise<T>): Promise<T> => {
      const queued = showing !== settled;
      const run = Promise.race([showing, delay(15_000)]).then(() => job(queued));
      const mine: Promise<unknown> = run.catch(() => {});
      showing = mine;
      void mine.then(() => {
        if (showing === mine) showing = settled;
      });
      return run;
    };
    /**
     * A window's page signed out under the copy (docs/dock-step3-plan.md, 3.9): WebKit's network
     * process ended and took the cookie. Only the copy can say so, over its channel. That
     * generation's window sessions end, and its window is signed in again over the pipe, where it
     * stands (`again`), through the show queue so it never crosses a show's own sign-in. A copy
     * that came back after a restart has no pipe: it is retired, and the fresh copy signs in. At
     * most SIGN_IN_AGAIN_MOST in SIGN_IN_AGAIN_MS; past them the copy is told `signed-out-line`,
     * and the window's Sign in (`sign-in-asked`) asks for one more, at most every
     * SIGN_IN_ASKED_GAP_MS, so a page fault or a WebKit that keeps dropping the cookie never asks
     * for codes without end.
     */
    let signInsAgain: number[] = [];
    let signInAskedAt = Number.NEGATIVE_INFINITY;
    /**
     * One loss, one sign-in again (Codex xhigh 6, Claude review 1): the copy says so once per loss,
     * however many windows lost their cookie, and while a sign-in again is queued or running for a
     * generation a further `signed-out` from it is the same loss and is let go. Once it is done, a
     * report is a new loss (Codex recheck: none is let go by the clock).
     */
    let againFor: number | undefined;
    const signedOutFrom = (generation: number) => {
      if (againFor === generation) return;
      againFor = generation;
      const done = () => {
        if (againFor === generation) againFor = undefined;
      };
      signInAgain(generation, false).then(done, (e) => {
        done();
        log(`The Dock app's window could not be signed in again: ${String(e)}`);
      });
    };
    const signInAgain = (generation: number, asked: boolean): Promise<void> =>
      inShowQueue(async () => {
        const copy = windowCopy;
        let channel = copy?.channel;
        if (!copy || !channel || copy.generation !== generation) return;
        if (!(options.webkitGatePassed ?? WEBKIT_GATE_PASSED) || !secure) return;
        // The lost sessions end first, whether or not another sign-in is allowed (Codex xhigh 5).
        endFeeds(sessions.endWindowSessionsOf(generation));
        const now = Date.now();
        signInsAgain = signInsAgain.filter((t) => now - t < SIGN_IN_AGAIN_MS);
        if (!asked && signInsAgain.length >= SIGN_IN_AGAIN_MOST) {
          log("The Dock app's window was signed out again too often: it shows its Sign in.");
          await channel.request("signed-out-line", {}, { timeoutMs: 5_000 }).catch(() => {});
          return;
        }
        signInsAgain.push(now);
        let again = true;
        let gen = generation;
        if (copy.adopted) {
          // No pipe to sign in over (2.6): retired, its unsaved words asked about first, and the
          // fresh copy signs in, its window brought forward as at any first sign-in.
          // Waited as long as its unsaved words may be asked about (Claude review, nit 6).
          const next = copy.nextAttach(SIGN_IN_AGAIN_FRESH_MS);
          copy.retire();
          channel = await next;
          if (!channel) return;
          gen = copy.generation;
          again = false;
        }
        const code = sessions.newWindowCode(gen);
        const answer = await channel
          .request(
            "sign-in",
            { code, address: secureOrigin, ...(again ? { again: true } : copy.windowFields(0)) },
            { timeoutMs: 11_000 },
          )
          .then(
            () => "ok" as const,
            (e) => (e instanceof RequestFailed ? ("refused" as const) : ("none" as const)),
          );
        if (answer === "ok" && sessions.windowSessionFrom(code) !== undefined)
          sessions.confirmWindowSessionFrom(code);
        else if (answer === "refused") endFeeds(sessions.endWindowSessionFrom(code));
      });
    const signInAskedFor = (generation: number) => {
      const now = Date.now();
      if (now - signInAskedAt < SIGN_IN_ASKED_GAP_MS) return;
      signInAskedAt = now;
      // Under way like any sign-in again: a report meanwhile is the same loss (Codex's last recheck).
      againFor = generation;
      const done = () => {
        if (againFor === generation) againFor = undefined;
      };
      signInAgain(generation, true).then(done, (e) => {
        done();
        log(`The Dock app's window could not be signed in again: ${String(e)}`);
      });
    };
    const showOne = async (
      place: Place | undefined,
      o: {
        name?: string;
        browser?: string;
        today?: true;
        mark?: string;
        land?: Landing;
        /** The copy's window or nothing: no tab, app or sign-in after it (6.4). */
        copyOnly?: true;
      },
      queued: boolean,
    ): Promise<Shown> => {
      // The show's own mark, said by the tab it opens: given by the drop's open, else made here.
      const mark = o.mark ?? randomBytes(12).toString("base64url");
      // A new show: what is told from now on goes where this one goes.
      shownWindow = undefined;
      // A show that waited behind another may meet that one's two seconds between sign-ins: waited
      // out once, so neither is lost (Codex). A program asking in a loop is still held to them.
      const signIn: typeof openSignIn = async (request, own) => {
        const r = await openSignIn(request, own);
        if (r.opened || r.reason !== "busy" || !queued) return r;
        await delay(2100);
        return openSignIn(request, own);
      };
      // The tabs open now, before anything waits: an app window that connects from here on is new.
      const before = tabs.keys();
      const landing = place
        ? landingFor(place)
        : o.today || o.land === "today"
          ? TODAY
          : o.land === "new"
            ? NEW_NOTE
            : undefined;
      // A grant shown may be new (Open's files, the terminal's `open`): every page lists it first.
      if (place && "grant" in place) broadcast({ type: "opened", grant: place.grant });
      const known = (options.browsers ?? (() => platform().browsers()))();
      // A browser named by the asker opens a new tab there, landing on the place.
      if (o.browser !== undefined && !o.copyOnly) {
        const r = await signIn(
          { browser: o.browser },
          { mark, ...(landing !== undefined ? { landing } : {}) },
        );
        return r.opened ? { shown: "new tab" } : { shown: false, why: r.why, reason: r.reason };
      }
      // The Dock app's window copy first, once step 1's WebKit gate has passed (2.4): sent only a
      // landing this server built, never a name. Any failure (no window yet, no answer in 5
      // seconds, the copy gone) falls back to the tabs as before. Said as Pompom's own window.
      // Only with HTTPS on: the window is signed in to the HTTPS address alone, so without it every
      // show goes to the browser (docs/dock-step3-plan.md, 3.1).
      let copyChannel =
        (options.webkitGatePassed ?? WEBKIT_GATE_PASSED) && secure
          ? windowCopy?.channel
          : undefined;
      if (copyChannel && windowCopy) {
        const copy = windowCopy;
        // Its first window is signed in first: a one-time code and the address this server built,
        // over the pipe to its own child only, and only with HTTPS on (2.5; 1 November 2026: the
        // control socket never hands one out).
        // Waited for 11 seconds at most: the code lives 10, and the window gives up with it. Signed
        // in means the copy said so and this code's own session is current. A copy that said it did
        // not (its page ended, its time ran out, another sign-in replaced it) may have redeemed the
        // code all the same: that session, and no other, is ended, so the next show signs in afresh
        // rather than showing a window without it. No answer in time says nothing: a session the
        // window may hold is kept, and the next show finds it (Codex).
        let generation = windowCopy.generation;
        let signedIn = sessions.hasWindowSession(generation);
        // A copy come back after a restart never signs in over its adopted channel: with no window
        // session it is retired, and the fresh copy started over the pipe signs in (2.6). Waited
        // for 5 seconds at most; the tabs otherwise.
        if (!signedIn && windowCopy.adopted) {
          // The app's button only shows a copy already running: never one retired and replaced
          // for it (Codex, 6.4).
          if (o.copyOnly)
            return { shown: false, why: "Pompom's own app did not answer.", reason: "failed" };
          const next = windowCopy.nextAttach(5_000);
          windowCopy.retire();
          copyChannel = await next;
          generation = windowCopy.generation;
        }
        const failedLately = () =>
          signInFailed?.generation === generation && Date.now() < (signInFailed?.until ?? 0);
        const signInCopy = async (channel: WindowChannel): Promise<boolean> => {
          const code = sessions.newWindowCode(generation);
          const answer = await channel
            .request(
              "sign-in",
              { code, address: secureOrigin, ...copy.windowFields(0) },
              { timeoutMs: 11_000 },
            )
            .then(
              () => "ok" as const,
              // Only the copy's own no is a refusal. A channel that closed under it (an orderly
              // restart, the copy gone) says nothing either way, like no answer: the session the
              // window may hold is kept for the copy coming back (Codex, Fable, 2.8).
              (e) => (e instanceof RequestFailed ? ("refused" as const) : ("none" as const)),
            );
          const done = answer === "ok" && sessions.windowSessionFrom(code) !== undefined;
          // Recorded in the session's row, so a server adopting the copy after a crash knows the
          // window holds it (Fable, 2.8).
          if (done) sessions.confirmWindowSessionFrom(code);
          if (answer === "refused") endFeeds(sessions.endWindowSessionFrom(code));
          if (!done) signInFailed = { generation, until: Date.now() + 60_000 };
          return done;
        };
        let signedInNow = false;
        if (!signedIn && !failedLately() && copyChannel) {
          signedIn = await signInCopy(copyChannel);
          signedInNow = true;
        }
        // Shown once a window is on screen and key: the copy's answer names the tab of its page
        // (3.1). No landing travels with it: the page's own feed takes it, so the page's own rules
        // decide where it goes. Waited for 5 seconds at most.
        const askShow = (channel: WindowChannel) =>
          channel.request("show", copy.windowFields(0), { timeoutMs: 5_000 }).then(
            (f) => ({ shown: f.shown === true, tab: f.tab }),
            (e) => ({
              shown: false,
              notSignedIn: e instanceof RequestFailed && e.fields.reason === "not-signed-in",
            }),
          );
        // A window not signed in is never shown: the tabs instead.
        let answer = signedIn && copyChannel ? await askShow(copyChannel) : undefined;
        // The copy holds no window signed in (its page was signed out under it): signed in first,
        // once, then shown.
        if (
          answer &&
          "notSignedIn" in answer &&
          answer.notSignedIn &&
          !signedInNow &&
          !failedLately()
        ) {
          answer =
            copyChannel && (await signInCopy(copyChannel)) ? await askShow(copyChannel) : undefined;
        }
        if (answer?.shown) {
          const named =
            "tab" in answer && typeof answer.tab === "string" && TAB_ID.test(answer.tab)
              ? answer.tab
              : undefined;
          shownWindow = { tab: named, until: Date.now() + 30_000 };
          if (landing === undefined || !LANDING.test(landing)) return { shown: "tab", app: true };
          const ws = await windowTab(named, 10_000);
          if (!ws) return { shown: "tab", app: true, placed: false };
          ws.send(
            JSON.stringify(
              eventFor("browser", {
                type: "show",
                landing,
                id: randomBytes(8).toString("hex"),
                ...(o.name !== undefined ? { name: o.name } : {}),
              }),
            ),
          );
          return { shown: "tab", app: true };
        }
      }
      // Safari's "Open Pompom's own app" (6.4): the copy's window or nothing, never a browser.
      if (o.copyOnly)
        return {
          shown: false,
          why: "Pompom's own app did not answer.",
          reason: "failed",
        };
      // A window's tab is never raised as a browser's, nor as the Chromium app: only the copy's own
      // `show` brings it forward (3.1).
      const tab = tabs.last(
        (s) => usableTab(s) && !sessions.isWindow(s),
        (ws) => ws.readyState === WebSocket.OPEN,
      );
      // Only a name among this computer's own browsers: any program running as the user can write the
      // session's row, so it can never make Pompom start another program.
      // A tab signed in through the default browser has no name kept: the default browser now.
      const recorded =
        tab &&
        (sessions.browserOf(tab.session) ??
          (await (
            options.defaultBrowser ??
            (platform().system === "darwin" && !process.env.VITEST ? macDefaultBrowser : undefined)
          )?.()));
      const browser = recorded === undefined ? undefined : known.find((b) => b.name === recorded);
      // A test never starts a real program.
      const mac = options.spawnBrowser || (platform().system === "darwin" && !process.env.VITEST);
      /** Pompom installed as an app on this Mac, by its bundle id (`macWebApp`), if there is one. */
      const findApp = (inBrowser: string | undefined) =>
        (
          options.webApp ??
          (() =>
            macWebApp(
              [secureHost, name, "127.0.0.1", "localhost"].filter(
                (h): h is string => typeof h === "string",
              ),
              port,
              secure ? "https:" : "http:",
              inBrowser,
            ))
        )();
      /**
       * Pompom installed as an app on Linux or Windows, as the way to open it (`linuxWebApp`,
       * `windowsWebApp`).
       */
      const findDesktopApp = () =>
        (
          options.desktopWebApp ??
          (() => {
            const hosts = [secureHost, name, "127.0.0.1", "localhost"].filter(
              (h): h is string => typeof h === "string",
            );
            const scheme = secure ? "https:" : "http:";
            // The app window's own browser first, when a session of it says which.
            const appBrowser = sessions.appBrowser();
            const first = known.find((b) => b.name === appBrowser)?.name;
            return system === "linux"
              ? linuxWebApp(hosts, port, scheme, known, first)
              : system === "win32"
                ? windowsWebApp(hosts, port, scheme, known, first)
                : Promise.resolve(undefined);
          })
        )();
      if (tab && !tab.hidden) {
        const event =
          landing === undefined
            ? null
            : eventFor("browser", {
                type: "show",
                landing,
                id: randomBytes(8).toString("hex"),
                ...(o.name !== undefined ? { name: o.name } : {}),
              });
        if (event !== null) tab.socket.send(JSON.stringify(event));
        // Raised without a new window: the Mac's `open -a` with no page brings a running app
        // forward. Elsewhere a browser's own program run again would open a window, so not there.
        // Pompom installed as an app is its own window: that app is raised, never the browser
        // behind it, which would come forward with none of Pompom showing (2 November 2026).
        // A test never starts a real program.
        const webApp = tab.app && mac ? await findApp(recorded) : undefined;
        const raise = webApp
          ? { program: "/usr/bin/open", args: ["-b", webApp] }
          : browser?.program === "/usr/bin/open"
            ? browser
            : undefined;
        let appRaised = false;
        if (raise && (options.spawnBrowser || !process.env.VITEST))
          try {
            // The app's raise is waited for to its end, so "its window" is said only when macOS's
            // `open` said it opened it (Codex: a launcher still running after the wait is not yet a
            // window).
            await (options.spawnBrowser ?? (webApp ? openToEnd : spawnDetached))(
              raise.program,
              raise.args,
              process.env,
            );
            appRaised = webApp !== undefined;
          } catch (error) {
            log(`The browser could not be raised: ${diagnostic(error)}`);
          }
        // Told when it was the app's own window, so the terminal never calls it a tab (11 November
        // 2026). No browser is named: the terminal says "your browser".
        return appRaised ? { shown: "tab", app: true } : { shown: "tab" };
      }
      // No window open, and Pompom's app window was signed in, in a session still current: that
      // window is opened again, signed in already, rather than a browser tab (11 November 2026).
      // A place goes to it when it connects, within a minute.
      // On Linux and Windows the same, through the browser that installed it (docs/dock-app-plan.md,
      // step 7). On every system only with the own-window switch on: since 0.1 is a web app on the
      // Mac too, the switch means the installed app's window there as well (26 November 2026, 4a).
      const system = options.appSystem?.() ?? platform().system;
      const ownWindowOn = (options.features ?? featuresAtStart())["dock-app"];
      const macApp = mac && system === "darwin" && ownWindowOn;
      const elsewhere =
        (system === "linux" || system === "win32") &&
        ownWindowOn &&
        (options.spawnBrowser !== undefined || !process.env.VITEST);
      if (
        !tab &&
        (macApp || elsewhere) &&
        sessions.appSignedIn() &&
        (options.spawnBrowser || !process.env.VITEST)
      ) {
        const event =
          landing === undefined
            ? null
            : eventFor("browser", {
                type: "show",
                landing,
                id: randomBytes(8).toString("hex"),
                ...(o.name !== undefined ? { name: o.name } : {}),
              });
        let arrived = () => {};
        let cameAlready = false;
        const came = new Promise<boolean>((resolve) => {
          arrived = () => {
            cameAlready = true;
            resolve(true);
          };
        });
        // Kept before the app is looked for, so a window that connects meanwhile counts (Codex).
        const mine = {
          event: event === null ? null : JSON.stringify(event),
          before,
          arrived,
          mark,
        };
        showWaiting = mine;
        // Looked for at most three seconds: a folder that never answers cannot hold the show (Codex).
        const launch: [string, string[]] | undefined = macApp
          ? await Promise.race([findApp(undefined), delay(3000).then(() => undefined)]).then(
              (webApp): [string, string[]] | undefined =>
                webApp ? ["/usr/bin/open", ["-b", webApp]] : undefined,
            )
          : await Promise.race([findDesktopApp(), delay(3000).then(() => undefined)]).then(
              (app): [string, string[]] | undefined => (app ? [app.program, app.args] : undefined),
            );
        let opened = false;
        if (launch)
          try {
            if (macApp)
              // Waited for to its end, as the raise above, so a launcher that failed is not a window.
              await (options.spawnBrowser ?? openToEnd)(launch[0], launch[1], process.env);
            else {
              // A browser keeps running: started is opened. Out of the service's own group on Linux,
              // with the screen's variables, as a sign-in's browser (open-sign-in.ts).
              const env = screenEnv(process.env);
              const [program, args] = outOfService(launch, env);
              await (options.spawnBrowser ?? spawnDetached)(program, args, env);
            }
            opened = true;
          } catch (error) {
            log(`Pompom's app window could not be opened: ${diagnostic(error)}`);
          }
        // An app window that connected meanwhile has the place already: it is not shown twice (Codex).
        let signedIn = cameAlready;
        if (opened && !signedIn) {
          // Said opened only when it connects signed in. The app's cookies cleared (the user may, from
          // the browser's settings) open it signed out: then it is forgotten, so this and every
          // later `pompom` signs in in the browser instead, never a window that cannot sign in.
          let timer: ReturnType<typeof setTimeout> | undefined;
          signedIn = await Promise.race([
            came,
            new Promise<boolean>((resolve) => {
              timer = setTimeout(() => resolve(false), options.appWaitMs ?? 12_000);
            }),
          ]);
          clearTimeout(timer);
        }
        // Only this show's place is ever kept (shows run one at a time), and never past it.
        if (showWaiting === mine) showWaiting = undefined;
        if (signedIn) return { shown: "new tab", app: true };
        if (opened) {
          sessions.forgetApp();
          appSeen.clear();
          log(
            "Pompom's app window opened but did not connect signed in: signing in in the browser.",
          );
        }
      }
      const r = await signIn(browser ? { browser: browser.name } : {}, {
        mark,
        ...(landing !== undefined ? { landing } : {}),
      });
      return r.opened ? { shown: "new tab" } : { shown: false, why: r.why, reason: r.reason };
    };
    /** A quiet line in the tab the user used last, by kind alone (`TabNotice`); nothing when none is open. */
    const sendNotice = (socket: WebSocket, notice: TabNotice) => {
      const event = eventFor("browser", {
        type: "notice",
        id: randomBytes(8).toString("hex"),
        ...notice,
      });
      if (event === null) return false;
      socket.send(JSON.stringify(event));
      return true;
    };
    /** Kept for the first tab not open now that speaks, for a minute, in place of one of its kind. */
    const keepNotice = (
      notice: TabNotice,
      o: {
        before?: ReadonlySet<string>;
        to?: { tab: string | undefined };
        marks?: readonly string[];
      } = {},
    ) => {
      noticesWaiting = [
        ...noticesWaiting.filter((w) => w.notice.kind !== notice.kind),
        {
          notice,
          until: Date.now() + 60_000,
          before: o.before ?? tabs.keys(),
          ...(o.to ? { to: o.to } : {}),
          ...(o.marks && o.marks.length > 0 ? { marks: o.marks } : {}),
        },
      ];
    };
    const tell: Tell = (notice, o = {}) => {
      // A notice for the tab Pompom is about to open (why Finder's request was refused, what a drop
      // on the Dock did): kept for the first tab not open now that speaks, for a minute
      // (markdown-reader-plan, Finding, 3), so a hidden tab already there never takes it. One told
      // now takes the place of one of its kind kept.
      noticesWaiting = noticesWaiting.filter((w) => w.notice.kind !== notice.kind);
      if (o.next) {
        keepNotice(notice);
        return true;
      }
      const open = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;
      // The last show brought the Dock app's window forward: told there, where the user is looking, and
      // never in a browser tab behind it (4.4). Its page not connected yet: kept for it.
      const win = shownWindow;
      if (win && Date.now() < win.until) {
        const ok = (s: string) => usableTab(s) && sessions.isWindow(s);
        const ws =
          win.tab !== undefined ? tabs.named(win.tab, ok, open) : tabs.last(ok, open)?.socket;
        if (ws) return sendNotice(ws, notice);
        keepNotice(notice, { to: { tab: win.tab } });
        return true;
      }
      const tab = tabs.last(usableTab, open);
      if (!tab) return false;
      return sendNotice(tab.socket, notice);
    };
    control.post("/control/sign-in", signInLimit, async (c) =>
      c.json(await openSignIn(await c.req.json().catch(() => null))),
    );
    // For the move to HTTPS at the terminal: whether this server serves it, and whether any tab
    // holds words not yet saved (the moving gate).
    // Busy too: a command running or a write in the last two minutes holds a restart, as the
    // version switch is held (Codex: an HTTPS repair restarted the server mid-command).
    control.get("/control/https", (c) =>
      c.json({
        https: secure,
        unsaved: httpsBusy(),
        // So a restart in place knows the server serving is the new one recorded (windows-run.ts).
        instance,
        // For a move on Windows, which finds every notebook's server (docs/windows-https-plan.md,
        // section 4): which notebook, and whether its keeper would start it again.
        vault: vault.root,
        byService: options.byService === true,
        // A move keeps connected apps' tokens only when every server cancels one seen at the
        // browser's address, as this one does (Windows HTTPS plan, section 7).
        version: pompomVersion(),
        appTokens: APP_TOKEN_RULE,
      }),
    );
    control.post("/control/https/hold", tokenLimit, async (c) => {
      const input = await c.req.json<{ token?: unknown }>();
      const token = httpsRestart.hold(input.token);
      return token ? c.json({ token }) : c.json({ busy: true }, 409);
    });
    control.post("/control/https/release", tokenLimit, async (c) => {
      const input = await c.req.json<{ token?: unknown }>();
      httpsRestart.release(input.token);
      return c.json({ released: true });
    });
    // A clean stop asked by the CLI: on Windows, where no signal reaches another process, this is
    // how the login service is stopped (service/windows-run.ts).
    let askStop: (() => void) | undefined;
    const stopAsked = new Promise<void>((resolve) => {
      askStop = resolve;
    });
    control.post("/control/stop", (c) => {
      setTimeout(() => askStop?.(), 50);
      // Its instance, so whoever asked knows the process recorded with it is this server.
      return c.json({ stopping: true, instance });
    });
    // A restart in place asked by the CLI (the move to HTTPS on Windows, docs/windows-https-plan.md
    // section 3): only a server its login service starts again may end for it; one started by hand
    // would not come back. It answers first, with its instance, then ends with exit 75.
    let askRestart: (() => void) | undefined;
    const restartAsked = new Promise<void>((resolve) => {
      askRestart = resolve;
    });
    control.post("/control/restart", (c) => {
      if (!options.byService) return c.json({ byHand: true, instance }, 409);
      setTimeout(() => askRestart?.(), 50);
      return c.json({ restarting: true, instance });
    });
    // The Dock app's window copy told to quit, asked by the CLI's stop and the uninstall before the
    // server is booted out (2.7): a restart or an update never asks it, so the copy comes back to
    // the next server. Answered once the copy has answered or the wait is over (under 10 seconds),
    // with every re-attach hash cleared, whether or not a copy runs.
    control.post("/control/window/quit", async (c) => {
      if (windowCopy) return c.json({ copy: await windowCopy.quit() });
      if (!attachTokens.clear())
        log("The Dock app's window copy's token could not be cleared from the cache.");
      return c.json({ copy: "none" });
    });
    control.post("/api/*", ownBodyLimit, (c) => runCommand(c, "cli"));
    // The control client's commands (`show`, and `open` from Open): on this socket only, never on
    // the loopback port, answered by their own closed rule.
    control.post("/control/run/*", ownBodyLimit, (c) => runCommand(c, "control"));
    // Outside clients through `pompom mcp`: their own routes, never the terminal's.
    guestRoutes(control, "terminal");
    let listener: RequestListener = getRequestListener(control.fetch);
    const key = loopback ? newProofKey() : null;
    if (key) {
      listener = proofGuard(key, listener);
      makePrivateDir(dirname(socketPath));
    } else {
      mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
      chmodSync(dirname(socketPath), 0o700);
    }
    rmSync(socketPath, { force: true });
    const socketServer = createServer(listener);
    /** Copies coming back over the socket (2.6), from their upgrade until their connection ends. */
    const attaching = new Set<Duplex>();
    // The window copy comes back after a restart by upgrading `POST /control/window/attach` to a
    // stream of frames on this socket, with its token and process id in the request's headers
    // (2.6). On the Unix socket only (the Mac's), never on a loopback port. Nothing else upgrades.
    if (!key)
      socketServer.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        socket.on("error", () => {});
        // Held from the first byte, so a stop lets go of every one, refused or not (Codex).
        attaching.add(socket);
        socket.once("close", () => attaching.delete(socket));
        // A refusal is said, then the connection goes within a second, whether or not the other
        // end closes its side (Codex).
        const answer = (status: string) => {
          if (socket.destroyed) return;
          socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          setTimeout(() => socket.destroy(), 1_000).unref();
        };
        const token = req.headers["x-pompom-token"];
        const pid = req.headers["x-pompom-pid"];
        if (
          req.method !== "POST" ||
          req.url !== "/control/window/attach" ||
          req.headers.upgrade !== "pompom-window"
        )
          return answer("404 Not Found");
        if (typeof token !== "string" || typeof pid !== "string" || !/^[1-9]\d{0,9}$/.test(pid))
          return answer("403 Forbidden");
        if (!copyPlanned) return answer("403 Forbidden");
        // Planned and not made yet: the copy tries again in a moment.
        if (!windowCopy) return answer("503 Service Unavailable");
        void windowCopy
          .adopt(socket as Socket, {
            token,
            pid: Number(pid),
            accept: () => {
              if (socket.destroyed) return false;
              if (head.length > 0) socket.unshift(head);
              socket.write(
                "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: pompom-window\r\n\r\n",
              );
              return true;
            },
          })
          .then(
            (refused) => {
              if (refused) answer(refused === "busy" ? "503 Service Unavailable" : "403 Forbidden");
            },
            () => answer("403 Forbidden"),
          );
      });
    try {
      await new Promise<void>((resolve, reject) => {
        socketServer.once("error", reject);
        // A fresh port each start, on IPv4's loopback only, written below where only you can read.
        if (key) socketServer.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
        else socketServer.listen(socketPath, () => resolve());
      });
    } catch (error) {
      throw new Error(`The CLI's socket could not be opened: ${diagnostic(error)}`);
    }
    cleanup("CLI socket", async () => {
      // A copy's stream would hold the close until it ended: let go first (2.6).
      for (const s of attaching) s.destroy();
      await new Promise<void>((resolve) => socketServer.close(() => resolve()));
      rmSync(socketPath, { force: true });
    });
    if (key)
      writePrivateFile(
        socketPath,
        wayInText({ key, port: (socketServer.address() as AddressInfo).port }),
      );
    else chmodSync(socketPath, 0o600);
    // Its way in is there now, so a move finds it by that and waits for its answer.
    clearStarting(socketPath);

    // Replaced, never written through: a link put in its place is not followed.
    writePrivateFile(
      serverFile,
      JSON.stringify({
        pid: process.pid,
        port,
        url,
        shown,
        instance,
        vault: vault.root,
        socket: socketPath,
      }),
    );
    // Removed on close only if it is still this server's.
    cleanup("server marker", () => {
      try {
        if (
          (JSON.parse(readFileSync(serverFile, "utf8")) as { instance?: string }).instance ===
          instance
        )
          rmSync(serverFile, { force: true });
      } catch {
        // Already gone.
      }
    });
    log(`Pompom is serving ${vault.root} at ${url}`);

    // The Dock app's window copy (2.2). Stopped first at close, before the control socket: it is
    // left running, never sent quit, since a stop, a restart and an update all come as SIGTERM
    // (point 6), and it comes back to the next server with its token (2.6).
    if (copyPlanned && copyProgram) {
      // Files dropped on the tile come through the staging folder (docs/dock-steps4-6-plan.md,
      // 4.2): made here, only in the machine folder the CLI names (never a test's real home).
      const staging = copyProgram.machine
        ? new WindowStaging({ dir: join(copyProgram.machine, STAGING_FOLDER), log })
        : undefined;
      staging?.prepare();
      /** Files from the Dock already captured, kept in the cache so a restart remembers (4.3). */
      const dockTaken = new DockTaken({ dir: cacheDir, log });
      const sweepStaging = staging ? setInterval(() => staging.sweep(), 60_000) : undefined;
      sweepStaging?.unref();
      if (sweepStaging) cleanup("staging timer", () => clearInterval(sweepStaging));
      /** The copy's channel now, for the answers to its asks for room. */
      let stageChannel: WindowChannel | undefined;
      const titles = new WindowTitles({
        judge: (path) => windowTitle(vault, path, host.reader),
        log,
      });
      windowTitles = titles;
      const menu = new DockMenu({
        places: () =>
          dockMenuPlaces(
            new Context({
              index: host.reader,
              writer,
              history,
              cacheDir,
              client: "browser",
              features,
            }),
            // An outside file is listed only while it is watched, so another program's edit (a
            // private tag added) judges the menu again at once; one that cannot be watched is left
            // out (Codex's review of step 5). Each build marks it used, and the menu is built again
            // well inside the watcher's idle time, so a listed file is never let go.
          ).filter((p) => p.kind !== "outside" || openedWatch?.use(p.target) === true),
        capture: () => screenHelper !== undefined,
        log,
      });
      dockMenu = menu;
      const keepWatched = setInterval(() => menu.changed(), DOCK_MENU_WATCH_KEEP_MS);
      keepWatched.unref();
      cleanup("Dock menu timer", () => clearInterval(keepWatched));
      /** Whether the Markdown note at `path` holds a link to exactly `url` (3.2, option b). */
      const noteLinksTo = (path: string, url: string): boolean =>
        path.toLowerCase().endsWith(".md") &&
        vault.stat(path) !== undefined &&
        textHasOutsideLink(vault.read(path), url);
      const copy = new WindowCopy({
        program: copyProgram.program,
        // The user's Quit, kept with the login in the machine folder (6.1).
        ...(copyProgram.machine
          ? { personQuit: new PersonQuit(copyProgram.machine, { log }) }
          : {}),
        ...(copyProgram.machine ? { machine: copyProgram.machine } : {}),
        ...(copyProgram.args ? { args: copyProgram.args } : {}),
        ...(copyProgram.spawn ? { spawn: copyProgram.spawn } : {}),
        ...(copyProgram.appReady ? { appReady: copyProgram.appReady } : {}),
        ...(copyProgram.installedCode ? { installedCode: copyProgram.installedCode } : {}),
        // Read at each check: Open's parts are found once the app is built (withOpenParts).
        peerCheck: (connection, at) => (options.peerCheck ?? noPeer)(connection, at),
        log,
        tokens: attachTokens,
        // A copy retired at its hello is waited for until it has gone, across a restart (4.6).
        retiring: new RetiringRecord(join(cacheDir, "window-retiring.json")),
        // The wait for a copy to come back is over: every window session but the adopted copy's
        // ends (all of them when none came), before a fresh copy starts (2.6).
        onWaitOver: (adopted) => endFeeds(sessions.endWindowSessions(adopted)),
        // However a copy's generation ended, its codes go and its window sessions end at once.
        onEnd: (generation) => {
          endFeeds(sessions.endGeneration(generation));
          staging?.endGeneration(generation);
        },
        // Open's jobs go to the copy from its attach until its channel closes (2.3).
        onAttach: (channel, genuine, generation) => {
          // Its window codes may be redeemed from now (2.5).
          sessions.setLiveGeneration(generation);
          // Its windows name their notes again, and are answered by this server (3.3).
          titles.attach(channel);
          stageChannel = channel;
          void channel.closed.then(() => {
            if (stageChannel === channel) stageChannel = undefined;
          });
          // The Dock menu's list, pushed on attach and on each change, never asked for (5.1).
          menu.attach(channel, generation);
          // Without HTTPS there is no window: one signed in before HTTPS was turned off is told,
          // and asks its page about unsaved words before it goes (docs/dock-step3-plan.md, 3.1).
          if (!secure) void channel.request("browser-only", {}).catch(() => {});
          const route = options.jobRoute;
          if (!route) return;
          route.attach(channel, genuine);
          void channel.closed.then(() => route.detach(channel));
        },
        onEvent: (event, generation) => {
          // An open that is part of a drop on the tile is kept by the drop's number, so the drop's
          // line waits for its own opens' shows and no other's (4.4, Claude's review, Codex).
          if (event.ev === "received") {
            const answer = windowReceived(event.fields);
            const drop = event.fields.drop;
            if (event.fields.ownAct === true && Number.isSafeInteger(drop) && (drop as number) > 0)
              dropOpened(drop as number, answer);
          }
          // A window signed out under its copy, or its Sign in pressed (3.9).
          if (event.ev === "signed-out") signedOutFrom(generation);
          if (event.ev === "sign-in-asked") signInAskedFor(generation);
          if (event.ev === "title-for") titles.asked(event.fields);
          // An outside address clicked in a window's note text opens only if that note links to it.
          if (event.ev === "link-asked") titles.linkAsked(event.fields, noteLinksTo);
          if (event.ev === "window-closed") titles.closed(event.fields);
          // A file dropped on the tile (4.2): room reserved, or refused, under the copy's own ask.
          // An answer the copy did not take (it stopped waiting) ends the room at once.
          if (event.ev === "stage-ask") {
            const f = STAGE_ASK_EVENT.parse(event.fields);
            const got = staging
              ? staging.reserve(
                  generation,
                  f.size,
                  f.name,
                  f.path !== undefined &&
                    f.held !== undefined &&
                    f.dev !== undefined &&
                    f.ino !== undefined
                    ? { path: f.path, held: f.held, dev: f.dev, ino: f.ino }
                    : undefined,
                )
              : { refused: "no-folder" as const };
            const asked = stageChannel;
            if (!asked) {
              if ("id" in got) staging?.drop(generation, got.id);
            } else
              void asked.request("stage-id", { ask: f.ask, ...got }).catch(() => {
                if ("id" in got) staging?.drop(generation, got.id);
              });
          }
          if (event.ev === "stage-dropped")
            staging?.drop(generation, STAGE_DROPPED_EVENT.parse(event.fields).id);
          if (event.ev === "staged") void dockStaged(STAGED_EVENT.parse(event.fields), generation);
          // One drop's captures all answered: shown and said in the window (4.4).
          if (event.ev === "dropped") void windowDropped(DROPPED_EVENT.parse(event.fields));
          // A Dock menu entry chosen (5.3): resolved against the list sent to this copy, never
          // anything it names, then run as Open's `open`.
          if (event.ev === "menu-chosen") void menuChosen(menu.chosen(event.fields, generation));
        },
      });
      // An open the copy received: from Finder, the Dock or Spotlight (its own-act check said so),
      // run as Open's `open` from Finder; from any other program, as such an open is today, judged
      // as the terminal's. Malformed, it is refused. What the server answered is logged when it
      // refused. For the user's own act, the reason is told in the window `open` brought forward
      // (`tell` follows the window's show, 4.4), never by the copy's alert, which would take the
      // Dock tile away; for another program's, logged only.
      /**
       * A file the copy staged (4.2): taken and proved by its digest, admitted (a PDF, a picture or
       * plain text, never Markdown) and made a capture by the registry's `capture submit` run inside
       * the server with route `dock` (4.3), and the copy told whether it was taken, so it keeps the
       * file until then. The same file sent again within the reservation time (a server that took
       * it and went before saying so) is answered as taken, not captured twice.
       */
      const dockStaged = async (
        f: { id: string; length: number; sha256: string },
        generation: number,
      ) => {
        const asked = stageChannel;
        // A restart or a move to a new version under way: the answer waits for it to finish or be
        // given up, for at most RESTART_WAIT_MS. A restart closes the channel, and the copy asks
        // again of the next server; the file is never refused for it (Codex, 4.3).
        // Past that it goes ahead all the same, so the copy is answered before it stops waiting
        // (Codex recheck): a restart that lands mid-capture may then keep a repeat twice, never
        // lose the file.
        const end = Date.now() + RESTART_WAIT_MS;
        while ((stopping || httpsRestart.held) && Date.now() < end) await delay(250);
        // From here a running command: no restart or move starts until it is answered.
        running++;
        const answer = async (): Promise<string | undefined> => {
          const got = staging ? await staging.take(generation, f) : { refused: "no-folder" };
          if ("refused" in got) return got.refused;
          const refused = dockAdmission(got.bytes, got.name);
          if (refused) return refused;
          // Capture switched off: said so, before anything is claimed.
          if (!ON.some((cmd) => cmd.name === "capture submit")) return "switched-off";
          const taken = { ...f, name: got.name, ...(got.source ? { source: got.source } : {}) };
          const claim = dockTaken.claim(taken, dockCaptureIsReal);
          if (claim === "taken") return undefined;
          if (claim === "busy") return "busy";
          let made: string | undefined;
          try {
            const out = (await runInternal(
              "capture submit",
              {
                route: "dock",
                bytes: got.bytes,
                name: got.name,
                ...(got.source ? { source: got.source } : {}),
              },
              WINDOW_COPY_MARK,
            )) as { id?: unknown };
            made = typeof out.id === "string" ? out.id : undefined;
            return undefined;
          } catch (error) {
            // Its kind only: a refusal's words may name a path (a copied vault's queue).
            log(
              `A file dropped on the Dock app could not be captured (${
                error instanceof CommandError ? error.code : diagnostic(error)
              }).`,
            );
            return "failed";
          } finally {
            dockTaken.done(taken, made);
          }
        };
        let refused: string | undefined;
        try {
          refused = await answer();
        } finally {
          running--;
        }
        if (refused) log(`A file dropped on the Dock app was refused (${refused}).`);
        if (asked && asked === stageChannel)
          void asked
            .request("stage-done", { id: f.id, ...(refused ? { refused } : {}) })
            .catch(() => {});
      };
      /**
       * Whether a capture the record names is real: in this vault's queue, from the Dock, received
       * since `since`. A record any process of this user can write is believed only so (Codex, 4.3).
       */
      const dockCaptureIsReal = (
        id: string,
        since: number,
        f: { sha256: string; length: number },
      ): boolean => {
        if (!captureVault) return false;
        let queue: ReturnType<typeof openQueue>["queue"] | undefined;
        try {
          queue = openQueue(vault.root, captureVault).queue;
          const row = queue.get(id);
          if (row?.route !== "dock" || row.received < since) return false;
          // And it holds these very bytes, by its own manifest (Codex recheck): an entry naming
          // another capture from the Dock is not believed.
          const q = queue;
          // Read safely: a FIFO or a huge file in its place never holds the server (Codex).
          const holds = (dir: string) => {
            try {
              const listed = JSON.parse(readSmall(join(dir, "manifest.json"), 64 * 1024) ?? "[]");
              return (
                Array.isArray(listed) &&
                listed.some(
                  (m: { name?: unknown; sha256?: unknown; size?: unknown }) =>
                    m?.name === "file" && m.sha256 === f.sha256 && m.size === f.length,
                )
              );
            } catch {
              return false;
            }
          };
          return holds(join(q.root, id)) || holds(join(q.root, "kept", id));
        } catch {
          return false;
        } finally {
          queue?.close();
        }
      };
      /**
       * One drop on the tile, every capture in it answered (docs/dock-steps4-6-plan.md, 4.4). With
       * Markdown files or folders in it, their open has shown the first already, and the line about
       * the captures follows in that window. Only captures, with a window open: it is brought forward
       * where it stands, never moved off the note being written (rule 15), with the line. Only
       * captures, with none: Pompom is shown on Today, where the new card sits. Nothing captured and
       * a refusal: the window is shown first, then why. The copy tells this for the user's own drop
       * only; it never makes a capture, only shows and says.
       */
      /**
       * The opens of each recent drop on the tile, by the copy's number for it: how each show went,
       * and the tabs open before the first, so a tab its show opened is known (Codex). The newest
       * 16 drops; one with no `dropped` within a minute is let go.
       */
      const dropOpens = new Map<
        number,
        { answers: Promise<DropShown | undefined>[]; before: ReadonlySet<string>; at: number }
      >();
      const dropOpened = (drop: number, answer: Promise<DropShown | undefined>) => {
        const now = Date.now();
        for (const [n, e] of dropOpens) if (now - e.at > 60_000) dropOpens.delete(n);
        const e = dropOpens.get(drop);
        if (e) e.answers.push(answer);
        else dropOpens.set(drop, { answers: [answer], before: tabs.keys(), at: now });
        while (dropOpens.size > 16) dropOpens.delete(dropOpens.keys().next().value as number);
      };
      /**
       * One drop on the tile, every capture in it answered (docs/dock-steps4-6-plan.md, 4.4). With
       * Markdown files or folders in it, their opens have shown the first, and the line about the
       * captures follows in the window or tab they showed: waited for (at most 20 seconds), by the
       * drop's number, never another open's. Only captures, with a page of Pompom's open: it is
       * brought forward where it stands, never moved off the note being written (rule 15), with the
       * line. Only captures, with none open: Pompom is shown on Today, where the new card sits.
       * Nothing captured and a refusal: the window is shown first, then why. The copy tells this for
       * the user's own drop only; it never makes a capture, only shows and says.
       */
      const windowDropped = async (d: {
        drop?: number | undefined;
        captured: number;
        refused?: string | undefined;
        opened: boolean;
        windowOpen: boolean;
      }) => {
        const notices = (onToday: boolean): TabNotice[] => [
          // On Today the card itself says it.
          ...(d.captured > 0 && !onToday ? [{ kind: "captured" as const, count: d.captured }] : []),
          ...(d.refused !== undefined
            ? [{ kind: "not captured" as const, reason: dockLineReason(d.refused) }]
            : []),
        ];
        try {
          if (d.opened) {
            const said = notices(false);
            const e = d.drop !== undefined ? dropOpens.get(d.drop) : undefined;
            if (d.drop !== undefined) dropOpens.delete(d.drop);
            // Told now to the tab used last, or kept for the next tab that speaks when none is
            // open: never dropped (Codex's second recheck).
            const tellOrKeep = (n: TabNotice) => {
              if (!tell(n)) keepNotice(n);
            };
            // Its opens not known here (a server started since): told to the tab used last.
            if (!e) {
              for (const n of said) tellOrKeep(n);
              return;
            }
            // Waited for as long as an open's show may take (the queue's 15 seconds, a window's
            // sign-in and show, a page connecting); past that, told to the tab used last, never
            // dropped (Codex recheck).
            const shown = await Promise.race([
              Promise.all(e.answers),
              delay(90_000).then(() => undefined),
            ]);
            if (shown === undefined) {
              for (const n of said) tellOrKeep(n);
              return;
            }
            // Shown in an open tab or the window: told there (`tell` follows the show).
            if (shown.some((a) => a?.shown === "tab")) {
              for (const n of said) tellOrKeep(n);
              return;
            }
            // A new tab opened for it: told in the tab its own show opened, known by the show's
            // mark, never one the user opened meanwhile; kept for that tab until it speaks
            // (Codex's second recheck).
            const marks = shown.flatMap((a) => (a?.shown === "new tab" ? [a.mark] : []));
            if (marks.length > 0) {
              const open = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;
              let ws: WebSocket | undefined;
              // The newest open tab that says one of the drop's shows.
              for (const t of marks.flatMap((m) => markedTabs.get(m) ?? [])) {
                ws = tabs.named(t.tab, (s) => usableTab(s) && t.key === `${s}:${t.tab}`, open);
                if (ws) break;
              }
              for (const n of said) {
                noticesWaiting = noticesWaiting.filter((w) => w.notice.kind !== n.kind);
                if (ws) sendNotice(ws, n);
                else keepNotice(n, { before: e.before, marks });
              }
            }
            return;
          }
          const r = await inShowQueue((queued) => {
            // Today only when nothing of Pompom's is open to move: any tab or window there stays
            // where it is (rule 15), decided now, when the show runs, not when the files were
            // dropped (Claude's review).
            const open = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;
            const onToday =
              d.captured > 0 && !d.windowOpen && tabs.last(usableTab, open) === undefined;
            const said = notices(onToday);
            if (said.length === 0 && !onToday) return Promise.resolve(undefined);
            // Kept for a window or tab about to open, then told at once to one already open.
            for (const n of said) tell(n, { next: true });
            return showOne(undefined, onToday ? { today: true } : {}, queued).then((shown) => ({
              shown,
              said,
            }));
          });
          if (!r) return;
          if (r.shown.shown === "tab") for (const n of r.said) tell(n);
          if (r.shown.shown === false)
            log(`A drop on the Dock app could not be shown: ${r.shown.reason}.`);
        } catch (error) {
          log(`A drop on the Dock app could not be shown: ${diagnostic(error)}`);
        }
      };
      const windowReceived = async (
        fields: Record<string, unknown>,
      ): Promise<DropShown | undefined> => {
        const body = receivedBody(fields);
        if (!body) {
          log("The Dock app's window copy sent an open that was not in order; refused.");
          return undefined;
        }
        // Said by the tab this open's show opens, if it opens one (4.4).
        const mark = randomBytes(12).toString("base64url");
        try {
          const r = await control.fetch(
            new Request("http://localhost/control/run/open", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
            body.from === "finder" ? { windowCopy: WINDOW_COPY_MARK, showMark: mark } : {},
          );
          const answer = (await r.json().catch(() => ({}))) as {
            shown?: unknown;
            reason?: unknown;
            error?: { message?: unknown };
          };
          if (r.status >= 400 || answer.shown === false)
            log(
              `An open from the Dock app was not shown (${r.status}): ${String(
                answer.error?.message ?? answer.reason ?? "",
              ).slice(0, 300)}`,
            );
          return typeof answer.shown === "string" ? { shown: answer.shown, mark } : undefined;
        } catch (error) {
          log(`An open from the Dock app failed: ${diagnostic(error)}`);
          return undefined;
        }
      };
      /**
       * A Dock menu choice (5.3) as a registry command: a note as Open's `open` of its file, an
       * outside file by its grant's id (taken only in-process, with the copy's mark), Today and a
       * new note as `open --today` and `open --new`. The user's own act, as a Dock click is.
       */
      const menuChosen = async (choice: MenuChoice | undefined) => {
        if (!choice) {
          log("A Dock menu choice was not one of the list sent; refused.");
          return;
        }
        // The crosshair, in Pompom Capture's own process, waiting for the user (C.2).
        if (choice.kind === "capture-screen") {
          // Counted as running while the crosshair is open.
          running++;
          try {
            const got = screenHelper ? await screenHelper.screen() : { refused: "gone" as const };
            if ("file" in got) {
              screenTried = true;
              await takeScreen(got.file, got.copied);
            } else if (got.refused !== "cancelled") {
              if (got.refused === "no-permission") screenRefused();
              log(`A screen capture from the Dock menu made no picture (${got.refused}).`);
            }
          } finally {
            running--;
          }
          return;
        }
        const body: Record<string, unknown> = { from: "finder" };
        if (choice.kind === "note") body.paths = [join(vault.root, choice.target)];
        else if (choice.kind === "outside") body.grant = choice.target;
        else body[choice.kind === "today" ? "today" : "new"] = true;
        try {
          const r = await control.fetch(
            new Request("http://localhost/control/run/open", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
            { windowCopy: WINDOW_COPY_MARK },
          );
          const answer = (await r.json().catch(() => ({}))) as {
            shown?: unknown;
            error?: { message?: unknown };
          };
          if (r.status >= 400 || answer.shown === false)
            log(
              `A Dock menu choice was not shown (${r.status}): ${String(
                answer.error?.message ?? "",
              ).slice(0, 300)}`,
            );
        } catch (error) {
          log(`A Dock menu choice failed: ${diagnostic(error)}`);
        }
      };
      windowCopy = copy;
      // Waited for from the server's own start, so a server launchd restarts late still adopts it.
      copy.begin({ waitMs: RETURN_WAIT_MS - (Date.now() - serverStart) });
      cleanup("window copy", () => copy.stop());
    }

    // The vault folder itself, removed or replaced by another folder of the same name: nothing
    // more is written, and the server stops, so a fresh start opens whatever is there now, with a
    // cache of its own.
    const opened = statSync(vault.root);
    let lostReason: ((reason: string) => void) | undefined;
    const lost = new Promise<string>((resolve) => {
      lostReason = resolve;
    });
    void moved.then((reason) => lostReason?.(reason));
    const vaultTimer = setInterval(() => {
      let now: ReturnType<typeof statSync> | undefined;
      try {
        now = statSync(vault.root);
      } catch {
        now = undefined;
      }
      if (now && now.ino === opened.ino && now.dev === opened.dev) return;
      clearInterval(vaultTimer);
      const reason = now
        ? `The vault folder ${vault.root} was replaced by another folder. Pompom stopped serving it.`
        : `The vault folder ${vault.root} was removed. Pompom stopped serving it.`;
      log(reason);
      history.switchOff(reason);
      lostReason?.(reason);
    }, options.vaultCheckMs ?? 2000);
    vaultTimer.unref();
    cleanup("vault timer", () => clearInterval(vaultTimer));
    // A going back the keeper began is finished first, before any new version is looked for, and
    // before the watch below starts, so moving current back is not taken for a new version.
    const finishBack = async (install: ReturnType<typeof installHere>) => {
      if (!install) return;
      const said = await finishGoingBack(install);
      if (said) log(said);
    };
    if (options.update)
      await finishBack(installHere()).catch((error) =>
        log(`Going back could not be finished yet: ${diagnostic(error)}`),
      );
    // A new version installed: moved to when nothing is running or unsaved (update.ts).
    if (options.update) {
      const quietMs = options.updateQuietMs ?? 2 * 60 * 1000;
      const stop = watchForUpdate(options.update, {
        busy: () =>
          httpsRestart.held
            ? "the HTTPS restart has finished"
            : running > 0
              ? "the command running now has finished"
              : screenHelper?.crosshairOpen
                ? "the screen capture open now has finished"
                : holdsUnsaved()
                  ? "every open tab has saved its words"
                  : Date.now() - lastWrite < quietMs
                    ? "nothing has been written for two minutes"
                    : null,
        // From here no new command starts; one already running would have made Pompom busy.
        hold: (on) => {
          stopping = on;
        },
        prepare: () =>
          copyRecordsOrSay(installHere(), () => copyRecordsChecked(cacheDir, pompomVersion())),
        // Tabs reconnect to the new version by themselves and fetch everything again.
        move: async (reason) => {
          log(reason);
          // Anything that slipped in before the hold finishes first, for at most half a minute.
          const end = Date.now() + 30_000;
          while (running > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
          lostReason?.(reason);
        },
        log,
      });
      cleanup("version watch", stop);
    }
    // Proven by ten minutes' serving, this version brings the login service's keeper up to date.
    if (options.byService)
      cleanup(
        "keeper timer",
        keeperRefreshAfter({ vault: vault.root }, options.keeperAfterMs ?? 10 * 60 * 1000, log),
      );
    // Keeping Pompom up to date (docs/auto-update-plan.md). An install the install script made, with
    // updates on, asks its channel once a day at a random hour and stages a newer version. Apart
    // from that, every ten minutes, a staged version is moved to only when nobody has written for
    // half an hour (tabs are then idle: a reload cannot cost a word or an undo), nothing runs and
    // every tab has saved; first the records' copy, then a last look, then `current` moves, and
    // the watch above moves the server.
    const own = options.update ? installHere() : undefined;
    // A version on trial proven by ten minutes' serving, started by the login service (2.1).
    if (own && options.byService) {
      const proveTimer = setTimeout(() => {
        try {
          if (proveTrial(own, pompomVersion())) log(`Pompom ${pompomVersion()} is proven.`);
        } catch (error) {
          log(`Pompom could not record that this version started: ${diagnostic(error)}`);
        }
      }, options.keeperAfterMs ?? PROVEN_AFTER_MS);
      proveTimer.unref();
      cleanup("version proof timer", () => clearTimeout(proveTimer));
    }
    if (own) {
      // Due once a day after the last check that finished; one the network did not reach stays due
      // and is asked again when it said, even across a restart, once this computer looks online.
      // When the check is due is read from the kept state at every tick, so a check made elsewhere
      // (pompom update, a refusal) moves it too (Codex); one random hour per run of the server.
      const hourOf = Math.random();
      const startedAt = Date.now();
      const due = () =>
        Math.max(checkDueAt(readUpdateState(own), hourOf), startedAt + 5 * 60 * 1000);
      let working = false;
      let said = "";
      const say = (line: string) => {
        if (line !== said) log(line);
        said = line;
      };
      const quietFor = (ms: number) =>
        httpsRestart.held
          ? "the HTTPS restart has finished"
          : running > 0
            ? "the command running now has finished"
            : screenHelper?.crosshairOpen
              ? "the screen capture open now has finished"
              : holdsUnsaved()
                ? "every open tab has saved its words"
                : Date.now() - lastWrite < ms
                  ? "nobody has written for half an hour"
                  : null;
      const quiet = () => quietFor(options.updateQuietMs ?? 30 * 60 * 1000);
      const tick = async () => {
        await finishBack(own);
        // Asleep or offline when it fell due: asked at the first tick that finds it online.
        if (Date.now() >= due() && (options.updateOnline ?? looksOnline)())
          say((await checkForUpdate({ install: own })).said);
        if (!readUpdateState(own).staged || quiet()) return;
        await copyRecordsOrSay(own, () => copyRecordsChecked(cacheDir, pompomVersion()));
        // Messages from tabs that arrived during the copy are taken in before the last look.
        await new Promise((r) => setTimeout(r, 1000));
        if (quiet()) return;
        say((await activateStaged(own)).said);
      };
      const updateTimer = setInterval(
        () => {
          if (working || stopping) return;
          working = true;
          void tick()
            .catch((error) => say(`The update could not go ahead: ${diagnostic(error)}`))
            .finally(() => {
              working = false;
            });
        },
        options.updateEveryMs ?? 10 * 60 * 1000,
      );
      updateTimer.unref();
      cleanup("update timer", () => clearInterval(updateTimer));
    }
    // The certificate renewed 30 days before its end and loaded without a restart.
    // Tried once each time: one that cannot happen now is logged, and tried again next time, while
    // the server goes on serving the certificate it has.
    const renewNow = async () => {
      if (!tlsSide) return false;
      const t = await serverTls({ machine: machineDir(), secrets: keychain, host: secureHost });
      if (t.renewFailed) log(`The HTTPS certificate could not be renewed yet: ${t.renewFailed}`);
      // Loaded whenever it differs from the one served, whoever renewed it (Codex: another
      // vault's server renewing the shared certificate left this one serving the old).
      if (t.renewed || t.cert !== servedCert) {
        servedCert = t.cert;
        tlsSide.setSecureContext({ cert: t.cert, key: t.key });
        log("Pompom's HTTPS certificate was renewed.");
      }
      return t.renewed;
    };
    if (tlsSide) {
      const renewTimer = setInterval(
        () =>
          void renewNow().catch((error) =>
            log(`The HTTPS certificate could not be renewed: ${diagnostic(error)}`),
          ),
        options.renewEveryMs ?? 12 * 60 * 60 * 1000,
      );
      renewTimer.unref();
      cleanup("certificate timer", () => clearInterval(renewTimer));
    }
    const remindNow = async () => {
      checkDue();
      await reminding;
    };
    return {
      url,
      shown,
      port,
      host,
      history,
      get historyReady() {
        return historyStarted;
      },
      socket: socketPath,
      signInUrl: (with_?: CodeFor) => signInUrl(with_),
      openSignIn: (request = {}) => openSignIn(request),
      show,
      close: release,
      workersExited: () => workerExits.exited(),
      lost,
      stopAsked,
      restartAsked,
      remindNow,
      ...(scheduler ? { changes: scheduler } : {}),
      secure,
      ...(front ? { front: front.counts } : {}),
      ...(pdfJobRef ? { pdfJob: pdfJobRef } : {}),
      renewNow,
    };
  }
}

/**
 * A socket handed over by the login service must be this computer's own loopback (and, for the
 * second, at the first one's port): anything else, such as a variable set by hand, is refused.
 */
function checkLoopback(server: NetServer, host: "127.0.0.1" | "::1", port?: number) {
  const a = server.address();
  if (
    typeof a !== "object" ||
    !a ||
    a.address !== host ||
    (port !== undefined && a.port !== port)
  ) {
    server.close();
    throw new PlainError(
      "failed",
      `The socket the login service gave is not ${host}${port ? ` at port ${port}` : ""}; Pompom will not serve on it.`,
    );
  }
}
