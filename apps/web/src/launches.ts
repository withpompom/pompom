// The installed web app's launches (docs/dock-app-plan.md, step 7). On Linux and Windows, a Markdown
// file opened from the system starts the installed Pompom window at the file's own place
// (`pompom open --launched`), and the manifest's `launch_handler` (focus-existing) brings an open
// Pompom window forward instead of making a second one. The browser then hands the address to the
// page through `launchQueue`; the page treats it exactly as a `show` from the server, so a person
// writing gets the quiet line, never a jump (ShowLine.tsx). Only a note's or an opened file's place
// is followed: a plain launch of the app (its start address) leaves the window where it is.
import type { ShowRequest } from "./api.ts";

const LANDING = /^#\/(?:note|opened)\/[A-Za-z0-9\-_.!~*'()%/]{1,2000}$/;

/** The place a launch asks for, if it is one of this page's own note or opened-file places. */
export function launchedLanding(target: unknown, origin: string): string | undefined {
  if (typeof target !== "string") return undefined;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return undefined;
  }
  if (url.origin !== origin || url.pathname !== "/" || url.search !== "") return undefined;
  return LANDING.test(url.hash) ? url.hash : undefined;
}

interface LaunchParams {
  targetURL?: unknown;
}
interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void;
}

/** Follow the browser's launches of the installed app, where the browser has them (Chrome, Edge). */
export function followLaunches(w: Window = window): void {
  const queue = (w as Window & { launchQueue?: LaunchQueue }).launchQueue;
  if (!queue || typeof queue.setConsumer !== "function") return;
  queue.setConsumer((params) => {
    const landing = launchedLanding(params?.targetURL, w.location.origin);
    if (!landing) return;
    w.dispatchEvent(new CustomEvent<ShowRequest>("pompom-show", { detail: { landing } }));
  });
}
