// Opening a sign-in link in a browser, done by the server alone (docs/signin-plan.md): the link
// never leaves the server's process except into an owner-only page the browser is given.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type BrowserFound,
  browserNamed,
  type WindowsChoice,
  windowsBrowserFor,
  windowsChoice,
} from "./browsers.ts";
import { platform } from "./platform.ts";
import { SCREEN_VARIABLES, userManagerEnv } from "./screen-env.ts";

/**
 * Starts a program, detached, with the environment given; settles once it has started, and rejects
 * if it could not start or its launcher failed at once.
 */
export type Spawner = (
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => void | Promise<void>;

/** How long a launcher (open, xdg-open, explorer) is given to fail before it counts as started. */
const LAUNCH_WAIT_MS = 1500;

/**
 * Whether a launcher's exit says it failed. Windows' explorer.exe ends with 1 even when it has
 * handed the page to the browser (seen on Windows 11, 3 November 2026), so its exit says nothing:
 * only a failure to start it counts. Every other launcher has failed unless it ended with 0.
 */
export function launcherFailed(
  program: string,
  code: number | null,
  system: NodeJS.Platform,
): boolean {
  if (system === "win32" && /(^|[\\/])explorer\.exe$/i.test(program)) return false;
  return code !== 0;
}

export const spawnDetached: Spawner = (program, args, env) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { stdio: "ignore", detached: true, env });
    let done = false;
    const settle = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.unref();
      if (error) reject(error);
      else resolve();
    };
    // A browser that cannot be started must not take the server down with it.
    child.on("error", (e) => settle(e));
    // A launcher that hands the page on and ends with 0 has opened it; one that ends otherwise has
    // not. A browser itself, or systemd-run's scope, keeps running: started.
    child.on("exit", (code, signal) =>
      settle(
        launcherFailed(program, code, process.platform)
          ? new Error(`${program} ended with ${code ?? signal}`)
          : undefined,
      ),
    );
    const timer = setTimeout(() => settle(), LAUNCH_WAIT_MS);
    timer.unref();
  });

/**
 * Open a sign-in link without the link appearing in any process's arguments, which other users of
 * this computer can see: the browser opens a small page in an owner-only folder that forwards to the
 * link. The page is removed after a minute; one a crash leaves is removed next time.
 */
export async function openSignInPage(
  url: string,
  o: {
    dir: string;
    browser?: BrowserFound;
    env?: NodeJS.ProcessEnv;
    spawn?: Spawner;
    /** The system the opener was made for (tests give one); systemd's scope is Linux's alone. */
    system?: string;
  },
): Promise<void> {
  // A test never starts a real browser (as no test shows a real system dialog).
  if (!o.spawn && (process.env.VITEST || process.env.POMPOM_NO_DIALOGS === "1"))
    throw new Error("No browser is opened from a test.");
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  chmodSync(o.dir, 0o700);
  for (const name of readdirSync(o.dir))
    if (/^signin-[0-9a-f]+\.html$/.test(name)) {
      const file = join(o.dir, name);
      if (Date.now() - statSync(file).mtimeMs > 60_000) rmSync(file, { force: true });
    }
  const page = join(o.dir, `signin-${randomBytes(8).toString("hex")}.html`);
  const safe = url.replace(/[^A-Za-z0-9:/?=&._~%-]/g, "");
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${safe}"><title>Pompom</title>`,
    { mode: 0o600, flag: "wx" },
  );
  // Removed after a minute whatever happens; a page that cannot be removed then is removed next
  // time, and never takes the server down.
  setTimeout(() => {
    try {
      rmSync(page, { force: true });
    } catch {}
  }, 60_000).unref();
  const env = o.env ?? process.env;
  const [program, args] = outOfService(
    platform().open(page, o.browser),
    env,
    o.system ?? process.platform,
  );
  await (o.spawn ?? spawnDetached)(program, args, env);
}

export { SCREEN_VARIABLES, userManagerEnv } from "./screen-env.ts";

/**
 * The environment a sign-in browser is started with: the server's own, and on Linux, for a server
 * started by systemd without a screen, the screen's variables from the user manager, which the
 * desktop puts there at login. Never from whoever asks (a caller could name a screen of its own).
 */
export function screenEnv(
  own: NodeJS.ProcessEnv,
  system: string = process.platform,
  read: () => string = userManagerEnv,
): NodeJS.ProcessEnv {
  if (system !== "linux" || own.DISPLAY || own.WAYLAND_DISPLAY) return own;
  const env = { ...own };
  for (const line of read().split("\n")) {
    const eq = line.indexOf("=");
    const k = line.slice(0, eq) as (typeof SCREEN_VARIABLES)[number];
    const v = line.slice(eq + 1);
    // Plain values only: systemd quotes anything else, which is not unpicked here.
    if (eq > 0 && SCREEN_VARIABLES.includes(k) && /^[A-Za-z0-9_.:/=,@+-]{1,256}$/.test(v))
      env[k] = v;
  }
  return env;
}

/**
 * The program and its arguments, moved out of Pompom's own systemd service when the server runs in
 * one: otherwise the browser would be in the service's group, stopped with it at every update.
 */
export function outOfService(
  command: [string, string[]],
  env: NodeJS.ProcessEnv,
  system: string = process.platform,
  exists: (p: string) => boolean = existsSync,
  version: () => number = systemdVersion,
): [string, string[]] {
  if (system !== "linux" || !env.INVOCATION_ID || !exists("/usr/bin/systemd-run")) return command;
  // From systemd 254 on, systemd-run can expand $NAME in what it is given (258 does it even with
  // --scope), so it is told not to; versions before 254 neither expand nor know the switch.
  const literal = version() >= 254 ? ["--expand-environment=no"] : [];
  return [
    "/usr/bin/systemd-run",
    ["--user", "--scope", "--collect", "--quiet", ...literal, "--", command[0], ...command[1]],
  ];
}

let knownVersion: number | undefined;
/**
 * systemd's version, from `systemd-run --version` ("systemd 258 (258.1-1)"); 0 if it cannot be read
 * now. Only a version read is kept: one that failed is asked again next time (Codex).
 */
function systemdVersion(): number {
  if (knownVersion !== undefined) return knownVersion;
  try {
    const out = execFileSync("/usr/bin/systemd-run", ["--version"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const found = /^systemd (\d+)/.exec(out)?.[1];
    if (found) knownVersion = Number(found);
    return knownVersion ?? 0;
  } catch {
    return 0;
  }
}

/** What a sign-in request to the server answers. */
export type SignInAnswer =
  | { opened: true; address: string; browser?: string }
  /** `reason`, fixed words for those told only fixed words (the control client): see `why`. */
  | { opened: false; why: string; reason: "request" | "busy" | "screen" | "failed" };

/**
 * The server's side of a sign-in request: the browser named looked up in this computer's own list,
 * never a program the caller names, and opened with a new link. At most one every two seconds.
 */
export function signInOpener(o: {
  /**
   * A new one-time link. It carries the browser opened, by its name in this computer's own list,
   * and where the page lands when the server itself asks (docs/markdown-reader-step3-plan.md).
   */
  link: (with_: { browser?: string; landing?: string; mark?: string }) => string;
  /** The address people are given, without the link: what "Opened … in …" names. */
  address: () => string;
  dir: () => string;
  browsers?: () => BrowserFound[];
  env?: NodeJS.ProcessEnv;
  system?: string;
  readUserEnv?: () => string;
  spawn?: Spawner;
  now?: () => number;
  /** What the user chose on Windows for links and `.html` files; tests give a stand-in. */
  windowsChoice?: () => Promise<WindowsChoice>;
}): (request: unknown, own?: { landing?: string; mark?: string }) => Promise<SignInAnswer> {
  let last = Number.NEGATIVE_INFINITY;
  const now = o.now ?? Date.now;
  // `own` is the server's alone: the control route passes only the request, so a caller can never
  // choose where the page lands.
  return async (request, own) => {
    if (typeof request !== "object" || request === null || Array.isArray(request))
      return { opened: false, why: "That is not a request to open Pompom.", reason: "request" };
    const r = request as Record<string, unknown>;
    let browser: BrowserFound | undefined;
    if (r.browser !== undefined) {
      if (typeof r.browser !== "string" || r.browser.length > 32)
        return { opened: false, why: "That is not the name of a browser.", reason: "request" };
      const named = browserNamed(r.browser, (o.browsers ?? (() => platform().browsers()))());
      if ("error" in named) return { opened: false, why: named.error, reason: "request" };
      browser = named.browser;
    }
    // Counted before the screen is looked for or anything is started, so a program asking in a
    // loop costs little; a request refused above starts nothing and is not counted.
    if (last === Number.POSITIVE_INFINITY || now() - last < 2000)
      return {
        opened: false,
        why: "A browser is opening already. Try again in a moment.",
        reason: "busy",
      };
    // Held while this one is under way, and counted again from when it ends, so a slow look for the
    // screen cannot let the next request straight in.
    last = Number.POSITIVE_INFINITY;
    try {
      return await openNow(browser, own?.landing, own?.mark);
    } finally {
      last = now();
    }
  };
  async function openNow(
    named: BrowserFound | undefined,
    landing: string | undefined,
    mark: string | undefined,
  ): Promise<SignInAnswer> {
    const env = screenEnv(o.env ?? process.env, o.system, o.readUserEnv);
    if (!platform().hasDesktop(env))
      return {
        opened: false,
        reason: "screen",
        why: "Pompom cannot reach this computer's screen to open a browser. Run pompom open at the computer itself.",
      };
    // On Windows the page goes to a browser by name, never to the program set for `.html` files
    // when that is not the browser (Word, on a friend's computer): see windowsBrowserFor.
    const browser =
      named ?? ((o.system ?? process.platform) === "win32" ? await windowsBrowser() : undefined);
    try {
      await openSignInPage(
        o.link({
          ...(browser ? { browser: browser.name } : {}),
          ...(landing !== undefined ? { landing } : {}),
          ...(mark !== undefined ? { mark } : {}),
        }),
        {
          dir: o.dir(),
          env,
          ...(o.system ? { system: o.system } : {}),
          ...(browser ? { browser } : {}),
          ...(o.spawn ? { spawn: o.spawn } : {}),
        },
      );
    } catch (error) {
      return {
        opened: false,
        why: `The browser could not be opened: ${(error as Error).message}`,
        reason: "failed",
      };
    }
    return { opened: true, address: o.address(), ...(browser ? { browser: browser.label } : {}) };
  }
  /** The browser for the page on Windows (windowsBrowserFor); undefined for Windows' own way. */
  async function windowsBrowser(): Promise<BrowserFound | undefined> {
    const found = (o.browsers ?? (() => platform().browsers()))();
    const ask = o.windowsChoice ?? (process.env.VITEST ? async () => ({}) : windowsChoice);
    return windowsBrowserFor(await ask().catch(() => ({})), found);
  }
}
