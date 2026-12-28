// The signed-out page (docs/signin-button-plan.md): its button asks the server to open
// Pompom in this browser, and its Terminal line names the same browser. `pompom open` alone opens
// the default browser, which may not be the one showing the page (found at the Mac, 2 November
// 2026: Safari's page sent the user to Chrome), so the browser is named where the page can tell.

/** What the page can learn beyond its user agent. */
export interface BrowserHints {
  /** `navigator.brave` is there: Brave says so only this way. */
  brave?: boolean;
  /** `navigator.userAgentData.brands`, in Chromium browsers that have it. */
  brands?: readonly string[];
}

/** Brands every Chromium browser lists, which say nothing of whose browser it is. */
const NEUTRAL = /^(Chromium|Not.*Brand.*)$/i;

/** The `--in` name for the browser showing the page, where it can be told for certain. */
export function browserForSignIn(ua: string, hints: BrowserHints = {}): string | undefined {
  if (/Edg\//.test(ua)) return "edge";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|CriOS\/|FxiOS\//.test(ua)) return "safari";
  if (hints.brave) return "brave";
  // Chrome only when Google Chrome is the one vendor's brand listed: Vivaldi, Opera and Arc look
  // like Chrome in their user agent, and are left to the default browser.
  const vendors = (hints.brands ?? []).filter((b) => !NEUTRAL.test(b.trim()));
  if (vendors.length === 1 && vendors[0] === "Google Chrome") return "chrome";
  return undefined;
}

/** The command to run in Terminal to open Pompom in this browser. */
export function signInCommand(ua: string, hints: BrowserHints = {}): string {
  const name = browserForSignIn(ua, hints);
  return name ? `pompom open --in ${name}` : "pompom open";
}

/**
 * Safari's web app in the Dock: it keeps its own storage, so Pompom opened in Safari never reaches
 * it, and the page offers no button there (3 November 2026).
 */
export function isSafariWebApp(ua: string, standalone: boolean): boolean {
  return standalone && browserForSignIn(ua) === "safari";
}

/** This browser's hints, read once. */
export function browserHints(): BrowserHints {
  const nav = navigator as Navigator & {
    brave?: unknown;
    userAgentData?: { brands?: { brand: string }[] };
  };
  return {
    brave: nav.brave !== undefined,
    brands: nav.userAgentData?.brands?.map((b) => b.brand) ?? [],
  };
}

/** What the server answered the button. */
export type OpenHereAnswer =
  | { opened: true; browser?: string; app?: true }
  | {
      opened: false;
      reason:
        | "request"
        | "address"
        | "limited"
        | "busy"
        | "screen"
        | "failed"
        | "noApp"
        | "appFailed";
      why: string;
      address?: string;
    };

/**
 * Ask the server to open Pompom in this browser. `mayReload` is false while the page has the only
 * copy of words: it then says where Pompom went instead of reloading over them.
 */
export async function askToOpenHere(
  browser: string | undefined,
  mayReload = true,
): Promise<OpenHereAnswer> {
  try {
    const res = await fetch("/signin/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(browser ? { browser } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
    // The server moved to a new address or version: the page reloads into it.
    if (res.status === 410) {
      if (!mayReload)
        return {
          opened: false,
          reason: "busy",
          why: "Pompom has changed since this page opened. Copy your words, then reload this page.",
        };
      location.reload();
      return { opened: false, reason: "busy", why: "" };
    }
    const answer = (await res.json()) as OpenHereAnswer;
    if (typeof answer?.opened === "boolean") return answer;
  } catch {
    // The server stopped, or answered with something else: said as a failure.
  }
  return {
    opened: false,
    reason: "failed",
    why: "Pompom could not open the browser. Run pompom open in Terminal.",
  };
}

/**
 * Whether Pompom's own app (the Dock app's window) is running to be shown Pompom (dock-steps4-6-plan
 * 6.4). Asking starts nothing; any failure is a no, so the button is simply not offered.
 */
export async function appRunning(): Promise<boolean> {
  try {
    const res = await fetch("/signin/app", { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return false;
    return ((await res.json()) as { app?: unknown })?.app === true;
  } catch {
    return false;
  }
}

/** Ask the server to show Pompom in its own app, already running; it never starts one (6.4). */
export async function askToOpenInApp(): Promise<OpenHereAnswer> {
  try {
    const res = await fetch("/signin/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app: true }),
      credentials: "same-origin",
      cache: "no-store",
    });
    const answer = (await res.json()) as OpenHereAnswer;
    if (typeof answer?.opened === "boolean") return answer;
  } catch {
    // The server stopped, or answered with something else: said as a failure.
  }
  return {
    opened: false,
    reason: "failed",
    why: "Pompom could not reach its own app. Open Pompom from the Dock or Spotlight.",
  };
}
