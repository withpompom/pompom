// Install Pompom as an app (docs/dock-app-plan.md, step 7; 15 November 2026, option A; on the Mac
// too from 26 November 2026, 4b, since 0.1 is a web app there). Chrome and Edge offer to install a
// page as an app through `beforeinstallprompt`; Pompom keeps that offer and shows its own button, once
// on Today and always in Settings. The press opens the browser's own confirm: no page can install
// itself silently. A browser without the offer (such as Safari or Firefox) and an app window already
// show nothing. The browser fires the offer early, so it is kept from the page's first moment
// (`watchInstallOffer`, from main.tsx) for the parts drawn later.
import { ownWindow } from "./ownWindow.ts";

/** The browser's offer, as Chrome and Edge give it. */
export interface InstallOfferEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallState =
  /** The browser offers it: the button installs. */
  | "offer"
  /** Installed while this page was open. */
  | "installed"
  /** This page is the installed app's window. */
  | "app"
  /** No offer here: another browser, installed already, or not yet asked. */
  | "none";

let offer: InstallOfferEvent | undefined;
let installed = false;
const listeners = new Set<() => void>();
const tell = () => {
  for (const f of listeners) f();
};

/** Whether this page runs on a Mac (for the Mac's own keys and mouse). */
export const onMac = (platform: string) => /Mac|iPhone|iPad/.test(platform);

/**
 * Whether this page is shown in a window of its own rather than a browser tab: an installed app's,
 * or the Dock app's on a Mac (ownWindow.ts), which never offers to install itself.
 */
export function inAppWindow(
  w: Pick<Window, "matchMedia"> = window,
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): boolean {
  return ownWindow(w, ua);
}

/** Keeps the browser's offer for the button, from the page's first moment. */
export function watchInstallOffer(w: Window = window): void {
  w.addEventListener("beforeinstallprompt", (e) => {
    // Kept for Pompom's own button, so the browser's own small offer does not show as well. Held
    // back even before the page knows whether the dock-app piece is on: desktop Chrome and Edge
    // keep their own install item in the address bar and menu either way (Claude review).
    e.preventDefault();
    offer = e as InstallOfferEvent;
    // A new offer means the app is not installed now (removed since, with this page left open).
    installed = false;
    tell();
  });
  w.addEventListener("appinstalled", () => {
    offer = undefined;
    installed = true;
    tell();
  });
}

/** Where things stand on this page now. */
export function installState(w: Pick<Window, "matchMedia"> = window): InstallState {
  if (inAppWindow(w)) return "app";
  if (installed) return "installed";
  return offer ? "offer" : "none";
}

/** Called whenever the state may have changed; returns the way to stop. */
export function onInstallChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/**
 * Opens the browser's own confirm. "accepted" once the user installs; "dismissed" when they say
 * no there, after which the browser makes no new offer until the page is opened again; "none" when
 * there was no offer to show.
 */
export async function install(): Promise<"accepted" | "dismissed" | "none"> {
  const kept = offer;
  if (!kept) return "none";
  // An offer is shown once: the browser refuses a second prompt() of the same event.
  offer = undefined;
  try {
    await kept.prompt();
    const { outcome } = await kept.userChoice;
    if (outcome === "accepted") installed = true;
    return outcome;
  } catch {
    return "dismissed";
  } finally {
    tell();
  }
}

/** For tests: forget what was kept. */
export function forgetInstallOffer(): void {
  offer = undefined;
  installed = false;
  listeners.clear();
}

const TOLD = "pompom.install-app.told";

/** Whether Today's card was put away in this browser, by Not now or by installing. */
export function cardTold(): boolean {
  try {
    return localStorage.getItem(TOLD) === "1";
  } catch {
    return false;
  }
}
export function tellCard(): void {
  try {
    localStorage.setItem(TOLD, "1");
  } catch {
    // Not kept: the card may show once more, which is all that is lost.
  }
}
