// Open's jobs and the peer check, wired to the Pompom app on this Mac when it is built
// (docs/markdown-reader-step3-plan.md): the open panel, the default app, and whether the genuine
// Open is at the other end of the control socket. Nothing when there is no app (not a Mac, or not
// built yet; withOpenParts finds them once it is): the commands then say the panel is not available, and no sender is believed.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import type { JobRoute } from "../helper/job.ts";
import { type Chooser, openChooser, systemChooser } from "../opened/choose.ts";
import { type DefaultApps, openDefaultApps } from "../opened/default-app.ts";
import { helperPeerCheck, type PeerCheck } from "../opened/peer.ts";
import { linuxDefaultApps, mimeDirs, OWN_ID } from "../platform/mimeapps.ts";
import { platform } from "../platform/platform.ts";
import { desktopEnv, refreshManagerEnv } from "../platform/screen-env.ts";
import { LAUNCHER, windowsDefaultApps, windowsRootHere } from "../platform/windows-files.ts";
import { type AppPaths, appPaths, openRequirement } from "./app.ts";

/**
 * Open's parts on this computer. `route`, on a Mac: the server's way to its window copy, so the
 * panel and the default app's jobs go to the copy while one is attached (docs/dock-step2-plan.md, 2.3).
 */
export function openParts(
  paths: AppPaths = appPaths(),
  route?: JobRoute,
): {
  chooser?: Chooser;
  defaultApps?: DefaultApps;
  peerCheck?: PeerCheck;
} {
  // Test runs and the screenshot script never start the real panel on the Mac's screen.
  if (process.env.VITEST || process.env.POMPOM_NO_DIALOGS === "1") return {};
  // Off a Mac, the system's own file dialog for the user's own act, through the platform layer.
  if (platform().system !== "darwin") {
    const choose = platform().chooseMarkdown;
    return {
      ...(choose ? { chooser: systemChooser(choose) } : {}),
      ...(platform().system === "linux" ? linuxParts() : {}),
      ...(platform().system === "win32" ? windowsParts() : {}),
    };
  }
  if (!existsSync(paths.open)) return {};
  return {
    chooser: openChooser(paths.open, route?.run),
    defaultApps: openDefaultApps(paths.open, route?.run),
    peerCheck: helperPeerCheck(paths.peer, {
      // Read at each check: a rebuild may have signed Open with another identity or hash.
      args: () => {
        const requirement = openRequirement(paths);
        return requirement ? [requirement, paths.open] : undefined;
      },
    }),
  };
}

/**
 * Linux's default app, once Pompom's desktop entry is there to be the default (part 3). A server
 * started by its login service reads the desktop's name and folders from the user manager, as the
 * desktop's own settings see them.
 */
function linuxParts(): { defaultApps?: DefaultApps } {
  // Read again at each look (at most every 10 seconds until found) and at each operation, so a
  // desktop signed in after the server started is seen (Codex review).
  // The look itself never waits on the user manager; each operation reads it first, waiting at
  // most its 3 seconds, off the event loop (Codex recheck).
  const now = () => mimeDirs(homedir(), desktopEnv());
  return existsSync(join(now().dataHome, "applications", OWN_ID))
    ? {
        defaultApps: linuxDefaultApps(async () => {
          if (process.env.INVOCATION_ID) await refreshManagerEnv();
          return now();
        }),
      }
    : {};
}

/**
 * Windows' default app, once the install has its launcher (part 4): status read from Explorer's
 * choice, and choosing in Windows' Settings, which only lists Pompom once its file type is written.
 */
function windowsParts(): { defaultApps?: DefaultApps } {
  const root = windowsRootHere();
  return root && existsSync(win32.join(root, LAUNCHER))
    ? { defaultApps: windowsDefaultApps() }
    : {};
}

/** Linux's default app now, if Pompom's desktop entry is written (init's first question, part 5). */
export const linuxDefaultAppsHere = (): DefaultApps | undefined => linuxParts().defaultApps;

type OpenParts = ReturnType<typeof openParts>;

/**
 * Open's parts on `target`, each found when it is read: a server or command started before the app
 * was built (init installs the service after its own start; notifier install and doctor --fix build
 * it under a running server) has them once the app is there, with no restart (Codex). Once found,
 * the same parts are kept, so one panel at a time holds across requests.
 */
export function withOpenParts<T extends object>(
  target: T,
  names: readonly (keyof OpenParts)[] = ["chooser", "defaultApps", "peerCheck"],
  paths?: AppPaths,
  find: (paths?: AppPaths) => OpenParts = openParts,
): T {
  let found: OpenParts | undefined;
  let looked = 0;
  const now = (): OpenParts => {
    // On Linux and Windows the dialog is there from the start but the default app only once the
    // desktop entry or the launcher is written (doctor --fix, the server's start): looked for again until it is, at most every
    // 10 seconds, the dialog kept (Claude review: never a look on every read).
    if (
      found &&
      (found.defaultApps || platform().system === "darwin" || Date.now() - looked < 10_000)
    )
      return found;
    looked = Date.now();
    const parts = find(paths);
    if (found) {
      if (parts.defaultApps) found = { ...found, defaultApps: parts.defaultApps };
      return found;
    }
    if (parts.chooser) found = parts;
    return parts;
  };
  for (const name of names)
    Object.defineProperty(target, name, { get: () => now()[name], enumerable: true });
  return target;
}
