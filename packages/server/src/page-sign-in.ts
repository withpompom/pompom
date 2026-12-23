// The signed-out page's "Open Pompom here" button (docs/signin-button-plan.md, 3 November 2026). The page asks; the server opens a new sign-in in its own person's browser,
// exactly as `pompom open --in <browser>` does, and answers only whether it did. The link never
// reaches the page or whoever asked, so a stranger who presses the button, or any program that can
// reach the port, gains no session: at most a tab opens on the user's screen, a few times an hour.

import { BROWSER_NAMES, type SignInAnswer } from "@pompom/core";

/** The largest body the route reads: `{"browser":"chromium"}` and room to spare. */
export const PAGE_SIGN_IN_MAX = 256;
/** At most one request this long apart. */
const GAP_MS = 10_000;
/** And at most this many in an hour. */
const PER_HOUR = 6;
const HOUR_MS = 60 * 60 * 1000;

/** Why the page's request did not open a browser. Each has fixed words; nothing else is said. */
export type PageSignInReason =
  | "request"
  | "address"
  | "limited"
  | "busy"
  | "screen"
  | "failed"
  | "noApp"
  | "appFailed";

export type PageSignInAnswer =
  | { opened: true; browser?: string; app?: true }
  | { opened: false; reason: PageSignInReason; why: string; address?: string };

/**
 * The words for each refusal, written here so no error text from the opener (which can hold a
 * program's or a page's path, Codex) ever reaches the page.
 */
const WHY: Record<PageSignInReason, string> = {
  request: "That is not a request Pompom takes.",
  address: "Pompom is at another address.",
  limited: "Wait a moment and try again, or run pompom open in Terminal.",
  busy: "A browser is opening already. Try again in a moment.",
  screen: "Pompom cannot open a browser on this computer's screen. Run pompom open in Terminal.",
  failed: "Pompom could not open the browser. Run pompom open in Terminal.",
  noApp: "Pompom's own app is not open. Open Pompom from the Dock or Spotlight.",
  appFailed: "Pompom's own app did not answer. Open Pompom from the Dock or Spotlight.",
};

const refuse = (reason: PageSignInReason, status: number, address?: string) => ({
  status,
  answer: {
    opened: false as const,
    reason,
    why: WHY[reason],
    ...(address ? { address } : {}),
  },
});

/** What the route was sent, as the server read it. */
export interface PageSignInRequest {
  contentType: string | undefined;
  origin: string | undefined;
  fetchSite: string | undefined;
  /** The body as text; longer than PAGE_SIGN_IN_MAX is refused. */
  body: string;
}

/**
 * The route's checks and limits, kept in memory (a restart clears them; a stranger cannot restart
 * the user's server). `open` is the server's own opener, the one `/control/sign-in` uses.
 */
export function pageSignIn(o: {
  /** The address the server gives people; a sign-in lands there, so the page must be there too. */
  shown: () => string;
  /** Whether this server answers at an origin (its plain-HTTP names, or its one HTTPS origin). */
  accepted: (origin: string) => boolean;
  open: (request: { browser?: string }) => Promise<SignInAnswer>;
  /**
   * Shows Pompom in the Dock app's window (dock-steps4-6-plan 6.4), only in a copy already running:
   * never starts one, and never ends the user's kept Quit. "none" with no copy running, false when
   * the show did not reach it. Absent where the window is not built or its gate not passed.
   */
  app?: () => Promise<boolean | "none">;
  log?: (line: string) => void;
  now?: () => number;
}): (r: PageSignInRequest) => Promise<{ status: number; answer: PageSignInAnswer }> {
  const now = o.now ?? Date.now;
  /** When each counted request came, within the last hour. */
  let times: number[] = [];
  /** When the last counted request came: the ten seconds run from it, whatever the opener said. */
  let last = Number.NEGATIVE_INFINITY;
  /** A refusal for the limit is logged once until a request is let through again, so a flood
   * cannot fill the log (Claude's review). */
  let saidLimited = false;
  const log = (what: string, outcome: string) =>
    o.log?.(`Asked from the signed-out page${what ? ` (${what})` : ""}: ${outcome}.`);
  return async (r) => {
    if (Buffer.byteLength(r.body) > PAGE_SIGN_IN_MAX) return refuse("request", 413);
    // Only JSON, which another site's page cannot send here without asking first (a preflight,
    // which Pompom never answers); a form's types are refused.
    if (!/^application\/json\s*(;\s*charset=utf-8\s*)?$/i.test(r.contentType ?? ""))
      return refuse("request", 415);
    // Browsers may leave this header out on a plain-HTTP `.localhost` address; when it is there,
    // it must say the page is this server's own.
    if (r.fetchSite !== undefined && r.fetchSite !== "same-origin") return refuse("request", 403);
    // A browser sends Origin on every POST. None (a program) or `null` (a sandboxed frame, a file)
    // is refused, as is any origin this server does not answer at.
    const origin = r.origin;
    if (!origin || origin === "null" || !o.accepted(origin)) return refuse("request", 403);
    const shown = new URL(o.shown()).origin;
    // Another of this server's own names: a sign-in would land at `shown`, where this tab never
    // sees it. Nothing starts; the page links to the right address.
    if (origin !== shown) return refuse("address", 200, shown);
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.body);
    } catch {
      return refuse("request", 400);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return refuse("request", 400);
    const fields = Object.keys(parsed);
    const browser = (parsed as { browser?: unknown }).browser;
    // `{"app":true}`: Pompom's own app, never with a browser, and only where the window is set up.
    const wantsApp = fields.includes("app");
    if (wantsApp && (fields.length !== 1 || (parsed as { app?: unknown }).app !== true || !o.app))
      return refuse("request", 400);
    if (
      (!wantsApp && fields.some((f) => f !== "browser")) ||
      (browser !== undefined &&
        (typeof browser !== "string" || !(BROWSER_NAMES as readonly string[]).includes(browser)))
    )
      return refuse("request", 400);
    const t = now();
    times = times.filter((at) => t - at < HOUR_MS);
    if (t - last < GAP_MS || times.length >= PER_HOUR) {
      if (!saidLimited) log(browser ?? "", "limited, and any more until one is let through");
      saidLimited = true;
      return refuse("limited", 429);
    }
    saidLimited = false;
    last = t;
    times.push(t);
    if (wantsApp && o.app) {
      const shown = await o.app().catch(() => false as const);
      if (shown === true) {
        log("app", "shown");
        return { status: 200, answer: { opened: true, app: true } };
      }
      // No copy running, so nothing was asked of it: the hour's count is given back. A copy that did
      // not answer keeps the count, as the browser's failures do (Claude's review).
      if (shown === "none") {
        const i = times.lastIndexOf(t);
        if (i >= 0) times.splice(i, 1);
      }
      log("app", shown === "none" ? "no app running" : "failed");
      return refuse(shown === "none" ? "noApp" : "appFailed", 200);
    }
    let got = await o.open(browser ? { browser } : {});
    // A browser the page named that this computer's list does not have (installed somewhere
    // Pompom does not look): the default browser instead, as `pompom open` would. The refusal
    // started nothing and was not counted by the opener.
    if (!got.opened && got.reason === "request" && browser) got = await o.open({});
    if (got.opened) {
      log(browser ?? "", "opened");
      return {
        status: 200,
        answer: { opened: true, ...(got.browser ? { browser: got.browser } : {}) },
      };
    }
    // Nothing was started for these: the hour's count is given back; the ten seconds stay (Codex).
    if (got.reason !== "failed") {
      const i = times.lastIndexOf(t);
      if (i >= 0) times.splice(i, 1);
    }
    log(browser ?? "", got.reason);
    return refuse(got.reason, got.reason === "busy" ? 429 : 200);
  };
}
