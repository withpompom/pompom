// Outside links in the Dock app's window (docs/dock-step3-plan.md, 3.2 and 3.4). The window never
// opens an outside address a page asks for with `window.open` or `target=_blank`: it would be a
// script's act to WebKit. The page's own click handlers send the address instead, as an `open-link`
// message to the window, which opens it in the user's browser on the click itself. In a browser
// nothing changes: a new tab, as before.
import { dockWindowAgent } from "./ownWindow.ts";

/** The kinds of message the page sends the window, and nothing else (rules.swift MESSAGE_KINDS). */
export type WindowMessage =
  | { kind: "open-link"; url: string }
  | { kind: "print"; what?: "graph" }
  | { kind: "title"; path: string }
  | { kind: "signed-out" }
  | { kind: "tab"; tab: string };

interface Handler {
  postMessage(message: WindowMessage): void;
}

/** The window's message handler, only in the Dock app's window's main frame. */
export function windowHandler(
  w: Window = window,
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): Handler | undefined {
  if (w.top !== w || !dockWindowAgent(ua)) return undefined;
  const h = (w as unknown as { webkit?: { messageHandlers?: { pompom?: Handler } } }).webkit
    ?.messageHandlers?.pompom;
  return typeof h?.postMessage === "function" ? h : undefined;
}

/** Tells the window, when the page is in one. Whether it was told. */
export function tellWindow(message: WindowMessage, w: Window = window, ua?: string): boolean {
  const h = windowHandler(w, ua);
  if (!h) return false;
  h.postMessage(message);
  return true;
}

/** An outside address the user chose to follow: the browser, from a tab or the window alike. */
export function openWeb(url: string, w: Window = window, ua?: string): void {
  if (!tellWindow({ kind: "open-link", url }, w, ua)) w.open(url, "_blank", "noopener");
}

/** An address the window hands to the browser: on another origin, by http, https or mailto. */
export function outsideAddress(href: string, here: string): string | null {
  let url: URL;
  try {
    url = new URL(href, here);
  } catch {
    return null;
  }
  if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;
  if (url.protocol !== "mailto:" && url.origin === new URL(here).origin) return null;
  return url.href;
}

/**
 * In the window, every click on an outside link the page leaves to the browser (a plain
 * `<a target="_blank">` in Settings, a capture's card, the handover sheet) goes as `open-link` from
 * the click itself. A link the page's own handler took (a note's, which may be a drag) is left. Whether it was put there: only in the window.
 */
export function routeOutsideLinks(w: Window = window, ua?: string): boolean {
  if (!windowHandler(w, ua)) return false;
  w.document.addEventListener(
    "click",
    (e) => {
      // A script's click is not the user's (Codex xhigh, finding 3); the copy checks again.
      if (e.isTrusted === false || e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const url = outsideAddress(a.getAttribute("href") ?? "", w.location.href);
      if (!url) return;
      e.preventDefault();
      tellWindow({ kind: "open-link", url }, w, ua);
    },
    // After the page's own handlers, which take their links and say so by preventing the default.
    false,
  );
  return true;
}

/**
 * A note's address opened in a new window of the Dock app (3.3): Cmd-click on a note link, where a
 * browser would follow it in place. The window opens Pompom's own address through WebKit's new
 * window, judged by the copy's rules. Whether it did: in a browser, never, and the caller follows
 * the link in place as before.
 */
export function openInNewWindow(href: string, w: Window = window, ua?: string): boolean {
  if (!windowHandler(w, ua)) return false;
  let url: URL;
  try {
    url = new URL(href, w.location.href);
  } catch {
    return false;
  }
  if (url.origin !== new URL(w.location.href).origin) return false;
  w.open(url.href, "_blank", "noopener");
  return true;
}

/**
 * Tells the window which note its page shows, for the window's title (3.3): the server answers the
 * note's own title only when it is not Private, else "Pompom". "" for a page that is no note (a
 * search, the Graph, Settings): "Pompom". Only in the Dock app's window; whether it was told.
 */
export function tellWindowTitle(path: string, w: Window = window, ua?: string): boolean {
  return tellWindow({ kind: "title", path }, w, ua);
}

/**
 * In the window, a page the server no longer knows tells the window once (3.9): its session
 * cookie went with WebKit's network process, and only the window can sign it in again, over its
 * own channel. `on` is api.ts's `onSignedOut`. Whether it listens: only in the window.
 */
export function reportSignedOut(
  on: (listener: () => void) => () => void,
  w: Window = window,
  ua?: string,
): boolean {
  if (!windowHandler(w, ua)) return false;
  let told = false;
  on(() => {
    if (told) return;
    told = true;
    tellWindow({ kind: "signed-out" }, w, ua);
  });
  return true;
}
