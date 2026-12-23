// Finding pompom.localhost on Macs before macOS 26 (docs/local-name-plan.md). Safari asks the
// system for the name and those systems do not answer it, so Pompom offers to add it to /etc/hosts.
// The check only reads: it asks no name server, cannot hang, and is safe in the server.
import { execFile } from "node:child_process";
import { readFileSync, rmSync, statSync } from "node:fs";
import { isIPv6 } from "node:net";
import { release } from "node:os";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import type { Context } from "../commands/context.ts";
import { type BrowserFound, type BrowserName, macDefaultBrowser } from "../platform/browsers.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import { HOST } from "./certs.ts";

export type LocalNameAnswer = "works" | "elsewhere" | "missing" | "unreadable";

/** What the administrator step came to. */
export type AddResult = "added" | "cancelled" | { failed: string };

/** Stand-ins for the system's parts, for tests. Without them, tests never reach the system. */
export interface LocalNameParts {
  /** The system's `os.release()`. */
  release?: string;
  /** Where /etc/hosts is, so a test can give it something that is not a plain file. */
  hostsFile?: string;
  /** The text of /etc/hosts; throws when it cannot be read. */
  hosts?: () => string;
  /** The administrator step. */
  add?: () => Promise<AddResult>;
  defaultBrowser?: () => Promise<BrowserName | undefined>;
  browsers?: () => BrowserFound[];
  /** How long the question waits. */
  askMs?: number;
}

/** Its real place: /etc is a link on a Mac, and the script as root refuses to follow any. */
const HOSTS_FILE = "/private/etc/hosts";
/** macOS 26 is Darwin 25: from there the system answers `.localhost` names itself. */
const FIRST_ANSWERING_DARWIN = 25;
/** Whether an address is one of the two Pompom holds, however an IPv6 address is spelled. */
function isLoopback(address: string): boolean {
  if (address === "127.0.0.1") return true;
  if (!isIPv6(address)) return false;
  try {
    return new URL(`http://[${address}]/`).hostname === "[::1]";
  } catch {
    return false;
  }
}
/** The browsers that answer `.localhost` names themselves, whatever the system says. */
const ANSWERS_ITSELF: ReadonlySet<BrowserName> = new Set<BrowserName>([
  "chrome",
  "edge",
  "brave",
  "arc",
  "chromium",
  "firefox",
]);
const ASK_MS = 2 * 60 * 1000;
/** As long as the system's trust window is given (platform/trust.ts). */
const WINDOW_MS = 5 * 60 * 1000;

/** The record of a no, in the machine folder. */
export const declinedFile = (machine = machineDir()) => join(machine, "local-name.json");

/**
 * The addresses /etc/hosts gives the name, from lines that are not commented out. Exported for its
 * tests; names are compared without regard to case, as the system's resolver does.
 */
export function hostsAddresses(text: string, host = HOST): string[] {
  const found: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const [address, ...names] = (raw.split("#", 1)[0] ?? "").trim().split(/\s+/);
    if (address && names.some((n) => n.toLowerCase() === host)) found.push(address);
  }
  return found;
}

/** What this Mac does with the name. Reads only; first the file, so a person's line is always seen. */
export function checkLocalName(parts: LocalNameParts = {}): LocalNameAnswer {
  let text: string | undefined;
  try {
    // Only a plain file is read: reading anything else could hang.
    // Under the test runner, only what a test gave: never this computer's own file.
    if (process.env.VITEST && !parts.hosts && !parts.hostsFile) throw new Error("not in tests");
    const file = parts.hostsFile ?? HOSTS_FILE;
    if (!parts.hosts && !statSync(file).isFile()) throw new Error("not a file");
    text = parts.hosts ? parts.hosts() : readFileSync(file, "utf8");
  } catch {
    text = undefined;
  }
  const addresses = text === undefined ? [] : hostsAddresses(text);
  if (addresses.some((a) => !isLoopback(a))) return "elsewhere";
  const darwin = Number.parseInt(parts.release ?? release(), 10);
  if (darwin >= FIRST_ANSWERING_DARWIN) return "works";
  if (addresses.length) return "works";
  return text === undefined ? "unreadable" : "missing";
}

/** Whether a browser, or one Pompom cannot name, needs the system to answer the name. */
export const needsSystemAnswer = (browser: BrowserName | undefined) =>
  browser === undefined || !ANSWERS_ITSELF.has(browser);

const MARKER = "# added by Pompom";

/**
 * What runs as root. A constant: nothing from the vault, the settings, the environment or a path
 * is ever put in it, and it reaches AppleScript as an argument, never as the script's text.
 */
export const ADD_SCRIPT = `set -eu
f=${HOSTS_FILE}
# Only the system's own plain file, owned by root: never through a link, never another kind of file.
[ -f "$f" ] && [ ! -L "$f" ] && [ -O "$f" ] || exit 3
# Found, not found, or an error, which must never read as not found.
has() {
  /usr/bin/grep -Eq "$1" "$f" && return 0
  [ $? -eq 1 ] && return 1
  exit 4
}
add() {
  [ -z "$(/usr/bin/tail -c1 "$f")" ] || printf '\\n' >> "$f"
  printf '%s ${HOST} ${MARKER}\\n' "$1" >> "$f"
}
has '^[[:space:]]*127\\.0\\.0\\.1[[:space:]]+([^#]*[[:space:]])?pompom\\.localhost([[:space:]#]|$)' || add 127.0.0.1
has '^[[:space:]]*::1[[:space:]]+([^#]*[[:space:]])?pompom\\.localhost([[:space:]#]|$)' || add ::1
/usr/bin/dscacheutil -flushcache || true
/usr/bin/killall -HUP mDNSResponder || true
`;
const WINDOW_WORDS = "Pompom needs to add its address to this Mac's list of names.";
/** The script and the window's words arrive as arguments, never in the AppleScript's own text. */
const APPLESCRIPT =
  "on run argv\ndo shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges\nend run";

/** The program and arguments of the password window: the script and words only as arguments. */
export const windowCommand = (): [string, string[]] => [
  "/usr/bin/osascript",
  ["-e", APPLESCRIPT, ADD_SCRIPT, WINDOW_WORDS],
];

/** What osascript's ending means. Never its command line, which would print the whole script. */
export function addResultOf(
  error: (Error & { killed?: boolean }) | null,
  stderr: string,
): AddResult {
  if (!error) return "added";
  if (/-128/.test(stderr)) return "cancelled";
  if (error.killed) return { failed: "the password window was left open too long." };
  return { failed: stderr.trim() || "the system refused." };
}

/** The system's password window, then the script. Never rejects. */
function addThroughWindow(): Promise<AddResult> {
  // A test that forgot its stand-in must never reach the real window.
  if (process.env.VITEST) return Promise.resolve({ failed: "not under the test runner." });
  const [program, args] = windowCommand();
  return new Promise((resolve) => {
    execFile(
      program,
      args,
      { timeout: WINDOW_MS, env: { PATH: "/usr/bin:/bin" } },
      (error, _out, err) => resolve(addResultOf(error, String(err))),
    );
  });
}

function recordNo(machine: string) {
  try {
    makePrivateDir(machine);
    writePrivateFile(declinedFile(machine), JSON.stringify({ v: 1, declined: Date.now() }));
  } catch {
    // Not remembered: asked again next time, nothing worse.
  }
}

function saidNo(machine: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(declinedFile(machine), "utf8")) as { v?: unknown };
    return raw?.v === 1;
  } catch {
    return false;
  }
}

function browserWords(browser: BrowserName | undefined): string {
  return browser === "safari" ? "Safari" : "Your browser";
}

/** The one line for a Mac without the name: what to do instead, naming only what is installed. */
function cannotFind(browser: BrowserName | undefined, found: BrowserFound[]): string {
  const other = found.find((b) => ANSWERS_ITSELF.has(b.name));
  const first =
    browser === "safari"
      ? "Safari can't find Pompom's address on this Mac."
      : "Your browser may not find Pompom's address on this Mac.";
  return other
    ? `${first} Open Pompom in ${other.label} (pompom open --in ${other.name}), or run pompom doctor --fix to add the address.`
    : `${first} Install Chrome or Firefox, or run pompom doctor --fix to add the address.`;
}

function question(browser: BrowserName | undefined): string {
  const first =
    browser === "safari"
      ? "Safari on this Mac can't find Pompom's address by itself."
      : "Your browser may not find Pompom's address by itself on this Mac.";
  return `${first} Pompom can add it to this Mac's list of names (/etc/hosts), pointing at this computer only. Your Mac will ask for your password. Press Return to go on, or n to skip.`;
}

const FIX_QUESTION =
  "Pompom can add its address to this Mac's list of names (/etc/hosts), pointing at this computer only. Your Mac will ask for your password. Press Return to go on, or n to skip.";

/** The parts for this context, or null under the test runner when no test gave any. */
function partsFor(ctx: Context): LocalNameParts | null {
  const given = ctx.options.https?.localName;
  if (given) return given;
  return process.env.VITEST ? null : {};
}

const atScreen = (ctx: Context) =>
  ctx.options.https?.atScreen ?? platform().hasDesktop(process.env);

const defaultBrowser = (parts: LocalNameParts) =>
  (parts.defaultBrowser ?? macDefaultBrowser)().catch(() => undefined);

const browsersOf = (parts: LocalNameParts) => {
  try {
    return (parts.browsers ?? (() => platform().browsers()))();
  } catch {
    return [];
  }
};

/** The question in the terminal, unanswered after its limit. Ctrl-D still stops, as everywhere. */
async function asked(ctx: Context, words: string, parts: LocalNameParts) {
  const ask = ctx.options.shell?.ask;
  if (!ask) return null;
  const quiet = new AbortController();
  const timer = setTimeout(() => quiet.abort(), parts.askMs ?? ASK_MS);
  try {
    return await ask(words, "", quiet.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function addAndSay(ctx: Context, parts: LocalNameParts): Promise<AddResult> {
  const result = await (parts.add ?? addThroughWindow)().catch(
    (error: Error): AddResult => ({ failed: error.message }),
  );
  if (result === "added")
    ctx.progress(
      checkLocalName(parts) === "works"
        ? "Added. Safari can find Pompom now."
        : "The line was not added. pompom doctor says more.",
    );
  else if (result !== "cancelled") ctx.progress(`Pompom could not add the line: ${result.failed}`);
  return result;
}

/**
 * Before a browser opens (`movedFirst`). Never throws, except for Ctrl-D at the question: this must
 * not cost anyone an open or a first setup.
 */
export async function localNameFirst(ctx: Context, named?: BrowserName): Promise<void> {
  if (platform().system !== "darwin") return;
  const parts = partsFor(ctx);
  if (!parts) return;
  const answer = checkLocalName(parts);
  if (answer === "elsewhere") {
    ctx.progress(
      "/etc/hosts points pompom.localhost somewhere other than this computer, so Pompom did not change it.",
    );
    return;
  }
  if (answer !== "missing" || !atScreen(ctx)) return;
  const browser = named ?? (await defaultBrowser(parts));
  if (!needsSystemAnswer(browser)) return;
  const machine = machineDir();
  const line = () => ctx.progress(cannotFind(browser, browsersOf(parts)));
  if (saidNo(machine)) return line();
  const reply = await asked(ctx, question(browser), parts);
  if (reply === null || reply === undefined) return line();
  if (/^n(o)?$/i.test(reply.trim())) {
    recordNo(machine);
    return line();
  }
  const result = await addAndSay(ctx, parts);
  if (result === "cancelled") {
    recordNo(machine);
    line();
  }
}

/**
 * `pompom local-name`, for the install script after an update: the same step, for the Mac's default
 * browser. Silent when there is nothing to do; after a no it says how to add the address.
 */
export async function localNameCommand(ctx: Context): Promise<void> {
  if (platform().system !== "darwin") return;
  const parts = partsFor(ctx);
  if (!parts) return;
  if (checkLocalName(parts) !== "missing" || !atScreen(ctx)) return;
  const machine = machineDir();
  if (saidNo(machine)) {
    ctx.progress("To add Pompom's address to this Mac's list of names, run pompom doctor --fix.");
    return;
  }
  const browser = await defaultBrowser(parts);
  if (!needsSystemAnswer(browser)) return;
  const reply = await asked(ctx, question(browser), parts);
  if (reply === null || reply === undefined) return;
  if (/^n(o)?$/i.test(reply.trim())) {
    recordNo(machine);
    ctx.progress("Nothing was changed.");
    return;
  }
  const result = await addAndSay(ctx, parts);
  if (result === "cancelled") {
    recordNo(machine);
    ctx.progress("Nothing was changed.");
  }
}

/**
 * `pompom doctor --fix`: adds the address whichever the browser, since the user asked, ignoring
 * an earlier no. Keeps the record of a no only until the line is there.
 */
export async function localNameFix(ctx: Context): Promise<void> {
  if (platform().system !== "darwin") return;
  const parts = partsFor(ctx);
  if (!parts) return;
  const forget = () => {
    try {
      rmSync(declinedFile(), { force: true });
    } catch {
      // Only asks once more than needed.
    }
  };
  const answer = checkLocalName(parts);
  if (answer === "works") return forget();
  if (answer !== "missing") return;
  if (!atScreen(ctx)) {
    ctx.progress("Run pompom doctor --fix at the Mac itself to add Pompom's address.");
    return;
  }
  const reply = await asked(ctx, FIX_QUESTION, parts);
  const said = "Pompom's address was not added. Run pompom doctor --fix at a terminal to add it.";
  if (reply === null || reply === undefined) return ctx.progress(said);
  if (/^n(o)?$/i.test(reply.trim())) {
    recordNo(machineDir());
    return ctx.progress(said);
  }
  const result = await addAndSay(ctx, parts);
  if (result === "cancelled") {
    recordNo(machineDir());
    ctx.progress(said);
  }
  if (checkLocalName(parts) === "works") forget();
}

export interface LocalNameReport {
  answer: LocalNameAnswer;
  declined: boolean;
  said: string;
  state: "ok" | "warn" | "fail";
}

/** What `pompom doctor` says. Changes nothing, so it may run in the server. */
export async function localNameReport(ctx: Context): Promise<LocalNameReport | null> {
  if (platform().system !== "darwin") return null;
  const parts = partsFor(ctx);
  if (!parts) return null;
  const answer = checkLocalName(parts);
  const declined = saidNo(machineDir());
  const of = (state: LocalNameReport["state"], said: string) => ({
    answer,
    declined,
    said,
    state,
  });
  if (answer === "works") return of("ok", "This Mac finds pompom.localhost.");
  if (answer === "elsewhere")
    return of("fail", "/etc/hosts points pompom.localhost somewhere other than this computer.");
  if (answer === "unreadable") return of("warn", "Pompom could not read /etc/hosts.");
  const browser = await defaultBrowser(parts);
  return needsSystemAnswer(browser)
    ? of(
        "fail",
        `${browserWords(browser)} can't find pompom.localhost on this Mac. Run pompom doctor --fix to add it, or use Chrome or Firefox.`,
      )
    : of(
        "ok",
        "Your browser finds pompom.localhost by itself. Safari would not; pompom doctor --fix adds what it needs.",
      );
}
