// The Pompom app on a Mac (docs/markdown-reader-step3-plan.md, "The Pompom app"): one app holding
// Pompom's native pieces, each its own process with its own bundle id, built on this Mac from the
// Swift and C sources Pompom ships, signed with the identity made on this Mac (signing.ts), and
// kept in the machine folder:
//
//   Pompom.app                            local.pompom.app       Open (Finder, the panel, the default app)
//   Contents/Helpers/Pompom Service.app   local.pompom.service   the login launcher
//   Contents/Helpers/Pompom Notify.app    local.pompom.notifier  the notifier
//   Contents/Helpers/pompom-peer          local.pompom.peer      who is at the other end of a socket
//   Contents/Helpers/Pompom Read.app      local.pompom.read      words in pictures, in the App Sandbox
//   Contents/Helpers/Pompom Capture.app   local.pompom.capture   the screen, from its key or when asked
//   Contents/Helpers/pompom-disclaim      local.pompom.disclaim  starts Capture as its own responsible
//                                                                process, so macOS asks about Pompom
//
// A build is staged beside the app and swapped in by one atomic exchange of the two folders, never
// two renames: the launcher is inside the app, so a moment with no app would leave launchd nothing
// to start. Builds take one lock for this Mac; a stamp records the sources and the identity, so an
// unchanged app is not rebuilt, and an app newer than these sources is left as it is. The paths an
// older Pompom uses stay working as links into the app: bin/pompom-launcher and Notifier/Pompom.app.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { withFolderLock } from "../platform/folder-lock.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import { isBundle, shipped } from "../platform/shipped.ts";
import { underTests } from "../platform/test-guard.ts";
import type { SecretStore } from "../platform/types.ts";
import { buildLauncher, LAUNCHER_SOURCE, LAUNCHER_VERSION } from "../service/launcher.ts";
import { type EntryOptions, ensureApplicationsEntry } from "./applications-entry.ts";
import { designatedRequirement, type Identity, signCode, signingIdentity } from "./signing.ts";

/**
 * The app's own version, separate from Pompom's: raised whenever the app's layout or what it
 * promises changes. A Pompom whose sources are older than the app in place never rebuilds it.
 */
// 3: the notifier answers a notice with Got it, In 1 hour and Tomorrow (docs/reminders-review-plan.md, A4).
// 4: Pompom Read, the picture reader in the App Sandbox (docs/capture-step5-plan.md, A.1).
// 5: Pompom Capture, the screen from Pompom's own key (docs/capture-step5-plan.md, C.1 and C.2).
// 6: (held) Pompom Capture's bundle id each person's own; taken out of rc2 (8 December 2026).
// 7: Pompom Capture back to the one shared id, local.pompom.capture: forward, never back to 5, so an
//    app built at 6 rebuilds to it (an app newer than its sources is never rebuilt).
export const APP_VERSION = 7;

export const BUNDLE_IDS = {
  open: "local.pompom.app",
  service: "local.pompom.service",
  notifier: "local.pompom.notifier",
  peer: "local.pompom.peer",
  read: "local.pompom.read",
  capture: "local.pompom.capture",
  disclaim: "local.pompom.disclaim",
} as const;

const SOURCES = {
  open: "apps/open/main.swift",
  /** The window copy's rules, pure functions compiled with Open (docs/dock-step3-plan.md, "Steps"). */
  openRules: "apps/open/rules.swift",
  peer: "apps/open/peer.swift",
  notifier: "apps/notifier/main.swift",
  read: "apps/read/main.swift",
  capture: "apps/capture/main.swift",
  icon: "design/mascot/pompom.png",
} as const;
export type Sources = Record<keyof typeof SOURCES, Buffer>;

/** Read at start when installed: an update may delete this version's files while it runs. */
const KEPT = isBundle ? readSources() : undefined;
function readSources(): Sources | undefined {
  try {
    return Object.fromEntries(
      Object.entries(SOURCES).map(([k, p]) => [k, readFileSync(shipped(p))]),
    ) as Sources;
  } catch {
    return undefined;
  }
}

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** Where everything is, for a machine folder and the user's home. */
export function appPaths(machine = machineDir(), home = homedir()) {
  const app = join(machine, "Pompom.app");
  const helpers = join(app, "Contents", "Helpers");
  const service = join(helpers, "Pompom Service.app");
  const notifier = join(helpers, "Pompom Notify.app");
  const read = join(helpers, "Pompom Read.app");
  const capture = join(helpers, "Pompom Capture.app");
  return {
    machine,
    app,
    applicationsEntry: join(home, "Applications", "Pompom.app"),
    aliasHelper: join(machine, "bin", "pompom-alias"),
    open: join(app, "Contents", "MacOS", "Pompom"),
    peer: join(helpers, "pompom-peer"),
    service,
    launcher: join(service, "Contents", "MacOS", "pompom-launcher"),
    notifier,
    notifierProgram: join(notifier, "Contents", "MacOS", "PompomNotifier"),
    read,
    readProgram: join(read, "Contents", "MacOS", "Pompom Read"),
    capture,
    captureProgram: join(capture, "Contents", "MacOS", "Pompom Capture"),
    /** What the server starts: it makes Capture its own responsible process, then becomes it. */
    disclaim: join(helpers, "pompom-disclaim"),
    /** Where Capture writes the screen's pictures, each read once by the server and removed. */
    screenCaptures: join(machine, "screen-captures"),
    /** The one folder Pompom Read may read: every vault's capture queue on this Mac. */
    captures: join(machine, "captures"),
    stamp: join(machine, "app.json"),
    signing: join(machine, "signing"),
    lock: join(machine, ".app-lock"),
    swap: join(machine, "bin", "pompom-swap"),
    /** The paths an older Pompom uses, kept as links into the app. */
    oldLauncher: join(machine, "bin", "pompom-launcher"),
    oldNotifier: join(machine, "Notifier", "Pompom.app"),
  };
}
export type AppPaths = ReturnType<typeof appPaths>;

const plist = (entries: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${entries}
<key>CFBundleName</key><string>Pompom</string>
<key>CFBundleDisplayName</key><string>Pompom</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${APP_VERSION}</string>
<key>CFBundleVersion</key><string>${APP_VERSION}</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
`;

/**
 * The four Markdown extensions, and folders (`public.folder`, never packages), at rank Alternate:
 * offered in Open With, never the default unasked (markdown-reader-plan, Finding, 3).
 */
export const EXTENSIONS = ["md", "markdown", "mdown", "mkd"] as const;

/**
 * What a drop on the Dock tile may bring besides Markdown (docs/dock-steps4-6-plan.md, 4.1): PDFs,
 * the pictures capture's own check knows, and plain text (20 November 2026). Rank None: a drop
 * still arrives, while Pompom is never offered under Open With for them and never their default
 * (the spike, rows 7 and 67). Markdown conforms to plain text, and its own entry (Alternate) is the
 * more specific, so a Markdown file is still opened, never captured.
 */
export const CAPTURE_KINDS = [
  "com.adobe.pdf",
  "public.png",
  "public.jpeg",
  "com.compuserve.gif",
  "org.webmproject.webp",
  "public.heic",
  "public.tiff",
  "com.microsoft.bmp",
  "public.plain-text",
] as const;

/**
 * Open's Info.plist. It is the window copy's too (one Pompom.app), so the capture kinds are written
 * only where the window is on: elsewhere a PDF dragged onto Pompom would reach Open and be refused
 * as not Markdown, a change a person could see.
 */
export function openPlist(windowOn: boolean): string {
  const kinds = windowOn
    ? `</dict><dict>
<key>CFBundleTypeName</key><string>Capture</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>None</string>
<key>LSItemContentTypes</key><array>${CAPTURE_KINDS.map((k) => `<string>${k}</string>`).join("")}</array>
`
    : "";
  return plist(`<key>CFBundleIdentifier</key><string>${BUNDLE_IDS.open}</string>
<key>CFBundleExecutable</key><string>Pompom</string>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeName</key><string>Markdown</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>net.daringfireball.markdown</string></array>
</dict><dict>
<key>CFBundleTypeName</key><string>Folder</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>public.folder</string></array>
${kinds}</dict></array>
<key>UTImportedTypeDeclarations</key><array><dict>
<key>UTTypeIdentifier</key><string>net.daringfireball.markdown</string>
<key>UTTypeDescription</key><string>Markdown</string>
<key>UTTypeConformsTo</key><array><string>public.plain-text</string></array>
<key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array>${EXTENSIONS.map((e) => `<string>${e}</string>`).join("")}</array></dict>
</dict></array>`);
}

/** Open's Info.plist where the window is off: every build and package today. */
export const OPEN_PLIST = openPlist(false);

let windowOnHere = false;
/**
 * Whether the Dock app's window is on for this Mac, as the CLI decides it at start (the window's
 * constant, or the development switch on the development Mac). The app's sources hash it, so a change rebuilds.
 */
export function setAppWindowOn(on: boolean): void {
  windowOnHere = on;
}

export const SERVICE_PLIST =
  plist(`<key>CFBundleIdentifier</key><string>${BUNDLE_IDS.service}</string>
<key>CFBundleExecutable</key><string>pompom-launcher</string>`);

export const NOTIFIER_PLIST =
  plist(`<key>CFBundleIdentifier</key><string>${BUNDLE_IDS.notifier}</string>
<key>CFBundleExecutable</key><string>PompomNotifier</string>`);

/**
 * Pompom Read's bundle id. Under the test runner it is another, so a test's build, signed by a
 * test identity, never uses the sandbox container of the Pompom Read the user runs.
 */
export const READ_ID = process.env.VITEST ? `${BUNDLE_IDS.read}.test` : BUNDLE_IDS.read;

/** Pompom Read: no window, no Dock icon, never in front. */
export const READ_PLIST = plist(`<key>CFBundleIdentifier</key><string>${READ_ID}</string>
<key>CFBundleExecutable</key><string>Pompom Read</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>`);

/**
 * Pompom Capture's bundle id. Under the test runner it is another, so a test's build never takes
 * the place of the Pompom Capture the user allowed to record the screen.
 */
export const CAPTURE_ID = process.env.VITEST ? `${BUNDLE_IDS.capture}.test` : BUNDLE_IDS.capture;

/**
 * Pompom Capture: no window and no Dock icon (LSUIElement, from plist()), named Pompom, so macOS
 * asks "Pompom would like to record this computer's screen" (the capture plan's D10: one Pompom in
 * System Settings), with the hamster as its icon.
 */
export const CAPTURE_PLIST = plist(`<key>CFBundleIdentifier</key><string>${CAPTURE_ID}</string>
<key>CFBundleExecutable</key><string>Pompom Capture</string>`);

/**
 * pompom-disclaim: started by the server in Capture's place, it makes the program it becomes its
 * own responsible process (posix_spawn with responsibility_spawnattrs_setdisclaim and
 * POSIX_SPAWN_SETEXEC: the same process, its input and output kept), so macOS judges Screen
 * Recording by Pompom Capture's own signature, never by the terminal or the service that started
 * the server. Checked on this Mac, 24 November 2026: a program with no grant, run from a terminal
 * holding one, is allowed directly and refused through this; the spike's Capture, allowed, is
 * allowed through it. It takes no arguments and starts nothing but the Capture beside it.
 */
export const DISCLAIM_SOURCE = `// Pompom's disclaim: starts Pompom Capture as its own responsible process. Written by Pompom (macapp/app.ts).
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern char **environ;
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim)
    __attribute__((weak_import));

int main(int argc, char **argv) {
  (void)argv;
  if (argc != 1) return 64;
  char self[PATH_MAX], real[PATH_MAX], program[PATH_MAX];
  uint32_t size = sizeof(self);
  if (_NSGetExecutablePath(self, &size) != 0 || !realpath(self, real)) return 70;
  if (snprintf(program, sizeof(program), "%s/Pompom Capture.app/Contents/MacOS/Pompom Capture",
               dirname(real)) >= (int)sizeof(program))
    return 70;
  posix_spawnattr_t attrs;
  if (posix_spawnattr_init(&attrs) != 0) return 70;
  if (posix_spawnattr_setflags(&attrs, POSIX_SPAWN_SETEXEC) != 0) return 70;
  // Without it (never seen since macOS 10.14), Capture still starts and macOS asks about the
  // process that started the server instead: said in Capture's log, never silent.
  if (responsibility_spawnattrs_setdisclaim) responsibility_spawnattrs_setdisclaim(&attrs, 1);
  else fprintf(stderr, "pompom-disclaim: responsibility cannot be disclaimed here\\n");
  char *args[] = {program, NULL};
  pid_t pid;
  int r = posix_spawn(&pid, program, NULL, &attrs, args, environ);
  fprintf(stderr, "pompom-disclaim: %s\\n", strerror(r));
  return 70;
}
`;

const xml = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Pompom Read's entitlements: the App Sandbox, with no network and one folder it may read, the
 * captures folder, by its real path (the sandbox compares real paths). The spike showed this holds:
 * a connection, a request through the system's network service, a read outside the folder and
 * every write outside its own container refused.
 */
export function readEntitlements(captures: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.app-sandbox</key><true/>
<key>com.apple.security.temporary-exception.files.absolute-path.read-only</key><array><string>${xml(`${captures.replace(/\/+$/, "")}/`)}</string></array>
</dict></plist>
`;
}

/** The captures folder's real path, made if missing, so the entitlement names what the sandbox sees. */
export function realCaptures(paths: AppPaths): string {
  mkdirSync(paths.captures, { recursive: true, mode: 0o700 });
  return realpathSync(paths.captures);
}

/** The exchange of two folders in one step (renamex_np with RENAME_SWAP), or a move if one is new. */
export const SWAP_SOURCE = `// Pompom's swap: puts a staged app in place in one step. Written by Pompom (macapp/app.ts).
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

int main(int argc, char **argv) {
  if (argc != 3 || argv[1][0] != '/' || argv[2][0] != '/') {
    fprintf(stderr, "pompom-swap: give two full paths.\\n");
    return 64;
  }
  struct stat st;
  int there = lstat(argv[2], &st) == 0;
  if (renamex_np(argv[1], argv[2], there ? RENAME_SWAP : RENAME_EXCL) != 0) {
    fprintf(stderr, "pompom-swap: %s\\n", strerror(errno));
    return 1;
  }
  return 0;
}
`;

/** What the stamp records: the app's version, its sources, and what signed it. */
interface Stamp {
  version: number;
  sources: string;
  signedWith: string;
  /** Open's code directory hash: the requirement when the app is signed ad hoc. */
  openCdhash?: string;
}

/** The app's sources, as its stamp records them. Exported for its test. */
export function sourcesHash(s: Sources, captures: string, windowOn: boolean): string {
  const h = createHash("sha256").update(`${process.arch}\n${APP_VERSION}\n`);
  // The read folder is in Pompom Read's signature: a machine folder found elsewhere rebuilds it.
  const texts = [
    openPlist(windowOn),
    SERVICE_PLIST,
    NOTIFIER_PLIST,
    READ_PLIST,
    readEntitlements(captures),
    CAPTURE_PLIST,
  ];
  for (const text of [...texts, LAUNCHER_SOURCE, SWAP_SOURCE, DISCLAIM_SOURCE])
    h.update(text).update("\0");
  for (const k of Object.keys(SOURCES) as (keyof Sources)[]) h.update(s[k]).update("\0");
  return h.digest("hex").slice(0, 16);
}

/**
 * The stamp of the app in place. A build writes the new stamp beside the old one (`app.json.next`)
 * before the swap and moves it over after; cut short between the two, the one whose Open is the
 * installed Open's code (its code directory hash) is the true one, so the stamp never names an
 * identity or sources the app does not have (Codex). Only a build, holding the lock, moves or
 * removes the next one (settleStamp); a reader just picks.
 */
export function readStamp(paths: AppPaths): Stamp | undefined {
  const next = parseStamp(`${paths.stamp}.next`);
  if (next?.openCdhash && installedCdhash(paths) === next.openCdhash) return next;
  return parseStamp(paths.stamp);
}

/** Under the build lock: the next stamp moved over the old when it is the app's, else removed. */
function settleStamp(paths: AppPaths): void {
  const next = `${paths.stamp}.next`;
  if (!existsSync(next)) return;
  const n = parseStamp(next);
  if (n?.openCdhash && installedCdhash(paths) === n.openCdhash) renameSync(next, paths.stamp);
  else rmSync(next, { force: true });
}

/** The installed Open's code directory hash, as codesign reads it; undefined if it cannot. */
function installedCdhash(paths: AppPaths): string | undefined {
  if (!existsSync(paths.open)) return undefined;
  const r = spawnSync("/usr/bin/codesign", ["-d", "--verbose=4", paths.app], {
    timeout: 30_000,
    encoding: "utf8",
  });
  return /^CDHash=([0-9a-f]{40})$/m.exec(String(r.stderr))?.[1];
}

function parseStamp(path: string): Stamp | undefined {
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as Partial<Stamp>;
    return typeof s.version === "number" &&
      typeof s.sources === "string" &&
      typeof s.signedWith === "string"
      ? {
          version: s.version,
          sources: s.sources,
          signedWith: s.signedWith,
          ...(typeof s.openCdhash === "string" && /^[0-9a-f]{40}$/.test(s.openCdhash)
            ? { openCdhash: s.openCdhash }
            : {}),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Run one fixed program, without a shell, within a time limit. */
function run(program: string, args: string[], timeout = 120_000): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(
      program,
      args,
      { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, _out, err) => {
        if (!error) return resolve();
        // The compiler's own first error, so doctor and the failure record name the cause (an
        // Intel Mac's app was never built and only "swiftc did not finish" was said, 25 November 2026).
        const why = whyFailed(String(err ?? ""));
        reject(new Error(`${program.replace(/^.*\//, "")} did not finish${why ? `: ${why}` : ""}`));
      },
    ),
  );
}

/** A failed program's first error line, else its last line, cut to 300 characters. */
export function whyFailed(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => /\berror:/.test(l)) ?? lines.at(-1) ?? "";
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

/** A build that failed, as recorded beside the stamp: retried at start only after a day or a change. */
export interface BuildFailure {
  version: number;
  /** The sources' hash the build was for, when it got that far. */
  sources?: string;
  at: number;
  message: string;
}

/** How long a failed build is left before the server's start tries it again with the same sources. */
export const BUILD_RETRY_MS = 24 * 60 * 60 * 1000;

const failurePath = (paths: AppPaths) => `${paths.stamp}.failed`;

/** The last failed build's record, if one is kept. */
export function readBuildFailure(paths: AppPaths): BuildFailure | undefined {
  // Read as a private file only (Codex review): never through a link, never a FIFO or a device
  // that could hold the server's start, never one another account owns or could have written,
  // and never a large one.
  let text: string;
  let fd: number | undefined;
  try {
    fd = openSync(
      failurePath(paths),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.size > 64 * 1024 ||
      (st.mode & 0o022) !== 0 ||
      (typeof process.getuid === "function" && st.uid !== process.getuid())
    )
      return undefined;
    text = readFileSync(fd, "utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  try {
    const f = JSON.parse(text) as Partial<BuildFailure>;
    if (
      typeof f.version !== "number" ||
      typeof f.at !== "number" ||
      !Number.isFinite(f.at) ||
      typeof f.message !== "string"
    )
      return undefined;
    return {
      version: f.version,
      at: f.at,
      message: f.message,
      ...(typeof f.sources === "string" ? { sources: f.sources } : {}),
    };
  } catch {
    return undefined;
  }
}

function noteBuildFailure(paths: AppPaths, sources: string | undefined, error: unknown): void {
  try {
    const failure: BuildFailure = {
      version: APP_VERSION,
      ...(sources ? { sources } : {}),
      at: Date.now(),
      message: error instanceof Error ? error.message : String(error),
    };
    writePrivateFile(failurePath(paths), JSON.stringify(failure));
  } catch {
    // The record is a help, never a reason to fail.
  }
}

function forgetBuildFailure(paths: AppPaths): void {
  rmSync(failurePath(paths), { force: true });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Hold this Mac's app lock while `work` runs, waiting for another build to end (withFolderLock,
 * platform/folder-lock.ts).
 */
export function withAppLock<T>(
  paths: AppPaths,
  work: () => Promise<T>,
  o: { waitMs?: number; beforeTakeover?: () => void } = {},
): Promise<T> {
  makePrivateDir(paths.machine);
  return withFolderLock(paths.lock, work, {
    ...o,
    busy: "Another build of the Pompom app is under way.",
  });
}

/** The swap program in bin, built when missing or from other source. */
async function buildSwap(paths: AppPaths, work: string): Promise<string> {
  const version = createHash("sha256")
    .update(`${process.arch}\n${SWAP_SOURCE}`)
    .digest("hex")
    .slice(0, 12);
  const stamp = `${paths.swap}.version`;
  try {
    if (existsSync(paths.swap) && readFileSync(stamp, "utf8") === version) return paths.swap;
  } catch {
    // Built below.
  }
  makePrivateDir(join(paths.machine, "bin"));
  const source = join(work, "swap.c");
  writeFileSync(source, SWAP_SOURCE, { mode: 0o600 });
  const out = join(work, "pompom-swap");
  await run("/usr/bin/cc", ["-O2", "-Wall", "-o", out, source]);
  renameSync(out, paths.swap);
  writePrivateFile(stamp, version);
  return paths.swap;
}

export interface BuildOptions extends EntryOptions {
  secrets: SecretStore;
  machine?: string;
  home?: string;
  /** Sources other than Pompom's own: tests give small stand-ins that build fast. */
  sources?: Sources;
  /** Programs, for tests that make one step fail. */
  swiftc?: string;
  /** Stop after this step, as a build cut short would (tests). */
  stopAfter?: "staged" | "signed" | "swapped";
  force?: boolean;
  /** Whether the window is on (tests); else the CLI's answer at start (setAppWindowOn). */
  windowOn?: boolean;
  /**
   * Register the app with Launch Services (default: yes, except under the test runner, which
   * never adds apps claiming Markdown to this Mac's own registry).
   */
  register?: boolean;
}

export interface Built {
  app: string;
  /** Whether the app was built now (false: it was up to date, or newer than these sources). */
  built: boolean;
  identity: Identity["kind"];
  /** Said once when the app had to be signed ad hoc. */
  said?: string;
}

/** Said when the signing identity could not be made. */
export const ADHOC_SAID =
  "Pompom could not make its signing certificate, so macOS will ask for your folders again after each update. Run pompom doctor --fix to try again.";

/** Said when the certificate is there but could not be used just now. */
export const UNAVAILABLE_SAID =
  "Pompom's signing certificate could not be used just now, so the Pompom app was left as it is. Run pompom doctor --fix to try again.";

/**
 * Build the app (when its sources or identity changed) and put it in place, then keep the old
 * paths as links into it. Never leaves the Mac without a working app: a failed build leaves the
 * one before.
 */
export function buildApp(o: BuildOptions): Promise<Built> {
  const paths = appPaths(o.machine, o.home);
  return withAppLock(paths, async () => {
    const tried: { sources?: string } = {};
    let result: Built;
    try {
      result = await build(paths, o, tried);
    } catch (error) {
      if (!o.stopAfter) noteBuildFailure(paths, tried.sources, error);
      throw error;
    }
    if (!o.stopAfter) {
      forgetBuildFailure(paths);
      await ensureApplicationsEntry(paths, o);
    }
    return result;
  });
}

/**
 * Whether Apple's command-line tools are installed. `/usr/bin/swiftc` is there either way, and
 * running it without the tools opens Apple's install window, which Pompom never does by itself.
 */
export function toolsPresent(): boolean {
  try {
    execFileSync("/usr/bin/xcode-select", ["-p"], { stdio: "ignore", timeout: 10_000 });
    return existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc");
  } catch {
    return false;
  }
}

let toolsAsking: Promise<boolean> | undefined;

/**
 * toolsPresent without holding the event loop (Codex review): the server's start and a press ask
 * this way, and asks made while one is out share it.
 */
export function toolsPresentAsync(): Promise<boolean> {
  toolsAsking ??= new Promise<boolean>((resolve) =>
    execFile("/usr/bin/xcode-select", ["-p"], { timeout: 10_000 }, (error) =>
      resolve(!error && existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc")),
    ),
  ).finally(() => {
    toolsAsking = undefined;
  });
  return toolsAsking;
}

/** What a build cut short by a forced stop left beside the app (a staged app, an old notifier). */
function sweepBuilds(paths: AppPaths): void {
  const sweepIn = (dir: string, prefix: string) => {
    try {
      for (const name of readdirSync(dir))
        if (name.startsWith(prefix)) rmSync(join(dir, name), { recursive: true, force: true });
    } catch {
      // No folder.
    }
  };
  sweepIn(paths.machine, ".app-build-");
  sweepIn(join(paths.machine, "Notifier"), "Pompom.app.old-");
}

async function build(
  paths: AppPaths,
  o: BuildOptions,
  tried: { sources?: string } = {},
): Promise<Built> {
  if (!(await toolsPresentAsync()))
    throw new Error("Apple's command-line tools are needed: run xcode-select --install.");
  sweepBuilds(paths);
  settleStamp(paths);
  const sources = o.sources ?? KEPT ?? readSources();
  if (!sources) throw new Error("Pompom's app sources are missing from this install.");
  const windowOn = o.windowOn ?? windowOnHere;
  const hash = sourcesHash(sources, realCaptures(paths), windowOn);
  tried.sources = hash;
  const before = readStamp(paths);
  if (before && before.version > APP_VERSION && existsSync(paths.app))
    return {
      app: paths.app,
      built: false,
      identity: before.signedWith === "adhoc" ? "adhoc" : "certificate",
    };
  const signing = { dir: paths.signing, secrets: o.secrets };
  const identity = await signingIdentity(signing);
  // The certificate is there but did not answer just now: the app in place, signed with it, is
  // kept rather than replaced by an ad hoc build that macOS would ask about again.
  if (identity.kind === "adhoc" && identity.unavailable && existsSync(paths.open)) {
    linkOldPaths(paths);
    return { app: paths.app, built: false, identity: "adhoc", said: UNAVAILABLE_SAID };
  }
  const signedWith = identity.kind === "certificate" ? identity.sha1 : "adhoc";
  if (
    !o.force &&
    before?.sources === hash &&
    before.signedWith === signedWith &&
    existsSync(paths.open) &&
    // Pompom Read or Capture gone from an app otherwise current (removed by hand, an old copy):
    // built again.
    existsSync(paths.readProgram) &&
    existsSync(paths.captureProgram) &&
    existsSync(paths.disclaim)
  ) {
    linkOldPaths(paths);
    return { app: paths.app, built: false, identity: identity.kind };
  }
  makePrivateDir(paths.machine);
  const work = mkdtempSync(join(paths.machine, ".app-build-"));
  try {
    const swap = await buildSwap(paths, work);
    const staged = join(work, "Pompom.app");
    const captures = realCaptures(paths);
    await assemble(staged, sources, work, o.swiftc ?? "/usr/bin/swiftc", windowOn);
    if (o.stopAfter === "staged") return { app: paths.app, built: false, identity: identity.kind };
    // Inside out: each helper, then the app around them.
    const p = appPaths(work);
    const sign = (path: string, identifier: string, runtime: boolean) =>
      signCode(path, identity, { ...signing, identifier, runtime });
    await sign(p.peer, BUNDLE_IDS.peer, true);
    await sign(p.service, BUNDLE_IDS.service, false);
    await sign(p.notifier, BUNDLE_IDS.notifier, false);
    await signCode(p.read, identity, {
      ...signing,
      identifier: READ_ID,
      runtime: true,
      entitlements: readEntitlements(captures),
    });
    await sign(p.capture, CAPTURE_ID, true);
    await sign(p.disclaim, BUNDLE_IDS.disclaim, true);
    await sign(p.app, BUNDLE_IDS.open, true);
    await run("/usr/bin/codesign", ["--verify", "--strict", p.app]);
    const openCdhash = await cdhashOf(p.app);
    if (o.stopAfter === "signed") return { app: paths.app, built: false, identity: identity.kind };
    // The new stamp beside the old before the swap, moved over it after: cut short between, the
    // reader takes the one whose Open is in place (readStamp), so the stamp is never missing nor
    // names another identity than the app's (Codex).
    writePrivateFile(
      `${paths.stamp}.next`,
      `${JSON.stringify({ version: APP_VERSION, sources: hash, signedWith, openCdhash } satisfies Stamp)}\n`,
    );
    await run(swap, [staged, paths.app]);
    if (o.stopAfter === "swapped") return { app: paths.app, built: false, identity: identity.kind };
    renameSync(`${paths.stamp}.next`, paths.stamp);
    linkOldPaths(paths);
    if (o.register ?? !underTests()) await run(LSREGISTER, ["-f", paths.app]).catch(() => {});
    return {
      app: paths.app,
      built: true,
      identity: identity.kind,
      ...(identity.kind === "adhoc" ? { said: ADHOC_SAID } : {}),
    };
  } finally {
    // After a swap the old app is in the work folder, and goes with it.
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The installed Open's code directory hash, read without blocking the server; undefined when the app
 * is not built or codesign cannot read it (docs/dock-steps4-6-plan.md, 6.2: a running copy whose own
 * hash differs is from before an update).
 */
export function installedOpenCode(paths: AppPaths = appPaths()): Promise<string | undefined> {
  if (!existsSync(paths.open)) return Promise.resolve(undefined);
  return cdhashOf(paths.app).catch(() => undefined);
}

/** A signed bundle's code directory hash, as codesign gives it. */
function cdhashOf(path: string): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      "/usr/bin/codesign",
      ["-d", "--verbose=4", path],
      { timeout: 60_000 },
      (e, _o, err) => {
        const m = /^CDHash=([0-9a-f]{40})$/m.exec(String(err));
        if (e || !m?.[1]) reject(new Error("codesign could not read the app's signature"));
        else resolve(m[1]);
      },
    ),
  );
}

/** Lay out and compile the app in `app`, unsigned. */
async function assemble(
  app: string,
  s: Sources,
  work: string,
  swiftc: string,
  windowOn: boolean,
): Promise<void> {
  const p = appPaths(work);
  for (const d of [
    join(app, "Contents", "MacOS"),
    join(app, "Contents", "Resources"),
    join(p.service, "Contents", "MacOS"),
    join(p.service, "Contents", "Resources"),
    join(p.notifier, "Contents", "MacOS"),
    join(p.notifier, "Contents", "Resources"),
    join(p.read, "Contents", "MacOS"),
    join(p.capture, "Contents", "MacOS"),
    join(p.capture, "Contents", "Resources"),
  ])
    mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(join(app, "Contents", "Info.plist"), openPlist(windowOn));
  writeFileSync(join(p.service, "Contents", "Info.plist"), SERVICE_PLIST);
  writeFileSync(join(p.notifier, "Contents", "Info.plist"), NOTIFIER_PLIST);
  writeFileSync(join(p.read, "Contents", "Info.plist"), READ_PLIST);
  writeFileSync(join(p.capture, "Contents", "Info.plist"), CAPTURE_PLIST);
  const src = (name: string, data: Buffer | string) => {
    const f = join(work, name);
    writeFileSync(f, data, { mode: 0o600 });
    return f;
  };
  // Open is two files in one call: the one with top-level code must be named main.swift.
  mkdirSync(join(work, "open"), { mode: 0o700 });
  await run(
    swiftc,
    [
      "-O",
      "-o",
      p.open,
      src(join("open", "main.swift"), s.open),
      src(join("open", "rules.swift"), s.openRules),
      "-framework",
      "AppKit",
    ],
    300_000,
  );
  await run(swiftc, ["-O", "-o", p.peer, src("peer.swift", s.peer)], 300_000);
  await run(
    swiftc,
    [
      "-O",
      "-o",
      p.notifierProgram,
      src("notifier.swift", s.notifier),
      "-framework",
      "AppKit",
      "-framework",
      "UserNotifications",
    ],
    300_000,
  );
  await run(
    swiftc,
    ["-O", "-o", p.readProgram, src("read.swift", s.read), "-framework", "Vision"],
    300_000,
  );
  await run(
    swiftc,
    [
      "-O",
      "-o",
      p.captureProgram,
      src("capture.swift", s.capture),
      "-framework",
      "AppKit",
      "-framework",
      "Carbon",
    ],
    300_000,
  );
  await run("/usr/bin/cc", ["-O2", "-Wall", "-o", p.launcher, src("launcher.c", LAUNCHER_SOURCE)]);
  await run("/usr/bin/cc", ["-O2", "-Wall", "-o", p.disclaim, src("disclaim.c", DISCLAIM_SOURCE)]);
  // The hamster, at every size macOS asks for, in each bundle.
  const set = join(work, "AppIcon.iconset");
  mkdirSync(set);
  const icon = src("pompom.png", s.icon);
  for (const size of [16, 32, 128, 256, 512])
    for (const [scale, px] of [
      ["", size],
      ["@2x", size * 2],
    ] as const)
      await run("/usr/bin/sips", [
        "-z",
        String(px),
        String(px),
        icon,
        "--out",
        join(set, `icon_${size}x${size}${scale}.png`),
      ]);
  const icns = join(work, "AppIcon.icns");
  await run("/usr/bin/iconutil", ["-c", "icns", set, "-o", icns]);
  // Capture too: macOS shows it in Screen Recording's list and its question (the spike's stand-in
  // had none, and showed a blank icon, 24 November 2026).
  for (const bundle of [app, p.service, p.notifier, p.capture])
    writeFileSync(join(bundle, "Contents", "Resources", "AppIcon.icns"), readFileSync(icns));
}

/** Put `target` at `link` as a symbolic link, in one rename; true if it changed. */
function linkInPlace(link: string, target: string): boolean {
  try {
    if (lstatSync(link).isSymbolicLink() && readlinkSync(link) === target) return false;
  } catch {
    // Not there yet.
  }
  const tmp = `${link}.${process.pid}.link`;
  rmSync(tmp, { force: true });
  symlinkSync(target, tmp);
  renameSync(tmp, link);
  return true;
}

/**
 * The paths an older Pompom uses, as links into the app: the launcher (with the stamp the old
 * builder checks, so it is not rebuilt over the link) and the notifier. The old notifier app, a
 * real folder with the same bundle id, is unregistered and removed first, so a click on a
 * notification never starts it.
 */
function linkOldPaths(paths: AppPaths): void {
  makePrivateDir(join(paths.machine, "bin"));
  linkInPlace(paths.oldLauncher, paths.launcher);
  writePrivateFile(`${paths.oldLauncher}.version`, LAUNCHER_VERSION);
  makePrivateDir(join(paths.machine, "Notifier"));
  let old: ReturnType<typeof lstatSync> | undefined;
  try {
    old = lstatSync(paths.oldNotifier);
  } catch {
    old = undefined;
  }
  if (old && !old.isSymbolicLink()) {
    execFile(LSREGISTER, ["-u", paths.oldNotifier], () => {});
    const aside = `${paths.oldNotifier}.old-${process.pid}`;
    renameSync(paths.oldNotifier, aside);
    linkInPlace(paths.oldNotifier, paths.notifier);
    rmSync(aside, { recursive: true, force: true });
  } else {
    linkInPlace(paths.oldNotifier, paths.notifier);
  }
}

/** The requirement Open must meet, from the stamp and the signing record; undefined if not built. */
export function openRequirement(paths = appPaths()): string | undefined {
  const stamp = readStamp(paths);
  if (!stamp || !existsSync(paths.open)) return undefined;
  // Ad hoc: the recorded code hash, which a rebuild changes along with the record.
  // Refused while a certificate is recorded: a stamp rewritten to ad hoc must not let another
  // program's own hash stand in for Open (Claude review).
  if (stamp.signedWith === "adhoc")
    return stamp.openCdhash && !existsSync(join(paths.signing, "signing.json"))
      ? `cdhash H"${stamp.openCdhash}"`
      : undefined;
  return designatedRequirement(BUNDLE_IDS.open, {
    kind: "certificate",
    sha1: stamp.signedWith,
    keychain: "",
    home: "",
  });
}

/**
 * The launcher the login service names: the one inside the app once it is built, named by its own
 * path, so Login Items shows Pompom with the hamster. macOS names the item after the path the agent
 * gives, so `bin/pompom-launcher`, a link into the app, still showed "pompom-launcher" (checked on
 * the test account, 2 November 2026). If the app cannot be built (no Swift, say), the launcher
 * alone is built in `bin` as before, so the service always starts.
 */
export async function appLauncher(bin: string): Promise<string> {
  const paths = appPaths();
  if (!process.env.VITEST && join(paths.machine, "bin") === bin) {
    try {
      await buildApp({ secrets: platform().secrets() });
      const built = builtLauncher(paths);
      if (built) return built;
    } catch {
      // The launcher alone, below.
    }
  }
  return buildLauncher(bin);
}

/** The app's launcher by its own path, once the app is built: what the login service names. */
export function builtLauncher(paths: AppPaths = appPaths()): string | undefined {
  return existsSync(paths.launcher) ? paths.launcher : undefined;
}

/**
 * Whether the login service's program is the launcher in the app, named by its own path (so Login
 * Items shows Pompom), or only reaches it through `bin/pompom-launcher` (shown as
 * "pompom-launcher" until the service is installed again), or neither.
 */
export function launcherInApp(
  program: string | null,
  paths: AppPaths = appPaths(),
): "named" | "linked" | "no" {
  // From app version 5 the program is named Pompom (Login Items shows an agent by its program's
  // file name), its old name a link beside it: taken a release ahead, so a Pompom rolled back past
  // that app reads its agent rightly.
  const named = join(dirname(paths.launcher), "Pompom");
  if (program === paths.launcher || (program === named && existsSync(named))) return "named";
  try {
    if (
      program === paths.oldLauncher &&
      lstatSync(paths.oldLauncher).isSymbolicLink() &&
      [paths.launcher, named].includes(readlinkSync(paths.oldLauncher))
    )
      return "linked";
  } catch {
    // Not a link: the launcher alone.
  }
  return "no";
}

/**
 * At the start of an installed server on a Mac: rebuild the app in the background when its
 * sources changed with an update (the stamp names other sources), so permissions follow the same
 * certificate. An app never built is built too: init and service install build it, but a build
 * that failed there (Apple's tools missing then, or a compile error) was never tried again, so
 * opening files from Finder stayed off with only the terminal to put it right (bug 3, on two Intel
 * Macs, 23 and 25 November 2026); a failed build of the same sources waits a day (failedRecently).
 * Never when Apple's tools are missing (no install window), and never under the test runner. Also repairs
 * the Applications entry when no rebuild is needed. Never throws or rejects: settled once the app
 * in place is up to date, or the build is over (the Dock app's window copy waits for it before it
 * starts, docs/dock-step2-plan.md).
 */
export function refreshAppAfterUpdate(home = homedir()): Promise<void> {
  if (platform().system !== "darwin" || process.env.VITEST || process.env.POMPOM_NO_DIALOGS === "1")
    return Promise.resolve();
  return refreshApp(appPaths(machineDir(), home), () =>
    buildApp({ secrets: platform().secrets(), home }),
  );
}

/**
 * refreshAppAfterUpdate's work, in its order: first a stamp left by a build cut short is settled
 * (so nothing after reads it through codesign), then the stamp decides, then the build, with the
 * lock free again. Each step's failure is quiet; a settle that fails still lets the stamp decide.
 * Exported for its test, which passes its own build, sources and tools check.
 */
export async function refreshApp(
  paths: AppPaths,
  build: () => Promise<unknown>,
  sources: Sources | undefined = KEPT ?? readSources(),
  tools: () => boolean | Promise<boolean> = toolsPresentAsync,
  entry: EntryOptions = {},
  now: () => number = Date.now,
): Promise<void> {
  try {
    await settleAppStamp(paths);
  } catch {
    // Left for the next build; a reader still picks the right stamp.
  }
  try {
    const stamp = readStamp(paths);
    if (!sources) return;
    const hash = sourcesHash(sources, realCaptures(paths), windowOnHere);
    if (stamp) {
      if (stamp.sources === hash || stamp.version > APP_VERSION) return;
    } else if (failedRecently(readBuildFailure(paths), hash, now())) return;
    if (!(await tools())) return;
    await build();
  } catch {
    // doctor says what is wrong; the app in place keeps working.
  } finally {
    if (existsSync(paths.app)) {
      try {
        await withAppLock(paths, async () => ensureApplicationsEntry(paths, entry));
      } catch {
        // Another start can repair the entry once the build lock is free.
      }
    }
  }
}

/**
 * Whether a build of these sources failed less than a day ago, so the server's start leaves it:
 * a compile error is not tried again at every start, and a change of sources (an update) or of
 * Pompom's app version is tried at once.
 */
export function failedRecently(
  failure: BuildFailure | undefined,
  sources: string,
  now: number,
): boolean {
  return (
    failure !== undefined &&
    failure.version === APP_VERSION &&
    failure.sources === sources &&
    // A time ahead of the clock (moved back, or written so) never holds a build off for longer.
    now - failure.at >= 0 &&
    now - failure.at < BUILD_RETRY_MS
  );
}

/**
 * A stamp left beside the app by a build cut short between the swap and the stamp's move, settled
 * under the build lock. While it lingers every reader of the stamp asks codesign which Open is in
 * place, and the peer check reads the stamp at each check on the server's event loop (Stream C), so
 * an installed server settles it as it starts. Nothing to do, and no lock taken, when none is left.
 */
export async function settleAppStamp(paths: AppPaths = appPaths()): Promise<void> {
  if (!existsSync(`${paths.stamp}.next`)) return;
  await withAppLock(paths, async () => settleStamp(paths));
}
