// Whether this page is shown in a window of its own rather than a browser tab: Pompom installed as
// a web app (a display mode says so), or the Dock app's window on a Mac, whose user agent ends in
// `PompomApp/<version>` (docs/dock-step3-plan.md, 3.5). A WebKit view matches no display mode, so
// the name is the window's only sign. It only shapes the screen (Back and Forward shown, no offer
// to install); the server never trusts it, and decides from the session itself (3.1).

/** The name the Dock app's window adds to its user agent (`applicationNameForUserAgent`). */
export const WINDOW_APP_NAME = "PompomApp";

const APP_IN_AGENT = new RegExp(`(^|\\s)${WINDOW_APP_NAME}/[0-9A-Za-z.+-]+(\\s|$)`);

/** The Dock app's window, by its user agent. */
export const dockWindowAgent = (ua: string): boolean => APP_IN_AGENT.test(ua);

/** An installed web app's window, by the display modes a browser gives it. */
export function appDisplayMode(w: Pick<Window, "matchMedia"> | undefined): boolean {
  try {
    if (typeof w?.matchMedia !== "function") return false;
    return (
      w.matchMedia("(display-mode: standalone)").matches ||
      w.matchMedia("(display-mode: window-controls-overlay)").matches
    );
  } catch {
    return false;
  }
}

/** Shown in a window of its own: an installed web app's, or the Dock app's. */
export function ownWindow(
  w: Pick<Window, "matchMedia"> | undefined = typeof window === "undefined" ? undefined : window,
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): boolean {
  return dockWindowAgent(ua) || appDisplayMode(w);
}
