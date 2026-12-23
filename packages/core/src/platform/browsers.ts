// The browsers `pompom open --in` can name, and where each system keeps them. A browser is found
// only in its usual places, never through PATH, so a program named like one elsewhere is never run.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, win32 } from "node:path";

/** The names `--in` takes. */
export const BROWSER_NAMES = [
  "safari",
  "chrome",
  "firefox",
  "edge",
  "brave",
  "arc",
  "chromium",
] as const;
export type BrowserName = (typeof BROWSER_NAMES)[number];

/** A browser found on this computer: its name, the name people know, and what opens a page in it. */
export interface BrowserFound {
  name: BrowserName;
  label: string;
  /** The program and the arguments before the page. */
  program: string;
  args: string[];
}

const LABELS: Record<BrowserName, string> = {
  safari: "Safari",
  chrome: "Chrome",
  firefox: "Firefox",
  edge: "Edge",
  brave: "Brave",
  arc: "Arc",
  chromium: "Chromium",
};

/** On a Mac: the app bundles for each name, first found wins; opened with `open -a`. */
const MAC_APPS: Record<BrowserName, string[]> = {
  safari: ["Safari.app"],
  chrome: ["Google Chrome.app"],
  firefox: ["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"],
  edge: ["Microsoft Edge.app"],
  brave: ["Brave Browser.app"],
  arc: ["Arc.app"],
  chromium: ["Chromium.app"],
};

/** On Windows: each browser's program under Program Files or the user's own programs folder. */
const WINDOWS_PROGRAMS: Record<BrowserName, string[]> = {
  safari: [],
  chrome: ["Google\\Chrome\\Application\\chrome.exe"],
  firefox: ["Mozilla Firefox\\firefox.exe"],
  edge: ["Microsoft\\Edge\\Application\\msedge.exe"],
  brave: ["BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
  arc: [],
  chromium: ["Chromium\\Application\\chrome.exe"],
};

/** On Linux: each browser's program, in the folders its packages install it to. */
const LINUX_PROGRAMS: Record<BrowserName, string[]> = {
  safari: [],
  chrome: ["google-chrome", "google-chrome-stable"],
  firefox: ["firefox"],
  edge: ["microsoft-edge", "microsoft-edge-stable"],
  brave: ["brave-browser"],
  arc: [],
  chromium: ["chromium", "chromium-browser"],
};
const LINUX_DIRS = ["/usr/bin", "/usr/local/bin", "/snap/bin"];

export interface BrowserPlaces {
  exists?: (p: string) => boolean;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

/** The browsers found on this computer, in the order of `BROWSER_NAMES`. */
export function browsersOn(system: string, o: BrowserPlaces = {}): BrowserFound[] {
  const exists = o.exists ?? existsSync;
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const found: BrowserFound[] = [];
  for (const name of BROWSER_NAMES) {
    const label = LABELS[name];
    if (system === "darwin") {
      // Safari lives in the system's own volume, so it is named, never looked for.
      const app =
        name === "safari"
          ? "/Applications/Safari.app"
          : MAC_APPS[name]
              .flatMap((a) => [join("/Applications", a), join(home, "Applications", a)])
              .find(exists);
      if (app) found.push({ name, label, program: "/usr/bin/open", args: ["-a", app] });
    } else if (system === "win32") {
      const roots = [
        env.ProgramFiles ?? "C:\\Program Files",
        env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
        env.LOCALAPPDATA ?? win32.join(home, "AppData", "Local"),
      ].filter((r) => /^[A-Za-z]:\\/.test(r));
      const exe = WINDOWS_PROGRAMS[name]
        .flatMap((p) => roots.map((r) => win32.join(r, p)))
        .find(exists);
      if (exe) found.push({ name, label, program: exe, args: [] });
    } else {
      const program = LINUX_PROGRAMS[name]
        .flatMap((p) => LINUX_DIRS.map((d) => join(d, p)))
        .find(exists);
      if (program) found.push({ name, label, program, args: [] });
    }
  }
  return found;
}

/** The browser named for `--in` on this computer, or an error in plain words naming those found. */
export function browserNamed(
  name: string,
  found: BrowserFound[],
): { browser: BrowserFound } | { error: string } {
  const want = name.toLowerCase() as BrowserName;
  const browser = found.find((b) => b.name === want);
  if (browser) return { browser };
  const known = BROWSER_NAMES.includes(want);
  const here = found.length
    ? `On this computer: ${found.map((b) => b.name).join(", ")}.`
    : "No browser Pompom knows was found on this computer.";
  return {
    error: known
      ? `${LABELS[want]} is not installed on this computer. ${here}`
      : `Pompom does not know a browser called "${name}". ${here}`,
  };
}

/** The Mac's browsers by bundle id, for the default browser macOS keeps. */
const MAC_BUNDLES: Record<string, BrowserName> = {
  "com.apple.safari": "safari",
  "com.google.chrome": "chrome",
  "org.mozilla.firefox": "firefox",
  "com.microsoft.edgemac": "edge",
  "com.brave.browser": "brave",
  "company.thebrowser.browser": "arc",
  "org.chromium.chromium": "chromium",
};

/** Launch Services' handlers as JSON, through macOS's own `plutil`; undefined if it cannot be read. */
function launchServices(home: string): Promise<unknown> {
  const file = join(
    home,
    "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
  );
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", "--", file],
      { timeout: 2000, maxBuffer: 4 * 1024 * 1024 },
      (error, out) => {
        if (error) return resolve(undefined);
        try {
          resolve(JSON.parse(out));
        } catch {
          resolve(undefined);
        }
      },
    );
  });
}

/**
 * The Mac's default browser, by Pompom's name for it: the app macOS gives `https` links to, or
 * Safari where none was ever chosen. Undefined for one Pompom does not know, or when unreadable.
 */
export async function macDefaultBrowser(
  read: () => Promise<unknown> = () => launchServices(homedir()),
): Promise<BrowserName | undefined> {
  const d = (await read()) as { LSHandlers?: unknown } | undefined;
  if (!d || typeof d !== "object") return undefined;
  const handlers = Array.isArray(d.LSHandlers) ? d.LSHandlers : [];
  const https = handlers.find(
    (h) => (h as { LSHandlerURLScheme?: unknown })?.LSHandlerURLScheme === "https",
  ) as { LSHandlerRoleAll?: unknown } | undefined;
  if (!https) return "safari";
  const id = typeof https.LSHandlerRoleAll === "string" ? https.LSHandlerRoleAll.toLowerCase() : "";
  return Object.hasOwn(MAC_BUNDLES, id) ? MAC_BUNDLES[id] : undefined;
}

/**
 * Windows' browsers by the ProgId they register: a per-user install may add a suffix after a dot
 * (`ChromeHTML.ABC123`), Firefox one after a dash. Beta, Dev and Canary channels have ProgIds of
 * their own and programs Pompom does not look for, so they are not taken for the stable ones.
 */
const WINDOWS_PROG_IDS: [RegExp, BrowserName][] = [
  [/^MSEdgeHTM(\.[0-9A-Z]+)?$/i, "edge"],
  [/^ChromeHTML(\.[0-9A-Z]+)?$/i, "chrome"],
  [/^FirefoxURL(-[0-9A-F]+)?$/i, "firefox"],
  [/^FirefoxHTML(-[0-9A-F]+)?$/i, "firefox"],
  [/^BraveHTML(\.[0-9A-Z]+)?$/i, "brave"],
  [/^ChromiumHTM(\.[0-9A-Z]+)?$/i, "chromium"],
];

/** Pompom's name for the browser a ProgId belongs to; undefined for one Pompom does not know. */
export function browserForProgId(id: string | undefined): BrowserName | undefined {
  return id ? WINDOWS_PROG_IDS.find(([pattern]) => pattern.test(id))?.[1] : undefined;
}

/**
 * The ProgId in `reg query … /s` of an association: newer Windows 11 keeps the user's choice
 * under `UserChoiceLatest` (its ProgId in a subkey of that name), older under `UserChoice`; the
 * newer wins when both are there. Undefined when neither holds one.
 */
export function progIdFrom(out: string): string | undefined {
  let key = "";
  const found: { latest?: string; choice?: string } = {};
  for (const line of out.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) key = line.trim();
    const value = /^\s+ProgId\s+REG_SZ\s+(\S+)\s*$/i.exec(line)?.[1];
    if (!value) continue;
    if (/\\UserChoiceLatest(\\ProgId)?$/i.test(key)) found.latest ??= value;
    else if (/\\UserChoice$/i.test(key)) found.choice ??= value;
  }
  return found.latest ?? found.choice;
}

/** What the user chose on Windows: the ProgIds given `https` links and `.html` files. */
export interface WindowsChoice {
  https?: string;
  html?: string;
}

/** One association's ProgId through Windows' own reg.exe (never one on PATH); undefined if unread. */
export function readProgId(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const root = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  if (!/^[A-Za-z]:\\/.test(root)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(
      win32.join(root, "System32", "reg.exe"),
      ["query", key, "/s"],
      { timeout: 3000, windowsHide: true },
      (error, out) => resolve(error ? undefined : progIdFrom(String(out))),
    );
  });
}

/** The user's choices for `https` links and `.html` files, from the registry. */
export async function windowsChoice(): Promise<WindowsChoice> {
  const [https, html] = await Promise.all([
    readProgId("HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https"),
    readProgId("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.html"),
  ]);
  return { ...(https ? { https } : {}), ...(html ? { html } : {}) };
}

/**
 * Whether `tasklist /FO CSV /NH` lists a Firefox: its rows start with the program's name in quotes,
 * which Windows never translates (the "no tasks" line is in the computer's own language).
 */
export function firefoxInTasklist(out: string): boolean {
  return out.split(/\r?\n/).some((line) => /^"firefox\.exe"/i.test(line.trim()));
}

/** Whether a Firefox runs now, through Windows' own tasklist.exe (never one on PATH). */
function firefoxRunning(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const root = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  if (!/^[A-Za-z]:\\/.test(root)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      win32.join(root, "System32", "tasklist.exe"),
      ["/FI", "IMAGENAME eq firefox.exe", "/FO", "CSV", "/NH"],
      { timeout: 5000, windowsHide: true },
      (error, out) => resolve(!error && firefoxInTasklist(String(out))),
    );
  });
}

/**
 * Whether Firefox is the browser named for this open (`pompom open --in firefox`) or the user's
 * default, and is running now, so the move to HTTPS asks them to restart it:
 * Firefox reads the current user's Root store only when it starts (Windows HTTPS plan, section 4;
 * the Windows 11 test machine, 4 November 2026: Firefox running, not the default, opened with --in firefox, showed no
 * Pompom page until it was restarted). False when either cannot be read, so no one is asked for
 * nothing.
 */
export async function windowsFirefoxOpen(
  o: {
    choice?: () => Promise<WindowsChoice>;
    running?: () => Promise<boolean>;
    /** The browser named for this open; Firefox named counts without looking at the default. */
    named?: BrowserName;
  } = {},
): Promise<boolean> {
  if (
    o.named !== "firefox" &&
    browserForProgId((await (o.choice ?? windowsChoice)()).https) !== "firefox"
  )
    return false;
  return (o.running ?? firefoxRunning)();
}

/**
 * Whether one program was chosen for both: the same ProgId, or Firefox's pair for one installation
 * (`FirefoxURL-<hash>` for links, `FirefoxHTML-<hash>` for files, the hash naming the installation).
 */
function oneProgram({ https, html }: WindowsChoice): boolean {
  if (!https || !html) return false;
  if (https === html) return true;
  const link = /^FirefoxURL(-[0-9A-F]+)?$/i.exec(https);
  const file = /^FirefoxHTML(-[0-9A-F]+)?$/i.exec(html);
  return !!link && !!file && (link[1] ?? "").toLowerCase() === (file[1] ?? "").toLowerCase();
}

/**
 * The browser a sign-in page is given to on Windows: the default browser for links, by its own
 * program from Pompom's list, never one the registry names, when Pompom knows it and finds it here.
 * Never by `.html`, which may be another program (Word, on a friend's computer, 3 November 2026:
 * the page opened in Word, empty), and never Windows' own way when Pompom knows the browser: with
 * Edge chosen for both, Windows still asked which app to use once another took `.html` files
 * (the Windows 11 test machine, 3 November 2026). Undefined, Windows' own way, only for a browser Pompom does not know
 * (Opera) or a Firefox in another folder than the usual one (Firefox's ProgId ends in the hash of
 * its folder; `-308046B0AF4A39CB` is `C:\Program Files\Mozilla Firefox`, where Pompom's list finds it),
 * when it is also the one for `.html`: that reaches exactly that installation. Otherwise Edge, which Windows has.
 */
export function windowsBrowserFor(
  choice: WindowsChoice,
  found: BrowserFound[],
): BrowserFound | undefined {
  const name = browserForProgId(choice.https);
  const own = name ? found.find((b) => b.name === name) : undefined;
  // A Firefox elsewhere than the usual folder: Pompom's list would reach the usual one instead.
  const elsewhere =
    name === "firefox" &&
    !(
      /-308046B0AF4A39CB$/i.test(choice.https ?? "") &&
      /^C:\\Program Files\\Mozilla Firefox\\firefox\.exe$/i.test(own?.program ?? "")
    );
  // Windows' own way only when it reaches that very installation, being the one for .html too.
  if (own && !(elsewhere && oneProgram(choice))) return own;
  if (oneProgram(choice)) return undefined;
  return found.find((b) => b.name === "edge");
}

/**
 * Where Chromium browsers keep the little apps they make when a site is installed as an app
 * (Chrome's "Install Pompom"), in the user's own Applications folder.
 */
const MAC_WEB_APP_DIRS: { browser: BrowserName; dir: string }[] = [
  { browser: "chrome", dir: "Chrome Apps.localized" },
  { browser: "chrome", dir: "Chrome Canary Apps.localized" },
  { browser: "edge", dir: "Edge Apps.localized" },
  { browser: "brave", dir: "Brave Browser Apps.localized" },
  { browser: "chromium", dir: "Chromium Apps.localized" },
];
/** A Chromium app shim's bundle id: the browser's own id, then `.app.` and the 32-letter app id. */
const WEB_APP_ID =
  /^(?:com\.google\.Chrome(?:\.canary)?|com\.microsoft\.edgemac|com\.brave\.Browser|org\.chromium\.Chromium)\.app\.[a-p]{32}$/;

export interface WebAppPlaces {
  home?: string;
  /** The app folders in one of the folders above (names only). */
  list?: (dir: string) => Promise<string[]>;
  /** An app's Info.plist, read as JSON; undefined if it cannot be read. */
  info?: (app: string) => Promise<unknown>;
}

/** An app's Info.plist as JSON, through macOS's own `plutil`; undefined if it cannot be read. */
function readInfo(app: string): Promise<unknown> {
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", "--", join(app, "Contents", "Info.plist")],
      { timeout: 2000, maxBuffer: 1024 * 1024 },
      (error, out) => {
        if (error) return resolve(undefined);
        try {
          resolve(JSON.parse(out));
        } catch {
          resolve(undefined);
        }
      },
    );
  });
}

/**
 * The bundle id of Pompom installed as an app from a Chromium browser on this Mac (the window
 * the user may be using instead of a browser tab), for `open -b`: a browser's app shim whose start page
 * is on one of Pompom's own addresses (`hosts`, at `port`). One installed while Pompom served the
 * other scheme may still be there beside a newer one, so the one on `scheme` comes first (found on the development Mac: Pompom.app on http, Pompom 1.app on https), and the session's own browser's before
 * another's (`browser`). Undefined when there is none. Only an app shaped like a browser's app shim
 * (its id, and the shim's own program) is used. Any program running as the user could still plant one
 * there; it could equally start that program itself, so nothing is widened.
 */
export async function macWebApp(
  hosts: string[],
  port: number,
  scheme: "http:" | "https:",
  browser?: string,
  o: WebAppPlaces = {},
): Promise<string | undefined> {
  let other: string | undefined;
  const home = o.home ?? homedir();
  const list =
    o.list ??
    ((dir: string) =>
      readdir(dir).then(
        (names) => names,
        () => [] as string[],
      ));
  const info = o.info ?? readInfo;
  const dirs = [...MAC_WEB_APP_DIRS].sort(
    (a, b) => Number(b.browser === browser) - Number(a.browser === browser),
  );
  for (const d of dirs) {
    const dir = join(home, "Applications", d.dir);
    for (const name of await list(dir)) {
      if (!name.endsWith(".app")) continue;
      const i = (await info(join(dir, name))) as
        | {
            CFBundleIdentifier?: unknown;
            CrAppModeShortcutURL?: unknown;
            CFBundleExecutable?: unknown;
          }
        | undefined;
      const id = i?.CFBundleIdentifier;
      const start = i?.CrAppModeShortcutURL;
      if (typeof id !== "string" || !WEB_APP_ID.test(id) || typeof start !== "string") continue;
      if (i?.CFBundleExecutable !== "app_mode_loader") continue;
      let url: URL;
      try {
        url = new URL(start);
      } catch {
        continue;
      }
      const at = Number(url.port || (url.protocol === "https:" ? 443 : 80));
      if (!/^https?:$/.test(url.protocol) || !hosts.includes(url.hostname) || at !== port) continue;
      if (url.protocol === scheme) return id;
      other ??= id;
    }
  }
  return other;
}
