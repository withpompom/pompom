// Pompom installed as an app from Chrome, Edge, Brave or Chromium on Linux and Windows
// (docs/dock-app-plan.md, step 7): found so `pompom open` can open that window again, rather than a
// browser tab, when no Pompom page is open.
// Checked by hand on 17 November 2026: the browser started with `--profile-directory=<profile>
// --app-id=<id>` opens the installed app's window, whether the browser is running or not, and the
// manifest's `launch_handler` brings an open one forward instead of a second.
//
// The app is found from what the browser wrote for the system (a launcher entry on Linux, a Start
// menu shortcut on Windows), and taken only when its id is the one Pompom's own address gives
// (`webAppId`): so a planted entry or shortcut can never open another app, or Pompom at another
// address. Its own command is never run: the program is one of this computer's own browsers, found
// in its usual place, and the only arguments are the profile and the id, each checked for its shape.

import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import type { BrowserFound, BrowserName } from "./browsers.ts";
import { readShellLink } from "./shell-link.ts";

/** The launcher entry's name for each browser, and the folder that browser keeps its profiles in. */
const LINUX_APP_BROWSERS: { prefix: string; browser: BrowserName; config: string }[] = [
  { prefix: "chrome", browser: "chrome", config: ".config/google-chrome" },
  { prefix: "chromium", browser: "chromium", config: ".config/chromium" },
  { prefix: "msedge", browser: "edge", config: ".config/microsoft-edge" },
  { prefix: "brave", browser: "brave", config: ".config/BraveSoftware/Brave-Browser" },
];
const ENTRY = /^(chrome|chromium|msedge|brave)-([a-p]{32})-([A-Za-z0-9 _-]{1,40})\.desktop$/;
/** The name the manifest gives the app, which the browser writes into its entry. */
const APP_NAME = "Pompom";
/** At most this much of a file is read. */
const MOST_ENTRY = 64 * 1024;

/**
 * The id Chromium gives the app installed from `origin` (Chrome 157 and Edge 157; found on
 * 17 November 2026 from three installs, private run notes): the manifest names no id,
 * so its id is the start address without its `#/` part, the origin and `/`; the app's id is that
 * hashed twice with SHA-256, the first 16 bytes written with the letters a to p. Should a browser
 * change the rule, no app is found, and Pompom opens in a browser tab as before.
 */
export function webAppId(origin: string): string {
  const manifestId = `${new URL(origin).origin}/`;
  const once = createHash("sha256").update(manifestId).digest();
  const twice = createHash("sha256").update(once).digest();
  const letters = "abcdefghijklmnop";
  return [...twice.subarray(0, 16)]
    .map((b) => (letters[b >> 4] as string) + (letters[b & 15] as string))
    .join("");
}

/** The ids Pompom's addresses give, one per name the server answers to. */
const ourIds = (hosts: string[], port: number, scheme: string) =>
  new Set(
    hosts.flatMap((h) => {
      try {
        return [webAppId(`${scheme}//${h}:${port}/`)];
      } catch {
        return [];
      }
    }),
  );

/** How an installed app is opened: one of this computer's browsers, with arguments made here. */
export interface WebAppLaunch {
  browser: BrowserName;
  program: string;
  args: string[];
}

export interface DesktopWebAppPlaces {
  home?: string;
  env?: NodeJS.ProcessEnv;
  list?: (dir: string) => Promise<string[]>;
  read?: (file: string, most: number) => Promise<string | undefined>;
  modified?: (file: string) => Promise<number>;
  exists?: (p: string) => boolean;
}

/**
 * A plain file's first bytes, as Latin-1, if it holds no more than `most`; never anything that is
 * not a plain file (a link to a device or a pipe is refused once opened, without waiting on it).
 */
async function readSome(file: string, most: number): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const s = await handle.stat();
    if (!s.isFile() || s.size > most) return undefined;
    const buffer = Buffer.alloc(most + 1);
    let got = 0;
    while (got <= most) {
      const { bytesRead } = await handle.read(buffer, got, most + 1 - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return got > most ? undefined : buffer.subarray(0, got).toString("latin1");
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function placesOf(o: DesktopWebAppPlaces) {
  return {
    home: o.home ?? homedir(),
    env: o.env ?? process.env,
    list:
      o.list ??
      ((dir: string) =>
        readdir(dir).then(
          (names) => names,
          () => [] as string[],
        )),
    read: o.read ?? readSome,
    modified:
      o.modified ??
      ((file: string) =>
        stat(file).then(
          (s) => s.mtimeMs,
          () => 0,
        )),
    exists: o.exists ?? existsSync,
  };
}

/**
 * Pompom installed as an app on this Linux computer, as the way to open it: from the launcher
 * entries in the user's applications folder and desktop, named Pompom, of a browser found on this
 * computer (`found`), whose id is Pompom's own address's, still installed in its profile. The
 * session's own browser's comes first (`browser`), then the newest entry. Undefined when none.
 */
export async function linuxWebApp(
  hosts: string[],
  port: number,
  scheme: string,
  found: BrowserFound[],
  browser?: string,
  o: DesktopWebAppPlaces = {},
): Promise<WebAppLaunch | undefined> {
  const { home, env, list, read, modified, exists } = placesOf(o);
  const ids = ourIds(hosts, port, scheme);
  const data =
    env.XDG_DATA_HOME && env.XDG_DATA_HOME.startsWith("/")
      ? env.XDG_DATA_HOME
      : posix.join(home, ".local", "share");
  const dirs = [posix.join(data, "applications"), posix.join(home, "Desktop")];
  const seen = new Set<string>();
  const candidates: { launch: WebAppLaunch; rank: number; when: number }[] = [];
  for (const dir of dirs)
    for (const name of await list(dir)) {
      const m = ENTRY.exec(name);
      if (!m) continue;
      const [, prefix, id, inName] = m as unknown as [string, string, string, string];
      if (!ids.has(id)) continue;
      const kind = LINUX_APP_BROWSERS.find((b) => b.prefix === prefix);
      const program = kind && found.find((b) => b.name === kind.browser);
      if (!kind || !program || program.args.length > 0) continue;
      // The entry's name writes a space in the profile's folder as `_` ("Profile 1" as Profile_1):
      // the folder is the one of the browser's own whose name gives the entry's.
      const config = posix.join(home, kind.config);
      const profile = (await list(config)).find(
        (p) =>
          /^[A-Za-z0-9 _-]{1,40}$/.test(p) &&
          p.replaceAll(" ", "_") === inName.replaceAll(" ", "_"),
      );
      if (!profile || seen.has(`${prefix}/${profile}`)) continue;
      const file = posix.join(dir, name);
      const text = await read(file, MOST_ENTRY);
      if (text === undefined) continue;
      const lines = text.split(/\r?\n/);
      if (!lines.includes(`Name=${APP_NAME}`)) continue;
      const exec = lines.filter((l) => l.startsWith("Exec="));
      if (!exec.some((l) => l.includes(`--app-id=${id}`))) continue;
      // A browser started with its own data folder keeps its apps there, not in the profile below.
      if (exec.some((l) => l.includes("--user-data-dir"))) continue;
      // Installed in that profile still: an entry left behind by an app removed is not used.
      if (!exists(posix.join(config, profile, "Web Applications", "Manifest Resources", id)))
        continue;
      seen.add(`${prefix}/${profile}`);
      candidates.push({
        launch: {
          browser: kind.browser,
          program: program.program,
          args: [`--profile-directory=${profile}`, `--app-id=${id}`],
        },
        rank: kind.browser === browser ? 1 : 0,
        when: await modified(file),
      });
    }
  candidates.sort((a, b) => b.rank - a.rank || b.when - a.when);
  return candidates[0]?.launch;
}

/** On Windows: the shortcut's program, the browser it belongs to, and that browser's profiles folder. */
const WINDOWS_APP_BROWSERS: { proxy: string; browser: BrowserName; data: string }[] = [
  { proxy: "chrome_proxy.exe", browser: "chrome", data: "Google\\Chrome\\User Data" },
  { proxy: "msedge_proxy.exe", browser: "edge", data: "Microsoft\\Edge\\User Data" },
  {
    proxy: "brave_proxy.exe",
    browser: "brave",
    data: "BraveSoftware\\Brave-Browser\\User Data",
  },
  { proxy: "chrome_proxy.exe", browser: "chromium", data: "Chromium\\User Data" },
];
/** `Pompom.lnk`, or `Pompom (2).lnk` when a second install of the same name was made. */
const SHORTCUT = /^Pompom(?: \(\d{1,3}\))?\.lnk$/i;
const PROFILE = /^[A-Za-z0-9 _-]{1,40}$/;
const APP_ID = /^[a-p]{32}$/;

/** A Windows command line's arguments, split as programs built with Microsoft's C runtime split them. */
export function splitWindowsArgs(line: string): string[] {
  const out: string[] = [];
  let at = 0;
  while (at < line.length) {
    while (line[at] === " " || line[at] === "\t") at++;
    if (at >= line.length) break;
    let arg = "";
    let quoted = false;
    for (; at < line.length; at++) {
      const c = line[at];
      if (c === "\\") {
        let n = 0;
        while (line[at + n] === "\\") n++;
        if (line[at + n] === '"') {
          arg += "\\".repeat(Math.floor(n / 2));
          at += n;
          if (n % 2 === 1) arg += '"';
          else quoted = !quoted;
        } else {
          arg += "\\".repeat(n);
          at += n - 1;
        }
      } else if (c === '"') {
        // Inside quotes, two quotes are one quote, kept (the C runtime since 2008).
        if (quoted && line[at + 1] === '"') {
          arg += '"';
          at++;
        } else quoted = !quoted;
      } else if ((c === " " || c === "\t") && !quoted) break;
      else arg += c;
    }
    out.push(arg);
  }
  return out;
}

/**
 * Pompom installed as an app on this Windows computer, as the way to open it: from the Start menu
 * shortcuts the browser wrote (Edge's in the Programs folder, Chrome's in `Chrome Apps`), named
 * Pompom, that start the app launcher beside a browser found on this computer (`found`). Checked by
 * hand with Edge 157 on 17 November 2026. As on Linux the shortcut's
 * own command is never run: the program is the found browser's own, and the arguments are built
 * here from the profile and app id the shortcut names, both checked for their shape, the id
 * Pompom's own address's (`webAppId`). A shortcut that names an address (Edge's `--app-url`) is used only when it is Pompom's own; one with neither
 * that nor the app still installed in its profile is passed over, as is one for a browser started
 * with its own data folder (`--user-data-dir`). The session's own browser's comes first
 * (`browser`), then one naming our address, then the newest shortcut.
 */
export async function windowsWebApp(
  hosts: string[],
  port: number,
  scheme: string,
  found: BrowserFound[],
  browser?: string,
  o: DesktopWebAppPlaces = {},
): Promise<WebAppLaunch | undefined> {
  const { home, env, list, read, modified, exists } = placesOf(o);
  const ids = ourIds(hosts, port, scheme);
  const drive = (p: string | undefined) => (p && /^[A-Za-z]:\\/.test(p) ? p : undefined);
  const appData = drive(env.APPDATA) ?? win32.join(home, "AppData", "Roaming");
  const localAppData = drive(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local");
  const programs = win32.join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
  const dirs = [programs, win32.join(programs, "Chrome Apps")];
  const seen = new Set<string>();
  const candidates: { launch: WebAppLaunch; rank: number; when: number }[] = [];
  for (const dir of dirs)
    for (const name of await list(dir)) {
      if (!SHORTCUT.test(name)) continue;
      const file = win32.join(dir, name);
      const text = await read(file, MOST_ENTRY);
      if (text === undefined) continue;
      const link = readShellLink(Buffer.from(text, "latin1"));
      if (!link?.target) continue;
      const proxy = win32.basename(link.target).toLowerCase();
      const folder = win32.dirname(link.target).toLowerCase();
      // The launcher must sit beside a browser found here, of the kind its name says.
      // The very copy whose folder holds the launcher, should two copies of a browser be found.
      const program = found.find(
        (f) =>
          win32.dirname(f.program).toLowerCase() === folder &&
          WINDOWS_APP_BROWSERS.some((b) => b.browser === f.name && b.proxy === proxy),
      );
      const kind =
        program &&
        WINDOWS_APP_BROWSERS.find((b) => b.browser === program.name && b.proxy === proxy);
      if (!kind || !program || program.args.length > 0) continue;
      const args = splitWindowsArgs(link.args);
      const value = (flag: string) => {
        const hits = args.filter((a) => a.startsWith(`--${flag}=`));
        return hits.length === 1 ? (hits[0] as string).slice(flag.length + 3) : undefined;
      };
      if (args.some((a) => a.startsWith("--user-data-dir"))) continue;
      const profile = value("profile-directory");
      const id = value("app-id");
      if (!profile || !PROFILE.test(profile) || !id || !APP_ID.test(id) || !ids.has(id)) continue;
      if (seen.has(`${kind.browser}/${id}/${profile}`)) continue;
      const url = value("app-url");
      let ours = false;
      if (url !== undefined) {
        let at: URL;
        try {
          at = new URL(url);
        } catch {
          continue;
        }
        const p = Number(at.port || (at.protocol === "https:" ? 443 : 80));
        if (!hosts.includes(at.hostname) || p !== port || at.protocol !== scheme) continue;
        ours = true;
      } else if (
        !exists(
          win32.join(
            localAppData,
            kind.data,
            profile,
            "Web Applications",
            "Manifest Resources",
            id,
          ),
        )
      )
        continue;
      seen.add(`${kind.browser}/${id}/${profile}`);
      candidates.push({
        launch: {
          browser: kind.browser,
          program: program.program,
          args: [`--profile-directory=${profile}`, `--app-id=${id}`],
        },
        // The app window's own browser first: one tried and not signed in costs a wait and makes
        // the server forget every app (Codex). Then a shortcut naming our address, then the newest.
        rank: (kind.browser === browser ? 2 : 0) + (ours ? 1 : 0),
        when: await modified(file),
      });
    }
  candidates.sort((a, b) => b.rank - a.rank || b.when - a.when);
  return candidates[0]?.launch;
}
